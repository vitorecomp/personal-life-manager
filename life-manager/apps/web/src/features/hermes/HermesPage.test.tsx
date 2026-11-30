import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { PrivacyMaskProvider } from '@hermes/ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HermesPage } from './HermesPage';
import { useAppStore } from '../../shared/store/appStore';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function sseFrame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function sseResponse(frames: Array<[string, unknown]>): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(frames.map(([e, d]) => sseFrame(e, d)).join('')));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

/** A chat stream the test feeds frame by frame. */
function controlledSse() {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
      },
    }),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  );
  return {
    response,
    push: (event: string, data: unknown) => controller.enqueue(encoder.encode(sseFrame(event, data))),
    close: () => controller.close(),
  };
}

type Call = { url: string; method: string; body?: any };
type Handler = (url: string, method: string, body: any) => Response | Promise<Response> | undefined;

function installFetch(handler: Handler): Call[] {
  const calls: Call[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : (input as Request).url;
    const method = (init?.method ?? 'GET').toUpperCase();
    let body: any;
    try {
      body = init?.body ? JSON.parse(String(init.body)) : undefined;
    } catch {
      body = init?.body;
    }
    calls.push({ url, method, body });
    return (await handler(url, method, body)) ?? jsonResponse([]);
  });
  return calls;
}

const nowIso = new Date().toISOString();

const GW_SESSIONS = [
  {
    id: 'api_1',
    source: 'api_server',
    title: 'Weekly plan',
    preview: 'Plan my week',
    last_active: nowIso,
    message_count: 2,
    pinned: false,
    archived: false,
  },
  {
    id: 'tg_1',
    source: 'telegram',
    title: 'Groceries from Telegram',
    preview: 'milk and eggs',
    last_active: nowIso,
    message_count: 6,
    pinned: true,
    archived: false,
  },
  {
    id: 'cli_1',
    source: 'cli',
    title: 'Terminal debugging',
    preview: 'cargo test fails',
    last_active: nowIso,
    message_count: 10,
    pinned: false,
    archived: false,
    owner_agent_slug: 'sir-chronos',
  },
];

const API_1_MESSAGES = [
  { id: 1, role: 'user', content: 'Plan my week', timestamp: 1764500000 },
  { id: 2, role: 'assistant', content: 'Monday: deep work on `01-inbox/okr-plan.md`.', timestamp: 1764500005 },
];

/** Gateway list / detail / messages, the legacy archive and health; `extra` runs first. */
function gatewayRoutes(extra: Handler = () => undefined, opts: { legacy?: unknown[] } = {}): Handler {
  return (url, method, body) => {
    const custom = extra(url, method, body);
    if (custom) return custom;
    const parsed = new URL(url, 'http://localhost');
    const path = parsed.pathname;
    if (path === '/api/hermes/gateway/sessions' && method === 'GET') {
      const source = parsed.searchParams.get('source');
      const data = source ? GW_SESSIONS.filter((s) => s.source === source) : GW_SESSIONS;
      return jsonResponse({ data, limit: 100, offset: 0, has_more: false, gateway_online: true });
    }
    const detail = path.match(/^\/api\/hermes\/gateway\/sessions\/([^/]+)$/);
    if (detail && method === 'GET') {
      const found = GW_SESSIONS.find((s) => s.id === decodeURIComponent(detail[1]!));
      return found ? jsonResponse(found) : jsonResponse({ error: 'not_found', message: 'Session not found' }, 404);
    }
    if (path === '/api/hermes/gateway/sessions/api_1/messages') {
      return jsonResponse({ object: 'list', session_id: 'api_1', data: API_1_MESSAGES });
    }
    if (path.endsWith('/messages')) return jsonResponse({ data: [] });
    if (path === '/api/hermes/sessions' && method === 'GET') return jsonResponse(opts.legacy ?? []);
    if (path === '/api/hermes/health') return jsonResponse({ status: 'ok', hermes_gateway: 'online' });
    return undefined;
  };
}

function renderHermesPage(opts: { masked?: boolean } = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <PrivacyMaskProvider masked={opts.masked ?? false} storageKey={null}>
      <QueryClientProvider client={queryClient}>
        <HermesPage />
      </QueryClientProvider>
    </PrivacyMaskProvider>,
  );
}

describe('HermesPage — gateway sessions, live streaming, legacy archive', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/hermes');
    useAppStore.setState({ activeSessionKey: 'hermes-primary-session', isAssistantStreaming: false });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('lists sessions from every source with badges, filters by source / activity, opens ?session=, renames, pins and creates (Cmd+Shift+O)', async () => {
    window.history.replaceState(null, '', '/hermes?session=api_1');
    const calls = installFetch(
      gatewayRoutes((url, method, body) => {
        if (url === '/api/hermes/gateway/sessions/api_1' && method === 'PATCH') {
          return jsonResponse({ ...GW_SESSIONS[0], ...body });
        }
        if (url === '/api/hermes/gateway/sessions' && method === 'POST') {
          return jsonResponse({ id: 'api_new', source: 'api_server', pinned: false, archived: false }, 201);
        }
        return undefined;
      }),
    );

    renderHermesPage();

    // All three sources, each with its badge; the knight owner tag on the CLI one.
    expect(await screen.findByTestId('hermes-session-item-api_1')).toBeTruthy();
    expect(screen.getByTestId('hermes-session-source-api_1').textContent).toBe('WEB/API');
    expect(screen.getByTestId('hermes-session-source-tg_1').textContent).toBe('TELEGRAM');
    expect(screen.getByTestId('hermes-session-source-cli_1').textContent).toBe('CLI');
    expect(screen.getByTestId('hermes-session-item-cli_1').textContent).toContain('KNIGHT // sir-chronos');
    expect(screen.getByTestId('hermes-session-group-pinned').textContent).toContain('Groceries from Telegram');

    // Deep link: the transcript of api_1 comes from the gateway.
    await waitFor(() => {
      expect(screen.getByTestId('hermes-turn-0').textContent).toContain('Plan my week');
    });
    expect(screen.getByTestId('hermes-active-session-key').textContent).toContain('api_1');
    expect(screen.getByTestId('hermes-active-source').textContent).toBe('WEB/API');

    // Source filter: ?source=telegram, only the Telegram session stays.
    fireEvent.click(screen.getByTestId('hermes-source-filter-telegram'));
    await waitFor(() => {
      expect(calls.some((c) => c.url.includes('/api/hermes/gateway/sessions?source=telegram'))).toBe(true);
      expect(screen.queryByTestId('hermes-session-item-api_1')).toBeNull();
      expect(screen.getByTestId('hermes-session-item-tg_1')).toBeTruthy();
    });
    expect(screen.getByTestId('hermes-source-filter-telegram').getAttribute('aria-pressed')).toBe('true');
    // The chips keep every source seen, not just the selected one.
    expect(screen.getByTestId('hermes-source-filter-cli')).toBeTruthy();

    fireEvent.click(screen.getByTestId('hermes-source-filter-all'));
    expect(await screen.findByTestId('hermes-session-item-api_1')).toBeTruthy();

    fireEvent.click(screen.getByTestId('hermes-active-filter'));
    await waitFor(() => {
      expect(calls.some((c) => c.url.includes('active_minutes=60'))).toBe(true);
    });
    fireEvent.click(screen.getByTestId('hermes-active-filter'));

    // Client-side search over title / preview.
    fireEvent.change(screen.getByTestId('hermes-session-search'), { target: { value: 'cargo' } });
    await waitFor(() => {
      expect(screen.queryByTestId('hermes-session-item-tg_1')).toBeNull();
    });
    expect(screen.getByTestId('hermes-session-item-cli_1')).toBeTruthy();
    fireEvent.change(screen.getByTestId('hermes-session-search'), { target: { value: '' } });

    // Rename (title -> gateway) and pin (session_meta) go through PATCH.
    fireEvent.click(await screen.findByTestId('hermes-session-rename-api_1'));
    fireEvent.change(screen.getByTestId('hermes-rename-input-api_1'), { target: { value: 'Week 49 plan' } });
    fireEvent.click(screen.getByTestId('hermes-rename-save-api_1'));
    await waitFor(() => {
      expect(
        calls.some((c) => c.url === '/api/hermes/gateway/sessions/api_1' && c.method === 'PATCH' && c.body?.title === 'Week 49 plan'),
      ).toBe(true);
    });
    fireEvent.click(screen.getByTestId('hermes-session-pin-api_1'));
    await waitFor(() => {
      expect(
        calls.some((c) => c.url === '/api/hermes/gateway/sessions/api_1' && c.method === 'PATCH' && c.body?.pinned === true),
      ).toBe(true);
    });

    // Cmd+Shift+O creates a gateway session and selects it.
    fireEvent.keyDown(window, { key: 'O', ctrlKey: true, shiftKey: true });
    await waitFor(() => {
      expect(
        calls.some((c) => c.url === '/api/hermes/gateway/sessions' && c.method === 'POST' && c.body?.origin === 'hermes_view'),
      ).toBe(true);
      expect(window.location.search).toBe('?session=api_new');
    });
  });

  it('masks session titles and previews under the privacy mask', async () => {
    installFetch(
      gatewayRoutes(undefined, {
        legacy: [{ session_key: 'sess_old', title: 'Secret legacy chat', origin: 'hermes_view', messages_json: [] }],
      }),
    );
    renderHermesPage({ masked: true });

    const row = await screen.findByTestId('hermes-session-item-api_1');
    expect(row.textContent).toContain('[MASKED]');
    expect(row.textContent).not.toContain('Weekly plan');
    expect(screen.getByTestId('hermes-session-preview-api_1').textContent).toBe('••••••');
    fireEvent.click(screen.getByTestId('hermes-legacy-toggle'));
    const legacyRow = await screen.findByTestId('hermes-legacy-item-sess_old');
    expect(legacyRow.textContent).not.toContain('Secret legacy chat');
  });

  it('streams a reply live: deltas, collapsed reasoning and commentary, tool lines, a read-only approval, then the stored transcript', async () => {
    window.history.replaceState(null, '', '/hermes?session=api_1');
    const sse = controlledSse();
    let stored = false;
    const calls = installFetch(
      gatewayRoutes((url, method) => {
        if (url === '/api/hermes/gateway/sessions/api_1/chat/stream' && method === 'POST') return sse.response;
        if (url === '/api/hermes/gateway/sessions/api_1/messages' && stored) {
          return jsonResponse({
            data: [
              ...API_1_MESSAGES,
              { id: 3, role: 'user', content: 'How many todos?' },
              { id: 4, role: 'assistant', content: 'You have 2 open todos (stored).' },
            ],
          });
        }
        return undefined;
      }),
    );

    renderHermesPage();
    await waitFor(() => expect(screen.getByTestId('hermes-turn-1').textContent).toContain('Monday'));

    const composer = screen.getByTestId('hermes-composer') as HTMLTextAreaElement;
    const sendBtn = screen.getByTestId('hermes-send-btn') as HTMLButtonElement;
    expect(sendBtn.disabled).toBe(true);
    fireEvent.keyDown(composer, { key: 'Enter', shiftKey: false });
    expect(calls.some((c) => c.url.endsWith('/chat/stream'))).toBe(false);

    fireEvent.change(composer, { target: { value: 'How many todos?' } });
    fireEvent.click(sendBtn);

    await waitFor(() => {
      expect(
        calls.some((c) => c.url === '/api/hermes/gateway/sessions/api_1/chat/stream' && c.body?.message === 'How many todos?'),
      ).toBe(true);
    });
    expect(screen.getByTestId('hermes-pending-user-turn').textContent).toContain('How many todos?');

    sse.push('run.started', { session_id: 'api_1', run_id: 'run_42', seq: 1 });
    sse.push('message.started', { message: { id: 'msg_1', role: 'assistant' }, seq: 2 });
    sse.push('tool.progress', { tool_name: '_thinking', delta: 'Count the open todos.', seq: 3 });
    sse.push('assistant.delta', { delta: 'You have ', seq: 4 });

    // The first delta is on screen while the stream is still open.
    await waitFor(() => {
      expect(screen.getByTestId('hermes-live-reply').textContent).toContain('You have');
    });
    expect(screen.getByTestId('hermes-live-phase').textContent).toBe('SSE_ACTIVE');
    expect(screen.getByTestId('hermes-stop-btn')).toBeTruthy();
    const live = screen.getByTestId('hermes-live-assistant-turn');
    const reasoning = within(live).getByTestId('hermes-thinking-block') as HTMLDetailsElement;
    expect(reasoning.open).toBe(false);
    expect(reasoning.textContent).toContain('Count the open todos.');

    sse.push('tool.started', { tool_name: 'mcp__plm__todos_list', preview: 'Listing open todos', args: { status: 'open' } });
    await waitFor(() => {
      expect(screen.getByTestId('hermes-live-tool-line').getAttribute('data-status')).toBe('running');
    });
    sse.push('tool.completed', { tool_name: 'mcp__plm__todos_list', preview: '2 open' });
    sse.push('assistant.commentary', { text: 'Checked your list first.', already_streamed: false });
    sse.push('approval.request', {
      run_id: 'run_42',
      command: 'rm -rf ~/scratch',
      description: 'Dangerous command',
      choices: ['once', 'session', 'deny'],
    });
    sse.push('assistant.delta', { delta: '2 open todos.' });

    await waitFor(() => {
      expect(screen.getByTestId('hermes-live-tool-line').getAttribute('data-status')).toBe('completed');
      expect(screen.getByTestId('hermes-live-reply').textContent).toContain('You have 2 open todos.');
    });
    const commentary = screen.getByTestId('hermes-commentary-block') as HTMLDetailsElement;
    expect(commentary.open).toBe(false);
    expect(commentary.textContent).toContain('Checked your list first.');
    const approval = screen.getByTestId('hermes-gateway-approval');
    expect(approval.textContent).toContain('rm -rf ~/scratch');
    expect((screen.getByTestId('hermes-gateway-approval-choice-once') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('hermes-gateway-approval-note').textContent).toContain('Read-only');

    stored = true;
    sse.push('assistant.completed', { content: 'You have 2 open todos.' });
    sse.push('run.completed', { usage: { input_tokens: 90, output_tokens: 12, total_tokens: 102 } });
    sse.push('done', {});
    sse.close();

    // Once stored, the transcript replaces the live turn (no duplicate bubbles).
    await waitFor(() => {
      expect(screen.queryByTestId('hermes-live-assistant-turn')).toBeNull();
      expect(screen.getByTestId('hermes-turn-3').textContent).toContain('You have 2 open todos (stored).');
    });
    expect(screen.queryByTestId('hermes-pending-user-turn')).toBeNull();
    expect(useAppStore.getState().isAssistantStreaming).toBe(false);
  });

  it('creates a gateway session when sending from a fresh chat', async () => {
    const calls = installFetch(
      gatewayRoutes((url, method) => {
        if (url === '/api/hermes/gateway/sessions' && method === 'POST') {
          return jsonResponse({ id: 'api_fresh', source: 'api_server', pinned: false, archived: false }, 201);
        }
        if (url === '/api/hermes/gateway/sessions/api_fresh/chat/stream' && method === 'POST') {
          return sseResponse([
            ['run.started', { run_id: 'run_1' }],
            ['assistant.delta', { delta: 'Hi there.' }],
            ['assistant.completed', { content: 'Hi there.' }],
            ['run.completed', {}],
            ['done', {}],
          ]);
        }
        return undefined;
      }),
    );
    renderHermesPage();
    expect(await screen.findByTestId('hermes-transcript-empty')).toBeTruthy();
    expect(screen.getByTestId('hermes-active-session-key').textContent).toContain('NEW CHAT');

    fireEvent.change(screen.getByTestId('hermes-composer'), { target: { value: 'Hello' } });
    fireEvent.click(screen.getByTestId('hermes-send-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('hermes-live-reply').textContent).toContain('Hi there.');
    });
    const createIdx = calls.findIndex((c) => c.url === '/api/hermes/gateway/sessions' && c.method === 'POST');
    const streamIdx = calls.findIndex((c) => c.url === '/api/hermes/gateway/sessions/api_fresh/chat/stream');
    expect(createIdx).toBeGreaterThanOrEqual(0);
    expect(streamIdx).toBeGreaterThan(createIdx);
    expect(window.location.search).toBe('?session=api_fresh');
  });

  it('opens legacy sessions read-only (no composer, no fork, no chat) and resolves old ?session= links to them', async () => {
    window.history.replaceState(null, '', '/hermes?session=sess_old');
    const legacy = [
      {
        session_key: 'sess_old',
        title: 'Old local chat',
        origin: 'frieren_popover',
        pinned: false,
        archived: false,
        created_at: nowIso,
        updated_at: nowIso,
        messages_json: [
          { id: 'm1', role: 'user', content: 'Legacy question' },
          { id: 'm2', role: 'assistant', content: 'Legacy answer', thinking: 'old trace' },
        ],
      },
    ];
    const calls = installFetch(
      gatewayRoutes(
        (url) => {
          if (url === '/api/hermes/sessions/sess_old') return jsonResponse(legacy[0]);
          return undefined;
        },
        { legacy },
      ),
    );

    renderHermesPage();

    // The gateway answers 404 for sess_old: the link falls back to the legacy archive.
    expect(await screen.findByTestId('hermes-legacy-readonly-banner')).toBeTruthy();
    await waitFor(() => expect(window.location.search).toBe('?legacy=sess_old'));
    await waitFor(() => {
      expect(screen.getByTestId('hermes-transcript').textContent).toContain('Legacy answer');
    });
    expect(screen.getByTestId('hermes-legacy-item-sess_old')).toBeTruthy();
    expect(screen.getByTestId('hermes-active-session-key').textContent).toContain('LEGACY: sess_old');

    const composer = screen.getByTestId('hermes-composer') as HTMLTextAreaElement;
    expect(composer.disabled).toBe(true);
    expect((screen.getByTestId('hermes-send-btn') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('hermes-composer-disabled-note')).toBeTruthy();
    expect(screen.queryByTestId('hermes-fork-turn-0')).toBeNull();
    expect(screen.queryByTestId('hermes-fork-session')).toBeNull();
    fireEvent.keyDown(composer, { key: 'Enter' });
    expect(calls.some((c) => c.url.includes('chat/stream'))).toBe(false);

    // Back to a gateway session from the rail.
    fireEvent.click(within(screen.getByTestId('hermes-session-item-api_1')).getByRole('button', { name: /Weekly plan/ }));
    await waitFor(() => {
      expect(screen.queryByTestId('hermes-legacy-readonly-banner')).toBeNull();
      expect(window.location.search).toBe('?session=api_1');
    });
    expect((screen.getByTestId('hermes-composer') as HTMLTextAreaElement).disabled).toBe(false);
  });

  it('forks the open session through the gateway and confirms before deleting', async () => {
    window.history.replaceState(null, '', '/hermes?session=api_1');
    const calls = installFetch(
      gatewayRoutes((url, method) => {
        if (url === '/api/hermes/gateway/sessions/api_1/fork' && method === 'POST') {
          return jsonResponse(
            { id: 'api_1_fork', source: 'api_server', title: 'Weekly plan fork', parent_session_id: 'api_1', pinned: false, archived: false },
            201,
          );
        }
        if (url === '/api/hermes/gateway/sessions/cli_1' && method === 'DELETE') {
          return jsonResponse({ id: 'cli_1', deleted: true });
        }
        return undefined;
      }),
    );
    renderHermesPage();

    fireEvent.click(await screen.findByTestId('hermes-fork-session'));
    await waitFor(() => {
      expect(calls.some((c) => c.url === '/api/hermes/gateway/sessions/api_1/fork' && c.method === 'POST')).toBe(true);
      expect(window.location.search).toBe('?session=api_1_fork');
    });
    expect(screen.getByTestId('hermes-active-session-key').textContent).toContain('api_1_fork');
    await waitFor(() => expect(screen.getByTestId('hermes-session-context').textContent).toContain('FORKED'));

    const del = screen.getByTestId('hermes-session-delete-cli_1');
    fireEvent.click(del);
    expect(del.textContent).toBe('CONFIRM DEL');
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    fireEvent.click(del);
    await waitFor(() => {
      expect(calls.some((c) => c.url === '/api/hermes/gateway/sessions/cli_1' && c.method === 'DELETE')).toBe(true);
    });
  });

  it('executes MCP [Undo] (tolerating 409) and resolves [✓ Approve] / [✎ Edit] / [✕ Cancel] from the pending ledger', async () => {
    let undoCallCount = 0;
    const calls = installFetch(
      gatewayRoutes((url, method, body) => {
        if (url === '/api/mcp/undo/undo-live-1' && method === 'POST') {
          undoCallCount += 1;
          return undoCallCount === 1
            ? jsonResponse({ error: 'conflict', message: 'Action already undone' }, 409)
            : jsonResponse({ id: 'undo-live-1', reverted: true });
        }
        if (url.startsWith('/api/mcp/undo')) {
          return jsonResponse([
            {
              id: 'undo-live-1',
              tool_name: 'todos_create_task',
              entity_table: 'tasks',
              entity_id: 'task-99',
              undo_kind: 'inverse',
              undo_payload: {},
              expires_at: new Date(Date.now() + 600_000).toISOString(),
              created_at: nowIso,
            },
          ]);
        }
        if (url === '/api/mcp/approvals/appr-live-1/approve' && method === 'POST') {
          return jsonResponse({ id: 'appr-live-1', tool_name: 'finance_rebalance', payload_json: body?.payload_json ?? {}, status: 'approved' });
        }
        if (url === '/api/mcp/approvals/appr-2/reject' && method === 'POST') {
          return jsonResponse({ id: 'appr-2', tool_name: 'vault_write_note', payload_json: {}, status: 'rejected' });
        }
        if (url.startsWith('/api/mcp/approvals')) {
          return jsonResponse({
            approvals: [
              { id: 'appr-live-1', tool_name: 'finance_rebalance', payload_json: { symbol: 'VT', target_weight_pct: '30' }, status: 'pending', created_at: nowIso },
              { id: 'appr-2', tool_name: 'vault_write_note', payload_json: { path: '01-inbox/draft.md' }, status: 'pending', created_at: nowIso },
            ],
          });
        }
        return undefined;
      }),
    );

    renderHermesPage();
    await waitFor(() => {
      expect(calls.some((c) => c.url === '/api/mcp/approvals?status=pending')).toBe(true);
    });

    fireEvent.click(await screen.findByTestId('hermes-undo-undo-live-1'));
    expect(await screen.findByTestId('hermes-undone-badge-undo-live-1')).toBeTruthy();

    fireEvent.click(await screen.findByTestId('hermes-edit-appr-live-1'));
    const payloadInput = screen.getByTestId('hermes-edit-payload-appr-live-1') as HTMLTextAreaElement;
    fireEvent.change(payloadInput, { target: { value: '{broken json' } });
    fireEvent.click(screen.getByTestId('hermes-approve-appr-live-1'));
    expect(screen.getByTestId('hermes-approval-error-appr-live-1')).toBeTruthy();

    fireEvent.change(payloadInput, { target: { value: '{"symbol":"VT","target_weight_pct":"35"}' } });
    fireEvent.click(screen.getByTestId('hermes-approve-appr-live-1'));
    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.url === '/api/mcp/approvals/appr-live-1/approve' &&
            JSON.stringify(c.body?.payload_json) === '{"symbol":"VT","target_weight_pct":"35"}',
        ),
      ).toBe(true);
    });

    const cancelBtn = await screen.findByTestId('hermes-cancel-appr-2');
    expect(cancelBtn.textContent).toContain('[✕ Cancel]');
    fireEvent.click(cancelBtn);
    await waitFor(() => {
      expect(calls.some((c) => c.url === '/api/mcp/approvals/appr-2/reject' && c.method === 'POST')).toBe(true);
    });
  });

  it('previews Vault notes, surfaces inline 404s, and distills the gateway transcript to the Inbox', async () => {
    window.history.replaceState(null, '', '/hermes?session=api_1');
    const calls = installFetch(
      gatewayRoutes((url, method) => {
        if (url.startsWith('/api/vault/notes')) {
          return jsonResponse({
            notes: [
              { path: '01-inbox/architecture.md', title: 'Architecture Note', folder: '01-inbox' },
              { path: 'lists/youtube/rust-tokio.md', title: 'Tokio Deep Dive (youtube-ai)', folder: 'lists/youtube' },
              { path: '01-inbox/missing.md', title: 'Missing Note', folder: '01-inbox' },
            ],
          });
        }
        if (url.includes('/api/vault/note?path=01-inbox%2Farchitecture.md')) {
          return jsonResponse({
            path: '01-inbox/architecture.md',
            title: 'Architecture Note',
            content_md: '# Second Brain Architecture\n\nRectilinear `0px` FUI.',
          });
        }
        if (url.includes('/api/vault/note?path=01-inbox%2Fmissing.md')) {
          return jsonResponse({ error: 'not_found', message: 'Vault note not found on disk' }, 404);
        }
        if (url === '/api/vault/distill' && method === 'POST') {
          return jsonResponse({
            vault_note_path: 'Inbox/2026-11-30-weekly-plan.md',
            title: 'Weekly plan',
            created_at: nowIso,
          });
        }
        return undefined;
      }),
    );

    renderHermesPage();
    await waitFor(() => expect(screen.getByTestId('hermes-turn-1')).toBeTruthy());

    const noteItems = await screen.findAllByTestId('hermes-vault-note-item');
    expect(noteItems).toHaveLength(3);
    fireEvent.click(noteItems[0]!);
    await waitFor(() => {
      expect(screen.getByTestId('hermes-vault-note-preview').textContent).toContain('Second Brain Architecture');
    });
    fireEvent.click(noteItems[2]!);
    await waitFor(() => {
      expect(screen.getByTestId('hermes-vault-note-error').textContent).toContain('Vault note not found on disk');
    });

    fireEvent.click(screen.getByTestId('hermes-vault-distill-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('hermes-distill-result').textContent).toContain('Inbox/2026-11-30-weekly-plan.md');
    });
    const distill = calls.find((c) => c.url === '/api/vault/distill');
    expect(distill?.body?.session_key).toBe('api_1');
    expect(distill?.body?.title).toBe('Weekly plan');
    expect(distill?.body?.content_md).toContain('## Operator\n\nPlan my week');
    expect(distill?.body?.content_md).toContain('## Hermes\n\nMonday: deep work');
  });
});
