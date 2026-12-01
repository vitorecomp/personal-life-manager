import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import {
  deriveMood,
  initialMoodState,
  moodReducer,
  nextMoodChangeAt,
  type CompanionMood,
} from './companionMood';

export interface CompanionMoodActions {
  /** Pointer over the popup, focus, opening it: postpones dozing, wakes her up. */
  interact: () => void;
  /** The chat input's draft changed (`''` when it was cleared or sent). */
  draft: (text: string) => void;
  hermesStarted: () => void;
  /** Answer text arrived (call it for every chunk). */
  answerText: () => void;
  hermesFinished: () => void;
  /** A task was completed or an MCP action succeeded. */
  celebrate: () => void;
  /** An approval card appeared. */
  surprise: () => void;
}

export interface UseCompanionMoodOptions {
  /** The popup is open: only then do the timers (transients, typing, dozing) run. */
  active: boolean;
  urgent: boolean;
  reducedMotion: boolean;
}

/** Feeds `companionMood` with timestamps and re-derives it when a deadline passes. */
export function useCompanionMood({ active, urgent, reducedMotion }: UseCompanionMoodOptions): {
  mood: CompanionMood;
  actions: CompanionMoodActions;
} {
  const [state, dispatch] = useReducer(moodReducer, undefined, () => initialMoodState(Date.now()));
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!active) return undefined;
    const now = Date.now();
    const next = nextMoodChangeAt(state, now);
    if (next === null) return undefined;
    const id = window.setTimeout(() => setTick((t) => t + 1), Math.max(0, next - now) + 1);
    return () => window.clearTimeout(id);
  }, [active, state, tick]);

  const actions = useMemo<CompanionMoodActions>(
    () => ({
      interact: () => dispatch({ type: 'interaction', at: Date.now() }),
      draft: (text) => dispatch({ type: 'draft', at: Date.now(), draft: text }),
      hermesStarted: () => dispatch({ type: 'hermes_started', at: Date.now() }),
      answerText: () => dispatch({ type: 'answer_text', at: Date.now() }),
      hermesFinished: () => dispatch({ type: 'hermes_finished', at: Date.now() }),
      celebrate: () => dispatch({ type: 'celebrate', at: Date.now() }),
      surprise: () => dispatch({ type: 'surprise', at: Date.now() }),
    }),
    [],
  );

  const mood = deriveMood(state, { now: Date.now(), urgent, reducedMotion });
  return { mood, actions };
}

/**
 * Calls `onNew` with the ids that appear in `ids` after the first time it is defined (the ids present
 * on the first load are not new). `undefined` means "not loaded yet".
 */
export function useNewIds(ids: readonly string[] | undefined, onNew: (fresh: string[]) => void): void {
  const seenRef = useRef<Set<string> | null>(null);
  const onNewRef = useRef(onNew);
  onNewRef.current = onNew;
  const key = ids ? ids.join('\u0000') : null;

  useEffect(() => {
    if (!ids) return;
    if (!seenRef.current) {
      seenRef.current = new Set(ids);
      return;
    }
    const fresh = ids.filter((id) => !seenRef.current!.has(id));
    seenRef.current = new Set(ids);
    if (fresh.length > 0) onNewRef.current(fresh);
    // `key` stands for the ids' content (a new array every render).
  }, [key]);
}

/** `prefers-reduced-motion: reduce`, kept up to date. */
export function usePrefersReducedMotion(): boolean {
  const query = '(prefers-reduced-motion: reduce)';
  const [reduced, setReduced] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(query).matches
      : false,
  );
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mql = window.matchMedia(query);
    const onChange = () => setReduced(mql.matches);
    onChange();
    mql.addEventListener?.('change', onChange);
    return () => mql.removeEventListener?.('change', onChange);
  }, []);
  return reduced;
}
