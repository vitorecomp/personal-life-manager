import { describe, expect, it } from 'vitest';
import {
  deriveMood,
  DOZE_AFTER_MS,
  HAPPY_MS,
  hasUrgentSignal,
  initialMoodState,
  INTERACTION_RESOLUTION_MS,
  isTaskCompletionEvent,
  isUrgentNudge,
  LISTENING_LOOK,
  moodReducer,
  nextMoodChangeAt,
  SURPRISED_MS,
  THINKING_LOOK,
  TYPING_HOLD_MS,
  type CompanionMoodEvent,
  type CompanionMoodState,
} from './companionMood';

const T0 = 1_000_000;

function run(events: CompanionMoodEvent[], start = initialMoodState(T0)): CompanionMoodState {
  return events.reduce(moodReducer, start);
}

const calm = { urgent: false, reducedMotion: false };

describe('companion mood: one row per reaction', () => {
  it('idle: neutral, built-in gaze, follows the pointer', () => {
    const mood = deriveMood(initialMoodState(T0), { now: T0 + 1_000, ...calm });
    expect(mood).toEqual({
      mood: 'idle',
      expression: 'neutral',
      look: null,
      speaking: false,
      doze: false,
      followPointer: true,
    });
  });

  it('dozing: after 5 minutes without interaction, half-lidded with the doze motion', () => {
    const state = initialMoodState(T0);
    expect(deriveMood(state, { now: T0 + DOZE_AFTER_MS - 1, ...calm }).mood).toBe('idle');
    const mood = deriveMood(state, { now: T0 + DOZE_AFTER_MS, ...calm });
    expect(mood.mood).toBe('dozing');
    expect(mood.expression).toBe('halfLidded');
    expect(mood.doze).toBe(true);
    expect(mood.followPointer).toBe(false);
  });

  it('dozing ends with the next interaction', () => {
    const asleep = T0 + DOZE_AFTER_MS + 10_000;
    const state = run([{ type: 'interaction', at: asleep }]);
    expect(deriveMood(state, { now: asleep, ...calm }).mood).toBe('idle');
  });

  it('listening: while the user types, gaze down at the input', () => {
    const state = run([{ type: 'draft', at: T0 + 10, draft: 'hel' }]);
    const mood = deriveMood(state, { now: T0 + 20, ...calm });
    expect(mood.mood).toBe('listening');
    expect(mood.expression).toBe('neutral');
    expect(mood.look).toEqual(LISTENING_LOOK);
    expect(mood.look!.gazeY).toBeLessThan(0);
    expect(mood.followPointer).toBe(false);
    // Stops a moment after the last keystroke, and at once when the draft is cleared.
    expect(deriveMood(state, { now: T0 + 10 + TYPING_HOLD_MS, ...calm }).mood).toBe('idle');
    const cleared = moodReducer(state, { type: 'draft', at: T0 + 30, draft: '' });
    expect(deriveMood(cleared, { now: T0 + 40, ...calm }).mood).toBe('idle');
  });

  it('thinking: Hermes works and no answer text yet, half-lidded and gaze up', () => {
    const state = run([{ type: 'hermes_started', at: T0 + 10 }]);
    const mood = deriveMood(state, { now: T0 + 20, ...calm });
    expect(mood.mood).toBe('thinking');
    expect(mood.expression).toBe('halfLidded');
    expect(mood.look).toEqual(THINKING_LOOK);
    expect(mood.look!.gazeY).toBeGreaterThan(0);
    expect(mood.speaking).toBe(false);
  });

  it('talking: the answer streams, the mouth follows it, until the turn ends', () => {
    const state = run([
      { type: 'hermes_started', at: T0 + 10 },
      { type: 'answer_text', at: T0 + 20 },
    ]);
    const mood = deriveMood(state, { now: T0 + 30, ...calm });
    expect(mood.mood).toBe('talking');
    expect(mood.expression).toBe('neutral');
    expect(mood.speaking).toBe(true);
    expect(mood.look).toBeNull();
    expect(mood.followPointer).toBe(true);
    const done = moodReducer(state, { type: 'hermes_finished', at: T0 + 40 });
    expect(deriveMood(done, { now: T0 + 50, ...calm })).toMatchObject({ mood: 'idle', speaking: false });
  });

  it('happy: smiles for 2 s after a completed task or a successful MCP action', () => {
    const state = run([{ type: 'celebrate', at: T0 + 10 }]);
    expect(deriveMood(state, { now: T0 + 10, ...calm })).toMatchObject({
      mood: 'happy',
      expression: 'smile',
    });
    expect(deriveMood(state, { now: T0 + 10 + HAPPY_MS - 1, ...calm }).mood).toBe('happy');
    expect(deriveMood(state, { now: T0 + 10 + HAPPY_MS, ...calm }).mood).toBe('idle');
  });

  it('surprised: 1.5 s when an approval card appears', () => {
    const state = run([{ type: 'surprise', at: T0 + 10 }]);
    expect(deriveMood(state, { now: T0 + 10, ...calm })).toMatchObject({
      mood: 'surprised',
      expression: 'surprise',
    });
    expect(deriveMood(state, { now: T0 + 10 + SURPRISED_MS, ...calm }).mood).toBe('idle');
  });

  it('worried: sad while an urgent nudge is open', () => {
    const mood = deriveMood(initialMoodState(T0), { now: T0 + 10, urgent: true, reducedMotion: false });
    expect(mood).toMatchObject({ mood: 'worried', expression: 'sad', look: null });
  });
});

describe('companion mood: priorities', () => {
  const urgent = { urgent: true, reducedMotion: false };

  it('transient > talking > thinking > listening > worried > idle/dozing', () => {
    const talking = run([
      { type: 'hermes_started', at: T0 + 1 },
      { type: 'answer_text', at: T0 + 2 },
      { type: 'draft', at: T0 + 3, draft: 'next question' },
    ]);
    // Talking beats listening and worried; the mouth keeps moving under a transient.
    expect(deriveMood(talking, { now: T0 + 4, ...urgent }).mood).toBe('talking');
    const happyTalking = moodReducer(talking, { type: 'celebrate', at: T0 + 5 });
    expect(deriveMood(happyTalking, { now: T0 + 6, ...urgent })).toMatchObject({
      mood: 'happy',
      speaking: true,
    });

    const thinking = run([
      { type: 'hermes_started', at: T0 + 1 },
      { type: 'draft', at: T0 + 2, draft: 'typing meanwhile' },
    ]);
    expect(deriveMood(thinking, { now: T0 + 3, ...urgent }).mood).toBe('thinking');

    const listening = run([{ type: 'draft', at: T0 + 1, draft: 'x' }]);
    expect(deriveMood(listening, { now: T0 + 2, ...urgent }).mood).toBe('listening');

    // Worried keeps her awake.
    const asleep = initialMoodState(T0);
    expect(deriveMood(asleep, { now: T0 + DOZE_AFTER_MS + 1, ...urgent }).mood).toBe('worried');
    // A transient beats dozing, then she dozes again.
    const cheered = moodReducer(asleep, { type: 'celebrate', at: T0 + DOZE_AFTER_MS + 5 });
    expect(deriveMood(cheered, { now: T0 + DOZE_AFTER_MS + 6, ...calm }).mood).toBe('happy');
    expect(deriveMood(cheered, { now: T0 + DOZE_AFTER_MS + 5 + HAPPY_MS, ...calm }).mood).toBe(
      'dozing',
    );
  });

  it('the newest transient replaces the older one', () => {
    const state = run([
      { type: 'celebrate', at: T0 + 10 },
      { type: 'surprise', at: T0 + 20 },
    ]);
    expect(deriveMood(state, { now: T0 + 30, ...calm }).mood).toBe('surprised');
    const again = moodReducer(state, { type: 'celebrate', at: T0 + 40 });
    expect(deriveMood(again, { now: T0 + 50, ...calm }).mood).toBe('happy');
  });
});

describe('companion mood: reduced motion', () => {
  const reduced = { urgent: false, reducedMotion: true };

  it('keeps expressions but never moves the gaze, follows the pointer or plays the doze motion', () => {
    const thinking = deriveMood(run([{ type: 'hermes_started', at: T0 + 1 }]), { now: T0 + 2, ...reduced });
    expect(thinking).toMatchObject({ mood: 'thinking', expression: 'halfLidded', look: null, followPointer: false });

    const listening = deriveMood(run([{ type: 'draft', at: T0 + 1, draft: 'a' }]), { now: T0 + 2, ...reduced });
    expect(listening.look).toBeNull();

    const dozing = deriveMood(initialMoodState(T0), { now: T0 + DOZE_AFTER_MS, ...reduced });
    expect(dozing).toMatchObject({ mood: 'dozing', expression: 'halfLidded', doze: false });

    const happy = deriveMood(run([{ type: 'celebrate', at: T0 + 1 }]), { now: T0 + 2, ...reduced });
    expect(happy.expression).toBe('smile');
    expect(happy.followPointer).toBe(false);
  });
});

describe('companion mood: reducer and deadlines', () => {
  it('ignores pointer interactions closer than the resolution (same state object)', () => {
    const state = initialMoodState(T0);
    expect(moodReducer(state, { type: 'interaction', at: T0 + INTERACTION_RESOLUTION_MS - 1 })).toBe(state);
    const later = moodReducer(state, { type: 'interaction', at: T0 + INTERACTION_RESOLUTION_MS });
    expect(later.lastInteractionAt).toBe(T0 + INTERACTION_RESOLUTION_MS);
  });

  it('streaming chunks are interactions but do not churn the state', () => {
    const streaming = run([
      { type: 'hermes_started', at: T0 + 1 },
      { type: 'answer_text', at: T0 + 2 },
    ]);
    expect(moodReducer(streaming, { type: 'answer_text', at: T0 + 3 })).toBe(streaming);
    expect(moodReducer(streaming, { type: 'answer_text', at: T0 + 2 + INTERACTION_RESOLUTION_MS }).lastInteractionAt).toBe(
      T0 + 2 + INTERACTION_RESOLUTION_MS,
    );
  });

  it('next change: the earliest of transient end, typing end and doze time', () => {
    const state = run([
      { type: 'draft', at: T0 + 100, draft: 'hi' },
      { type: 'celebrate', at: T0 + 200 },
    ]);
    expect(nextMoodChangeAt(state, T0 + 300)).toBe(T0 + 200 + HAPPY_MS);
    expect(nextMoodChangeAt(state, T0 + 200 + HAPPY_MS)).toBe(T0 + 100 + TYPING_HOLD_MS);
    expect(nextMoodChangeAt(state, T0 + 100 + TYPING_HOLD_MS)).toBe(T0 + 100 + DOZE_AFTER_MS);
    expect(nextMoodChangeAt(state, T0 + 100 + DOZE_AFTER_MS)).toBeNull();
  });
});

describe('companion mood: urgency and task completion', () => {
  it('worries about overdue tasks, servers and pending approvals, not reminders', () => {
    for (const module of ['overdue_task', 'server_health', 'pending_approval']) {
      expect(isUrgentNudge({ module })).toBe(true);
    }
    for (const module of ['due_task', 'goal_pace', 'spaced_review', 'unlogged_routine', 'general', undefined]) {
      expect(isUrgentNudge({ module })).toBe(false);
    }
    expect(isUrgentNudge({ module: 'due_task', severity: 'critical' })).toBe(true);
    expect(hasUrgentSignal([{ module: 'due_task' }], 0)).toBe(false);
    expect(hasUrgentSignal([{ module: 'due_task' }], 1)).toBe(true);
    expect(hasUrgentSignal([{ module: 'server_health' }], 0)).toBe(true);
  });

  it('a task_mutated event with status done (not a delete) is a completion', () => {
    expect(isTaskCompletionEvent('task_mutated', { action: 'updated', status: 'done' })).toBe(true);
    expect(isTaskCompletionEvent('task_mutated', { action: 'updated', status: 'in_progress' })).toBe(false);
    expect(isTaskCompletionEvent('task_mutated', { action: 'deleted', status: 'done' })).toBe(false);
    expect(isTaskCompletionEvent('routine_logged', { status: 'done' })).toBe(false);
    expect(isTaskCompletionEvent('task_mutated', null)).toBe(false);
  });
});
