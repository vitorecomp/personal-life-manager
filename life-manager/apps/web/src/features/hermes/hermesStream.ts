import { ApiError, UUID_RE } from '../../shared/api/http';

/** One parsed SSE frame of `POST /api/hermes/chat/stream`, with its resolved lower-case `type`. */
export interface HermesStreamFrame {
  type: string;
  [field: string]: any;
}

export interface StreamChatCallbacks {
  onThinking?: (thinkingText: string) => void;
  onToken?: (delta: string) => void;
  onToolCall?: (toolName: string, payload?: any) => void;
  onUndoAvailable?: (undo: { undoId: string; toolName: string; summary: string }) => void;
  onApprovalRequired?: (approval: { id: string; toolName: string; summary?: string; payloadJson: any }) => void;
  onDone?: (fullText: string) => void;
  /**
   * Receives every JSON frame exactly as the server sent it (including `done` and event
   * types this client does not know), before the typed callbacks above run.
   */
  onFrame?: (frame: HermesStreamFrame) => void;
}

export interface StreamHermesChatParams {
  sessionKey: string;
  message: string;
  origin?: 'frieren_popover' | 'hermes_view' | 'knight_run';
  highLevelMode?: boolean;
  pageContext?: {
    active_route: string;
    active_dashboard_id?: string | null;
    selected_entity_id?: string | null;
  };
  /** Domain scopes such as `@vault`, `@goals`; sent as `mentions`. */
  mentions?: string[];
  /** `/deep-plan`, `/weekly-review`, `/quiz-me`, …; sent as `slash_command`. */
  slashCommand?: string | null;
  /** Hermes profile / Knight profile; the backend only reads the key `profile_slug`. */
  profileSlug?: string | null;
  model?: string | null;
  /** Explicit `/mcp` tool directive; sent as `tool_call`. */
  toolCall?: { name: string; arguments?: unknown } | null;
  /** Aborts the request and the stream read; the returned promise rejects with an `AbortError`. */
  signal?: AbortSignal;
  /** Extra request headers, e.g. `Authorization: Bearer plm_pat_…`. */
  headers?: Record<string, string>;
  /**
   * When the stream carries no assistant text the legacy behaviour is to return a synthesized
   * `[HERMES // READY] …` line. Pass `false` to get the empty string instead.
   */
  emptyReplyFallback?: boolean;
}

function createStreamAbortError(): Error {
  if (typeof DOMException === 'function') {
    return new DOMException('The Hermes chat stream was aborted.', 'AbortError');
  }
  const err = new Error('The Hermes chat stream was aborted.');
  err.name = 'AbortError';
  return err;
}

export async function streamHermesChat(
  params: StreamHermesChatParams,
  callbacks: StreamChatCallbacks = {},
): Promise<string> {
  if (params.signal?.aborted) {
    throw createStreamAbortError();
  }
  if (typeof globalThis.fetch !== 'function') {
    if (params.emptyReplyFallback === false) {
      throw new ApiError('Fetch unavailable', 503);
    }
    const fallback = `[OFFLINE_MOCK] Tactical acknowledgement for: ${params.message}`;
    callbacks.onToken?.(fallback);
    callbacks.onDone?.(fallback);
    return fallback;
  }

  const sanitizedPageContext = params.pageContext
    ? {
        ...params.pageContext,
        active_dashboard_id:
          params.pageContext.active_dashboard_id &&
          UUID_RE.test(String(params.pageContext.active_dashboard_id))
            ? String(params.pageContext.active_dashboard_id)
            : null,
      }
    : undefined;

  const requestBody: Record<string, unknown> = {
    session_key: params.sessionKey,
    message: params.message,
    origin: params.origin ?? 'frieren_popover',
    high_level_mode: params.highLevelMode ?? false,
    page_context: sanitizedPageContext,
  };
  if (params.mentions && params.mentions.length > 0) requestBody.mentions = params.mentions;
  if (params.slashCommand) requestBody.slash_command = params.slashCommand;
  if (params.profileSlug) requestBody.profile_slug = params.profileSlug;
  if (params.model) requestBody.model = params.model;
  if (params.toolCall?.name) {
    requestBody.tool_call = {
      name: params.toolCall.name,
      arguments: params.toolCall.arguments ?? {},
    };
  }

  const requestInit: RequestInit = {
    method: 'POST',
    headers: {
      ...(params.headers ?? {}),
      'Content-Type': 'application/json',
      'X-Hermes-Session-Key': params.sessionKey,
    },
    body: JSON.stringify(requestBody),
  };
  if (params.signal) requestInit.signal = params.signal;

  const response = await globalThis.fetch('/api/hermes/chat/stream', requestInit);

  if (!response.ok) {
    // Failures are plain JSON error responses ({ error, message }); there is no `error` SSE event.
    let errorBody: any = null;
    try {
      const rawError = await response.text();
      if (rawError) {
        try {
          errorBody = JSON.parse(rawError);
        } catch {
          errorBody = rawError;
        }
      }
    } catch {
      errorBody = null;
    }
    const serverMessage =
      errorBody && typeof errorBody === 'object'
        ? errorBody.message || errorBody.detail || errorBody.error
        : typeof errorBody === 'string' && errorBody.trim().length > 0
          ? errorBody.trim().slice(0, 300)
          : null;
    throw new ApiError(
      serverMessage ? String(serverMessage) : `Chat stream failed (${response.status})`,
      response.status,
      errorBody,
    );
  }

  let accumulated = '';
  let currentEvent = 'message';
  let fullRawCapture = '';

  const processLine = (rawLine: string) => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line === '') {
      currentEvent = 'message';
      return;
    }
    if (line.startsWith(':')) {
      return;
    }
    if (line.startsWith('event:')) {
      currentEvent = line.slice(6).trim() || 'message';
      return;
    }
    if (!line.startsWith('data:')) {
      return;
    }

    const afterColon = line.slice(5);
    const dataPayload = afterColon.startsWith(' ') ? afterColon.slice(1) : afterColon;
    const trimmed = dataPayload.trim();
    if (dataPayload.length === 0 || trimmed === '[DONE]') return;

    let parsed: any = null;
    if (trimmed.length > 0) {
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        parsed = { token: dataPayload };
      }
    } else {
      parsed = { token: dataPayload };
    }

    const evType = String(parsed?.type || currentEvent || 'message').toLowerCase();
    if (!trimmed && evType !== 'token') return;

    if (callbacks.onFrame && parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      callbacks.onFrame({ ...parsed, type: evType });
    }

    if (evType === 'thinking') {
      callbacks.onThinking?.(
        String(parsed?.thinking ?? parsed?.delta ?? parsed?.content ?? parsed?.text ?? ''),
      );
    } else if (evType === 'tool_call') {
      callbacks.onToolCall?.(String(parsed?.tool_name ?? parsed?.name ?? 'mcp_tool'), parsed);
    } else if (evType === 'undo_available') {
      callbacks.onUndoAvailable?.({
        undoId: String(parsed?.undo_id ?? parsed?.id ?? ''),
        toolName: String(parsed?.tool_name ?? 'mcp_action'),
        summary: String(
          parsed?.summary ??
            (parsed?.entity_table ? `${parsed.entity_table} modified` : 'Action executed (reversible)'),
        ),
      });
    } else if (evType === 'approval_required') {
      callbacks.onApprovalRequired?.({
        id: String(parsed?.approval_id ?? parsed?.id ?? ''),
        toolName: String(parsed?.tool_name ?? 'mcp_tool'),
        summary: String(parsed?.summary ?? 'Requires operator approval'),
        payloadJson: parsed?.payload_json ?? parsed?.arguments ?? {},
      });
    } else if (evType === 'done') {
      const doneMessage = parsed?.message ?? parsed?.response ?? parsed?.content;
      if (!accumulated && typeof doneMessage === 'string' && doneMessage.length > 0) {
        accumulated = doneMessage;
        callbacks.onToken?.(doneMessage);
      }
    } else if (
      evType === 'token' ||
      evType === 'message' ||
      typeof parsed?.delta === 'string' ||
      typeof parsed?.token === 'string' ||
      typeof parsed?.content === 'string'
    ) {
      if (typeof parsed?.delta === 'string' || typeof parsed?.token === 'string') {
        const delta = typeof parsed.delta === 'string' ? parsed.delta : String(parsed.token);
        if (delta.length > 0) {
          accumulated += delta;
          callbacks.onToken?.(delta);
        }
      } else if (typeof parsed?.content === 'string') {
        const delta = parsed.content.startsWith(accumulated)
          ? parsed.content.slice(accumulated.length)
          : parsed.content;
        if (delta.length > 0) {
          accumulated += delta;
          callbacks.onToken?.(delta);
        }
      }
    }
  };

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let lineBuffer = '';

    // Abort must interrupt a pending read even when the transport ignores the signal.
    const cancelReader = () => {
      reader.cancel().catch(() => undefined);
    };
    if (params.signal) {
      if (params.signal.aborted) cancelReader();
      else params.signal.addEventListener('abort', cancelReader, { once: true });
    }

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (params.signal?.aborted) throw createStreamAbortError();
        if (done) break;
        const chunk = decoder.decode(value, { stream: true });
        fullRawCapture += chunk;
        lineBuffer += chunk;
        let newlineIdx = lineBuffer.indexOf('\n');
        while (newlineIdx !== -1) {
          const line = lineBuffer.slice(0, newlineIdx);
          lineBuffer = lineBuffer.slice(newlineIdx + 1);
          processLine(line);
          newlineIdx = lineBuffer.indexOf('\n');
        }
      }
    } finally {
      params.signal?.removeEventListener('abort', cancelReader);
    }

    const tail = decoder.decode();
    if (tail) {
      fullRawCapture += tail;
      lineBuffer += tail;
    }
    if (lineBuffer.length > 0) {
      processLine(lineBuffer);
      lineBuffer = '';
    }
  } else {
    const rawText = await response.text();
    fullRawCapture = rawText;
    for (const line of rawText.split('\n')) {
      processLine(line);
    }
  }

  if (!accumulated && fullRawCapture.trim().startsWith('{')) {
    try {
      const json = JSON.parse(fullRawCapture);
      accumulated = String(json.message ?? json.response ?? json.content ?? '');
    } catch {
      // Ignore non-JSON body
    }
  }

  if (!accumulated && params.emptyReplyFallback !== false) {
    accumulated = `[HERMES // READY] Processed "${params.message}" on ${params.pageContext?.active_route ?? '/dashboard'}.`;
  }

  callbacks.onDone?.(accumulated);
  return accumulated;
}
