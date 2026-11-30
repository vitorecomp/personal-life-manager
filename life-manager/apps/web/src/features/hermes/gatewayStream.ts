import { ApiError } from '../../shared/api/http';

/**
 * One event of `POST /api/hermes/gateway/sessions/{id}/chat/stream`: the Hermes gateway's session
 * chat SSE, passed through by the backend as is. Every frame is `event: <name>` + `data: <json>`;
 * the payload carries `session_id`, `run_id`, `seq` and `ts`. Names the gateway sends:
 * `run.started`, `message.started`, `assistant.delta`, `assistant.commentary`, `tool.progress`
 * (`tool_name: "_thinking"` is reasoning), `tool.started` / `tool.completed` / `tool.failed`,
 * `approval.request`, `assistant.completed`, `run.<completed|failed|cancelled>`, `run.queued`,
 * `error`, `done`.
 */
export interface GatewayStreamEvent {
  event: string;
  data: Record<string, any>;
}

export interface StreamGatewayChatParams {
  sessionId: string;
  message: string;
  /** Aborting closes the stream; the gateway interrupts the run when its client disconnects. */
  signal?: AbortSignal;
}

function abortError(): Error {
  if (typeof DOMException === 'function') {
    return new DOMException('The Hermes gateway stream was aborted.', 'AbortError');
  }
  const err = new Error('The Hermes gateway stream was aborted.');
  err.name = 'AbortError';
  return err;
}

async function readErrorBody(response: Response): Promise<{ body: unknown; message: string | null }> {
  let body: unknown = null;
  try {
    const raw = await response.text();
    if (raw) {
      try {
        body = JSON.parse(raw);
      } catch {
        body = raw;
      }
    }
  } catch {
    body = null;
  }
  let message: string | null = null;
  if (body && typeof body === 'object') {
    const b = body as Record<string, unknown>;
    const nested = b.error && typeof b.error === 'object' ? (b.error as Record<string, unknown>) : null;
    const candidate = b.message ?? nested?.message ?? b.detail ?? b.error;
    message = typeof candidate === 'string' && candidate.trim() ? candidate.trim() : null;
  } else if (typeof body === 'string' && body.trim()) {
    message = body.trim().slice(0, 300);
  }
  return { body, message };
}

/**
 * Incremental SSE decoder (WHATWG rules: `event:` / `data:` fields, multi-line data joined with
 * `\n`, a blank line dispatches, `:` lines are comments such as keepalives).
 */
export function createSseDecoder(onEvent: (e: GatewayStreamEvent) => void) {
  let buffer = '';
  let eventName = '';
  let dataLines: string[] = [];

  const dispatch = () => {
    if (dataLines.length === 0) {
      eventName = '';
      return;
    }
    const raw = dataLines.join('\n');
    dataLines = [];
    const name = eventName;
    eventName = '';
    if (raw.trim() === '[DONE]') return;
    let data: Record<string, any>;
    try {
      const parsed = JSON.parse(raw);
      data = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : { value: parsed };
    } catch {
      data = { text: raw };
    }
    const resolved =
      name || (typeof data.event === 'string' && data.event) || (typeof data.type === 'string' && data.type) || 'message';
    onEvent({ event: resolved, data });
  };

  const line = (rawLine: string) => {
    const l = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (l === '') {
      dispatch();
      return;
    }
    if (l.startsWith(':')) return;
    const colon = l.indexOf(':');
    const field = colon === -1 ? l : l.slice(0, colon);
    let value = colon === -1 ? '' : l.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') eventName = value.trim();
    else if (field === 'data') dataLines.push(value);
  };

  return {
    push(chunk: string) {
      buffer += chunk;
      let idx = buffer.indexOf('\n');
      while (idx !== -1) {
        line(buffer.slice(0, idx));
        buffer = buffer.slice(idx + 1);
        idx = buffer.indexOf('\n');
      }
    },
    end() {
      if (buffer.length > 0) {
        line(buffer);
        buffer = '';
      }
      dispatch();
    },
  };
}

/**
 * Sends one message to a gateway session and reports every SSE event as it arrives. Resolves
 * when the stream closes; rejects with `ApiError` on a non-2xx answer (JSON error body) and with
 * an `AbortError` when `signal` aborts.
 */
export async function streamGatewayChat(
  params: StreamGatewayChatParams,
  onEvent: (event: GatewayStreamEvent) => void,
): Promise<void> {
  if (params.signal?.aborted) throw abortError();
  if (typeof globalThis.fetch !== 'function') throw new ApiError('Fetch unavailable', 503);

  const init: RequestInit = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify({ message: params.message }),
  };
  if (params.signal) init.signal = params.signal;

  const response = await globalThis.fetch(
    `/api/hermes/gateway/sessions/${encodeURIComponent(params.sessionId)}/chat/stream`,
    init,
  );
  if (!response.ok) {
    const { body, message } = await readErrorBody(response);
    throw new ApiError(message ?? `Chat stream failed (${response.status})`, response.status, body);
  }

  const decoder = createSseDecoder(onEvent);
  if (!response.body || typeof response.body.getReader !== 'function') {
    decoder.push(await response.text());
    decoder.end();
    return;
  }

  const reader = response.body.getReader();
  const text = new TextDecoder('utf-8');
  // Abort must interrupt a pending read even when the transport ignores the signal.
  const cancel = () => {
    reader.cancel().catch(() => undefined);
  };
  params.signal?.addEventListener('abort', cancel, { once: true });
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (params.signal?.aborted) throw abortError();
      if (done) break;
      decoder.push(text.decode(value, { stream: true }));
    }
    const tail = text.decode();
    if (tail) decoder.push(tail);
    decoder.end();
  } finally {
    params.signal?.removeEventListener('abort', cancel);
  }
}
