import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEventStream } from '../../../shared/api/useEventStream';
import { ConfigPage } from '../ConfigPage';

// ---------------------------------------------------------------------------
// Fixtures + mocks
// ---------------------------------------------------------------------------

const character = (over: Record<string, unknown>): Record<string, any> => ({
  kind: 'knight',
  status: 'approved',
  built_in: false,
  placeholder: false,
  meta: { archetype: 'paladin', gender: 'male', pixelation: { colors: 16, outline: true, tolerance: 48, erode: 0 } },
  tags: [],
  pose_allowance: 16,
  pose_generations_used: 6,
  used_by: [],
  created_at: '2026-11-30T09:00:00Z',
  updated_at: '2026-11-30T09:00:00Z',
  ...over,
  sheet_url: `/api/game/assets/${String(over.id)}/sheet.png`,
  portrait_url: `/api/gallery/${String(over.id)}/portrait.png`,
});

const ASH = character({ id: 'ash', name: 'Ser Ash', status: 'pending', tags: ['teal'], meta: { archetype: 'lore_warden', gender: 'female', style_notes: 'teal cloak', pixelation: { colors: 16, outline: true, tolerance: 48, erode: 0 } } });
const BRAM = character({ id: 'bram', name: 'Bram', used_by: [{ id: 'k3', name: 'Brann' }] });
const BUILTIN = character({ id: 'bi-paladin', name: 'Paladin', built_in: true, placeholder: true, pose_generations_used: 0 });
const SCRIBE = character({ id: 'scribe', name: 'Quill', kind: 'visitor', meta: { look: 'scribe', gender: 'female' } });

interface Call {
  method: string;
  url: string;
  body: any;
}

function stubGallery(opts: { balance?: number; jobsStatus?: number; jobsError?: unknown } = {}) {
  const calls: Call[] = [];
  let assets = [ASH, BRAM, BUILTIN, SCRIBE];
  let balance = opts.balance ?? 3;
  let jobs: any[] = [{ id: 'j0', status: 'done', params: { kind: 'knight', archetype: 'lore_warden', gender: 'female' }, asset_id: 'ash', created_at: '2026-11-30T09:00:00Z' }];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ method, url, body });
    const json = (b: unknown, status = 200) => new Response(b === null ? null : JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
    const [path, qs = ''] = url.split('?');
    const q = new URLSearchParams(qs);
    if (path === '/api/gallery' && method === 'GET') {
      return json(assets.filter((a) => (!q.get('kind') || a.kind === q.get('kind')) && (!q.get('status') || a.status === q.get('status'))));
    }
    if (path === '/api/gallery/credits') {
      if (method === 'POST') balance += body.add;
      return json({
        balance,
        log: [{ id: 'l1', delta: -1, balance_after: balance, reason: 'job_reserved', asset_id: 'ash', job_id: 'j0', note: null, at: '2026-11-30T09:00:00Z' }],
        poses_per_credit: 16,
        generator_configured: true,
        daily_limit: 40,
        generations_left_today: 31,
      });
    }
    if (path === '/api/gallery/jobs' && method === 'GET') return json(jobs);
    if (path === '/api/gallery/jobs' && method === 'POST') {
      if (opts.jobsStatus) return json(opts.jobsError, opts.jobsStatus);
      const created = Array.from({ length: body.count }, (_, i) => ({ id: `jn${i}`, status: 'queued', params: body, created_at: '2026-11-30T10:00:00Z' }));
      jobs = [...created, ...jobs];
      balance -= body.count;
      return json({ jobs: created }, 201);
    }
    const m = path!.match(/^\/api\/gallery\/([^/]+)(?:\/(.*))?$/);
    if (m) {
      const [, id, rest] = m;
      const a = assets.find((x) => x.id === id);
      if (!rest && method === 'GET') return json({ ...a, sources: [{ role: 'reference' }, { role: 'pose:walk_se', url: `/api/gallery/${id}/sources/pose%3Awalk_se.png` }] });
      if (!rest && method === 'PATCH') {
        assets = assets.map((x) => (x.id === id ? { ...x, ...body } : x));
        return json(assets.find((x) => x.id === id));
      }
      if (!rest && method === 'DELETE') {
        assets = assets.filter((x) => x.id !== id);
        return json(null, 204);
      }
      if (rest === 'approve' || rest === 'reject' || rest === 'retire') {
        const status = rest === 'approve' ? 'approved' : rest === 'reject' ? 'rejected' : 'retired';
        assets = assets.map((x) => (x.id === id ? { ...x, status } : x));
        return json(assets.find((x) => x.id === id));
      }
      if (rest === 'repixelate') {
        return json({
          dry_run: body.dry_run,
          params: body.params,
          sheet_data_url: 'data:image/png;base64,UFJFVklFVw==',
          portrait_data_url: 'data:image/png;base64,UE9SVFJBSVQ=',
          warnings: body.dry_run ? ['sleep'] : [],
          asset: null,
        });
      }
      if (rest?.startsWith('poses/')) return json({ job: { id: 'jp', status: 'queued' } }, 202);
    }
    return json(method === 'GET' ? [] : {});
  });
  return { calls, find: (method: string, path: string) => calls.filter((c) => c.method === method && c.url.split('?')[0] === path) };
}

type Listener = (e: MessageEvent) => void;

class MockEventSource {
  static instances: MockEventSource[] = [];
  listeners: Record<string, Listener[]> = {};
  constructor(public url: string) {
    MockEventSource.instances.push(this);
  }
  addEventListener(type: string, fn: Listener) {
    (this.listeners[type] ??= []).push(fn);
  }
  removeEventListener(type: string, fn: Listener) {
    this.listeners[type] = (this.listeners[type] ?? []).filter((l) => l !== fn);
  }
  close() {}
  emit(type: string, data: unknown) {
    const event = new MessageEvent(type, { data: JSON.stringify(data) });
    for (const fn of this.listeners[type] ?? []) fn(event);
  }
}

function Stream() {
  useEventStream();
  return null;
}

function renderGallery() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <Stream />
      <ConfigPage initialTab="gallery" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  // jsdom has no canvas: PixelSprite draws into a stub.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ clearRect: vi.fn(), drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
  MockEventSource.instances = [];
  vi.stubGlobal('EventSource', MockEventSource as unknown as typeof EventSource);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Config › GALLERY', () => {
  it('shows the credits, adds characters and lists the usage log', async () => {
    const api = stubGallery({ balance: 3 });
    renderGallery();
    expect(screen.getByRole('tab', { name: /GALLERY/ }).getAttribute('aria-selected')).toBe('true');
    const credits = await screen.findByTestId('char-gallery-credits');
    await waitFor(() => expect(within(credits).getByTestId('char-gallery-balance').textContent).toBe('3'));
    expect(within(credits).getByTestId('char-gallery-credit-log').textContent).toContain('Character queued');
    expect(within(credits).getByTestId('char-gallery-daily-limit').textContent).toContain('31 of 40');
    fireEvent.click(within(credits).getByTestId('char-gallery-add-credits'));
    fireEvent.change(within(credits).getByTestId('char-gallery-add-amount'), { target: { value: '4' } });
    fireEvent.click(within(credits).getByTestId('char-gallery-add-confirm'));
    await waitFor(() => expect(api.find('POST', '/api/gallery/credits')[0]?.body).toEqual({ add: 4 }));
    await waitFor(() => expect(within(credits).getByTestId('char-gallery-balance').textContent).toBe('7'));
  });

  it('generates characters: shows the cost, refuses when short, queues jobs', async () => {
    const api = stubGallery({ balance: 2 });
    renderGallery();
    const form = await screen.findByTestId('char-gallery-generate');
    await waitFor(() => expect(within(form).getByTestId('char-gallery-gen-cost').textContent).toContain('BALANCE 2'));
    fireEvent.change(within(form).getByTestId('char-gallery-gen-count'), { target: { value: '3' } });
    expect(within(form).getByTestId('char-gallery-gen-cost').textContent).toContain('COST 3 CREDITS');
    expect(within(form).getByTestId('char-gallery-gen-cost').getAttribute('data-short')).toBe('true');
    expect((within(form).getByTestId('char-gallery-gen-submit') as HTMLButtonElement).disabled).toBe(true);
    expect(within(form).getByTestId('char-gallery-gen-status').textContent).toContain('3 needed, 2 left');

    fireEvent.change(within(form).getByTestId('char-gallery-gen-count'), { target: { value: '2' } });
    fireEvent.click(within(form).getByTestId('char-gallery-gen-kind-visitor'));
    fireEvent.change(within(form).getByTestId('char-gallery-gen-variant'), { target: { value: 'scribe' } });
    fireEvent.click(within(form).getByTestId('char-gallery-gen-gender-female'));
    fireEvent.change(within(form).getByTestId('char-gallery-gen-notes'), { target: { value: 'ink-stained sleeves' } });
    fireEvent.click(within(form).getByTestId('char-gallery-gen-submit'));
    await waitFor(() =>
      expect(api.find('POST', '/api/gallery/jobs')[0]?.body).toEqual({ count: 2, kind: 'visitor', look: 'scribe', gender: 'female', style_notes: 'ink-stained sleeves' }),
    );
    expect(await screen.findByTestId('char-gallery-job-jn0')).toBeTruthy();
    expect(within(form).getByTestId('char-gallery-gen-status').textContent).toContain('Queued 2 characters');
  });

  it('reports a server refusal (402 credits short)', async () => {
    stubGallery({ balance: 5, jobsStatus: 402, jobsError: { error: 'insufficient_credits', message: '1 needed, 0 left' } });
    renderGallery();
    const form = await screen.findByTestId('char-gallery-generate');
    await waitFor(() => expect(within(form).getByTestId('char-gallery-gen-cost').textContent).toContain('BALANCE 5'));
    fireEvent.click(within(form).getByTestId('char-gallery-gen-submit'));
    await waitFor(() => expect(within(form).getByTestId('char-gallery-gen-status').textContent).toContain('Not enough credits (1 needed, 0 left)'));
  });

  it('moves a job live from gallery_job_updated and refreshes the gallery when it ends', async () => {
    const api = stubGallery({ balance: 5 });
    renderGallery();
    const form = await screen.findByTestId('char-gallery-generate');
    await waitFor(() => expect(within(form).getByTestId('char-gallery-gen-cost').textContent).toContain('BALANCE 5'));
    fireEvent.click(within(form).getByTestId('char-gallery-gen-submit'));
    await screen.findByTestId('char-gallery-job-jn0');
    const source = MockEventSource.instances[0]!;
    act(() => source.emit('gallery_job_updated', { type: 'gallery_job_updated', job_id: 'jn0', status: 'running', progress: { step: 'poses', done: 4, total: 8 }, asset_id: null }));
    await waitFor(() => expect(screen.getByTestId('char-gallery-job-progress-jn0').getAttribute('aria-valuenow')).toBe('50'));
    expect(screen.getByTestId('char-gallery-job-jn0').textContent).toContain('POSES · 4/8');
    const listCalls = api.find('GET', '/api/gallery').length;
    act(() => source.emit('gallery_job_updated', { type: 'gallery_job_updated', job_id: 'jn0', status: 'done', progress: { step: 'done', done: 8, total: 8 }, asset_id: 'ash' }));
    await waitFor(() => expect(screen.getByTestId('char-gallery-job-review-jn0')).toBeTruthy());
    await waitFor(() => expect(api.find('GET', '/api/gallery').length).toBeGreaterThan(listCalls));
  });

  it('filters the grid and shows status, origin, tags and wearers', async () => {
    stubGallery();
    renderGallery();
    const grid = await screen.findByTestId('char-gallery-grid');
    await waitFor(() => expect(within(grid).getAllByRole('button')).toHaveLength(4));
    const ash = within(grid).getByTestId('char-gallery-card-ash');
    expect(ash.textContent).toContain('PENDING');
    expect(ash.textContent).toContain('AI');
    expect(ash.textContent).toContain('#teal');
    expect(ash.textContent).toContain('10/16 poses');
    expect(within(grid).getByTestId('char-gallery-card-bi-paladin').textContent).toContain('PLACEHOLDER');
    expect(within(grid).getByTestId('char-gallery-used-by-bram').textContent).toBe('USED BY Brann');
    expect(within(grid).getByTestId('char-gallery-sprite-ash').getAttribute('data-sheet-url')).toBe('/api/game/assets/ash/sheet.png?v=2026-11-30T09%3A00%3A00Z');

    fireEvent.click(screen.getByTestId('char-gallery-filter-kind-visitor'));
    await waitFor(() => expect(within(screen.getByTestId('char-gallery-grid')).getAllByRole('button').map((b) => b.dataset.testid)).toEqual(['char-gallery-card-scribe']));
    fireEvent.click(screen.getByTestId('char-gallery-filter-kind-knight'));
    fireEvent.click(screen.getByTestId('char-gallery-filter-gender-female'));
    await waitFor(() => expect(within(screen.getByTestId('char-gallery-grid')).getAllByRole('button').map((b) => b.dataset.testid)).toEqual(['char-gallery-card-ash']));
    fireEvent.change(screen.getByTestId('char-gallery-filter-variant'), { target: { value: 'paladin' } });
    expect(await screen.findByTestId('char-gallery-empty')).toBeTruthy();
  });

  it('reviews in the drawer: approve, rename + tags, regenerate a pose, sources', async () => {
    const api = stubGallery();
    renderGallery();
    fireEvent.click(await screen.findByTestId('char-gallery-card-ash'));
    const drawer = await screen.findByTestId('char-gallery-drawer');
    expect(within(drawer).getByTestId('char-gallery-poses-left').textContent).toContain('10');
    expect(within(drawer).getByTestId('char-gallery-style-notes').textContent).toBe('teal cloak');

    fireEvent.click(within(drawer).getByTestId('char-gallery-approve'));
    await waitFor(() => expect(api.find('POST', '/api/gallery/ash/approve')).toHaveLength(1));
    await waitFor(() => expect(within(drawer).getByTestId('char-gallery-retire')).toBeTruthy());

    fireEvent.change(within(drawer).getByTestId('char-gallery-name-input'), { target: { value: 'Ser Ashen' } });
    fireEvent.change(within(drawer).getByTestId('char-gallery-tags-input'), { target: { value: 'teal, scholar' } });
    fireEvent.click(within(drawer).getByTestId('char-gallery-save-identity'));
    await waitFor(() => expect(api.find('PATCH', '/api/gallery/ash')[0]?.body).toEqual({ name: 'Ser Ashen', tags: ['teal', 'scholar'] }));

    fireEvent.click(within(drawer).getByTestId('char-gallery-regen-kneel'));
    await waitFor(() => expect(api.find('POST', '/api/gallery/ash/poses/kneel/regenerate')).toHaveLength(1));
    expect(within(drawer).queryByTestId('char-gallery-regen-idle')).toBeNull();

    expect(await within(drawer).findByTestId('char-gallery-source-reference')).toHaveProperty('href', expect.stringContaining('/api/gallery/ash/sources/reference.png'));
    expect(within(drawer).getByTestId('char-gallery-source-pose:walk_se')).toBeTruthy();
    // In use by nobody but... Ser Ash is unused and not built-in: deletable.
    expect(within(drawer).getByTestId('char-gallery-delete')).toBeTruthy();
    fireEvent.click(within(drawer).getByTestId('char-gallery-drawer-close'));
    await waitFor(() => expect(screen.queryByTestId('char-gallery-drawer')).toBeNull());
  });

  it('re-pixelates with a dry-run preview first, then saves', async () => {
    const api = stubGallery();
    renderGallery();
    fireEvent.click(await screen.findByTestId('char-gallery-card-ash'));
    const drawer = await screen.findByTestId('char-gallery-drawer');
    const save = within(drawer).getByTestId('char-gallery-px-save') as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(within(drawer).getByTestId('char-gallery-px-colors'), { target: { value: '10' } });
    fireEvent.click(within(drawer).getByTestId('char-gallery-px-outline'));
    fireEvent.click(within(drawer).getByTestId('char-gallery-px-preview'));
    await waitFor(() =>
      expect(api.find('POST', '/api/gallery/ash/repixelate')[0]?.body).toEqual({ params: { colors: 10, outline: false, tolerance: 48, erode: 0 }, dry_run: true }),
    );
    const compare = await within(drawer).findByTestId('char-gallery-px-compare');
    expect(within(compare).getByTestId('char-gallery-px-preview-sprite').getAttribute('data-sheet-url')).toBe('data:image/png;base64,UFJFVklFVw==');
    expect(within(compare).getByTestId('char-gallery-px-preview-portrait').querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,UE9SVFJBSVQ=');
    expect(within(drawer).getByTestId('char-gallery-px-warnings').textContent).toContain('sleep');
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);
    await waitFor(() => expect(api.find('POST', '/api/gallery/ash/repixelate')[1]?.body).toEqual({ params: { colors: 10, outline: false, tolerance: 48, erode: 0 }, dry_run: false }));
    expect((await within(drawer).findByTestId('char-gallery-drawer-status')).textContent).toContain('Re-pixelated');
  });

  it('deletes only unused non-built-in characters', async () => {
    const api = stubGallery();
    renderGallery();
    fireEvent.click(await screen.findByTestId('char-gallery-card-bram'));
    let drawer = await screen.findByTestId('char-gallery-drawer');
    expect(within(drawer).getByTestId('char-gallery-delete-blocked').textContent).toContain('In use by a knight');
    fireEvent.click(within(drawer).getByTestId('char-gallery-drawer-close'));

    fireEvent.click(await screen.findByTestId('char-gallery-card-bi-paladin'));
    drawer = await screen.findByTestId('char-gallery-drawer');
    expect(within(drawer).getByTestId('char-gallery-delete-blocked').textContent).toContain('Built-in');
    // Code-drawn: no raw sources, nothing to regenerate or re-pixelate.
    expect(within(drawer).queryByTestId('char-gallery-repixelate')).toBeNull();
    expect(within(drawer).queryByTestId('char-gallery-regen-walk_se')).toBeNull();
    fireEvent.click(within(drawer).getByTestId('char-gallery-drawer-close'));

    fireEvent.click(await screen.findByTestId('char-gallery-card-scribe'));
    drawer = await screen.findByTestId('char-gallery-drawer');
    fireEvent.click(within(drawer).getByTestId('char-gallery-delete'));
    fireEvent.click(within(drawer).getByTestId('char-gallery-delete-confirm-btn'));
    await waitFor(() => expect(api.find('DELETE', '/api/gallery/scribe')).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId('char-gallery-drawer')).toBeNull());
    await waitFor(() => expect(screen.queryByTestId('char-gallery-card-scribe')).toBeNull());
  });

  it('opens a finished job straight into review', async () => {
    stubGallery();
    renderGallery();
    fireEvent.click(await screen.findByTestId('char-gallery-job-review-j0'));
    const drawer = await screen.findByTestId('char-gallery-drawer');
    await waitFor(() => expect(drawer.textContent).toContain('Ser Ash'));
  });
});
