import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GALLERY_CREDITS_QUERY_KEY,
  GALLERY_JOBS_QUERY_KEY,
  GALLERY_QUERY_KEY,
  KNIGHT_ACTIVITY_QUERY_KEY,
  useEventStream,
  type KnightActivityMap,
} from './useEventStream';

type Listener = (e: MessageEvent) => void;

class MockEventSource {
  static instances: MockEventSource[] = [];
  url: string;
  closed = false;
  listeners: Record<string, Listener[]> = {};

  constructor(url: string) {
    this.url = url;
    MockEventSource.instances.push(this);
  }

  addEventListener(type: string, fn: Listener) {
    (this.listeners[type] ??= []).push(fn);
  }

  removeEventListener(type: string, fn: Listener) {
    this.listeners[type] = (this.listeners[type] ?? []).filter((l) => l !== fn);
  }

  close() {
    this.closed = true;
  }

  emit(type: string, data?: unknown) {
    const event = new MessageEvent(type, {
      data: data === undefined ? undefined : JSON.stringify(data),
    });
    for (const fn of this.listeners[type] ?? []) fn(event);
  }
}

function Harness() {
  useEventStream();
  return null;
}

function renderWithClient() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
  const view = render(
    <QueryClientProvider client={queryClient}>
      <Harness />
    </QueryClientProvider>,
  );
  const source = MockEventSource.instances.at(-1);
  if (!source) throw new Error('useEventStream did not open an EventSource');
  return { invalidateSpy, source, view, queryClient };
}

/** Calls of `invalidateQueries()` with no filter, i.e. "refresh everything". */
function invalidateAllCalls(spy: ReturnType<typeof vi.spyOn>) {
  return spy.mock.calls.filter((args: unknown[]) => args.length === 0 || args[0] === undefined);
}

describe('useEventStream', () => {
  beforeEach(() => {
    MockEventSource.instances = [];
    vi.stubGlobal('EventSource', MockEventSource);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('subscribes to /api/events/stream and closes the stream on unmount', () => {
    const { source, view } = renderWithClient();
    expect(source.url).toBe('/api/events/stream');
    expect(source.listeners.connected?.length).toBe(1);
    view.unmount();
    expect(source.closed).toBe(true);
    expect(source.listeners.connected?.length ?? 0).toBe(0);
  });

  it('does not refetch everything on the first connected event of a fresh stream', () => {
    const { invalidateSpy, source } = renderWithClient();
    act(() => source.emit('connected', { type: 'connected', status: 'ok' }));
    expect(invalidateAllCalls(invalidateSpy)).toHaveLength(0);
  });

  it('invalidates every query when the stream reconnects (connected after an error)', () => {
    const { invalidateSpy, source } = renderWithClient();
    act(() => source.emit('connected', { type: 'connected', status: 'ok' }));
    act(() => source.emit('error'));
    act(() => source.emit('connected', { type: 'connected', status: 'ok' }));
    expect(invalidateAllCalls(invalidateSpy)).toHaveLength(1);

    // A later reconnect without a visible error still counts as a new stream.
    act(() => source.emit('connected', { type: 'connected', status: 'ok' }));
    expect(invalidateAllCalls(invalidateSpy)).toHaveLength(2);
  });

  it('invalidates every query when the first connection only succeeds after a failure', () => {
    const { invalidateSpy, source } = renderWithClient();
    act(() => source.emit('error'));
    act(() => source.emit('connected', { type: 'connected', status: 'ok' }));
    expect(invalidateAllCalls(invalidateSpy)).toHaveLength(1);
  });

  it('keeps the targeted invalidation for domain events', () => {
    const { invalidateSpy, source } = renderWithClient();
    act(() => source.emit('task_mutated', { type: 'task_mutated' }));
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['tasks'] });
    expect(invalidateAllCalls(invalidateSpy)).toHaveLength(0);
  });

  it('records knight_run_activity per knight for the guild bubbles without refetching anything', () => {
    const { invalidateSpy, source, queryClient } = renderWithClient();
    act(() =>
      source.emit('knight_run_activity', {
        type: 'knight_run_activity',
        run_id: 'r1',
        agent_id: 'k1',
        kind: 'tool_started',
        tool: 'search_files',
        verb: 'Searching vault…',
      }),
    );
    act(() => source.emit('knight_run_activity', { type: 'knight_run_activity', run_id: 'r2', agent_id: 'k2', kind: 'message' }));
    const map = queryClient.getQueryData<KnightActivityMap>(KNIGHT_ACTIVITY_QUERY_KEY)!;
    expect(map.k1).toMatchObject({ run_id: 'r1', kind: 'tool_started', verb: 'Searching vault…' });
    expect(map.k2).toMatchObject({ run_id: 'r2', kind: 'message' });
    expect(typeof map.k1!.receivedAt).toBe('number');
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it('patches a gallery job in place and refreshes the gallery and credits only when it ends', () => {
    const { invalidateSpy, source, queryClient } = renderWithClient();
    queryClient.setQueryData(GALLERY_JOBS_QUERY_KEY, [
      { id: 'j1', status: 'queued', progress: null, asset_id: null },
      { id: 'j2', status: 'done', progress: { step: 'done', done: 8, total: 8 }, asset_id: 'a2' },
    ]);
    act(() =>
      source.emit('gallery_job_updated', { type: 'gallery_job_updated', job_id: 'j1', status: 'running', progress: { step: 'portrait', done: 1, total: 8 }, asset_id: null }),
    );
    const jobs = queryClient.getQueryData<Array<Record<string, unknown>>>(GALLERY_JOBS_QUERY_KEY)!;
    expect(jobs[0]).toMatchObject({ id: 'j1', status: 'running', progress: { step: 'portrait', done: 1, total: 8 }, asset_id: null });
    expect(jobs[1]).toMatchObject({ id: 'j2', status: 'done' });
    expect(invalidateSpy).not.toHaveBeenCalled();

    act(() => source.emit('gallery_job_updated', { type: 'gallery_job_updated', job_id: 'j1', status: 'done', progress: { step: 'done', done: 8, total: 8 }, asset_id: 'a1' }));
    expect(queryClient.getQueryData<Array<Record<string, unknown>>>(GALLERY_JOBS_QUERY_KEY)![0]).toMatchObject({ status: 'done', asset_id: 'a1' });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: GALLERY_QUERY_KEY });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: GALLERY_CREDITS_QUERY_KEY });
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: GALLERY_JOBS_QUERY_KEY });

    // A job this tab never listed: fetch the list.
    act(() => source.emit('gallery_job_updated', { type: 'gallery_job_updated', job_id: 'j9', status: 'running' }));
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: GALLERY_JOBS_QUERY_KEY });
  });

  it('refreshes the guild hall snapshot when a knight run changes status', () => {
    const { invalidateSpy, source } = renderWithClient();
    act(() => source.emit('knight_run_updated', { type: 'knight_run_updated', run_id: 'r1', agent_id: 'k1', status: 'completed' }));
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['guild-state'] });
  });
});
