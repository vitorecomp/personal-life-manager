/**
 * The popup avatar's mood: a pure model from what the `Cmd+J` popup already knows (typing, Hermes
 * streaming, nudges, approvals, completed tasks, idle time) to what the mesh avatar shows.
 *
 * | Mood        | When                                                    | Shows                          |
 * |-------------|---------------------------------------------------------|--------------------------------|
 * | `surprised` | an approval card appeared (1.5 s)                       | `surprise`                     |
 * | `happy`     | a task was completed or an MCP action succeeded (2 s)   | `smile`                        |
 * | `talking`   | the answer is streaming                                 | `neutral`, mouth follows text  |
 * | `thinking`  | Hermes is working and no answer text arrived yet        | `halfLidded`, gaze up          |
 * | `listening` | the user is typing in the input                         | `neutral`, gaze down (input)   |
 * | `worried`   | an urgent nudge is open (see `isUrgentNudge`)           | `sad`                          |
 * | `dozing`    | 5 minutes without interaction                           | `halfLidded` + the doze motion |
 * | `idle`      | otherwise                                               | `neutral`, built-in idle       |
 *
 * Priority is the table order (the newest transient wins over the older one). The mouth keeps
 * following the stream under a transient expression. With reduced motion the model never moves the
 * gaze, never follows the pointer and never plays the doze motion: only expressions change.
 */
import type { CompanionNudge } from '@hermes/ui';

export type AvatarExpression =
  | 'neutral'
  | 'smile'
  | 'shy'
  | 'surprise'
  | 'halfLidded'
  | 'angry'
  | 'sad'
  | 'wink';

export type CompanionMoodName =
  | 'surprised'
  | 'happy'
  | 'talking'
  | 'thinking'
  | 'listening'
  | 'worried'
  | 'dozing'
  | 'idle';

/** A gaze / head override (`gazeX`, `gazeY` in -1..1, positive Y is up; angles in degrees). */
export interface AvatarLook {
  gazeX: number;
  gazeY: number;
  angleX: number;
  angleY: number;
}

export interface CompanionMood {
  mood: CompanionMoodName;
  expression: AvatarExpression;
  /** Gaze override of this mood; `null` releases it (built-in gaze, or the pointer). */
  look: AvatarLook | null;
  /** The answer is streaming: the mouth follows the incoming text. */
  speaking: boolean;
  /** Play the doze motion (and hold the idle motions). */
  doze: boolean;
  /** Gaze and head may follow the pointer while it is over the popup. */
  followPointer: boolean;
}

export const DOZE_AFTER_MS = 5 * 60_000;
export const HAPPY_MS = 2_000;
export const SURPRISED_MS = 1_500;
/** Listening lasts this long after the last keystroke (while the draft is not empty). */
export const TYPING_HOLD_MS = 2_500;
/** Interactions closer than this to the previous one don't change the state (pointer moves). */
export const INTERACTION_RESOLUTION_MS = 1_000;

export const THINKING_LOOK: AvatarLook = { gazeX: 0.3, gazeY: 0.7, angleX: 4, angleY: 5 };
export const LISTENING_LOOK: AvatarLook = { gazeX: 0, gazeY: -0.75, angleX: 0, angleY: -6 };

export interface CompanionMoodState {
  lastInteractionAt: number;
  /** Listening until then (`0`: not typing). */
  typingUntil: number;
  /** A message was sent and its turn has not finished. */
  hermesWorking: boolean;
  /** Answer text has arrived for the running turn. */
  answerStreaming: boolean;
  /** The newest transient reaction; a new one replaces it. */
  transient: { mood: 'happy' | 'surprised'; until: number } | null;
}

export type CompanionMoodEvent =
  | { type: 'interaction'; at: number }
  | { type: 'draft'; at: number; draft: string }
  | { type: 'hermes_started'; at: number }
  | { type: 'answer_text'; at: number }
  | { type: 'hermes_finished'; at: number }
  | { type: 'celebrate'; at: number }
  | { type: 'surprise'; at: number };

export function initialMoodState(now: number): CompanionMoodState {
  return {
    lastInteractionAt: now,
    typingUntil: 0,
    hermesWorking: false,
    answerStreaming: false,
    transient: null,
  };
}

function touch(state: CompanionMoodState, at: number): CompanionMoodState {
  return at > state.lastInteractionAt ? { ...state, lastInteractionAt: at } : state;
}

export function moodReducer(
  state: CompanionMoodState,
  event: CompanionMoodEvent,
): CompanionMoodState {
  switch (event.type) {
    case 'interaction':
      // Pointer moves arrive many times a second: only the first in each window counts, except the
      // one that wakes her up (it is always more than the window after the previous one).
      if (event.at - state.lastInteractionAt < INTERACTION_RESOLUTION_MS) return state;
      return touch(state, event.at);
    case 'draft': {
      const typingUntil = event.draft.trim() ? event.at + TYPING_HOLD_MS : 0;
      return { ...touch(state, event.at), typingUntil };
    }
    case 'hermes_started':
      return { ...touch(state, event.at), hermesWorking: true, answerStreaming: false, typingUntil: 0 };
    case 'answer_text':
      if (state.hermesWorking && state.answerStreaming) {
        return event.at - state.lastInteractionAt < INTERACTION_RESOLUTION_MS
          ? state
          : touch(state, event.at);
      }
      return { ...touch(state, event.at), hermesWorking: true, answerStreaming: true };
    case 'hermes_finished':
      if (!state.hermesWorking && !state.answerStreaming) return touch(state, event.at);
      return { ...touch(state, event.at), hermesWorking: false, answerStreaming: false };
    case 'celebrate':
      return { ...state, transient: { mood: 'happy', until: event.at + HAPPY_MS } };
    case 'surprise':
      return { ...state, transient: { mood: 'surprised', until: event.at + SURPRISED_MS } };
    default:
      return state;
  }
}

export interface MoodContext {
  now: number;
  /** An urgent nudge (or a pending approval) is open. */
  urgent: boolean;
  reducedMotion: boolean;
}

export function deriveMood(state: CompanionMoodState, ctx: MoodContext): CompanionMood {
  const { now, urgent, reducedMotion } = ctx;
  const speaking = state.hermesWorking && state.answerStreaming;
  const transient = state.transient && now < state.transient.until ? state.transient.mood : null;

  let mood: CompanionMoodName;
  if (transient) mood = transient;
  else if (speaking) mood = 'talking';
  else if (state.hermesWorking) mood = 'thinking';
  else if (now < state.typingUntil) mood = 'listening';
  else if (urgent) mood = 'worried';
  else if (now - state.lastInteractionAt >= DOZE_AFTER_MS) mood = 'dozing';
  else mood = 'idle';

  const expression: AvatarExpression =
    mood === 'surprised'
      ? 'surprise'
      : mood === 'happy'
        ? 'smile'
        : mood === 'thinking' || mood === 'dozing'
          ? 'halfLidded'
          : mood === 'worried'
            ? 'sad'
            : 'neutral';

  const look = reducedMotion
    ? null
    : mood === 'thinking'
      ? THINKING_LOOK
      : mood === 'listening'
        ? LISTENING_LOOK
        : null;

  return {
    mood,
    expression,
    look,
    speaking,
    doze: mood === 'dozing' && !reducedMotion,
    followPointer: !reducedMotion && look === null && mood !== 'dozing',
  };
}

/** When the derived mood may change next without an event (`null`: only an event changes it). */
export function nextMoodChangeAt(state: CompanionMoodState, now: number): number | null {
  const deadlines = [
    state.transient?.until ?? 0,
    state.typingUntil,
    state.lastInteractionAt + DOZE_AFTER_MS,
  ].filter((t) => t > now);
  return deadlines.length > 0 ? Math.min(...deadlines) : null;
}

/**
 * Nudge categories (`/api/companion/nudges`, kept as `CompanionNudge.module`) that worry her:
 * an overdue task, a server that is down or degraded, an MCP call waiting for approval. A task due
 * today, goal pace, spaced reviews and unlogged routines are reminders, not worries.
 */
export const URGENT_NUDGE_CATEGORIES: ReadonlySet<string> = new Set([
  'overdue_task',
  'server_health',
  'pending_approval',
]);

export function isUrgentNudge(nudge: Pick<CompanionNudge, 'module' | 'severity'>): boolean {
  return nudge.severity === 'critical' || URGENT_NUDGE_CATEGORIES.has(nudge.module ?? '');
}

export function hasUrgentSignal(
  nudges: ReadonlyArray<Pick<CompanionNudge, 'module' | 'severity'>>,
  pendingApprovalCount: number,
): boolean {
  return pendingApprovalCount > 0 || nudges.some(isUrgentNudge);
}

/** A `task_mutated` stream event that marks a task done (`status: 'done'`, not a delete). */
export function isTaskCompletionEvent(type: string, data: Record<string, unknown> | null): boolean {
  if (type !== 'task_mutated' || !data) return false;
  const status = String(data.status ?? '').toLowerCase();
  const action = String(data.action ?? '').toLowerCase();
  return status === 'done' && action !== 'deleted';
}
