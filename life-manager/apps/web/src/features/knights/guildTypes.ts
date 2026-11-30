/**
 * Wire shapes of the Guild endpoints (`/api/guild/*`, `/api/quests`, `/api/agent-runs/{id}/*`,
 * `/api/hermes/gateway/sessions/*`). They mirror `backend/crates/domain/src/guild.rs`; the generated
 * `@hermes/api-client` types predate the guild, so the feature keeps its own copies here.
 * Council, policy, promote/demote and recruit follow the shared contract (backend in progress).
 */
import type { KnightArchetype, SkillPolicyMode } from '@hermes/api-client';

export type { KnightArchetype, SkillPolicyMode };

export type GuildGender = 'male' | 'female';
export type VisitorLook = 'traveler' | 'courier' | 'scribe' | 'pilgrim';
export type GuildKnightState = 'idle' | 'queued' | 'working' | 'waiting' | 'failed';
export type RunStatus =
  | 'queued'
  | 'running'
  | 'waiting_for_approval'
  | 'stopping'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted';

export const TERMINAL_RUN_STATUSES: readonly RunStatus[] = ['completed', 'failed', 'cancelled', 'interrupted'];

/** `agent_runs.pending_approval`: the gateway event the run waits on. */
export interface PendingRunApproval {
  kind: 'approval' | 'clarify';
  event: Record<string, unknown>;
}

export interface GuildRunBrief {
  id: string;
  status: RunStatus;
  started_at: string;
  gateway_run_id?: string | null;
  gateway_session_id?: string | null;
  quest_id?: string | null;
  pending_approval?: PendingRunApproval | null;
}

export interface GuildKnight {
  id: string;
  slug: string;
  name: string;
  archetype: KnightArchetype;
  gender: GuildGender;
  is_champion: boolean;
  hermes_profile?: string | null;
  crest_color: string;
  enabled: boolean;
  is_paused: boolean;
  state: GuildKnightState;
  current_run?: GuildRunBrief | null;
  current_quest_title?: string | null;
  elapsed_s?: number | null;
  budget_left_pct: number;
  tokens_left_pct: number;
  pending_approvals: number;
  queued_quests: number;
  last_error?: string | null;
  /** The assigned gallery look (approved knight asset); absent: the code-drawn placeholder. */
  look_asset_id?: string | null;
  portrait_url?: string | null;
  sprite_url?: string | null;
  /** `knight-<archetype>-<gender>`: the built-in look matching the placeholder. */
  placeholder_key?: string | null;
  /** The assigned look is a code-drawn built-in (crest greys): tint it like the placeholders. */
  look_builtin?: boolean | null;
}

export interface GuildVisitor {
  session_id: string;
  source?: string | null;
  title?: string | null;
  last_active?: string | null;
  look: VisitorLook;
  gender: GuildGender;
  seed: number;
  /** The approved visitor asset picked for this session (by seed), when the gallery has any. */
  look_asset_id?: string | null;
  portrait_url?: string | null;
  sprite_url?: string | null;
}

export type QuestStatus = 'queued' | 'dispatched' | 'cancelled';
export type QuestSource = 'manual' | 'cron' | 'event' | 'webhook' | 'council' | 'recruit';

export interface AgentQuest {
  id: string;
  agent_id: string;
  agent_slug: string;
  agent_name: string;
  title: string;
  input: string;
  session_id?: string | null;
  position: number;
  status: QuestStatus;
  source: QuestSource;
  trigger_id?: string | null;
  run_id?: string | null;
  attempts: number;
  next_attempt_at?: string | null;
  last_error?: string | null;
  created_at: string;
  updated_at: string;
  dispatched_at?: string | null;
}

export interface GuildCapacity {
  active: number;
  max?: number | null;
  busy_until?: string | null;
}

export type GuildPolicy = Record<string, SkillPolicyMode | string>;

export interface GuildState {
  knights: GuildKnight[];
  queue: AgentQuest[];
  visitors: GuildVisitor[];
  capacity: GuildCapacity;
  policy: GuildPolicy;
  gateway_online: boolean;
  generated_at: string;
}

/** A run as `/api/agent-runs` returns it (the fields the guild reads). */
export interface GuildAgentRun {
  id: string;
  agent_id: string;
  status: RunStatus | string;
  is_dry_run?: boolean;
  started_at: string;
  finished_at?: string | null;
  output_text?: string | null;
  error_message?: string | null;
  gateway_session_id?: string | null;
  quest_id?: string | null;
  input_tokens?: number;
  output_tokens?: number;
  estimated_cost_usd?: string | number;
  pending_approval?: PendingRunApproval | null;
}

export interface EnqueueQuestResponse {
  quest: AgentQuest;
  run?: GuildAgentRun | null;
}

/** `PendingMcpApproval` (app MCP writes waiting on the operator). */
export interface McpApproval {
  id: string;
  session_key: string;
  tool_name: string;
  payload_json: unknown;
  status: 'pending' | 'approved' | 'rejected';
  agent_run_id?: string | null;
  created_at: string;
}

/** One gateway transcript message (`/api/hermes/gateway/sessions/{id}/messages`). */
export interface GatewayMessage {
  id?: string | number;
  role: string;
  content: unknown;
  created_at?: string | null;
  timestamp?: string | number | null;
  tool_name?: string | null;
}

/** Draft knight from `POST …/recruit {mode: new_knight}` (forge prefill). */
export interface KnightDraft {
  name?: string;
  slug?: string;
  archetype?: KnightArchetype | string;
  knight_archetype?: KnightArchetype | string;
  gender?: GuildGender;
  crest_color?: string;
  system_prompt?: string;
  instructions?: string;
  briefing?: string | null;
  model?: string;
  is_champion?: boolean;
}

export type CouncilStatus = 'running' | 'idle' | 'concluding' | 'concluded' | 'approved' | 'failed' | string;

export interface CouncilTurn {
  id?: string;
  agent_id: string;
  agent_name?: string | null;
  round: number;
  content: string;
  created_at?: string | null;
}

export interface CouncilDeliverable {
  agent_id?: string | null;
  title: string;
  input: string;
}

export interface Council {
  id: string;
  topic: string;
  agent_ids: string[];
  status: CouncilStatus;
  rounds?: number | null;
  turns: CouncilTurn[];
  deliverables?: CouncilDeliverable[] | null;
  minutes_path?: string | null;
}

/** `knight_run_activity` from the event bus, as cached per knight by `useEventStream`. */
export interface KnightActivity {
  run_id: string;
  agent_id: string;
  kind: 'tool_started' | 'tool_completed' | 'message' | 'approval_requested' | 'clarify_requested' | 'steered' | string;
  tool?: string | null;
  verb?: string | null;
  preview?: string | null;
  timestamp?: string;
  receivedAt: number;
}
