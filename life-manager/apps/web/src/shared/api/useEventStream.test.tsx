import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEventStream } from './useEventStream';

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
  return { invalidateSpy, source, view };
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
});
