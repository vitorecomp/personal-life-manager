import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../shared/api/http';
import { createSseDecoder, streamGatewayChat, type GatewayStreamEvent } from './gatewayStream';

function chunkedResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { status, headers: { 'Content-Type': 'text/event-stream' } });
}

describe('streamGatewayChat — gateway session chat SSE', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('posts {message} to the session route and decodes frames split at arbitrary boundaries', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      chunkedResponse([
        'event: run.started\ndata: {"session_id":"api_1","run_id":"run_1","seq":1}\n\n: keepalive\n\nev',
        'ent: assistant.delta\ndata: {"delta":"Hel',
        'lo "}\r\n\r\nevent: assistant.delta\ndata: {"delta":"there"}\n',
        '\ndata: {"event":"tool.started","tool_name":"todos"}\n\n',
        'event: done\ndata: {}',
      ]),
    );
    const events: GatewayStreamEvent[] = [];
    await streamGatewayChat({ sessionId: 'api 1/x', message: 'Hi' }, (e) => events.push(e));

    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(url).toBe('/api/hermes/gateway/sessions/api%201%2Fx/chat/stream');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ message: 'Hi' });

    expect(events.map((e) => e.event)).toEqual([
      'run.started',
      'assistant.delta',
      'assistant.delta',
      'tool.started',
      'done',
    ]);
    expect(events[1]?.data.delta).toBe('Hello ');
    expect(events[0]?.data.run_id).toBe('run_1');
  });

  it('joins multi-line data and falls back to text for non-JSON payloads', () => {
    const events: GatewayStreamEvent[] = [];
    const decoder = createSseDecoder((e) => events.push(e));
    decoder.push('event: note\ndata: line one\ndata: line two\n\ndata: [DONE]\n\n');
    decoder.end();
    expect(events).toEqual([{ event: 'note', data: { text: 'line one\nline two' } }]);
  });

  it('rejects with the server message on a non-2xx answer', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'bad_gateway', message: 'Hermes gateway unreachable' }), {
        status: 502,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const err = await streamGatewayChat({ sessionId: 's', message: 'x' }, () => undefined).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(502);
    expect((err as ApiError).message).toBe('Hermes gateway unreachable');
  });

  it('stops reading and rejects with AbortError when aborted mid-stream', async () => {
    const encoder = new TextEncoder();
    let controllerRef!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controllerRef = controller;
      },
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(stream, { status: 200 }));
    const abort = new AbortController();
    const events: GatewayStreamEvent[] = [];
    const pending = streamGatewayChat({ sessionId: 's', message: 'x', signal: abort.signal }, (e) => events.push(e));
    await vi.waitFor(() => expect(controllerRef).toBeTruthy());
    controllerRef.enqueue(encoder.encode('event: assistant.delta\ndata: {"delta":"partial"}\n\n'));
    await vi.waitFor(() => expect(events).toHaveLength(1));
    abort.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});
