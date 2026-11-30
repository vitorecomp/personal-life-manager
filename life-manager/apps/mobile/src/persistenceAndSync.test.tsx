import { Preferences } from '@capacitor/preferences';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { MOBILE_SQLITE_STORAGE_KEY, MobileSqliteEngine } from './db/sqliteEngine';

const HYDRATE_ITEM_ID = '01932a00-0000-7000-8000-000000000711';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function waitForDbReady() {
  await waitFor(() => {
    expect(screen.getByTestId('hermes-mobile-shell').getAttribute('data-db-ready')).toBe('true');
  });
}

function todayLogFor(engine: MobileSqliteEngine, itemId: string) {
  for (const stack of engine.listRoutineStacks('workday')) {
    const item = stack.items.find((i) => i.id === itemId);
    if (item) return item.todayLog;
  }
  return undefined;
}

describe('Mobile SQLite persistence & sync lifecycle', () => {
  beforeEach(async () => {
    localStorage.clear();
    sessionStorage.clear();
    window.history.pushState({}, '', '/');
    HTMLCanvasElement.prototype.getContext = vi.fn(
      () => null,
    ) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('[F34] restores the newest snapshot across localStorage and Capacitor Preferences', async () => {
    const key = 'hermes_mobile_sqlite_restore_test';
    const writer = await MobileSqliteEngine.create({ storageKey: key, fresh: true });
    const { task: olderTask } = writer.createTaskFromQuickCapture('Older snapshot task', '2026-11-14');
    const olderEnvelope = localStorage.getItem(key) ?? '';
    const { task: newerTask } = writer.createTaskFromQuickCapture('Newer snapshot task', '2026-11-14');
    const newerEnvelope = localStorage.getItem(key) ?? '';
    writer.close();
    expect(olderEnvelope.startsWith('hermes-sqlite-v2:')).toBe(true);
    expect(newerEnvelope.startsWith('hermes-sqlite-v2:')).toBe(true);

    const reopen = async () => {
      const eng = await MobileSqliteEngine.create({ storageKey: key });
      const titles = {
        older: eng.getTask(olderTask.id)?.title ?? null,
        newer: eng.getTask(newerTask.id)?.title ?? null,
      };
      eng.close();
      return titles;
    };

    // 1. localStorage copy gone (WebView storage evicted / quota) -> the Preferences copy restores.
    localStorage.removeItem(key);
    await Preferences.set({ key, value: newerEnvelope });
    expect(await reopen()).toEqual({ older: 'Older snapshot task', newer: 'Newer snapshot task' });

    // 2. Stale localStorage (its last write failed) + newer Preferences -> Preferences wins.
    localStorage.setItem(key, olderEnvelope);
    await Preferences.set({ key, value: newerEnvelope });
    expect((await reopen()).newer).toBe('Newer snapshot task');

    // 3. Newer localStorage + stale Preferences -> localStorage wins.
    localStorage.setItem(key, newerEnvelope);
    await Preferences.set({ key, value: olderEnvelope });
    expect((await reopen()).newer).toBe('Newer snapshot task');

    // 4. An unreadable newest copy falls back to the older readable one instead of an empty DB.
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.setItem(key, olderEnvelope);
    await Preferences.set({
      key,
      value: `hermes-sqlite-v2:${Date.now() + 60_000}:${btoa('definitely not sqlite '.repeat(8))}`,
    });
    expect(await reopen()).toEqual({ older: 'Older snapshot task', newer: null });
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();

    // 5. Legacy raw-base64 snapshots (written before the envelope existed) still restore.
    await Preferences.remove({ key });
    localStorage.setItem(key, newerEnvelope.split(':').slice(2).join(':'));
    expect((await reopen()).newer).toBe('Newer snapshot task');
  });

  it('[F34] surfaces localStorage quota failures instead of swallowing them, and a closed engine never persists', async () => {
    const key = 'hermes_mobile_sqlite_quota_test';
    const engine = await MobileSqliteEngine.create({ storageKey: key, fresh: true });
    expect(engine.getPersistenceError()).toBeNull();
    const statuses: Array<string | null> = [];
    engine.onPersistenceStatusChange((err) => statuses.push(err));

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    });
    engine.createTaskFromQuickCapture('Does not fit in localStorage', '2026-11-14');
    expect(engine.getPersistenceError()).toContain('QuotaExceededError');
    expect(statuses.at(-1)).toContain('QuotaExceededError');
    expect(errorSpy).toHaveBeenCalled();

    setItemSpy.mockRestore();
    errorSpy.mockRestore();
    engine.createTaskFromQuickCapture('Fits again', '2026-11-14');
    expect(engine.getPersistenceError()).toBeNull();
    expect(statuses.at(-1)).toBeNull();

    const snapshotBeforeClose = localStorage.getItem(key);
    engine.close();
    expect(engine.isClosed()).toBe(true);
    expect(() => engine.createTaskFromQuickCapture('After close', '2026-11-14')).toThrow();
    expect(localStorage.getItem(key)).toBe(snapshotBeforeClose);
  });

  it('[F34] shows a storage failure banner in the shell when snapshots stop persisting', async () => {
    render(<App />);
    await waitForDbReady();
    expect(screen.queryByTestId('mobile-persist-error-banner')).toBeNull();

    vi.spyOn(console, 'error').mockImplementation(() => {});
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    });
    fireEvent.click(screen.getByTestId(`routine-item-toggle-${HYDRATE_ITEM_ID}`));
    await waitFor(() => {
      expect(screen.getByTestId('mobile-persist-error-banner').textContent).toContain(
        'QuotaExceededError',
      );
    });

    setItemSpy.mockRestore();
    fireEvent.click(screen.getByTestId(`routine-item-toggle-${HYDRATE_ITEM_ID}`));
    await waitFor(() => {
      expect(screen.queryByTestId('mobile-persist-error-banner')).toBeNull();
    });
  });

  it('[F34] opens the SQLite engine once: day-profile switches neither rebuild it nor lose habit toggles', async () => {
    const createSpy = vi.spyOn(MobileSqliteEngine, 'create');
    render(<App />);
    await waitForDbReady();
    expect(createSpy).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('day-profile-btn-weekend'));
    fireEvent.click(screen.getByTestId('day-profile-btn-workday'));
    fireEvent.click(screen.getByTestId(`routine-item-toggle-${HYDRATE_ITEM_ID}`));
    fireEvent.click(screen.getByTestId('day-profile-btn-minimum_viable'));
    fireEvent.click(screen.getByTestId('day-profile-btn-workday'));
    // Give a (buggy) re-created engine time to resolve and clobber the snapshot.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('day-profile-btn-workday').getAttribute('aria-pressed')).toBe('true');

    const reloaded = await MobileSqliteEngine.create({ storageKey: MOBILE_SQLITE_STORAGE_KEY });
    expect(todayLogFor(reloaded, HYDRATE_ITEM_ID)?.status).toBe('completed');
    reloaded.close();
  });

  it('[F34] never runs two uplink syncs at once: Sync Now and an online reconnect share one guarded path', async () => {
    const seed = await MobileSqliteEngine.create({ fresh: true });
    seed.saveUplinkConfig({
      primaryServerUrl: 'http://192.168.1.77:8080',
      fallbackServerUrl: '',
      rawPat: 'plm_pat_serial_sync_token',
    });
    seed.close();

    let inFlight = 0;
    let maxInFlight = 0;
    let verifyCalls = 0;
    const pendingVerifies: Array<() => void> = [];
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        if (url.endsWith('/api/auth/verify')) {
          verifyCalls += 1;
          await new Promise<void>((resolve) => pendingVerifies.push(resolve));
          return jsonResponse({ authenticated: true, latest_server_seq: 0 });
        }
        if (url.includes('/api/sync/push')) {
          return jsonResponse({ applied_count: 0, conflicts_resolved: 0, server_seq: 0 });
        }
        if (url.includes('/api/sync/pull')) {
          return jsonResponse({ changes: [], next_seq: 0, latest_server_seq: 0, has_more: false });
        }
        return jsonResponse([]);
      } finally {
        inFlight -= 1;
      }
    });
    vi.stubGlobal('fetch', fetchSpy);

    try {
      render(<App />);
      await waitForDbReady();
      fireEvent.click(screen.getByTestId('mobile-tab-uplink_config'));

      fireEvent.click(screen.getByTestId('uplink-sync-now-btn'));
      await waitFor(() => expect(pendingVerifies.length).toBe(1));

      // The network comes back while Sync Now is still probing: the reconnect must not start a
      // second, overlapping probe + delta sync against the same engine.
      fireEvent.online(window);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(verifyCalls).toBe(1);

      pendingVerifies.shift()?.();
      await waitFor(() => {
        expect(screen.getByTestId('mobile-header-uplink-badge').textContent).toContain(
          'ONLINE // SYNCED',
        );
      });
      expect(maxInFlight).toBe(1);
      expect(fetchSpy.mock.calls.some(([u]) => String(u).includes('/api/sync/pull'))).toBe(true);

      // The guard is released afterwards: the next Sync Now runs normally.
      fireEvent.click(screen.getByTestId('uplink-sync-now-btn'));
      await waitFor(() => expect(pendingVerifies.length).toBe(1));
      pendingVerifies.shift()?.();
      await waitFor(() => {
        expect(
          (screen.getByTestId('uplink-sync-now-btn') as HTMLButtonElement).disabled,
        ).toBe(false);
      });
      expect(verifyCalls).toBe(2);
      expect(maxInFlight).toBe(1);
    } finally {
      for (const release of pendingVerifies.splice(0)) release();
    }
  });
});
