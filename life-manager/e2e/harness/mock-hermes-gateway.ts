/**
 * A stand-in for the Hermes Agent gateway (`hermes gateway`, Nous Research 0.23.5) that speaks the
 * wire contract the app really uses, so specs exercise the real knight / session flows:
 *
 * - `POST /v1/runs` → 202 `{run_id, status: "started", replayed}` (`Idempotency-Key` replays the
 *   same run, 429 while `capacityFull`); `GET /v1/runs/{id}` → `{status, session_id, output, usage,
 *   approval?}`; `GET /v1/runs/{id}/events` → SSE (`id: N` + `data: {"event", "run_id",
 *   "timestamp", ..., "seq"}`), resumable with `Last-Event-ID` / `?last_seq=`, closed after the
 *   terminal `run.*` event; `POST /v1/runs/{id}/stop|steer|approval|clarify`.
 * - The session store at the root: `GET|POST /api/sessions`, `GET|PATCH|DELETE /api/sessions/{id}`,
 *   `GET /api/sessions/{id}/messages`, `POST /api/sessions/{id}/fork`, `POST
 *   /api/sessions/{id}/chat/stream` (SSE `run.started`, `assistant.delta`, `assistant.completed`,
 *   `run.completed`, `done`).
 * - Every route is also served under `/p/<profile>/...` (champion profiles), optionally checking
 *   the profile's own key (`profileKeys`).
 * - `POST /v1/chat/completions` (JSON and SSE) for the legacy `/api/hermes/chat/stream` bridge and
 *   the council / recruit one-shot calls.
 *
 * A run's script starts when its first event stream connects (the app's run follower), so every
 * status change is observed. The script depends on markers in the run input:
 *   `[approval]` stops on `approval.request` until `POST /approval` (deny → `run.failed`);
 *   `[clarify]`  stops on `clarify.request` until `POST /clarify`;
 *   `[hold]`     keeps running until `POST /stop` (→ `stopping`, then `run.cancelled`) or
 *                `completeRun()`;
 *   `[fail]`     ends with `run.failed`;
 *   anything else streams deltas, one tool call and `run.completed` with usage
 *   (`input_tokens: 1200, output_tokens: 300`).
 * With `triggerMcpCall` the default script's tool call is a real call to the app's `/mcp` (like
 * the main Hermes profile calling `mcp__plm__<tool>` with the shared identity's token).
 */
import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { createMcpClient } from './mcp-helpers';

export interface MockHermesGatewayTriggerMcp {
  mcpUrl: string;
  toolName: string;
  args: Record<string, unknown>;
  bearerToken?: string;
}

export interface MockHermesGatewayOptions {
  /** Answer every request with this HTTP error status. */
  failStatus?: number;
  /** Delay every request by this many ms (aborted when the client goes away). */
  hangMs?: number;
  /** Run this `/mcp` tool call during each default-scenario run (and each chat completion). */
  triggerMcpCall?: MockHermesGatewayTriggerMcp;
  highLevelThinking?: boolean;
  /** Text of chat completions, of a default run's output and of session chat replies. */
  responseText?: string;
  /** Terminal status of default-scenario runs: `completed` (default) | `failed` | `cancelled` | `interrupted`. */
  runStatus?: string;
  /** Answer `POST /v1/runs` with 429 (`max_concurrent_runs` reached) while set. */
  capacityFull?: boolean;
  /** Gap between scripted run events, in ms (default 25). */
  eventGapMs?: number;
  /** Profile name → the only bearer key its `/p/<profile>/` routes accept. */
  profileKeys?: Record<string, string>;
}

export interface RecordedGatewayRequest {
  method: string;
  /** The request target as sent (path + query, including any `/p/<profile>` prefix). */
  path: string;
  /** The path without query and without the `/p/<profile>` prefix. */
  route: string;
  /** The champion profile of a `/p/<profile>/...` request, else null. */
  profile: string | null;
  headers: Record<string, string | string[] | undefined>;
  sessionKey?: string;
  authorization?: string;
  idempotencyKey?: string;
  body: any;
  timestamp: string;
}

export type MockRunScenario = 'complete' | 'approval' | 'clarify' | 'hold' | 'fail' | 'scripted';

export interface MockGatewayRun {
  runId: string;
  profile: string | null;
  status: string;
  sessionId: string;
  input: string;
  instructions?: string;
  sessionKey?: string;
  idempotencyKey?: string;
  scenario: MockRunScenario;
  events: Array<Record<string, any>>;
  finished: boolean;
  started: boolean;
  steers: string[];
  approvals: string[];
  clarifications: string[];
  createdAt: string;
}

export interface MockGatewaySessionMessage {
  id: number;
  session_id: string;
  role: string;
  content: string;
  timestamp: number;
  tool_name?: string | null;
}

export interface MockHermesGatewayHandle {
  host: string;
  port: number;
  /** `http://127.0.0.1:<port>` (the gateway root, where `/api/sessions` lives). */
  url: string;
  /** `http://127.0.0.1:<port>/v1` (what `HERMES_GATEWAY_URL` looks like). */
  baseV1Url: string;
  requests: RecordedGatewayRequest[];
  setOptions: (next: Partial<MockHermesGatewayOptions>) => void;
  clearRequests: () => void;
  /** Requests with `method` whose route (no query, no profile prefix) matches. */
  requestsTo: (method: string, route: string | RegExp) => RecordedGatewayRequest[];
  /** Resolves with the first recorded request matching `predicate` (polling). */
  waitForRequest: (
    predicate: (r: RecordedGatewayRequest) => boolean,
    timeoutMs?: number,
  ) => Promise<RecordedGatewayRequest>;
  /** Snapshot of every run the gateway admitted, oldest first. */
  runs: () => MockGatewayRun[];
  getRun: (runId: string) => MockGatewayRun | undefined;
  /** Appends an event to a run (a terminal `run.*` event finishes it). */
  pushRunEvent: (runId: string, name: string, fields?: Record<string, any>) => void;
  /** Ends a run with `run.completed` (output, usage). */
  completeRun: (runId: string, fields?: { output?: string; usage?: Record<string, number> }) => void;
  /** Adds a session row (`id`, `source`, `title`, `last_active` in epoch seconds, ...) and its messages. */
  addSession: (row: Record<string, any>, messages?: Array<{ role: string; content: string }>) => void;
  sessions: () => Array<Record<string, any>>;
  sessionMessages: (sessionId: string) => MockGatewaySessionMessage[];
  close: () => Promise<void>;
}

const TERMINAL_EVENTS = ['run.completed', 'run.failed', 'run.cancelled', 'run.interrupted'];
const DEFAULT_USAGE = {
  input_tokens: 1200,
  output_tokens: 300,
  total_tokens: 1500,
  cache_read_tokens: 0,
  cache_write_tokens: 0,
};

function firstHeader(val: string | string[] | undefined): string | undefined {
  if (Array.isArray(val)) return val[0];
  return val;
}

function readRequestBody(req: http.IncomingMessage): Promise<string> {
  return new Promise<string>((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

function parseJsonOrString(raw: string): any {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return raw;
  }
}

function nowSecs(): number {
  return Date.now() / 1000;
}

function detectHighLevelThinking(options: MockHermesGatewayOptions, body: any): boolean {
  if (options.highLevelThinking === true) return true;
  if (options.highLevelThinking === false) return false;
  if (!body || typeof body !== 'object') return false;
  if (body.high_level_mode === false || body.highLevelMode === false) return false;
  if (body.high_level_mode === true || body.highLevelMode === true) return true;
  if (body.reasoning_effort === 'high') return true;
  const serialized = JSON.stringify(body);
  return (
    serialized.includes('HIGH_LEVEL_PLAN') ||
    serialized.includes('/deep-plan') ||
    /"high_level_mode"\s*:\s*true|"highLevelMode"\s*:\s*true/.test(serialized)
  );
}

function scenarioFor(input: string): MockRunScenario {
  if (input.includes('[approval]')) return 'approval';
  if (input.includes('[clarify]')) return 'clarify';
  if (input.includes('[hold]')) return 'hold';
  if (input.includes('[fail]')) return 'fail';
  return 'complete';
}

function inputText(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) {
    return raw
      .map((m) => (m && typeof m === 'object' ? String((m as any).content ?? '') : String(m ?? '')))
      .join('\n');
  }
  return '';
}

export async function startMockHermesGateway(
  initialOptions: MockHermesGatewayOptions = {},
): Promise<MockHermesGatewayHandle> {
  let currentOptions: MockHermesGatewayOptions = { ...initialOptions };
  const requests: RecordedGatewayRequest[] = [];
  const runsStore = new Map<string, MockGatewayRun & { listeners: Set<() => void>; finalFields: Record<string, any> }>();
  const idempotency = new Map<string, string>();
  const sessionsStore: Array<Record<string, any>> = [];
  const messagesStore = new Map<string, MockGatewaySessionMessage[]>();
  let messageCounter = 0;
  let runCounter = 0;
  const sockets = new Set<net.Socket>();
  const activeTimers = new Set<ReturnType<typeof setTimeout>>();
  const timerAbortCallbacks = new Set<() => void>();
  let closed = false;

  const gap = () => Math.max(0, currentOptions.eventGapMs ?? 25);

  const later = (ms: number, fn: () => void) => {
    const t = setTimeout(() => {
      activeTimers.delete(t);
      if (!closed) fn();
    }, ms);
    t.unref();
    activeTimers.add(t);
  };

  const waitAbortable = (ms: number, req: http.IncomingMessage): Promise<boolean> =>
    new Promise<boolean>((resolve) => {
      if (closed || ms <= 0) {
        resolve(closed);
        return;
      }
      let settled = false;
      const finish = (aborted: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(t);
        activeTimers.delete(t);
        timerAbortCallbacks.delete(abortNow);
        req.removeListener('close', onReqClose);
        resolve(aborted);
      };
      const abortNow = () => finish(true);
      const onReqClose = () => finish(true);
      const t = setTimeout(() => finish(false), ms);
      t.unref();
      activeTimers.add(t);
      timerAbortCallbacks.add(abortNow);
      req.once('close', onReqClose);
    });

  // ------------------------------------------------------------------ sessions

  const findSession = (id: string) => sessionsStore.find((r) => String(r.id) === id);

  const ensureSession = (id: string, fields: Record<string, any>) => {
    let row = findSession(id);
    if (!row) {
      row = {
        id,
        source: 'api_server',
        title: null,
        preview: null,
        started_at: nowSecs(),
        last_active: nowSecs(),
        ended_at: null,
        end_reason: null,
        message_count: 0,
        tool_call_count: 0,
        estimated_cost_usd: 0,
        pinned: false,
        ...fields,
      };
      sessionsStore.push(row);
    }
    return row;
  };

  const appendMessage = (sessionId: string, role: string, content: string, toolName?: string) => {
    const list = messagesStore.get(sessionId) ?? [];
    list.push({
      id: ++messageCounter,
      session_id: sessionId,
      role,
      content,
      timestamp: nowSecs(),
      ...(toolName ? { tool_name: toolName } : {}),
    });
    messagesStore.set(sessionId, list);
    const row = findSession(sessionId);
    if (row) {
      row.message_count = list.length;
      row.last_active = nowSecs();
      if (role === 'user' && !row.preview) row.preview = content.slice(0, 120);
    }
  };

  // ---------------------------------------------------------------------- runs

  const notify = (run: { listeners: Set<() => void> }) => {
    for (const fn of Array.from(run.listeners)) fn();
  };

  const pushEvent = (runId: string, name: string, fields: Record<string, any> = {}) => {
    const run = runsStore.get(runId);
    if (!run || run.finished) return;
    const ev: Record<string, any> = { event: name, run_id: runId, timestamp: nowSecs(), ...fields };
    ev.seq = run.events.length;
    run.events.push(ev);
    if (name === 'approval.request') {
      run.status = 'waiting_for_approval';
    } else if (name === 'approval.responded' || name === 'run.steered') {
      if (run.status === 'waiting_for_approval') run.status = 'running';
    } else if (TERMINAL_EVENTS.includes(name)) {
      run.status = name.slice('run.'.length);
      run.finalFields = { ...fields };
      run.finished = true;
      const session = findSession(run.sessionId);
      if (name === 'run.completed') {
        if (typeof fields.output === 'string' && fields.output) {
          appendMessage(run.sessionId, 'assistant', fields.output);
        }
        if (session) {
          const cost = Number(session.estimated_cost_usd ?? 0);
          session.estimated_cost_usd = Math.round((cost + 0.05) * 1e6) / 1e6;
          session.last_active = nowSecs();
        }
      }
    } else if (run.status === 'queued') {
      run.status = 'running';
    }
    notify(run);
  };

  const play = (runId: string, events: Array<[string, Record<string, any>]>) => {
    let delay = 0;
    for (const [name, fields] of events) {
      delay += gap();
      later(delay, () => pushEvent(runId, name, fields));
    }
  };

  const defaultOutput = (run: MockGatewayRun) =>
    currentOptions.responseText ||
    `Knight run ${run.runId} completed${run.sessionKey ? ` [session=${run.sessionKey}]` : ''}.`;

  const executeConfiguredMcpCall = async () => {
    if (!currentOptions.triggerMcpCall) return null;
    const { mcpUrl, toolName, args, bearerToken } = currentOptions.triggerMcpCall;
    const mcp = createMcpClient(mcpUrl, bearerToken);
    try {
      const callRes = await mcp.callTool(toolName, args);
      return {
        tool_name: toolName,
        arguments: args,
        is_error: callRes.isError,
        undo_id: callRes.undoId,
        approval_id: callRes.approvalId,
        autonomy_status: callRes.autonomyStatus,
        parsed: callRes.parsed,
        text: callRes.text,
      };
    } finally {
      await mcp.closeSession().catch(() => {});
    }
  };

  const startScript = (runId: string) => {
    const run = runsStore.get(runId);
    if (!run || run.started) return;
    run.started = true;
    const output = defaultOutput(run);
    const mid = Math.max(1, Math.floor(output.length / 2));
    switch (run.scenario) {
      case 'complete': {
        const finalStatus = (currentOptions.runStatus || 'completed').toLowerCase();
        const terminal = `run.${['failed', 'cancelled', 'interrupted'].includes(finalStatus) ? finalStatus : 'completed'}`;
        const terminalFields =
          terminal === 'run.completed'
            ? {
                completed: true,
                partial: false,
                interrupted: false,
                output,
                usage: { ...DEFAULT_USAGE },
                runtime: { provider: 'mock', model: 'hermes-mock', route_source: 'global' },
              }
            : { completed: false, partial: false, interrupted: terminal !== 'run.failed', error: `Mock run ${finalStatus}` };
        const trigger = currentOptions.triggerMcpCall;
        if (trigger) {
          const tool = `mcp__plm__${trigger.toolName}`;
          later(gap(), () => {
            pushEvent(runId, 'tool.started', {
              tool,
              preview: `${trigger.toolName} ${JSON.stringify(trigger.args).slice(0, 80)}`,
              tool_call_id: 'call_mcp_1',
            });
            void executeConfiguredMcpCall()
              .then((summary) => ({ summary, error: null as string | null }))
              .catch((err: any) => ({ summary: null, error: String(err?.message || err) }))
              .then(({ summary, error }) => {
                const preview = error
                  ? error
                  : summary?.approval_id
                    ? `awaiting approval ${summary.approval_id}`
                    : summary?.undo_id
                      ? `done (undo ${summary.undo_id})`
                      : String(summary?.text ?? 'done').slice(0, 120);
                play(runId, [
                  ['tool.completed', { tool, duration: 0.12, error: Boolean(error || summary?.is_error), tool_call_id: 'call_mcp_1', preview }],
                  ['message.delta', { delta: output.slice(0, mid) }],
                  ['message.delta', { delta: output.slice(mid) }],
                  [terminal, terminalFields],
                ]);
              });
          });
          return;
        }
        // Tools first, then the final answer streamed in two deltas (the run's `output`).
        play(runId, [
          ['tool.started', { tool: 'mcp__plm__todos_list_tasks', preview: 'todos_list_tasks {}', tool_call_id: 'call_1' }],
          ['tool.completed', { tool: 'mcp__plm__todos_list_tasks', duration: 0.21, error: false, tool_call_id: 'call_1', preview: '3 open tasks' }],
          ['message.interim', { text: 'Checked the todo list.', already_streamed: false }],
          ['message.delta', { delta: output.slice(0, mid) }],
          ['message.delta', { delta: output.slice(mid) }],
          [terminal, terminalFields],
        ]);
        return;
      }
      case 'approval':
        play(runId, [
          ['tool.started', { tool: 'terminal', preview: 'rm -rf build', tool_call_id: 'call_9' }],
          [
            'approval.request',
            {
              command: 'rm -rf build',
              description: 'Dangerous command: recursive delete',
              choices: ['once', 'session', 'always', 'deny'],
            },
          ],
        ]);
        return;
      case 'clarify':
        play(runId, [
          ['message.delta', { delta: 'One question first.' }],
          ['clarify.request', { question: 'Which list should I triage?', choices: ['inbox', 'today'] }],
        ]);
        return;
      case 'hold':
        play(runId, [
          ['message.delta', { delta: 'Searching' }],
          ['tool.started', { tool: 'web_search', preview: 'weather in Lisbon', tool_call_id: 'call_5' }],
        ]);
        return;
      case 'fail':
        play(runId, [
          ['tool.started', { tool: 'terminal', preview: 'make deploy', tool_call_id: 'call_7' }],
          ['tool.completed', { tool: 'terminal', duration: 0.4, error: true, tool_call_id: 'call_7', preview: 'exit 2' }],
          ['run.failed', { completed: false, partial: false, interrupted: false, error: 'Mock failure: deploy exited 2' }],
        ]);
        return;
      default:
        return;
    }
  };

  // ------------------------------------------------------------------ helpers

  const sendJson = (res: http.ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    for (const [k, v] of Object.entries(headers ?? {})) res.setHeader(k, v);
    res.end(JSON.stringify(body));
  };

  const errorJson = (res: http.ServerResponse, status: number, message: string, code: string) =>
    sendJson(res, status, { error: { message, type: 'invalid_request_error', code } });

  const runView = (run: MockGatewayRun & { finalFields: Record<string, any> }) => {
    const body: Record<string, any> = {
      object: 'hermes.run',
      run_id: run.runId,
      status: run.status,
      session_id: run.sessionId,
      updated_at: nowSecs(),
      ...run.finalFields,
    };
    if (run.status === 'waiting_for_approval') {
      const ev = [...run.events].reverse().find((e) => e.event === 'approval.request');
      if (ev) body.approval = ev;
    }
    return body;
  };

  // ------------------------------------------------------------------- server

  const server = http.createServer(async (req, res) => {
    const rawBody = await readRequestBody(req);
    const parsedBody = parseJsonOrString(rawBody);
    const sessionKey = firstHeader(req.headers['x-hermes-session-key']);
    const authorization = firstHeader(req.headers['authorization']);
    const idempotencyKey = firstHeader(req.headers['idempotency-key']);

    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    let route = reqUrl.pathname.replace(/\/+$/, '') || '/';
    let profile: string | null = null;
    const profileMatch = route.match(/^\/p\/([^/]+)(\/.*)?$/);
    if (profileMatch) {
      profile = decodeURIComponent(profileMatch[1]);
      route = profileMatch[2] || '/';
    }

    requests.push({
      method: req.method || 'GET',
      path: req.url || '/',
      route,
      profile,
      headers: { ...req.headers },
      sessionKey,
      authorization,
      idempotencyKey,
      body: parsedBody,
      timestamp: new Date().toISOString(),
    });

    if (currentOptions.hangMs && currentOptions.hangMs > 0) {
      const aborted = await waitAbortable(currentOptions.hangMs, req);
      if (aborted || res.writableEnded || res.destroyed) return;
    }

    if (currentOptions.failStatus && currentOptions.failStatus >= 400) {
      sendJson(res, currentOptions.failStatus, {
        error: {
          message: `Mock hermes gateway forced failure (${currentOptions.failStatus})`,
          type: 'gateway_error',
          code: currentOptions.failStatus,
        },
      });
      return;
    }

    if (profile) {
      const wanted = currentOptions.profileKeys?.[profile];
      if (wanted && authorization !== `Bearer ${wanted}`) {
        errorJson(res, 401, 'Invalid gateway API key (API_SERVER_KEY)', 'gateway_auth_failed');
        return;
      }
    }

    const method = req.method || 'GET';

    // ---------------------------------------------------------- session store
    if (route === '/api/sessions' || route.startsWith('/api/sessions/')) {
      handleSessions(method, route, reqUrl, parsedBody, sessionKey, req, res);
      return;
    }

    // `/v1` routes (tolerate `/v1/v1` and a missing `/v1`).
    const v1 = route.replace(/^\/v1\/v1(?=\/|$)/, '/v1').replace(/^(?!\/v1(?:\/|$))/, '/v1');

    // Models / health
    if (method === 'GET' && (v1 === '/v1/models' || v1 === '/v1/health' || v1 === '/v1')) {
      sendJson(res, 200, {
        object: 'list',
        status: 'ok',
        data: [
          {
            id: 'nousresearch/hermes-3-llama-3.1-70b',
            object: 'model',
            created: 1730000000,
            owned_by: 'nous-research',
          },
        ],
      });
      return;
    }

    if (method === 'POST' && v1 === '/v1/chat/completions') {
      await handleChatCompletions(parsedBody, sessionKey, res);
      return;
    }

    // ------------------------------------------------------------------ runs
    if (method === 'POST' && v1 === '/v1/runs') {
      const body = parsedBody && typeof parsedBody === 'object' ? parsedBody : null;
      if (!body) {
        errorJson(res, 400, 'Invalid JSON', 'invalid_json');
        return;
      }
      if (idempotencyKey && idempotency.has(idempotencyKey)) {
        const runId = idempotency.get(idempotencyKey)!;
        const status = runsStore.get(runId)?.status ?? 'queued';
        sendJson(res, 202, { run_id: runId, status, replayed: true }, { 'Idempotency-Replayed': 'true' });
        return;
      }
      if (currentOptions.capacityFull) {
        sendJson(
          res,
          429,
          {
            error: {
              message: 'Too many concurrent runs (max 1)',
              type: 'rate_limit_error',
              code: 'rate_limit_exceeded',
            },
          },
          { 'Retry-After': '1' },
        );
        return;
      }
      const input = inputText(body.input);
      if (!input.trim()) {
        errorJson(res, 400, "Missing 'input'", 'missing_input');
        return;
      }
      const n = runCounter++;
      const runId = `run_${crypto.randomUUID().replace(/-/g, '')}`;
      const sessionId =
        typeof body.session_id === 'string' && body.session_id.trim()
          ? body.session_id.trim()
          : `api_${Math.floor(nowSecs())}_${n.toString(16).padStart(8, '0')}`;
      ensureSession(sessionId, { source: 'api_server', preview: input.slice(0, 120), estimated_cost_usd: 0.1 });
      appendMessage(sessionId, 'user', input);
      runsStore.set(runId, {
        runId,
        profile,
        status: 'queued',
        sessionId,
        input,
        instructions: typeof body.instructions === 'string' ? body.instructions : undefined,
        sessionKey,
        idempotencyKey,
        scenario: scenarioFor(input),
        events: [],
        finished: false,
        started: false,
        steers: [],
        approvals: [],
        clarifications: [],
        createdAt: new Date().toISOString(),
        listeners: new Set(),
        finalFields: {},
      });
      if (idempotencyKey) idempotency.set(idempotencyKey, runId);
      sendJson(res, 202, { run_id: runId, status: 'started', replayed: false });
      return;
    }

    const eventsMatch = v1.match(/^\/v1\/runs\/([^/]+)\/events$/);
    if (method === 'GET' && eventsMatch) {
      const runId = decodeURIComponent(eventsMatch[1]);
      const run = runsStore.get(runId);
      if (!run) {
        errorJson(res, 404, `Run not found: ${runId}`, 'run_not_found');
        return;
      }
      const lastRaw = firstHeader(req.headers['last-event-id']) ?? reqUrl.searchParams.get('last_seq') ?? '';
      const lastSeq = Number.isFinite(Number.parseInt(lastRaw, 10)) ? Number.parseInt(lastRaw, 10) : -1;
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.write(': open\n\n');
      let next = Math.max(0, lastSeq + 1);
      let done = false;
      const pump = () => {
        if (done || res.writableEnded || res.destroyed) return;
        while (next < run.events.length) {
          const ev = run.events[next++];
          res.write(`id: ${ev.seq}\ndata: ${JSON.stringify(ev)}\n\n`);
        }
        if (run.finished) {
          done = true;
          run.listeners.delete(pump);
          res.end(': stream closed\n\n');
        }
      };
      run.listeners.add(pump);
      req.on('close', () => {
        done = true;
        run.listeners.delete(pump);
      });
      pump();
      startScript(runId);
      return;
    }

    const getMatch = v1.match(/^\/v1\/runs\/([^/]+)$/);
    if (method === 'GET' && getMatch) {
      const runId = decodeURIComponent(getMatch[1]);
      const run = runsStore.get(runId);
      if (!run) {
        errorJson(res, 404, `Run not found: ${runId}`, 'run_not_found');
        return;
      }
      sendJson(res, 200, runView(run));
      return;
    }

    const controlMatch = v1.match(/^\/v1\/runs\/([^/]+)\/(stop|steer|approval|clarify)$/);
    if (method === 'POST' && controlMatch) {
      const runId = decodeURIComponent(controlMatch[1]);
      const action = controlMatch[2];
      const run = runsStore.get(runId);
      if (!run) {
        errorJson(res, 404, `Run not found: ${runId}`, 'run_not_found');
        return;
      }
      const body = parsedBody && typeof parsedBody === 'object' ? parsedBody : {};
      if (action === 'stop') {
        if (run.finished) {
          sendJson(res, 200, { run_id: runId, status: run.status });
          return;
        }
        run.status = 'stopping';
        notify(run);
        play(runId, [['run.cancelled', { completed: false, partial: false, interrupted: true }]]);
        sendJson(res, 200, { run_id: runId, status: 'stopping' });
        return;
      }
      if (action === 'steer') {
        if (run.status !== 'running') {
          errorJson(res, 409, `Run is not currently accepting steer input: ${runId}`, 'run_not_accepting_steer');
          return;
        }
        const message = String(body.message ?? '');
        run.steers.push(message);
        pushEvent(runId, 'run.steered', { accepted: true });
        sendJson(res, 200, { object: 'hermes.run.steer', run_id: runId, accepted: true });
        return;
      }
      if (action === 'approval') {
        if (run.status !== 'waiting_for_approval') {
          errorJson(res, 409, `Run has no pending approval: ${runId}`, 'approval_not_pending');
          return;
        }
        const choice = String(body.choice ?? '');
        run.approvals.push(choice);
        pushEvent(runId, 'approval.responded', { choice, resolved: 1 });
        if (run.scenario === 'approval') {
          if (choice === 'deny') {
            play(runId, [['run.failed', { completed: false, partial: false, interrupted: false, error: 'Command denied' }]]);
          } else {
            play(runId, [
              ['tool.completed', { tool: 'terminal', duration: 0.05, error: false, tool_call_id: 'call_9', preview: 'removed' }],
              [
                'run.completed',
                {
                  completed: true,
                  partial: false,
                  interrupted: false,
                  output: currentOptions.responseText || 'Cleaned.',
                  usage: { input_tokens: 500, output_tokens: 100, total_tokens: 600 },
                },
              ],
            ]);
          }
        }
        sendJson(res, 200, { object: 'hermes.run.approval_response', run_id: runId, choice, resolved: 1 });
        return;
      }
      // clarify
      const answer = String(body.answer ?? '');
      run.clarifications.push(answer);
      pushEvent(runId, 'clarify.responded', { answer });
      if (run.scenario === 'clarify') {
        play(runId, [
          [
            'run.completed',
            {
              completed: true,
              partial: false,
              interrupted: false,
              output: currentOptions.responseText || `Triaged the ${answer} list.`,
              usage: { input_tokens: 400, output_tokens: 80, total_tokens: 480 },
            },
          ],
        ]);
      }
      sendJson(res, 200, { run_id: runId, answered: true, answer });
      return;
    }

    errorJson(res, 404, `Not found: ${req.url}`, 'not_found');
  });

  async function handleChatCompletions(parsedBody: any, sessionKey: string | undefined, res: http.ServerResponse) {
    let mcpSummary: any = null;
    if (currentOptions.triggerMcpCall) {
      try {
        mcpSummary = await executeConfiguredMcpCall();
      } catch (err: any) {
        mcpSummary = { error: String(err?.message || err) };
      }
    }

    const includeThinking = detectHighLevelThinking(currentOptions, parsedBody);
    const model =
      (parsedBody && typeof parsedBody === 'object' && parsedBody.model) ||
      'nousresearch/hermes-3-llama-3.1-70b';
    const completionId = `chatcmpl-${crypto.randomUUID().slice(0, 12)}`;
    const created = Math.floor(Date.now() / 1000);

    const userPromptSnippet =
      parsedBody && typeof parsedBody === 'object' && Array.isArray(parsedBody.messages)
        ? String(parsedBody.messages[parsedBody.messages.length - 1]?.content ?? '').slice(0, 120)
        : '';
    const baseReply =
      currentOptions.responseText ||
      `HERMES mock response${sessionKey ? ` [session=${sessionKey}]` : ''}${userPromptSnippet ? `: ${userPromptSnippet}` : '.'}` +
        (mcpSummary
          ? ` [mcp=${mcpSummary.tool_name}${mcpSummary.undo_id ? ` undo=${mcpSummary.undo_id}` : ''}${mcpSummary.approval_id ? ` approval=${mcpSummary.approval_id}` : ''}]`
          : '');

    const thinkingBlock = includeThinking
      ? '<thinking>Analyzing multi-horizon constraints, OKR dependencies, and Life Ops state.</thinking>\n\n'
      : '';

    const isStream = Boolean(parsedBody && typeof parsedBody === 'object' && parsedBody.stream);
    if (isStream) {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      if (sessionKey) res.setHeader('X-Hermes-Session-Key', sessionKey);

      const writeChunk = (delta: Record<string, any>, finishReason: string | null = null, extra?: Record<string, any>) => {
        const frame = {
          id: completionId,
          object: 'chat.completion.chunk',
          created,
          model,
          ...(sessionKey ? { session_key: sessionKey } : {}),
          ...(mcpSummary ? { mcp_call: mcpSummary } : {}),
          choices: [{ index: 0, delta, finish_reason: finishReason }],
          ...(extra || {}),
        };
        res.write(`data: ${JSON.stringify(frame)}\n\n`);
      };

      writeChunk({ role: 'assistant', content: '' });
      if (includeThinking) {
        writeChunk({ content: '<thinking>Analyzing multi-horizon constraints, ' });
        writeChunk({ content: 'OKR dependencies, and Life Ops state.</thinking>\n\n' });
      }
      const mid = Math.max(1, Math.floor(baseReply.length / 2));
      writeChunk({ content: baseReply.slice(0, mid) });
      if (mid < baseReply.length) writeChunk({ content: baseReply.slice(mid) });
      writeChunk({}, 'stop', { usage: { prompt_tokens: 128, completion_tokens: 64, total_tokens: 192 } });
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    sendJson(
      res,
      200,
      {
        id: completionId,
        object: 'chat.completion',
        created,
        model,
        session_key: sessionKey ?? null,
        mcp_call: mcpSummary,
        choices: [
          { index: 0, message: { role: 'assistant', content: `${thinkingBlock}${baseReply}` }, finish_reason: 'stop' },
        ],
        usage: { prompt_tokens: 128, completion_tokens: 64, total_tokens: 192 },
      },
      sessionKey ? { 'X-Hermes-Session-Key': sessionKey } : undefined,
    );
  }

  function handleSessions(
    method: string,
    route: string,
    reqUrl: URL,
    parsedBody: any,
    sessionKey: string | undefined,
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ) {
    const body = parsedBody && typeof parsedBody === 'object' ? parsedBody : {};
    if (route === '/api/sessions') {
      if (method === 'GET') {
        const limit = Number.parseInt(reqUrl.searchParams.get('limit') ?? '50', 10) || 50;
        const offset = Number.parseInt(reqUrl.searchParams.get('offset') ?? '0', 10) || 0;
        const source = reqUrl.searchParams.get('source');
        const rows = sessionsStore
          .filter((r) => !source || r.source === source)
          .slice()
          .sort((a, b) => Number(b.last_active ?? 0) - Number(a.last_active ?? 0));
        sendJson(res, 200, {
          object: 'list',
          data: rows.slice(offset, offset + limit),
          limit,
          offset,
          has_more: offset + limit < rows.length,
        });
        return;
      }
      if (method === 'POST') {
        const id =
          typeof body.id === 'string' && body.id.trim()
            ? body.id.trim()
            : `api_${Math.floor(nowSecs())}_${crypto.randomUUID().slice(0, 8)}`;
        if (findSession(id)) {
          errorJson(res, 409, `Session exists: ${id}`, 'session_exists');
          return;
        }
        const row = ensureSession(id, {
          source: typeof body.source === 'string' ? body.source : 'api_server',
          title: body.title ?? null,
        });
        sendJson(res, 201, { object: 'hermes.session', session: row });
        return;
      }
      errorJson(res, 405, 'Method not allowed', 'method_not_allowed');
      return;
    }

    const m = route.match(/^\/api\/sessions\/([^/]+)(?:\/(messages|fork|chat\/stream|chat))?$/);
    if (!m) {
      errorJson(res, 404, `Not found: ${route}`, 'not_found');
      return;
    }
    const id = decodeURIComponent(m[1]);
    const sub = m[2] ?? '';
    const row = findSession(id);
    if (!row) {
      errorJson(res, 404, `Session not found: ${id}`, 'session_not_found');
      return;
    }

    if (sub === '') {
      if (method === 'GET') {
        sendJson(res, 200, { object: 'hermes.session', session: row });
        return;
      }
      if (method === 'PATCH') {
        if ('title' in body) row.title = body.title;
        sendJson(res, 200, { object: 'hermes.session', session: row });
        return;
      }
      if (method === 'DELETE') {
        const idx = sessionsStore.indexOf(row);
        sessionsStore.splice(idx, 1);
        messagesStore.delete(id);
        sendJson(res, 200, { object: 'hermes.session.deleted', id, deleted: true });
        return;
      }
      errorJson(res, 405, 'Method not allowed', 'method_not_allowed');
      return;
    }

    if (sub === 'messages' && method === 'GET') {
      const list = messagesStore.get(id) ?? [];
      sendJson(res, 200, {
        object: 'list',
        session_id: id,
        data: list,
        pagination: { limit: 500, offset: 0, order: reqUrl.searchParams.get('order') ?? 'oldest', returned: list.length },
      });
      return;
    }

    if (sub === 'fork' && method === 'POST') {
      const forkId = typeof body.id === 'string' && body.id.trim() ? body.id.trim() : `${id}_fork_${crypto.randomUUID().slice(0, 6)}`;
      const fork = ensureSession(forkId, {
        source: 'api_server',
        parent_session_id: id,
        title: typeof body.title === 'string' ? body.title : `${row.title ?? 'session'} fork`,
      });
      for (const msg of messagesStore.get(id) ?? []) appendMessage(forkId, msg.role, msg.content);
      sendJson(res, 201, { object: 'hermes.session', session: fork });
      return;
    }

    if ((sub === 'chat/stream' || sub === 'chat') && method === 'POST') {
      const message = String(body.message ?? body.input ?? body.content ?? '');
      appendMessage(id, 'user', message);
      const reply = currentOptions.responseText || 'Hello from the gateway.';
      const runId = `run_chat_${crypto.randomUUID().slice(0, 8)}`;
      const msgId = `msg_${crypto.randomUUID().slice(0, 8)}`;
      const mid = Math.max(1, Math.floor(reply.length / 2));
      const frames: Array<[string, Record<string, any>]> = [
        ['run.started', { session_id: id, run_id: runId, user_message: { role: 'user', content: message } }],
        ['message.started', { session_id: id, message: { id: msgId, role: 'assistant' } }],
        ['assistant.delta', { session_id: id, message_id: msgId, delta: reply.slice(0, mid) }],
        ['assistant.delta', { session_id: id, message_id: msgId, delta: reply.slice(mid) }],
        ['assistant.completed', { session_id: id, message_id: msgId, content: reply, completed: true }],
        ['run.completed', { session_id: id, run_id: runId, message_id: msgId, completed: true, usage: { input_tokens: 10, output_tokens: 5 } }],
        ['done', {}],
      ];
      appendMessage(id, 'assistant', reply);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      if (sessionKey) res.setHeader('X-Hermes-Session-Key', sessionKey);
      for (const [name, data] of frames) res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
      res.end();
      return;
    }

    void req;
    errorJson(res, 405, 'Method not allowed', 'method_not_allowed');
  }

  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
  });

  const host = '127.0.0.1';
  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => {
      server.removeListener('error', reject);
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to bind mock hermes gateway'));
        return;
      }
      resolve(addr.port);
    });
  });

  const url = `http://${host}:${port}`;
  const baseV1Url = `${url}/v1`;

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    for (const abortFn of Array.from(timerAbortCallbacks)) abortFn();
    for (const t of Array.from(activeTimers)) clearTimeout(t);
    activeTimers.clear();
    for (const sock of Array.from(sockets)) sock.destroy();
    sockets.clear();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };

  const snapshotRun = (r: MockGatewayRun & { listeners: Set<() => void>; finalFields: Record<string, any> }): MockGatewayRun => {
    const { listeners: _l, finalFields: _f, ...rest } = r;
    return { ...rest, events: [...r.events], steers: [...r.steers], approvals: [...r.approvals], clarifications: [...r.clarifications] };
  };

  const requestsTo = (method: string, route: string | RegExp) =>
    requests.filter(
      (r) => r.method === method && (typeof route === 'string' ? r.route === route : route.test(r.route)),
    );

  return {
    host,
    port,
    url,
    baseV1Url,
    requests,
    setOptions: (next: Partial<MockHermesGatewayOptions>) => {
      currentOptions = { ...currentOptions, ...next };
    },
    clearRequests: () => {
      requests.length = 0;
    },
    requestsTo,
    waitForRequest: async (predicate, timeoutMs = 10_000) => {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const hit = requests.find(predicate);
        if (hit) return hit;
        if (Date.now() > deadline) {
          throw new Error(
            `Mock gateway: no matching request within ${timeoutMs}ms (saw: ${requests
              .map((r) => `${r.method} ${r.path}`)
              .slice(-15)
              .join(', ')})`,
          );
        }
        await new Promise((r) => setTimeout(r, 50));
      }
    },
    runs: () => Array.from(runsStore.values()).map(snapshotRun),
    getRun: (runId: string) => {
      const r = runsStore.get(runId);
      return r ? snapshotRun(r) : undefined;
    },
    pushRunEvent: (runId: string, name: string, fields: Record<string, any> = {}) => pushEvent(runId, name, fields),
    completeRun: (runId, fields = {}) =>
      pushEvent(runId, 'run.completed', {
        completed: true,
        partial: false,
        interrupted: false,
        output: fields.output ?? `Run ${runId} completed.`,
        usage: fields.usage ?? { ...DEFAULT_USAGE },
      }),
    addSession: (row, messages = []) => {
      const id = String(row.id ?? `api_${Math.floor(nowSecs())}_${crypto.randomUUID().slice(0, 8)}`);
      ensureSession(id, { ...row, id });
      for (const msg of messages) appendMessage(id, msg.role, msg.content);
      const stored = findSession(id);
      if (stored && row.last_active !== undefined) stored.last_active = row.last_active;
    },
    sessions: () => sessionsStore.map((r) => ({ ...r })),
    sessionMessages: (sessionId: string) => [...(messagesStore.get(sessionId) ?? [])],
    close,
  };
}
