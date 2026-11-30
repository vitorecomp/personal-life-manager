/**
 * REST bindings of the Guild (`/agents`, alias `/knights`):
 * - `/api/agents` CRUD, triggers, promote / demote (champions), `/api/agents/{id}/look` (gallery look)
 * - `/api/guild/state` (the hall snapshot), `/api/quests` (the quest board), `/api/agents/{id}/quests`
 * - `/api/agent-runs/{id}/stop|steer|approval|clarify` and the run event stream URL
 * - `/api/hermes/gateway/sessions/{id}/messages|chat/stream|recruit` and DELETE (visitors)
 * - `/api/guild/council*` and `/api/mcp/approvals*` (the shrine)
 *
 * Everything goes through `shared/api/http`, so tests stub `globalThis.fetch(url, init)`.
 */
import type { AgentTrigger, AgentTriggerType, AgentWithTelemetry } from '@hermes/api-client';
import { apiDelete, apiGet, apiPatch, apiPost, apiPut, unwrapList } from '../../shared/api/http';
import type {
  AgentQuest,
  Council,
  CouncilDeliverable,
  EnqueueQuestResponse,
  GatewayMessage,
  GuildAgentRun,
  GuildGender,
  GuildState,
  KnightArchetype,
  KnightDraft,
  McpApproval,
  SkillPolicyMode,
} from './guildTypes';

export type { AgentTrigger, AgentTriggerType, AgentWithTelemetry };

export const CANONICAL_ARCHETYPES: readonly KnightArchetype[] = [
  'paladin',
  'vanguard',
  'lore_warden',
  'inquisitor',
  'artificer',
];

/** Lower-case `KnightArchetype` from any spelling (`'Lore-Warden'`, `'Ranger'` → `vanguard`, …). */
export function normalizeKnightArchetype(raw: unknown): KnightArchetype {
  const cleaned = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[-\s]+/g, '_');
  if (cleaned === 'ranger') return 'vanguard';
  if (cleaned === 'scholar' || cleaned === 'lorewarden') return 'lore_warden';
  if ((CANONICAL_ARCHETYPES as readonly string[]).includes(cleaned)) return cleaned as KnightArchetype;
  return 'paladin';
}

export function normalizeGender(raw: unknown): GuildGender {
  return String(raw ?? '').toLowerCase() === 'female' ? 'female' : 'male';
}

const enc = encodeURIComponent;

function withQuery(path: string, params: Record<string, string | number | boolean | null | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    search.set(key, String(value));
  }
  const qs = search.toString();
  return qs ? `${path}?${qs}` : path;
}

function unwrapObject<T>(raw: any, keys: string[]): T {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const key of keys) {
      if (raw[key] && typeof raw[key] === 'object' && !raw.id) return raw[key] as T;
    }
  }
  return raw as T;
}

// ---------------------------------------------------------------------------
// Agents (knights)
// ---------------------------------------------------------------------------

/** An agent row with the guild fields the generated client does not know yet. */
export type GuildAgent = AgentWithTelemetry & {
  gender?: GuildGender | null;
  is_champion?: boolean;
  briefing?: string | null;
  portrait_asset_id?: string | null;
  sprite_asset_id?: string | null;
};

export async function listAgents(): Promise<GuildAgent[]> {
  const res = await apiGet<unknown>('/api/agents');
  return unwrapList<GuildAgent>(res, ['agents']).filter((a) => a && typeof a.name === 'string');
}

export async function getAgent(idOrSlug: string): Promise<GuildAgent> {
  return unwrapObject<GuildAgent>(await apiGet<unknown>(`/api/agents/${enc(idOrSlug)}`), ['agent', 'data']);
}

export interface KnightPayload {
  slug?: string;
  name: string;
  knight_archetype: KnightArchetype;
  gender: GuildGender;
  crest_color: string;
  system_prompt: string;
  briefing?: string | null;
  model_config?: Record<string, unknown>;
  tools_policy?: Record<string, SkillPolicyMode>;
  monthly_budget_cents?: number;
  enabled?: boolean;
}

export async function createAgent(body: KnightPayload): Promise<GuildAgent> {
  const payload: Record<string, unknown> = {
    ...body,
    name: body.name.trim(),
    ...(body.slug ? { slug: body.slug.trim() } : {}),
    knight_archetype: normalizeKnightArchetype(body.knight_archetype),
    // Legacy arena position the API still requires. `standby_barracks` would mean "paused"
    // (is_paused), so a freshly forged knight takes the active default.
    grid_pos: { x: 0, y: 0, zone: 'cron_watchtower' },
  };
  if (!payload.tools_policy) delete payload.tools_policy;
  if (payload.briefing === undefined) delete payload.briefing;
  return unwrapObject<GuildAgent>(await apiPost<unknown>('/api/agents', payload), ['agent', 'data']);
}

export type KnightPatch = Partial<Omit<KnightPayload, 'slug'>> & { is_paused?: boolean };

export async function updateAgent(idOrSlug: string, patch: KnightPatch): Promise<GuildAgent> {
  const payload: Record<string, unknown> = { ...patch };
  if (patch.name !== undefined) payload.name = patch.name.trim();
  if (patch.knight_archetype !== undefined) payload.knight_archetype = normalizeKnightArchetype(patch.knight_archetype);
  return unwrapObject<GuildAgent>(await apiPut<unknown>(`/api/agents/${enc(idOrSlug)}`, payload), ['agent', 'data']);
}

export function deleteAgent(idOrSlug: string): Promise<unknown> {
  return apiDelete(`/api/agents/${enc(idOrSlug)}`);
}

/** Champion provisioning: the app writes the knight's own Hermes profile and MCP identity. */
export function promoteAgent(id: string): Promise<GuildAgent> {
  return apiPost<GuildAgent>(`/api/agents/${enc(id)}/promote`, {});
}

/** Back to a default knight: the profile folder is archived, never deleted. */
export function demoteAgent(id: string): Promise<GuildAgent> {
  return apiPost<GuildAgent>(`/api/agents/${enc(id)}/demote`, {});
}

/** Dresses a knight in an approved gallery look (its sprite + portrait); `null`: back to the placeholder. */
export function assignKnightLook(id: string, assetId: string | null): Promise<unknown> {
  return apiPost(`/api/agents/${enc(id)}/look`, { asset_id: assetId });
}

// ---------------------------------------------------------------------------
// Triggers (`/api/agents/{id}/triggers`)
// ---------------------------------------------------------------------------

export interface CreateAgentTriggerPayload {
  type: AgentTriggerType;
  config_json: { cron?: string; event?: string; description?: string; webhook_secret?: string };
  enabled?: boolean;
}

export async function listAgentTriggers(idOrSlug: string): Promise<AgentTrigger[]> {
  return unwrapList<AgentTrigger>(await apiGet<unknown>(`/api/agents/${enc(idOrSlug)}/triggers`), ['triggers']);
}

export function createAgentTrigger(idOrSlug: string, body: CreateAgentTriggerPayload): Promise<AgentTrigger> {
  return apiPost<AgentTrigger>(`/api/agents/${enc(idOrSlug)}/triggers`, { ...body, enabled: body.enabled ?? true });
}

export function deleteAgentTrigger(idOrSlug: string, triggerId: string): Promise<unknown> {
  return apiDelete(`/api/agents/${enc(idOrSlug)}/triggers/${enc(triggerId)}`);
}

// ---------------------------------------------------------------------------
// Guild state, quest board, runs
// ---------------------------------------------------------------------------

export async function getGuildState(): Promise<GuildState> {
  const raw = (await apiGet<Partial<GuildState> | null>('/api/guild/state')) ?? {};
  return {
    knights: Array.isArray(raw.knights) ? raw.knights : [],
    queue: Array.isArray(raw.queue) ? raw.queue : [],
    visitors: Array.isArray(raw.visitors) ? raw.visitors : [],
    capacity: raw.capacity ?? { active: 0 },
    policy: raw.policy && typeof raw.policy === 'object' ? raw.policy : {},
    gateway_online: raw.gateway_online !== false,
    generated_at: raw.generated_at ?? new Date().toISOString(),
  };
}

export function enqueueQuest(agentId: string, body: { input: string; session_id?: string | null; title?: string }): Promise<EnqueueQuestResponse> {
  return apiPost<EnqueueQuestResponse>(`/api/agents/${enc(agentId)}/quests`, body);
}

/**
 * Moves a queued quest just before another one (`null`: to the end). The server resolves it against
 * the current queue, so a board drawn from an older snapshot can't land it at the wrong index.
 */
export function moveQuest(questId: string, beforeQuestId: string | null): Promise<AgentQuest> {
  return apiPatch<AgentQuest>(`/api/quests/${enc(questId)}`, { before_quest_id: beforeQuestId });
}

export function cancelQuest(questId: string): Promise<AgentQuest> {
  return apiPatch<AgentQuest>(`/api/quests/${enc(questId)}`, { status: 'cancelled' });
}

export async function listAgentRuns(agentId: string, limit = 8): Promise<GuildAgentRun[]> {
  const res = await apiGet<unknown>(withQuery('/api/agent-runs', { agent_id: agentId, limit }));
  return unwrapList<GuildAgentRun>(res, ['agent_runs', 'runs']);
}

export function stopRun(runId: string): Promise<unknown> {
  return apiPost(`/api/agent-runs/${enc(runId)}/stop`, {});
}

export function steerRun(runId: string, message: string): Promise<unknown> {
  return apiPost(`/api/agent-runs/${enc(runId)}/steer`, { message });
}

export type ApprovalChoice = 'once' | 'session' | 'always' | 'deny';

export function answerRunApproval(runId: string, choice: ApprovalChoice): Promise<unknown> {
  return apiPost(`/api/agent-runs/${enc(runId)}/approval`, { choice });
}

export function answerRunClarify(runId: string, answer: string): Promise<unknown> {
  return apiPost(`/api/agent-runs/${enc(runId)}/clarify`, { answer });
}

export function runStreamUrl(runId: string): string {
  return `/api/agent-runs/${enc(runId)}/stream`;
}

// ---------------------------------------------------------------------------
// App MCP approvals (shrine items from the shared identity or a champion token)
// ---------------------------------------------------------------------------

export async function listPendingMcpApprovals(): Promise<McpApproval[]> {
  const res = await apiGet<unknown>('/api/mcp/approvals?status=pending');
  return unwrapList<McpApproval>(res, ['approvals']).filter((a) => a && a.status === 'pending');
}

export function approveMcpApproval(id: string): Promise<unknown> {
  return apiPost(`/api/mcp/approvals/${enc(id)}/approve`, {});
}

export function rejectMcpApproval(id: string): Promise<unknown> {
  return apiPost(`/api/mcp/approvals/${enc(id)}/reject`, {});
}

// ---------------------------------------------------------------------------
// Visitors (gateway sessions no knight owns)
// ---------------------------------------------------------------------------

export async function getSessionMessages(sessionId: string, limit = 60): Promise<GatewayMessage[]> {
  const res = await apiGet<unknown>(
    withQuery(`/api/hermes/gateway/sessions/${enc(sessionId)}/messages`, { limit, order: 'latest' }),
  );
  const list = unwrapList<GatewayMessage>(res, ['data', 'messages']);
  // `order=latest` pages from the newest message; show them oldest first.
  const sorted = [...list];
  const stamp = (m: GatewayMessage) => Date.parse(String(m.created_at ?? m.timestamp ?? '')) || 0;
  if (sorted.length > 1 && stamp(sorted[0]!) > stamp(sorted[sorted.length - 1]!)) sorted.reverse();
  return sorted;
}

export function endSession(sessionId: string): Promise<unknown> {
  return apiDelete(`/api/hermes/gateway/sessions/${enc(sessionId)}`);
}

export function sessionChatStreamUrl(sessionId: string): string {
  return `/api/hermes/gateway/sessions/${enc(sessionId)}/chat/stream`;
}

export async function recruitAsNewKnight(sessionId: string): Promise<KnightDraft> {
  const res = await apiPost<any>(`/api/hermes/gateway/sessions/${enc(sessionId)}/recruit`, { mode: 'new_knight' });
  return unwrapObject<KnightDraft>(res, ['draft', 'knight', 'data']);
}

export function handSessionToKnight(sessionId: string, agentId: string): Promise<EnqueueQuestResponse> {
  return apiPost<EnqueueQuestResponse>(`/api/hermes/gateway/sessions/${enc(sessionId)}/recruit`, {
    mode: 'hand_to',
    agent_id: agentId,
  });
}

// ---------------------------------------------------------------------------
// Council
// ---------------------------------------------------------------------------

function normalizeCouncil(raw: any, fallback?: Partial<Council>): Council {
  const c = unwrapObject<any>(raw, ['council', 'data']) ?? {};
  return {
    id: String(c.id ?? c.council_id ?? fallback?.id ?? ''),
    topic: String(c.topic ?? fallback?.topic ?? ''),
    agent_ids: Array.isArray(c.agent_ids) ? c.agent_ids.map(String) : (fallback?.agent_ids ?? []),
    status: String(c.status ?? fallback?.status ?? 'running'),
    // The backend calls it rounds_planned (CouncilDetail flattens Council).
    rounds:
      typeof c.rounds === 'number'
        ? c.rounds
        : typeof c.rounds_planned === 'number'
          ? c.rounds_planned
          : (fallback?.rounds ?? null),
    turns: Array.isArray(c.turns) ? c.turns : [],
    deliverables: Array.isArray(c.deliverables) ? c.deliverables : null,
    minutes_path: c.minutes_path ?? null,
  };
}

export async function startCouncil(body: { agent_ids: string[]; topic: string; rounds?: number }): Promise<Council> {
  return normalizeCouncil(await apiPost<unknown>('/api/guild/council', body), { ...body, status: 'running' });
}

export async function getCouncil(id: string): Promise<Council> {
  return normalizeCouncil(await apiGet<unknown>(`/api/guild/council/${enc(id)}`), { id });
}

export async function councilAnotherRound(id: string): Promise<Council> {
  return normalizeCouncil(await apiPost<unknown>(`/api/guild/council/${enc(id)}/round`, {}), { id });
}

/** Asks for the deliverables (a cheap gateway chat call). */
export async function concludeCouncil(id: string): Promise<CouncilDeliverable[]> {
  const res = await apiPost<any>(`/api/guild/council/${enc(id)}/conclude`, {});
  if (Array.isArray(res)) return res as CouncilDeliverable[];
  if (Array.isArray(res?.deliverables)) return res.deliverables as CouncilDeliverable[];
  return unwrapList<CouncilDeliverable>(res?.council ?? res, ['deliverables']);
}

export function approveCouncil(id: string, deliverables: CouncilDeliverable[]): Promise<unknown> {
  return apiPost(`/api/guild/council/${enc(id)}/approve`, { deliverables });
}
