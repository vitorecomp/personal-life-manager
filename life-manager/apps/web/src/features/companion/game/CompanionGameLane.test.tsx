import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrivacyMaskProvider } from '@hermes/ui';
import { useAppStore } from '../../../shared/store/appStore';
import { TASKS_QUERY_KEY, type TodoTask } from '../../todos';
import userEvent from '@testing-library/user-event';
import {
  CompanionGameLane,
  LANE_EXPANDED_STORAGE_KEY,
  laneWanderOptions,
  MASKED_TASK_TITLE,
  MAX_PERCH_ELEVATION,
  SCENE_EXPANDED_PX,
  SCENE_PX,
  SHELF_PX,
} from './CompanionGameLane';
import { layoutTown, mulberry32, planWander, reachablePerches } from './model';

const pad = (n: number) => String(n).padStart(2, '0');
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

interface ApiState {
  tasks: Array<Record<string, unknown>>;
  timer: Record<string, unknown>;
  sessions: Array<Record<string, unknown>>;
  assets: unknown;
  assetsStatus: number;
  nudges: Array<Record<string, unknown>>;
  started: Array<Record<string, unknown>>;
}

function makeApi(overrides: Partial<ApiState> = {}): ApiState {
  return {
    tasks: [],
    timer: { running: false, session: null, elapsed_seconds: 0 },
    sessions: [],
    assets: [],
    assetsStatus: 200,
    nudges: [],
    started: [],
    ...overrides,
  };
}

function stubFetch(api: ApiState) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (url.includes('/api/time/timer/start') && init?.method === 'POST') {
      api.started.push(JSON.parse(String(init.body || '{}')));
      return json({ running: true, session: { id: 's-new', task_id: api.started.at(-1)?.task_id }, elapsed_seconds: 0 });
    }
    if (url.includes('/api/time/timer')) return json(api.timer);
    if (url.includes('/api/time/sessions')) return json(api.sessions);
    if (url.includes('/api/game/assets')) {
      return api.assetsStatus === 200
        ? json(api.assets)
        : json({ error: 'internal', message: 'down' }, api.assetsStatus);
    }
    if (url.includes('/api/companion/nudges')) return json(api.nudges);
    if (url.includes('/api/tasks')) return json(api.tasks);
    return json([]);
  });
}

function task(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    title: `Quest ${id}`,
    status: 'todo',
    priority: 'medium',
    energy_level: 'quick',
    scheduled_date: localToday(),
    estimated_minutes: 30,
    actual_seconds: 0,
    ...extra,
  };
}

function mockReducedMotion(reduce: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: reduce && query.includes('prefers-reduced-motion'),
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

function renderLane(options: { masked?: boolean; onNavigate?: (to: string) => void } = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onNavigate = options.onNavigate ?? vi.fn();
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <PrivacyMaskProvider masked={options.masked ?? false} storageKey="">
        <CompanionGameLane onNavigate={onNavigate} />
      </PrivacyMaskProvider>
    </QueryClientProvider>,
  );
  return { ...utils, queryClient, onNavigate };
}

function setLaneWidth(width: number) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: width,
    bottom: 83,
    width,
    height: 83,
    toJSON: () => ({}),
  } as DOMRect);
}

const lane = () => screen.getByTestId('companion-stage-ledge');
const frieren = () => document.querySelector('[data-party-member="frieren"]') as HTMLElement;

describe('CompanionGameLane (top-bar idle game)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    mockReducedMotion(false);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      clearRect: vi.fn(),
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    // A 480 px lane: monsters walk in quickly.
    setLaneWidth(480);
    useAppStore.setState({
      companionOpen: false,
      isAssistantStreaming: false,
      selectedEntityId: null,
      selectedEntityLabel: null,
      pendingInspectTaskId: null,
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('keeps the ledge test hooks: 3px orange shelf, pixelated Frieren, town when nothing is due', async () => {
    stubFetch(makeApi());
    renderLane();

    expect(lane().getAttribute('data-mode')).toBe('ledge');
    const shelf = document.querySelector('[data-companion-ledge="true"]') as HTMLElement;
    expect(shelf.style.height).toBe('3px');
    expect(shelf.style.backgroundColor).toBe('rgb(248, 124, 24)');
    const sprite = screen.getByTestId('companion-mini-sprite');
    expect(sprite.style.imageRendering).toBe('pixelated');
    expect(sprite.getAttribute('data-scale')).toBe('2');

    await waitFor(() => expect(lane().getAttribute('data-game-mode')).toBe('town'));
    expect(document.querySelectorAll('[data-town-prop="tent"]').length).toBe(1);
    expect(document.querySelectorAll('[data-town-prop="campfire"]').length).toBe(1);
    expect(document.querySelector('[data-town-prop="library"]')).toBeNull();
    expect(screen.getByTestId('companion-game-level').textContent).toContain('LV 1');
    expect(document.querySelector('button[data-testid^="companion-monster-"]')).toBeNull();
  });

  it('turns today\'s open tasks into a wave of monsters with HP from the estimate and the running timer', async () => {
    const api = makeApi({
      tasks: [
        task('a', { estimated_minutes: 10, actual_seconds: 120 }),
        task('b', { priority: 'urgent' }),
        task('c', { priority: 'high', energy_level: 'deep' }),
        task('done', { status: 'done' }),
        task('later', { scheduled_date: '2999-01-01' }),
        task('enraged', { estimated_minutes: 5, actual_seconds: 600 }),
      ],
      timer: { running: true, elapsed_seconds: 60, session: { id: 's1', task_id: 'a' } },
    });
    stubFetch(api);
    setLaneWidth(1200);
    renderLane();

    await waitFor(() => expect(lane().getAttribute('data-game-mode')).toBe('battle'));
    const monsterA = await screen.findByTestId('companion-monster-a');
    expect(monsterA.getAttribute('data-target')).toBe('true');
    expect(monsterA.getAttribute('data-max-hp')).toBe('600');
    // 600 - (120 logged + ≥60 running)
    expect(Number(monsterA.getAttribute('data-hp'))).toBeLessThanOrEqual(420);
    expect(screen.getByTestId('companion-monster-b').getAttribute('data-monster-tier')).toBe('boss');
    expect(screen.getByTestId('companion-monster-b').getAttribute('data-monster-source')).toBe('bundled:crowned_brute');
    expect(screen.getByTestId('companion-monster-c').getAttribute('data-monster-tier')).toBe('elite');
    expect(screen.getByTestId('companion-monster-enraged').getAttribute('data-enraged')).toBe('true');
    expect(screen.getByTestId('companion-monster-enraged').getAttribute('data-hp')).toBe('1');
    expect(screen.queryByTestId('companion-monster-done')).toBeNull();
    expect(screen.queryByTestId('companion-monster-later')).toBeNull();
    expect(screen.queryByTestId('companion-game-queue')).toBeNull();
    expect(monsterA.getAttribute('aria-label')).toContain('Monster: Quest a');
  });

  it('shows up to 5 monsters (fewer on a narrow lane) and a +N marker for the queue', async () => {
    const tasks = Array.from({ length: 8 }, (_, i) => task(`t${i}`));
    stubFetch(makeApi({ tasks }));
    setLaneWidth(1200);
    const wide = renderLane();
    await waitFor(() => expect(screen.getByTestId('companion-game-queue').textContent).toBe('+3'));
    expect(document.querySelectorAll('button[data-testid^="companion-monster-"]').length).toBe(5);
    expect(screen.getByTestId('companion-game-queue').getAttribute('aria-label')).toBe('3 more monsters queued');
    wide.unmount();

    setLaneWidth(480);
    renderLane();
    await waitFor(() => expect(screen.getByTestId('companion-game-queue').textContent).toBe('+5'));
    expect(document.querySelectorAll('button[data-testid^="companion-monster-"]').length).toBe(3);
  });

  it('uses enabled API monster assets and falls back to the bundled ones when the API fails', async () => {
    const asset = {
      id: 'user-1',
      kind: 'monster',
      key: null,
      name: 'Bat',
      built_in: false,
      placeholder: false,
      enabled: true,
      energy: 'quick',
      tier: 'normal',
      frame_width: 32,
      frame_height: 32,
      animations: {
        idle: { row: 0, frames: 4, fps: 6, loop: true },
        hurt: { row: 1, frames: 2, fps: 8, loop: false },
        death: { row: 2, frames: 4, fps: 8, loop: false },
      },
      sheet_url: '/api/game/assets/user-1/sheet.png?v=1',
      sheet_width: 128,
      sheet_height: 96,
      created_at: '2026-11-01T00:00:00Z',
      updated_at: '2026-11-01T00:00:00Z',
    };
    const api = makeApi({ tasks: [task('a')], assets: [asset, { ...asset, id: 'off', enabled: false }] });
    stubFetch(api);
    const first = renderLane();
    await waitFor(() =>
      expect(screen.getByTestId('companion-monster-a').getAttribute('data-monster-source')).toBe('asset:user-1'),
    );
    first.unmount();

    api.assetsStatus = 500;
    renderLane();
    await waitFor(() =>
      expect(screen.getByTestId('companion-monster-a').getAttribute('data-monster-source')).toBe('bundled:slime'),
    );
  });

  it('masks task titles in the aria label, tooltip and card when the privacy mask is on', async () => {
    stubFetch(makeApi({ tasks: [task('secret', { title: 'Call the bank about the loan' })] }));
    renderLane({ masked: true });

    const monster = await screen.findByTestId('companion-monster-secret');
    expect(monster.getAttribute('aria-label')).toContain(MASKED_TASK_TITLE);
    expect(monster.getAttribute('aria-label')).not.toContain('bank');

    fireEvent.mouseEnter(monster);
    expect(screen.getByTestId('companion-monster-tooltip').textContent).toContain(MASKED_TASK_TITLE);
    fireEvent.click(monster);
    expect(screen.getByTestId('companion-monster-card-title').textContent).toBe(MASKED_TASK_TITLE);
    expect(document.body.textContent).not.toContain('bank');
  });

  it('hover shows title and time left; the card engages the task timer and opens the task', async () => {
    const api = makeApi({
      tasks: [task('a', { title: 'Write report', estimated_minutes: 45 }), task('b', { title: 'Reply to Ana' })],
      timer: { running: true, elapsed_seconds: 30, session: { id: 's1', task_id: 'b' } },
    });
    stubFetch(api);
    const { onNavigate } = renderLane();

    const monster = await screen.findByTestId('companion-monster-a');
    fireEvent.mouseEnter(monster);
    const tooltip = screen.getByTestId('companion-monster-tooltip');
    expect(tooltip.textContent).toContain('Write report');
    expect(tooltip.textContent).toContain('45m left');
    expect(monster.getAttribute('aria-describedby')).toBe(tooltip.id);
    fireEvent.mouseLeave(monster);
    expect(screen.queryByTestId('companion-monster-tooltip')).toBeNull();

    fireEvent.click(monster);
    const card = screen.getByTestId('companion-monster-card');
    expect(within(card).getByText('Write report')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByTestId('companion-monster-engage'));

    // ENGAGE: one start call (the backend stops the running timer of task b itself).
    fireEvent.click(screen.getByTestId('companion-monster-engage'));
    await waitFor(() => expect(api.started).toHaveLength(1));
    expect(api.started[0]).toMatchObject({ task_id: 'a', timer_mode: 'pomodoro_25_5' });

    // OPEN: go to /todos and ask it to open this task's inspector.
    fireEvent.click(screen.getByTestId('companion-monster-open'));
    expect(onNavigate).toHaveBeenCalledWith('/todos');
    expect(useAppStore.getState().pendingInspectTaskId).toBe('a');
    expect(useAppStore.getState().selectedEntityId).toBe('a');
    expect(screen.queryByTestId('companion-monster-card')).toBeNull();
  });

  it('closes the card with Escape and returns focus to the monster', async () => {
    stubFetch(makeApi({ tasks: [task('a')] }));
    renderLane();
    const monster = await screen.findByTestId('companion-monster-a');
    fireEvent.click(monster);
    expect(screen.getByTestId('companion-monster-card')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('companion-monster-card')).toBeNull();
    expect(document.activeElement).toBe(monster);
  });

  it('with a running timer the party fires bolts at the target and shows the damage dealt', async () => {
    stubFetch(
      makeApi({
        tasks: [task('a', { estimated_minutes: 60 })],
        timer: { running: true, elapsed_seconds: 10, session: { id: 's1', task_id: 'a' } },
      }),
    );
    renderLane();
    await screen.findByTestId('companion-monster-a');
    await waitFor(() => expect(screen.queryAllByTestId('companion-game-bolt').length).toBeGreaterThan(0), {
      timeout: 4000,
    });
    expect(frieren().getAttribute('data-pose')).toBe('cast');
    await waitFor(
      () => expect(Number(screen.getByTestId('companion-monster-a').getAttribute('data-hits'))).toBeGreaterThan(0),
      { timeout: 2000 },
    );
  }, 10000);

  it('prefers-reduced-motion: static poses, no bolts or floating numbers, HP still shown', async () => {
    mockReducedMotion(true);
    stubFetch(
      makeApi({
        tasks: [task('a', { estimated_minutes: 60 })],
        timer: { running: true, elapsed_seconds: 600, session: { id: 's1', task_id: 'a' } },
      }),
    );
    renderLane();
    const monster = await screen.findByTestId('companion-monster-a');
    expect(monster.style.animation).toBe('');
    expect(Number(monster.getAttribute('data-hp'))).toBeLessThanOrEqual(3000);
    expect(frieren().getAttribute('data-pose')).toBe('idle');
    await new Promise((r) => setTimeout(r, 1500));
    expect(screen.queryByTestId('companion-game-bolt')).toBeNull();
    expect(screen.queryByTestId('companion-game-damage')).toBeNull();
    expect(Number(monster.getAttribute('data-hits'))).toBe(0);
  });

  it('switches between town and battle as the wave fills and empties', async () => {
    mockReducedMotion(true);
    stubFetch(makeApi());
    const { queryClient } = renderLane();
    await waitFor(() => expect(lane().getAttribute('data-game-mode')).toBe('town'));
    expect(frieren().getAttribute('data-pose')).toBe('sit');

    const open = [{ ...task('a'), blocked_by_task_ids: [], tags: [], description_md: '' }] as unknown as TodoTask[];
    act(() => {
      queryClient.setQueryData(TASKS_QUERY_KEY, open);
    });
    await waitFor(() => expect(lane().getAttribute('data-game-mode')).toBe('battle'));
    expect(screen.getByTestId('companion-monster-a')).toBeTruthy();

    act(() => {
      queryClient.setQueryData(TASKS_QUERY_KEY, [{ ...open[0]!, status: 'done' }]);
    });
    await waitFor(() => expect(lane().getAttribute('data-game-mode')).toBe('town'));
    expect(screen.queryByTestId('companion-monster-a')).toBeNull();
  });

  it('completing a task kills its monster: death, +XP popup and a victory pose', async () => {
    stubFetch(makeApi({ tasks: [task('a'), task('b')] }));
    const { queryClient } = renderLane();
    await screen.findByTestId('companion-monster-a');

    const current = queryClient.getQueryData<TodoTask[]>(TASKS_QUERY_KEY)!;
    act(() => {
      queryClient.setQueryData(
        TASKS_QUERY_KEY,
        current.map((t) => (t.id === 'a' ? { ...t, status: 'done' as const } : t)),
      );
    });

    expect(await screen.findByTestId('companion-monster-dying-a')).toBeTruthy();
    expect(screen.queryByTestId('companion-monster-a')).toBeNull();
    expect(screen.getByTestId('companion-game-xp-popup').textContent).toBe('+25 XP');
    expect(frieren().getAttribute('data-pose')).toBe('victory');
    expect(screen.getByTestId('companion-game-announcer').textContent).toContain('Defeated: Quest a');
    await waitFor(() => expect(screen.queryByTestId('companion-monster-dying-a')).toBeNull(), { timeout: 2000 });
    expect(screen.getByTestId('companion-monster-b')).toBeTruthy();
  });

  it('a task that merely leaves the wave (rescheduled) walks off without dying', async () => {
    stubFetch(makeApi({ tasks: [task('a'), task('b')] }));
    const { queryClient } = renderLane();
    await screen.findByTestId('companion-monster-a');
    const current = queryClient.getQueryData<TodoTask[]>(TASKS_QUERY_KEY)!;
    act(() => {
      queryClient.setQueryData(
        TASKS_QUERY_KEY,
        current.map((t) => (t.id === 'a' ? { ...t, scheduled_date: '2999-01-01' } : t)),
      );
    });
    await waitFor(() => expect(screen.queryByTestId('companion-monster-a')).toBeNull());
    expect(screen.queryByTestId('companion-monster-dying-a')).toBeNull();
    expect(screen.queryByTestId('companion-game-xp-popup')).toBeNull();
  });

  it('shows the nudge badge next to Frieren; it and Frieren open the popover', async () => {
    stubFetch(
      makeApi({
        nudges: [
          { id: 'n1', title: 'Hydrate', message: 'Drink water' },
          { id: 'n2', title: 'Stretch', message: 'Stand up' },
        ],
      }),
    );
    renderLane();
    const badge = await screen.findByTestId('companion-ledge-nudge-badge');
    expect(badge.textContent).toBe('! 2');
    expect(frieren().contains(badge)).toBe(true);
    fireEvent.click(badge);
    expect(useAppStore.getState().companionOpen).toBe(true);

    act(() => useAppStore.setState({ companionOpen: false }));
    const frierenButton = screen.getByTestId('companion-mini-sprite').closest('button')!;
    fireEvent.click(frierenButton);
    expect(useAppStore.getState().companionOpen).toBe(true);
    fireEvent.click(frierenButton);
    expect(useAppStore.getState().companionOpen).toBe(false);
  });

  it('casts while Hermes is streaming', async () => {
    stubFetch(makeApi());
    renderLane();
    await waitFor(() => expect(lane().getAttribute('data-game-mode')).toBe('town'));
    act(() => useAppStore.setState({ isAssistantStreaming: true }));
    expect(frieren().getAttribute('data-pose')).toBe('cast');
    act(() => useAppStore.setState({ isAssistantStreaming: false }));
    expect(frieren().getAttribute('data-pose')).not.toBe('cast');
  });

  it('derives the level from focused minutes and completed tasks', async () => {
    stubFetch(
      makeApi({
        // 600 focused minutes + 8 done tasks × 25 = 800 XP (the running session does not count yet).
        sessions: [
          { id: 's', ended_at: '2026-11-29T10:00:00Z', duration_seconds: 600 * 60 },
          { id: 'r', ended_at: null, duration_seconds: 9999 },
        ],
        tasks: Array.from({ length: 8 }, (_, i) => task(`d${i}`, { status: 'done' })),
      }),
    );
    renderLane();
    // 800 XP: level 3 (L3 needs 120·2^1.8 ≈ 418, L4 needs ≈ 866).
    await waitFor(() => expect(screen.getByTestId('companion-game-level').textContent).toContain('LV 3'));
    expect(screen.getByTestId('companion-game-xp-bar').getAttribute('aria-valuenow')).not.toBe('0');
    expect(document.querySelector('[data-town-prop="cottage"]')).toBeTruthy();
  });
  it('expands and collapses the lane with a keyboard-accessible toggle, kept in localStorage', async () => {
    stubFetch(makeApi());
    renderLane();
    await waitFor(() => expect(lane().getAttribute('data-game-mode')).toBe('town'));

    const toggle = screen.getByTestId('companion-game-expand-toggle');
    expect(toggle.tagName).toBe('BUTTON');
    expect(toggle.getAttribute('aria-label')).toBe('Expand the quest lane');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-controls')).toBe('companion-game-scene');
    expect(toggle.style.borderRadius).toBe('0px');
    expect(parseInt(toggle.style.fontSize, 10)).toBeGreaterThanOrEqual(12);
    expect(lane().style.height).toBe(`${SCENE_PX + SHELF_PX}px`);
    expect(lane().style.height).toBe('83px');
    expect(lane().getAttribute('data-lane-expanded')).toBe('false');

    fireEvent.click(toggle);
    expect(lane().style.height).toBe(`${SCENE_EXPANDED_PX + SHELF_PX}px`);
    expect(screen.getByTestId('companion-game-scene').style.height).toBe(`${SCENE_EXPANDED_PX}px`);
    expect(screen.getByTestId('companion-game-world').style.height).toBe(`${SCENE_EXPANDED_PX}px`);
    expect(lane().getAttribute('data-lane-expanded')).toBe('true');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.getAttribute('aria-label')).toBe('Collapse the quest lane');
    expect(window.localStorage.getItem(LANE_EXPANDED_STORAGE_KEY)).toBe('true');
    // The shelf and the other hooks stay.
    const shelf = document.querySelector('[data-companion-ledge="true"]') as HTMLElement;
    expect(shelf.style.height).toBe('3px');
    expect(screen.getByTestId('companion-mini-sprite')).toBeTruthy();

    // Keyboard: Enter on the focused button collapses it again.
    const user = userEvent.setup();
    toggle.focus();
    await user.keyboard('{Enter}');
    expect(lane().style.height).toBe('83px');
    expect(window.localStorage.getItem(LANE_EXPANDED_STORAGE_KEY)).toBe('false');
    await user.keyboard(' ');
    expect(lane().getAttribute('data-lane-expanded')).toBe('true');
  });

  it('restores the expanded lane from localStorage', async () => {
    window.localStorage.setItem(LANE_EXPANDED_STORAGE_KEY, 'true');
    stubFetch(makeApi());
    renderLane();
    expect(lane().style.height).toBe(`${SCENE_EXPANDED_PX + SHELF_PX}px`);
    expect(screen.getByTestId('companion-game-expand-toggle').getAttribute('aria-expanded')).toBe('true');
    await waitFor(() => expect(lane().getAttribute('data-game-mode')).toBe('town'));
  });

  it('keeps the toggle clear of the +N queue marker', async () => {
    stubFetch(makeApi({ tasks: Array.from({ length: 9 }, (_, i) => task(`q${i}`)) }));
    renderLane();
    const queue = await screen.findByTestId('companion-game-queue');
    const toggle = screen.getByTestId('companion-game-expand-toggle');
    // Both hug the right edge: the toggle at the top, the marker above the street.
    expect(toggle.style.top).toBe('4px');
    expect(queue.style.top).toBe('');
    expect(parseInt(queue.style.bottom, 10) + 18).toBeLessThan(SCENE_PX - 4 - 18);
  });

  it('perches by lane size: fences, the well rim and benches collapsed; rooftops only expanded', () => {
    const layout = layoutTown({ widthNative: 1400, level: 13, leftReserve: 30 });
    const propsOf = (expanded: boolean) =>
      [...new Set(reachablePerches(layout.perches, laneWanderOptions(expanded)).map((p) => p.prop))].sort();

    expect(propsOf(false)).toEqual(['bench', 'fence', 'well'].filter((k) => layout.perches.some((p) => p.prop === k)));
    expect(propsOf(false)).toEqual(expect.arrayContaining(['well']));
    for (const roof of ['cottage', 'library', 'market_stall', 'mage_tower']) {
      expect(propsOf(false)).not.toContain(roof);
      expect(propsOf(true)).toContain(roof);
    }
    expect(laneWanderOptions(false).maxElevation).toBe(MAX_PERCH_ELEVATION);
    expect(laneWanderOptions(true).maxElevation!).toBeGreaterThanOrEqual(
      Math.max(...layout.perches.filter((p) => p.prop === 'library').map((p) => p.elevation)),
    );

    // Wander plans follow the same sets.
    const hopsTo = (expanded: boolean) => {
      const rng = mulberry32(99);
      const seen = new Set<string>();
      for (let i = 0; i < 400; i += 1) {
        for (const step of planWander({ x: 300, elevation: 0 }, layout, rng, laneWanderOptions(expanded))) {
          if (step.kind === 'hop' && step.toElevation > 0) {
            seen.add(layout.perches.find((p) => p.x === step.toX && p.elevation === step.toElevation)!.prop);
          }
        }
      }
      return seen;
    };
    const low = hopsTo(false);
    expect([...low].every((k) => ['fence', 'well', 'bench'].includes(k))).toBe(true);
    const high = hopsTo(true);
    expect([...high].some((k) => ['cottage', 'library', 'market_stall', 'mage_tower'].includes(k))).toBe(true);
  });
});
