/**
 * Live transcripts: a reducer over the gateway's run events (`/api/agent-runs/{id}/stream`) and over
 * the session chat stream (`/api/hermes/gateway/sessions/{id}/chat/stream`), plus a tiny SSE parser
 * for the POST stream (EventSource can't POST).
 */

export type TranscriptKind = 'assistant' | 'user' | 'tool' | 'approval' | 'clarify' | 'steer' | 'status' | 'error';

export interface TranscriptEntry {
  id: string;
  kind: TranscriptKind;
  text: string;
  tool?: string;
  detail?: string;
  callId?: string;
  /** Assistant text still streaming into this entry. */
  open?: boolean;
  done?: boolean;
  failed?: boolean;
}

export interface Transcript {
  entries: TranscriptEntry[];
  lastSeq: number;
  status: string | null;
  finished: boolean;
}

export const EMPTY_TRANSCRIPT: Transcript = { entries: [], lastSeq: -1, status: null, finished: false };

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted']);

let counter = 0;
const nextId = (prefix: string) => `${prefix}-${++counter}`;

function str(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v === null || v === undefined) return '';
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

/** `mcp__plm__todos_list_tasks` → `todos_list_tasks` (the MCP server prefix Hermes adds). */
export function prettyToolName(tool: unknown): string {
  return str(tool).replace(/^mcp__[^_]+(?:_[^_]+)*?__/, '');
}

function appendAssistant(entries: TranscriptEntry[], delta: string): TranscriptEntry[] {
  const last = entries[entries.length - 1];
  if (last && last.kind === 'assistant' && last.open) {
    return [...entries.slice(0, -1), { ...last, text: last.text + delta }];
  }
  return [...entries, { id: nextId('a'), kind: 'assistant', text: delta, open: true }];
}

function closeAssistant(entries: TranscriptEntry[]): TranscriptEntry[] {
  const last = entries[entries.length - 1];
  if (last && last.kind === 'assistant' && last.open) return [...entries.slice(0, -1), { ...last, open: false }];
  return entries;
}

function hasAssistantText(entries: TranscriptEntry[]): boolean {
  return entries.some((e) => e.kind === 'assistant' && e.text.trim().length > 0);
}

function approvalText(ev: Record<string, unknown>): string {
  const what = str(ev.description || ev.command || ev.tool || ev.question || 'An action needs your approval');
  return ev.command && ev.description ? `${str(ev.description)} — ${str(ev.command)}` : what;
}

/** Applies one run event (`{event, seq?, ...}`), ignoring replays of events already seen. */
export function applyRunEvent(t: Transcript, raw: Record<string, unknown>): Transcript {
  const name = str(raw.event || raw.type);
  const seq = typeof raw.seq === 'number' ? raw.seq : Number.NaN;
  if (Number.isFinite(seq) && seq <= t.lastSeq) return t;
  const lastSeq = Number.isFinite(seq) ? seq : t.lastSeq;
  let entries = t.entries;
  let status = t.status;
  let finished = t.finished;
  switch (name) {
    case 'message.delta':
      entries = appendAssistant(entries, str(raw.delta ?? raw.text));
      status = status ?? 'running';
      break;
    case 'message.interim':
      if (!raw.already_streamed && str(raw.text).trim()) {
        entries = [...closeAssistant(entries), { id: nextId('a'), kind: 'assistant', text: str(raw.text) }];
      }
      break;
    case 'tool.started':
      entries = [
        ...closeAssistant(entries),
        { id: nextId('t'), kind: 'tool', text: str(raw.preview) || prettyToolName(raw.tool), tool: prettyToolName(raw.tool), callId: str(raw.tool_call_id) },
      ];
      break;
    case 'tool.completed': {
      const callId = str(raw.tool_call_id);
      const index = [...entries].reverse().findIndex((e) => e.kind === 'tool' && !e.done && (!callId || e.callId === callId));
      const at = index === -1 ? -1 : entries.length - 1 - index;
      const detail = [raw.duration !== undefined ? `${Number(raw.duration).toFixed(2)}s` : '', str(raw.preview)].filter(Boolean).join(' · ');
      if (at >= 0) {
        entries = entries.map((e, i) => (i === at ? { ...e, done: true, failed: Boolean(raw.error), detail } : e));
      } else {
        entries = [...entries, { id: nextId('t'), kind: 'tool', text: prettyToolName(raw.tool), tool: prettyToolName(raw.tool), done: true, failed: Boolean(raw.error), detail }];
      }
      break;
    }
    case 'approval.request':
      entries = [...closeAssistant(entries), { id: nextId('ap'), kind: 'approval', text: approvalText(raw) }];
      status = 'waiting_for_approval';
      break;
    case 'clarify.request':
      entries = [...closeAssistant(entries), { id: nextId('cl'), kind: 'clarify', text: str(raw.question || raw.prompt || 'The knight has a question') }];
      status = 'waiting_for_approval';
      break;
    case 'approval.responded':
      entries = [...entries, { id: nextId('s'), kind: 'status', text: `Answered: ${str(raw.choice || raw.answer || 'ok')}` }];
      status = 'running';
      break;
    case 'run.steered':
      entries = [...closeAssistant(entries), { id: nextId('st'), kind: 'steer', text: str(raw.message || raw.input || 'Steered') }];
      break;
    case 'run.queued':
      status = 'queued';
      break;
    case 'subagent.start':
      entries = [...entries, { id: nextId('s'), kind: 'status', text: `Sub-agent: ${str(raw.goal || raw.name || 'started')}` }];
      break;
    case 'run.completed': {
      entries = closeAssistant(entries);
      const output = str(raw.output);
      if (output.trim() && !hasAssistantText(entries)) entries = [...entries, { id: nextId('a'), kind: 'assistant', text: output }];
      status = 'completed';
      finished = true;
      break;
    }
    case 'run.failed':
      entries = [...closeAssistant(entries), { id: nextId('e'), kind: 'error', text: str(raw.error || raw.message || 'Run failed') }];
      status = 'failed';
      finished = true;
      break;
    case 'run.cancelled':
    case 'run.interrupted':
      entries = [...closeAssistant(entries), { id: nextId('s'), kind: 'status', text: name === 'run.cancelled' ? 'Stopped' : 'Interrupted' }];
      status = name.slice(4);
      finished = true;
      break;
    case 'run.snapshot': {
      const run = (raw.run ?? {}) as Record<string, unknown>;
      status = str(run.status) || status;
      if (str(run.output_text).trim() && !hasAssistantText(entries)) {
        entries = [...entries, { id: nextId('a'), kind: 'assistant', text: str(run.output_text) }];
      }
      if (str(run.error_message).trim()) entries = [...entries, { id: nextId('e'), kind: 'error', text: str(run.error_message) }];
      finished = TERMINAL.has(String(status));
      break;
    }
    default:
      return lastSeq === t.lastSeq ? t : { ...t, lastSeq };
  }
  return { entries, lastSeq, status, finished };
}

/** Applies one named event of the session chat stream. */
export function applyChatEvent(t: Transcript, name: string, data: Record<string, unknown>): Transcript {
  switch (name) {
    case 'assistant.delta':
      return { ...t, entries: appendAssistant(t.entries, str(data.delta)), status: 'running' };
    case 'assistant.completed': {
      const last = t.entries[t.entries.length - 1];
      const content = str(data.content);
      if (last && last.kind === 'assistant' && last.open) {
        return { ...t, entries: [...t.entries.slice(0, -1), { ...last, text: content || last.text, open: false }] };
      }
      return content ? { ...t, entries: [...t.entries, { id: nextId('a'), kind: 'assistant', text: content }] } : t;
    }
    case 'tool.started':
    case 'tool.completed':
    case 'approval.request':
      return applyRunEvent({ ...t, lastSeq: -1 }, { ...data, event: name });
    case 'error':
    case 'run.failed':
      return { ...t, entries: [...closeAssistant(t.entries), { id: nextId('e'), kind: 'error', text: str(data.error || data.message || 'Chat failed') }], finished: true, status: 'failed' };
    case 'run.completed':
    case 'done':
      return { ...t, entries: closeAssistant(t.entries), finished: true, status: 'completed' };
    default:
      return t;
  }
}

export interface SseFrame {
  event: string;
  data: string;
  id?: string;
}

/** Splits a text buffer into complete SSE frames; `rest` is the unfinished tail. */
export function parseSse(buffer: string): { frames: SseFrame[]; rest: string } {
  const frames: SseFrame[] = [];
  const normalized = buffer.replace(/\r\n/g, '\n');
  const parts = normalized.split('\n\n');
  const rest = parts.pop() ?? '';
  for (const part of parts) {
    let event = 'message';
    let id: string | undefined;
    const data: string[] = [];
    for (const line of part.split('\n')) {
      if (!line || line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon === -1 ? line : line.slice(0, colon);
      const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '');
      if (field === 'event') event = value;
      else if (field === 'data') data.push(value);
      else if (field === 'id') id = value;
    }
    if (data.length > 0 || event !== 'message') frames.push({ event, data: data.join('\n'), ...(id ? { id } : {}) });
  }
  return { frames, rest };
}

/** Plain text of a gateway message's `content` (string or a list of parts). */
export function messageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : part && typeof part === 'object' ? str((part as any).text ?? (part as any).content ?? '') : ''))
      .filter(Boolean)
      .join('\n');
  }
  if (content && typeof content === 'object') return str((content as any).text ?? content);
  return '';
}
