/**
 * Helpers for the Guild screen (`/agents`, alias `/knights`) and its gateway-backed knight runs:
 * polling the API until a run / quest reaches a state, opening the hall with reduced motion (no
 * animation timing), reading the canvas and the status cards.
 */
import { expect, type Locator, type Page } from '@playwright/test';
import type { ApiClient } from './api-helpers';
import { unwrapList } from './api-helpers';
import { waitForAppReady } from './fui-rubric';

export const GUILD_HALL_AREAS = [
  'quest_board',
  'war_table',
  'barracks',
  'forge',
  'shrine',
  'infirmary',
  'tavern',
  'council',
] as const;

export const GUILD_POLICY_DOMAINS = [
  'dashboards',
  'todos',
  'routines',
  'goals',
  'courses',
  'finance',
  'servers',
] as const;

export const TERMINAL_RUN_STATUSES = ['completed', 'failed', 'cancelled', 'interrupted'] as const;

/** Polls `fn` until `ok(value)`; throws with the last value after `timeoutMs`. */
export async function pollUntil<T>(
  fn: () => Promise<T>,
  ok: (value: T) => boolean,
  opts: { timeoutMs?: number; intervalMs?: number; label?: string } = {},
): Promise<T> {
  const { timeoutMs = 20_000, intervalMs = 150, label = 'condition' } = opts;
  const deadline = Date.now() + timeoutMs;
  let last: T | undefined;
  for (;;) {
    last = await fn();
    if (ok(last)) return last;
    if (Date.now() > deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}; last value: ${JSON.stringify(last)?.slice(0, 800)}`);
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

function unwrapObject(json: any, keys: string[]): any {
  if (json && typeof json === 'object' && !Array.isArray(json)) {
    for (const k of keys) {
      if (json[k] && typeof json[k] === 'object' && !json.id) return json[k];
    }
  }
  return json;
}

/** `POST /api/agents` with sensible knight defaults; returns the created agent row. */
export async function createKnight(api: ApiClient, fields: Record<string, unknown>): Promise<Record<string, any>> {
  const res = await api.post('/api/agents', {
    knight_archetype: 'paladin',
    crest_color: '#F87C18',
    system_prompt: 'You are a knight of the guild. Today is {{today}}.',
    monthly_budget_cents: 500,
    enabled: true,
    ...fields,
  });
  expect(res.ok, `create knight: HTTP ${res.status} ${res.text.slice(0, 300)}`).toBe(true);
  const agent = unwrapObject(res.json, ['agent', 'data']);
  expect(String(agent?.id ?? '')).not.toBe('');
  return agent;
}

export async function getAgentRun(api: ApiClient, runId: string): Promise<Record<string, any>> {
  const res = await api.get(`/api/agent-runs/${encodeURIComponent(runId)}`);
  expect(res.status, `GET /api/agent-runs/${runId}: ${res.text.slice(0, 300)}`).toBe(200);
  return unwrapObject(res.json, ['run', 'data']);
}

export async function listKnightRuns(api: ApiClient, agentId: string): Promise<Array<Record<string, any>>> {
  const res = await api.get(`/api/agent-runs?agent_id=${encodeURIComponent(agentId)}&limit=50`);
  expect(res.status).toBe(200);
  return unwrapList<Record<string, any>>(res, ['agent_runs', 'runs']);
}

/** Waits until the run's status is one of `statuses`. */
export async function waitForRunStatus(
  api: ApiClient,
  runId: string,
  statuses: readonly string[],
  timeoutMs = 20_000,
): Promise<Record<string, any>> {
  return pollUntil(() => getAgentRun(api, runId), (r) => statuses.includes(String(r.status)), {
    timeoutMs,
    label: `run ${runId} to reach ${statuses.join('|')}`,
  });
}

/** Waits for the knight's first live (non dry-run) run, optionally matching `predicate`. */
export async function waitForKnightRun(
  api: ApiClient,
  agentId: string,
  predicate: (run: Record<string, any>) => boolean = () => true,
  timeoutMs = 20_000,
): Promise<Record<string, any>> {
  const runs = await pollUntil(
    () => listKnightRuns(api, agentId),
    (list) => list.some((r) => !r.is_dry_run && predicate(r)),
    { timeoutMs, label: `a live run of knight ${agentId}` },
  );
  return runs.find((r) => !r.is_dry_run && predicate(r))!;
}

export async function getGuildState(api: ApiClient): Promise<Record<string, any>> {
  const res = await api.get('/api/guild/state');
  expect(res.status, `GET /api/guild/state: ${res.text.slice(0, 300)}`).toBe(200);
  return res.json;
}

export async function guildKnight(api: ApiClient, agentId: string): Promise<Record<string, any> | undefined> {
  const state = await getGuildState(api);
  return (state.knights as Array<Record<string, any>>).find((k) => String(k.id) === agentId);
}

export async function listQuests(api: ApiClient, query = ''): Promise<Array<Record<string, any>>> {
  const res = await api.get(`/api/quests${query ? `?${query}` : ''}`);
  expect(res.status, `GET /api/quests: ${res.text.slice(0, 300)}`).toBe(200);
  return unwrapList<Record<string, any>>(res, ['quests']);
}

/** Opens the Guild hall with reduced motion (characters snap to their places, no animation timing). */
export async function openGuildHall(page: Page, baseUrl: string, routePath = '/agents'): Promise<void> {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await waitForAppReady(page, `${baseUrl}${routePath}`);
  await expect(page.getByTestId('knights-page')).toBeVisible();
  await expect(page.getByTestId('guild-hall-canvas')).toBeVisible();
}

export function guildCard(page: Page, slug: string): Locator {
  return page.getByTestId(`guild-card-${slug}`);
}

/** The `aria-valuenow` of a card / panel meter (`budget-bar` or `tokens-bar`). */
export async function meterValue(scope: Locator, part: 'budget-bar' | 'tokens-bar'): Promise<number> {
  const meter = scope.locator(`[data-knight-part="${part}"] [role="meter"]`).first();
  await expect(meter).toBeVisible();
  return Number(await meter.getAttribute('aria-valuenow'));
}

/** Non-transparent pixels in a sampled grid of the hall canvas (0 while nothing is drawn). */
export async function hallCanvasPaintedSamples(page: Page): Promise<{ width: number; height: number; painted: number }> {
  return page.getByTestId('guild-hall-canvas').evaluate((el) => {
    const canvas = el as HTMLCanvasElement;
    const ctx = canvas.getContext('2d');
    if (!ctx || canvas.width === 0 || canvas.height === 0) {
      return { width: canvas.width, height: canvas.height, painted: 0 };
    }
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let painted = 0;
    const stepX = Math.max(1, Math.floor(canvas.width / 64));
    const stepY = Math.max(1, Math.floor(canvas.height / 64));
    for (let y = 0; y < canvas.height; y += stepY) {
      for (let x = 0; x < canvas.width; x += stepX) {
        if (data[(y * canvas.width + x) * 4 + 3] > 0) painted += 1;
      }
    }
    return { width: canvas.width, height: canvas.height, painted };
  });
}
