/**
 * Pure model logic for gateway-backed Hermes sessions on `/hermes`: source badges, rail grouping,
 * transcript normalization (`/messages` rows) and the live-turn reducer over the session chat SSE.
 * No React, no I/O.
 */
import type { GatewayMessageRecord, GatewaySessionView, HermesSessionDto } from './api';
import type { GatewayStreamEvent } from './gatewayStream';
import {
  groupForRail,
  sessionActivityIso,
  summarizePayload,
  type HermesMessageView,
  type RailGroup,
  type ToolCallView,
} from './hermesModel';

// ---------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------

export type SourceTone = 'amber' | 'cyan' | 'phosphor' | 'orange' | 'cream' | 'muted';

export interface SourceMeta {
  label: string;
  tone: SourceTone;
}

const KNOWN_SOURCES: Readonly<Record<string, SourceMeta>> = {
  api_server: { label: 'WEB/API', tone: 'amber' },
  cli: { label: 'CLI', tone: 'phosphor' },
  telegram: { label: 'TELEGRAM', tone: 'cyan' },
  discord: { label: 'DISCORD', tone: 'cream' },
  slack: { label: 'SLACK', tone: 'cream' },
  whatsapp: { label: 'WHATSAPP', tone: 'cream' },
  signal: { label: 'SIGNAL', tone: 'cream' },
  email: { label: 'EMAIL', tone: 'cream' },
  hermes_browser: { label: 'BROWSER', tone: 'orange' },
  desktop: { label: 'DESKTOP', tone: 'orange' },
  acp: { label: 'ACP', tone: 'orange' },
  cron: { label: 'CRON', tone: 'muted' },
  webhook: { label: 'WEBHOOK', tone: 'muted' },
};

/** Badge text and tone of a gateway session source (unknown sources keep their own name). */
export function sourceMeta(source: string | null | undefined): SourceMeta {
  const key = (source ?? '').trim().toLowerCase();
  if (!key) return { label: 'UNKNOWN', tone: 'muted' };
  return KNOWN_SOURCES[key] ?? { label: key.toUpperCase().replace(/[^A-Z0-9]+/g, '_'), tone: 'cream' };
}

/** Sources for the filter chips: the known chat surfaces first, then any other seen, de-duplicated. */
export function filterableSources(seen: Iterable<string | null | undefined>): string[] {
  const out = ['api_server', 'telegram', 'cli'];
  for (const raw of seen) {
    const s = (raw ?? '').trim();
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Session rail
// ---------------------------------------------------------------------------

export function gatewayActivityIso(session: GatewaySessionView): string {
  return session.last_active || session.started_at || '';
}

/** Pinned / Today / Previous 7 Days / Older / Archived & Folders, from `session_meta`. */
export function groupGatewaySessions(
  sessions: readonly GatewaySessionView[],
  now: Date,
): RailGroup<GatewaySessionView>[] {
  return groupForRail(
    sessions,
    (s) => ({
      pinned: s.pinned,
      archived: s.archived,
      folder: s.folder,
      activityIso: gatewayActivityIso(s),
    }),
    now,
  );
}

/** Client-side search over what the rail shows (the gateway list has no full-text query). */
export function matchesGatewaySearch(session: GatewaySessionView, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return [session.title, session.preview, session.id, session.folder, session.owner_agent_slug, session.source]
    .filter((v): v is string => typeof v === 'string')
    .some((v) => v.toLowerCase().includes(needle));
}

/** Legacy archive rows, newest activity first. */
export function sortLegacySessions(sessions: readonly HermesSessionDto[]): HermesSessionDto[] {
  const ms = (s: HermesSessionDto) => {
    const t = Date.parse(sessionActivityIso(s));
    return Number.isNaN(t) ? 0 : t;
  };
  return [...sessions].sort((a, b) => ms(b) - ms(a));
}

export const MASKED_TITLE = '•••••• [MASKED]';

// ---------------------------------------------------------------------------
// Transcript (`GET /api/hermes/gateway/sessions/{id}/messages`)
// ---------------------------------------------------------------------------

export interface GatewayToolCallView {
  id: string;
  name: string;
  /** One-line digest of the arguments. */
  args: string;
}

export interface GatewayMessageView {
  index: number;
  id: string;
  role: 'user' | 'assistant' | 'tool' | 'system' | 'other';
  rawRole: string;
  content: string;
  reasoning: string;
  toolCalls: GatewayToolCallView[];
  /** Tool results: the tool's name (from the row or its call) and the call it answers. */
  toolName: string | null;
  toolCallId: string | null;
  createdAt: string | null;
}

/** Text of a message `content`: a string, or the text of OpenAI-style content parts. */
export function gatewayContentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (content == null) return '';
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          const p = part as Record<string, unknown>;
          if (typeof p.text === 'string') return p.text;
          if (p.type === 'image_url' || p.type === 'input_image') return '[image]';
        }
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  if (typeof content === 'object') {
    const c = content as Record<string, unknown>;
    if (typeof c.text === 'string') return c.text;
  }
  return String(content);
}

function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** One-line digest of tool arguments (a JSON string or an object). */
export function digestToolArgs(args: unknown): string {
  if (args == null || args === '') return '';
  let value: unknown = args;
  if (typeof args === 'string') {
    try {
      value = JSON.parse(args);
    } catch {
      return clip(args, 120);
    }
  }
  if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0) {
    return '';
  }
  return clip(summarizePayload(value, 3), 160);
}

function readToolCalls(raw: unknown): GatewayToolCallView[] {
  let list: unknown = raw;
  if (typeof raw === 'string') {
    try {
      list = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const out: GatewayToolCallView[] = [];
  list.forEach((entry, i) => {
    if (!entry || typeof entry !== 'object') return;
    const e = entry as Record<string, any>;
    const fn = e.function && typeof e.function === 'object' ? e.function : null;
    const name = String(fn?.name ?? e.name ?? e.tool_name ?? '').trim();
    if (!name) return;
    out.push({
      id: typeof e.id === 'string' && e.id ? e.id : `call-${i}`,
      name,
      args: digestToolArgs(fn?.arguments ?? e.arguments ?? e.args),
    });
  });
  return out;
}

function timestampIso(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const ms = value > 1e11 ? value : value * 1000;
    return new Date(ms).toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    const asNum = Number(value);
    if (Number.isFinite(asNum) && asNum > 0) return timestampIso(asNum);
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : new Date(ms).toISOString();
  }
  return null;
}

/**
 * Normalizes the gateway's message rows into renderable entries, oldest first (rows with numeric
 * ids are ordered by id; otherwise the gateway's order is kept). Tool results learn their tool's
 * name from the assistant call they answer when the row has none.
 */
export function readGatewayMessages(records: readonly GatewayMessageRecord[]): GatewayMessageView[] {
  const rows = records.filter((r) => r && typeof r === 'object');
  const numericIds = rows.length > 0 && rows.every((r) => Number.isFinite(Number(r.id)) && r.id !== null && r.id !== '');
  const ordered = numericIds ? [...rows].sort((a, b) => Number(a.id) - Number(b.id)) : rows;

  const callNames = new Map<string, string>();
  const out: GatewayMessageView[] = [];
  ordered.forEach((r, index) => {
    const rawRole = typeof r.role === 'string' && r.role ? r.role : 'assistant';
    const role: GatewayMessageView['role'] =
      rawRole === 'user' || rawRole === 'assistant' || rawRole === 'tool' || rawRole === 'system'
        ? rawRole
        : 'other';
    const toolCalls = readToolCalls(r.tool_calls);
    for (const tc of toolCalls) callNames.set(tc.id, tc.name);
    const toolCallId = typeof r.tool_call_id === 'string' && r.tool_call_id ? r.tool_call_id : null;
    const toolName =
      (typeof r.tool_name === 'string' && r.tool_name) || (toolCallId ? callNames.get(toolCallId) ?? null : null);
    const reasoning =
      (typeof r.reasoning === 'string' && r.reasoning) ||
      (typeof r.reasoning_content === 'string' && r.reasoning_content) ||
      '';
    out.push({
      index,
      id: r.id !== undefined && r.id !== null && r.id !== '' ? String(r.id) : `idx-${index}`,
      role,
      rawRole,
      content: gatewayContentText(r.content),
      reasoning,
      toolCalls,
      toolName: role === 'tool' ? toolName || 'tool' : null,
      toolCallId,
      createdAt: timestampIso(r.timestamp),
    });
  });
  return out;
}

/**
 * The transcript in the shape the Inspector and Distill read: user / assistant / system turns,
 * each assistant turn carrying its tool calls (with the tool's result attached); tool rows
 * themselves are folded away.
 */
export function gatewayViewsToHermesViews(messages: readonly GatewayMessageView[]): HermesMessageView[] {
  const results = new Map<string, string>();
  for (const m of messages) {
    if (m.role === 'tool' && m.toolCallId) results.set(m.toolCallId, m.content);
  }
  const out: HermesMessageView[] = [];
  for (const m of messages) {
    if (m.role === 'tool') continue;
    const toolCalls: ToolCallView[] = m.toolCalls.map((tc) => {
      const result = results.get(tc.id);
      return {
        toolName: tc.name,
        arguments: tc.args,
        autonomyTier: 'GATEWAY',
        status: result === undefined ? 'called' : 'completed',
        result: result === undefined ? undefined : clip(result, 240),
      };
    });
    out.push({
      index: out.length,
      id: m.id,
      role: m.role === 'other' ? 'other' : m.role,
      rawRole: m.rawRole,
      content: m.content,
      thinking: m.reasoning,
      toolCalls,
      undoIds: [],
      approvalIds: [],
      gatewayMode: null,
      createdAt: m.createdAt,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Live turn over the session chat SSE
// ---------------------------------------------------------------------------

export type GatewayTurnPhase = 'waiting' | 'streaming' | 'done' | 'error' | 'aborted';

export interface GatewayToolActivity {
  key: string;
  tool: string;
  status: 'running' | 'completed' | 'failed';
  preview: string;
  args: string;
}

export interface GatewayApprovalView {
  key: string;
  runId: string | null;
  command: string | null;
  description: string | null;
  /** What `POST /v1/runs/{run_id}/approval` accepts: `once`, `session`, `always`, `deny`. */
  choices: string[];
}

export interface GatewayUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
}

/** One chat turn from SEND until the transcript has it. */
export interface GatewayLiveTurn {
  localId: string;
  sessionId: string;
  userText: string;
  phase: GatewayTurnPhase;
  startedAtMs: number;
  finishedAtMs: number | null;
  runId: string | null;
  messageId: string | null;
  /** Assistant text: streamed deltas, replaced by `assistant.completed` content. */
  text: string;
  /** Mid-turn commentary (text beside tool calls), shown collapsed. */
  commentary: string[];
  /** Reasoning (`tool.progress` with `tool_name: "_thinking"`), shown collapsed. */
  reasoning: string;
  tools: GatewayToolActivity[];
  approvals: GatewayApprovalView[];
  /** Terminal status from `run.<status>` (`completed`, `failed`, `cancelled`, `queued`, ...). */
  runStatus: string | null;
  usage: GatewayUsage | null;
  error: string | null;
  unknownEvents: number;
  /** Persisted transcript length at send time; the turn is absorbed once it grows. */
  baselineCount: number;
}

export function newGatewayTurn(init: {
  localId: string;
  sessionId: string;
  userText: string;
  baselineCount: number;
  nowMs: number;
}): GatewayLiveTurn {
  return {
    localId: init.localId,
    sessionId: init.sessionId,
    userText: init.userText,
    phase: 'waiting',
    startedAtMs: init.nowMs,
    finishedAtMs: null,
    runId: null,
    messageId: null,
    text: '',
    commentary: [],
    reasoning: '',
    tools: [],
    approvals: [],
    runStatus: null,
    usage: null,
    error: null,
    unknownEvents: 0,
    baselineCount: init.baselineCount,
  };
}

export const THINKING_TOOL = '_thinking';

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readUsage(value: unknown): GatewayUsage | null {
  if (!value || typeof value !== 'object') return null;
  const u = value as Record<string, unknown>;
  const usage = {
    inputTokens: num(u.input_tokens ?? u.prompt_tokens),
    outputTokens: num(u.output_tokens ?? u.completion_tokens),
    totalTokens: num(u.total_tokens),
  };
  return usage.inputTokens === null && usage.outputTokens === null && usage.totalTokens === null
    ? null
    : usage;
}

/** Folds one SSE event into the turn. Unknown events are counted, never thrown on. */
export function reduceGatewayEvent(turn: GatewayLiveTurn, ev: GatewayStreamEvent): GatewayLiveTurn {
  const d = ev.data ?? {};
  const runId = str(d.run_id) || turn.runId;
  const name = ev.event;

  switch (name) {
    case 'run.started':
      return { ...turn, phase: 'streaming', runId };
    case 'message.started': {
      const msg = d.message && typeof d.message === 'object' ? d.message : null;
      return { ...turn, phase: 'streaming', runId, messageId: str(msg?.id) || turn.messageId };
    }
    case 'assistant.delta': {
      const delta = str(d.delta);
      return delta ? { ...turn, phase: 'streaming', runId, text: turn.text + delta } : turn;
    }
    case 'assistant.commentary': {
      const text = str(d.text);
      if (!text.trim()) return turn;
      let main = turn.text;
      // Already streamed as deltas: move it out of the answer into the collapsed commentary.
      if (d.already_streamed && main.trimEnd().endsWith(text.trim())) {
        main = main.trimEnd().slice(0, main.trimEnd().length - text.trim().length);
      }
      return { ...turn, phase: 'streaming', runId, text: main, commentary: [...turn.commentary, text] };
    }
    case 'tool.progress': {
      const tool = str(d.tool_name);
      const delta = str(d.delta);
      if (!tool || tool === THINKING_TOOL) {
        return delta ? { ...turn, phase: 'streaming', runId, reasoning: turn.reasoning + delta } : turn;
      }
      const idx = findLastRunning(turn.tools, tool);
      if (idx === -1 || !delta) return turn;
      const tools = turn.tools.slice();
      tools[idx] = { ...tools[idx]!, preview: clip(delta, 160) };
      return { ...turn, phase: 'streaming', runId, tools };
    }
    case 'tool.started': {
      const tool = str(d.tool_name) || str(d.tool) || 'tool';
      return {
        ...turn,
        phase: 'streaming',
        runId,
        tools: [
          ...turn.tools,
          {
            key: str(d.tool_call_id) || `${tool}-${turn.tools.length}`,
            tool,
            status: 'running',
            preview: clip(str(d.preview), 160),
            args: digestToolArgs(d.args),
          },
        ],
      };
    }
    case 'tool.completed':
    case 'tool.failed': {
      const tool = str(d.tool_name) || str(d.tool) || 'tool';
      const failed = name === 'tool.failed' || d.error === true || d.is_error === true;
      const preview = clip(str(d.preview), 160);
      const tools = turn.tools.slice();
      const idx = findLastRunning(tools, tool, str(d.tool_call_id));
      if (idx === -1) {
        tools.push({
          key: str(d.tool_call_id) || `${tool}-${tools.length}`,
          tool,
          status: failed ? 'failed' : 'completed',
          preview,
          args: digestToolArgs(d.args),
        });
      } else {
        const prev = tools[idx]!;
        tools[idx] = { ...prev, status: failed ? 'failed' : 'completed', preview: preview || prev.preview };
      }
      return { ...turn, phase: 'streaming', runId, tools };
    }
    case 'approval.request': {
      const choices = Array.isArray(d.choices)
        ? d.choices.filter((c: unknown): c is string => typeof c === 'string')
        : [];
      return {
        ...turn,
        phase: 'streaming',
        runId,
        approvals: [
          ...turn.approvals,
          {
            key: `${runId ?? 'run'}-${String(d.seq ?? turn.approvals.length)}`,
            runId,
            command: str(d.command) || null,
            description: str(d.description) || str(d.message) || null,
            choices,
          },
        ],
      };
    }
    case 'assistant.completed': {
      const content = str(d.content);
      return { ...turn, runId, text: content.trim() ? content : turn.text };
    }
    case 'error':
      return { ...turn, runId, error: str(d.message) || str(d.error) || 'Hermes gateway error' };
    case 'done':
      return turn;
    default: {
      if (name.startsWith('run.')) {
        const status = name.slice(4);
        return {
          ...turn,
          runId,
          runStatus: status,
          usage: readUsage(d.usage) ?? turn.usage,
          error:
            status === 'failed' && !turn.error
              ? str(d.error) || str(d.message) || 'The run failed'
              : turn.error,
        };
      }
      return { ...turn, unknownEvents: turn.unknownEvents + 1 };
    }
  }
}

function findLastRunning(tools: readonly GatewayToolActivity[], tool: string, key = ''): number {
  for (let i = tools.length - 1; i >= 0; i--) {
    const t = tools[i]!;
    if (t.status !== 'running') continue;
    if (key && t.key === key) return i;
    if (!key && t.tool === tool) return i;
  }
  if (key) {
    for (let i = tools.length - 1; i >= 0; i--) {
      if (tools[i]!.status === 'running' && tools[i]!.tool === tool) return i;
    }
  }
  return -1;
}

/** The turn's tools in the shape the Thinking Orb and the Inspector read. */
export function turnToolCalls(turn: GatewayLiveTurn | null | undefined): ToolCallView[] {
  if (!turn) return [];
  return turn.tools.map((t) => ({
    toolName: t.tool,
    arguments: t.args,
    autonomyTier: 'GATEWAY',
    status: t.status,
    result: t.preview || undefined,
  }));
}
