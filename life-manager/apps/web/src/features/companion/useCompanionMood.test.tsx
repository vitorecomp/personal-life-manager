import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DOZE_AFTER_MS, HAPPY_MS, TYPING_HOLD_MS } from './companionMood';
import { useCompanionMood, useNewIds } from './useCompanionMood';

describe('useCompanionMood timers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T09:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const open = { active: true, urgent: false, reducedMotion: false };

  it('dozes after 5 minutes without interaction and wakes on the next one', () => {
    const { result } = renderHook(() => useCompanionMood(open));
    expect(result.current.mood.mood).toBe('idle');

    act(() => {
      vi.advanceTimersByTime(DOZE_AFTER_MS - 1_000);
    });
    expect(result.current.mood.mood).toBe('idle');

    // A pointer move postpones it.
    act(() => {
      result.current.actions.interact();
    });
    act(() => {
      vi.advanceTimersByTime(DOZE_AFTER_MS - 1_000);
    });
    expect(result.current.mood.mood).toBe('idle');

    act(() => {
      vi.advanceTimersByTime(1_001);
    });
    expect(result.current.mood).toMatchObject({ mood: 'dozing', doze: true });

    act(() => {
      result.current.actions.interact();
    });
    expect(result.current.mood).toMatchObject({ mood: 'idle', doze: false });
  });

  it('typing and messages count as interaction', () => {
    const { result } = renderHook(() => useCompanionMood(open));
    act(() => {
      vi.advanceTimersByTime(DOZE_AFTER_MS - 10_000);
      result.current.actions.draft('h');
    });
    expect(result.current.mood.mood).toBe('listening');
    act(() => {
      vi.advanceTimersByTime(TYPING_HOLD_MS + 5);
    });
    expect(result.current.mood.mood).toBe('idle');
    act(() => {
      vi.advanceTimersByTime(DOZE_AFTER_MS - 20_000);
      result.current.actions.hermesStarted();
    });
    expect(result.current.mood.mood).toBe('thinking');
    act(() => {
      result.current.actions.answerText();
    });
    expect(result.current.mood.mood).toBe('talking');
    act(() => {
      result.current.actions.hermesFinished();
      vi.advanceTimersByTime(DOZE_AFTER_MS - 1_000);
    });
    expect(result.current.mood.mood).toBe('idle');
  });

  it('a transient ends on its own', () => {
    const { result } = renderHook(() => useCompanionMood(open));
    act(() => {
      result.current.actions.celebrate();
    });
    expect(result.current.mood.mood).toBe('happy');
    act(() => {
      vi.advanceTimersByTime(HAPPY_MS + 5);
    });
    expect(result.current.mood.mood).toBe('idle');
  });

  it('runs no timer while the popup is closed', () => {
    renderHook(() => useCompanionMood({ ...open, active: false }));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reduced motion: dozing without the doze motion', () => {
    const { result } = renderHook(() => useCompanionMood({ ...open, reducedMotion: true }));
    act(() => {
      vi.advanceTimersByTime(DOZE_AFTER_MS + 1);
    });
    expect(result.current.mood).toMatchObject({ mood: 'dozing', doze: false, followPointer: false });
  });
});

describe('useNewIds', () => {
  it('ignores the first load and reports ids that appear later', () => {
    const onNew = vi.fn();
    const { rerender } = renderHook(({ ids }) => useNewIds(ids, onNew), {
      initialProps: { ids: undefined as string[] | undefined },
    });
    rerender({ ids: ['a', 'b'] });
    expect(onNew).not.toHaveBeenCalled();
    rerender({ ids: ['a', 'b'] });
    rerender({ ids: ['b'] });
    expect(onNew).not.toHaveBeenCalled();
    rerender({ ids: ['b', 'c'] });
    expect(onNew).toHaveBeenCalledWith(['c']);
  });
});
