/**
 * Typed bindings for the Hermes Chat Workspace (`/hermes`, module 04):
 * `/api/hermes/gateway/sessions*` (gateway sessions), `/api/hermes/sessions*` (legacy archive,
 * read here only) + gateway health, `/api/mcp/*` approvals + undo, `/api/vault/*` notes + distill.
 *
 * Legacy wire shapes are the Rust DTOs in `backend/crates/domain/src/hermes.rs`, imported
 * (type-only) from the generated `@hermes/api-client`; the gateway session shapes are declared
 * below (`backend/crates/domain/src/guild.rs`).
 * Requests go through the shared `shared/api/http.ts` wrapper so that tests can spy on `fetch(url, init)`.
 */
import type {
  DistillVaultResponse,
  HermesChatMessage,
  HermesSession,
  McpUndoAction,
  PendingMcpApproval,
  VaultNoteDetail,
  VaultNoteSummary,
} from '@hermes/api-client';
import { ApiError, apiDelete, apiGet, apiPatch, apiPost, unwrapList } from '../../shared/api/http';

export type HermesSessionDto = HermesSession;
export type HermesMessageDto = HermesChatMessage;
export type PendingMcpApprovalDto = PendingMcpApproval;
export type McpUndoActionDto = McpUndoAction;
export type VaultNoteSummaryDto = VaultNoteSummary;
export type VaultNoteDetailDto = VaultNoteDetail;
export type DistillVaultResponseDto = DistillVaultResponse;

export type HermesSessionOrigin = HermesSession['origin'];

export interface HermesGatewayHealth {
  status: string;
  hermes_gateway: 'online' | 'offline_mock' | string;
  gateway_url?: string;
}

/** Result of `POST /api/mcp/approvals/{id}/approve`: the approval row plus the executed tool result. */
export interface ApproveMcpActionResult extends PendingMcpApproval {
  result?: {
    status?: string;
    tool_name?: string;
    autonomy_tier?: string;
    undo_id?: string | null;
    expires_at?: string | null;
    result?: unknown;
  } | null;
}

export interface UndoMcpActionResult extends McpUndoAction {
  reverted?: boolean;
}

function sessionPath(sessionKey: string): string {
  return `/api/hermes/sessions/${encodeURIComponent(sessionKey)}`;
}

function withQuery(path: string, params: Record<string, string | number | boolean | null | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    search.set(key, String(value));
  }
  const qs = search.toString();
  return qs ? `${path}?${qs}` : path;
}

/** Human-readable text for any failure of the calls below (server `message` wins over the error code). */
export function describeApiError(err: unknown, fallback = 'Request failed'): string {
  if (err instanceof ApiError) {
    const body = err.body;
    const serverMessage =
      body && typeof body === 'object' && typeof body.message === 'string' && body.message.trim()
        ? body.message.trim()
        : err.message;
    const text = serverMessage || fallback;
    return err.status ? `${text} (HTTP ${err.status})` : text;
  }
  if (err instanceof Error) {
    if (err.name === 'AbortError') return 'Request aborted';
    if (err instanceof TypeError) return `Backend unreachable — ${err.message || 'network error'}`;
    return err.message || fallback;
  }
  return fallback;
}

export function apiErrorStatus(err: unknown): number | null {
  return err instanceof ApiError ? err.status : null;
}

// ---------------------------------------------------------------------------
// Legacy sessions (`hermes_sessions_index`): the local archive, read-only on `/hermes` (Frieren,
// mobile and Courses still write it)
// ---------------------------------------------------------------------------

export interface ListHermesSessionsParams {
  /** Full-text query: title, key, folder, profile, last preview and message bodies. */
  q?: string;
  archived?: boolean;
  pinned?: boolean;
  origin?: HermesSessionOrigin;
  limit?: number;
}

export async function listHermesSessions(
  params: ListHermesSessionsParams = {},
): Promise<HermesSessionDto[]> {
  const res = await apiGet<unknown>(
    withQuery('/api/hermes/sessions', {
      q: params.q?.trim() || undefined,
      archived: params.archived,
      pinned: params.pinned,
      origin: params.origin,
      limit: params.limit,
    }),
  );
  return unwrapList<HermesSessionDto>(res, ['sessions']).filter(
    (s) => s && typeof s === 'object' && typeof s.session_key === 'string',
  );
}

/** `null` when the session does not exist yet (404); any other failure throws. */
export async function getHermesSession(sessionKey: string): Promise<HermesSessionDto | null> {
  try {
    const res = await apiGet<any>(sessionPath(sessionKey));
    const record = res && typeof res === 'object' && res.data && !res.session_key ? res.data : res;
    return record && typeof record === 'object' ? (record as HermesSessionDto) : null;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

export function getHermesGatewayHealth(): Promise<HermesGatewayHealth> {
  return apiGet<HermesGatewayHealth>('/api/hermes/health');
}

// ---------------------------------------------------------------------------
// Gateway sessions (`/api/hermes/gateway/sessions*`): the Hermes gateway's session store, every
// source (`api_server`, `telegram`, `cli`, ...), merged with the app's `session_meta`
// (pinned / folder / archived). Shapes mirror `GatewaySessionView` & co. in
// `backend/crates/domain/src/guild.rs` (not in the generated client yet).
// ---------------------------------------------------------------------------

export interface GatewaySessionView {
  id: string;
  /** `api_server`, `cli`, `telegram`, `hermes_browser`, ... */
  source?: string | null;
  title?: string | null;
  preview?: string | null;
  model?: string | null;
  started_at?: string | null;
  last_active?: string | null;
  ended_at?: string | null;
  end_reason?: string | null;
  message_count?: number | null;
  tool_call_count?: number | null;
  input_tokens?: number | null;
  output_tokens?: number | null;
  estimated_cost_usd?: number | null;
  parent_session_id?: string | null;
  pinned: boolean;
  archived: boolean;
  folder?: string | null;
  owner_agent_id?: string | null;
  owner_agent_slug?: string | null;
  /** `hermes_view` | `frieren_popover` | `knight_run` | `guild` | `council` | `recruit` | `external`. */
  origin?: string | null;
}

export interface GatewaySessionList {
  data: GatewaySessionView[];
  limit: number;
  offset: number;
  has_more: boolean;
  /** False when the gateway could not be reached (`data` is then empty). */
  gateway_online: boolean;
  error?: string | null;
}

/** One row of `GET /api/hermes/gateway/sessions/{id}/messages` (the gateway's page as is). */
export interface GatewayMessageRecord {
  id?: number | string | null;
  session_id?: string | null;
  role?: string | null;
  /** Text, or OpenAI-style content parts. */
  content?: unknown;
  tool_call_id?: string | null;
  tool_calls?: unknown;
  tool_name?: string | null;
  /** Epoch seconds (float) or an ISO string. */
  timestamp?: number | string | null;
  token_count?: number | null;
  finish_reason?: string | null;
  reasoning?: string | null;
  reasoning_content?: string | null;
  display_kind?: string | null;
}

export interface ListGatewaySessionsParams {
  source?: string | null;
  /** Only sessions active within the last N minutes. */
  activeMinutes?: number | null;
  limit?: number;
  offset?: number;
  includeArchived?: boolean;
}

function gatewaySessionPath(sessionId: string): string {
  return `/api/hermes/gateway/sessions/${encodeURIComponent(sessionId)}`;
}

function isGatewaySession(value: unknown): value is GatewaySessionView {
  return Boolean(value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string');
}

function normalizeGatewaySession(raw: GatewaySessionView): GatewaySessionView {
  return { ...raw, pinned: Boolean(raw.pinned), archived: Boolean(raw.archived) };
}

export async function listGatewaySessions(
  params: ListGatewaySessionsParams = {},
): Promise<GatewaySessionList> {
  const res = await apiGet<Partial<GatewaySessionList> | GatewaySessionView[]>(
    withQuery('/api/hermes/gateway/sessions', {
      source: params.source || undefined,
      active_minutes: params.activeMinutes && params.activeMinutes > 0 ? params.activeMinutes : undefined,
      limit: params.limit,
      offset: params.offset,
      include_archived: params.includeArchived ? true : undefined,
    }),
  );
  const envelope = Array.isArray(res) ? { data: res } : (res ?? {});
  const data = unwrapList<GatewaySessionView>(envelope, ['sessions'])
    .filter(isGatewaySession)
    .map(normalizeGatewaySession);
  return {
    data,
    limit: typeof envelope.limit === 'number' ? envelope.limit : (params.limit ?? data.length),
    offset: typeof envelope.offset === 'number' ? envelope.offset : (params.offset ?? 0),
    has_more: Boolean(envelope.has_more),
    gateway_online: envelope.gateway_online !== false,
    error: typeof envelope.error === 'string' ? envelope.error : null,
  };
}

export async function getGatewaySession(sessionId: string): Promise<GatewaySessionView> {
  return normalizeGatewaySession(await apiGet<GatewaySessionView>(gatewaySessionPath(sessionId)));
}

export interface CreateGatewaySessionBody {
  title?: string;
  folder?: string;
  origin?: string;
}

export async function createGatewaySession(
  body: CreateGatewaySessionBody = {},
): Promise<GatewaySessionView> {
  return normalizeGatewaySession(
    await apiPost<GatewaySessionView>('/api/hermes/gateway/sessions', body),
  );
}

/** `title` goes to the gateway; `pinned` / `folder` (`""` clears) / `archived` to `session_meta`. */
export interface UpdateGatewaySessionBody {
  title?: string;
  pinned?: boolean;
  folder?: string;
  archived?: boolean;
}

export async function updateGatewaySession(
  sessionId: string,
  patch: UpdateGatewaySessionBody,
): Promise<GatewaySessionView> {
  return normalizeGatewaySession(
    await apiPatch<GatewaySessionView>(gatewaySessionPath(sessionId), patch),
  );
}

/** Deletes the transcript in the gateway (every source) and the app's metadata. */
export function deleteGatewaySession(sessionId: string): Promise<{ id: string; deleted: boolean }> {
  return apiDelete(gatewaySessionPath(sessionId));
}

/** The latest page (up to 500 rows) of the transcript. */
export async function listGatewaySessionMessages(sessionId: string): Promise<GatewayMessageRecord[]> {
  const res = await apiGet<unknown>(`${gatewaySessionPath(sessionId)}/messages`);
  return unwrapList<GatewayMessageRecord>(res, ['messages']).filter(
    (m) => m && typeof m === 'object',
  );
}

/** Branches the whole transcript (the gateway has no turn index) and ends the source session. */
export async function forkGatewaySession(
  sessionId: string,
  body: { title?: string } = {},
): Promise<GatewaySessionView> {
  return normalizeGatewaySession(
    await apiPost<GatewaySessionView>(`${gatewaySessionPath(sessionId)}/fork`, body),
  );
}

// ---------------------------------------------------------------------------
// Tiered `/mcp` write autonomy: approvals (REQUIRE_APPROVAL) and undo (IMMEDIATE_UNDO)
// ---------------------------------------------------------------------------

export async function listMcpApprovals(
  params: { sessionKey?: string; status?: 'pending' | 'approved' | 'rejected' } = {},
): Promise<PendingMcpApprovalDto[]> {
  const res = await apiGet<unknown>(
    withQuery('/api/mcp/approvals', { session_key: params.sessionKey, status: params.status }),
  );
  return unwrapList<PendingMcpApprovalDto>(res, ['approvals']);
}

/**
 * Approves a pending write. An edited payload is sent under `payload_json`; the backend merges
 * object keys onto the stored payload. If the tool fails the request rejects and the approval
 * stays `pending`.
 */
export function approveMcpAction(
  approvalId: string,
  editedPayload?: unknown,
): Promise<ApproveMcpActionResult> {
  return apiPost<ApproveMcpActionResult>(
    `/api/mcp/approvals/${encodeURIComponent(approvalId)}/approve`,
    editedPayload === undefined ? {} : { payload_json: editedPayload },
  );
}

export function rejectMcpAction(approvalId: string): Promise<PendingMcpApprovalDto> {
  return apiPost<PendingMcpApprovalDto>(
    `/api/mcp/approvals/${encodeURIComponent(approvalId)}/reject`,
    {},
  );
}

export async function listMcpUndoActions(sessionKey?: string): Promise<McpUndoActionDto[]> {
  const res = await apiGet<unknown>(withQuery('/api/mcp/undo', { session_key: sessionKey }));
  return unwrapList<McpUndoActionDto>(res, ['undo_actions', 'undos', 'actions']);
}

/** Reverts a low-risk write. A second undo, or one after the 15 min window, answers 409. */
export function undoMcpAction(undoId: string): Promise<UndoMcpActionResult> {
  return apiPost<UndoMcpActionResult>(`/api/mcp/undo/${encodeURIComponent(undoId)}`, {});
}

// ---------------------------------------------------------------------------
// Vault (Obsidian Second Brain): cited notes, `youtube-ai` notes, distill
// ---------------------------------------------------------------------------

export async function listVaultNotes(
  params: { q?: string; folder?: string; limit?: number } = {},
): Promise<VaultNoteSummaryDto[]> {
  const res = await apiGet<unknown>(
    withQuery('/api/vault/notes', {
      q: params.q?.trim() || undefined,
      folder: params.folder,
      limit: params.limit,
    }),
  );
  return unwrapList<VaultNoteSummaryDto>(res, ['notes', 'items']);
}

/** Rejects with 400 (invalid path), 403 (escapes the vault) or 404 (missing note). */
export function getVaultNote(path: string): Promise<VaultNoteDetailDto> {
  return apiGet<VaultNoteDetailDto>(withQuery('/api/vault/note', { path }));
}

export interface DistillToVaultBody {
  title: string;
  content_md: string;
  tags?: string[];
  session_key?: string;
}

/** Writes `Inbox/<date>-<slug>.md`; answers `{ vault_note_path, title, created_at }`. */
export function distillToVault(body: DistillToVaultBody): Promise<DistillVaultResponseDto> {
  return apiPost<DistillVaultResponseDto>('/api/vault/distill', body);
}

/** Loose record shapes read by the Frieren companion and the Room Monitor. */
export interface PendingApprovalRecord {
  id: string;
  session_key?: string | null;
  tool_name: string;
  payload_json: any;
  status: 'pending' | 'approved' | 'rejected';
  created_at?: string;
}

export interface McpUndoRecord {
  id: string;
  undo_id?: string;
  session_key?: string | null;
  tool_name: string;
  entity_table?: string | null;
  entity_id?: string | null;
  undo_kind?: string;
  undo_payload?: any;
  undone_at?: string | null;
  expires_at?: string | null;
  created_at?: string;
  reverted?: boolean;
}

export interface HermesMessageRecord {
  id?: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  thinking?: string;
  created_at?: string;
}

export interface HermesSessionRecord {
  id?: string;
  session_key: string;
  title?: string;
  origin?: string;
  high_level_mode?: boolean;
  page_context?: Record<string, any> | null;
  messages?: HermesMessageRecord[];
  messages_json?: HermesMessageRecord[];
  updated_at?: string;
}
