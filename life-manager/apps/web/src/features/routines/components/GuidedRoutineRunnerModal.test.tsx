import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RoutineLog, RoutineStackWithItems } from '../api';
import { GuidedRoutineRunnerModal, type GuidedRoutineRunnerModalProps } from './GuidedRoutineRunnerModal';

const TODAY = '2026-11-30';

function buildStacks(): RoutineStackWithItems[] {
  return [
    {
      id: 'stack-morning',
      name: 'Morning Launch Ritual',
      time_slot: 'morning',
      day_profile: 'workday',
      target_start_time: '07:00:00',
      sort_order: 1,
      active: true,
      today_logs: [],
      items: [
        {
          id: 'item-hydrate',
          routine_id: 'stack-morning',
          title: 'Hydrate 3L Electrolytes',
          tracking_type: 'numeric',
          target_value: 3,
          unit: 'L',
          frequency_type: 'daily',
          frequency_config: { mvd_included: true },
          estimated_minutes: 5,
          sort_order: 1,
        },
        {
          id: 'item-study',
          routine_id: 'stack-morning',
          title: 'Deep Architecture Study 45m',
          tracking_type: 'duration',
          target_value: 45,
          unit: 'min',
          frequency_type: 'weekdays',
          frequency_config: { mvd_included: false },
          estimated_minutes: 45,
          sort_order: 2,
        },
        {
          id: 'item-journal',
          routine_id: 'stack-morning',
          title: 'Journal Three Lines',
          tracking_type: 'boolean',
          target_value: null,
          unit: null,
          frequency_type: 'daily',
          frequency_config: { mvd_included: true },
          estimated_minutes: 3,
          sort_order: 3,
        },
      ],
    },
  ];
}

function renderRunner(overrides: Partial<GuidedRoutineRunnerModalProps> = {}) {
  const props: GuidedRoutineRunnerModalProps = {
    open: true,
    onClose: () => {},
    stacks: buildStacks(),
    initialStackId: 'stack-morning',
    todayDate: TODAY,
    todayLogsByItemId: new Map<string, RoutineLog>(),
    onLogStep: vi.fn(async () => {}),
    ...overrides,
  };
  const utils = render(<GuidedRoutineRunnerModal {...props} />);
  const rerenderWith = (next: Partial<GuidedRoutineRunnerModalProps>) => {
    Object.assign(props, next);
    utils.rerender(<GuidedRoutineRunnerModal {...props} />);
  };
  return { ...utils, props, rerenderWith };
}

function logFor(itemId: string, status: RoutineLog['status'], numeric: number | null): RoutineLog {
  return {
    id: `log-${itemId}`,
    routine_item_id: itemId,
    log_date: TODAY,
    status,
    numeric_value: numeric,
  };
}

describe('GuidedRoutineRunnerModal — session state survives refetches', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('keeps the current step, outcomes and typed fields when stacks/logs change identity mid-session', async () => {
    const { props, rerenderWith } = renderRunner();
    expect(screen.getByText(/STEP 1 OF 3/i)).toBeTruthy();

    fireEvent.click(screen.getByTestId('guided-runner-complete-step'));
    await waitFor(() => expect(screen.getByText(/STEP 2 OF 3/i)).toBeTruthy());
    expect(props.onLogStep).toHaveBeenCalledTimes(1);

    // What the page hands down after logging invalidates ['routines'] / ['routine-logs']: equal data,
    // brand-new object identities, plus the log that was just written.
    rerenderWith({
      stacks: buildStacks(),
      todayLogsByItemId: new Map([['item-hydrate', logFor('item-hydrate', 'completed', 3)]]),
    });
    expect(screen.getByText(/STEP 2 OF 3/i)).toBeTruthy();
    expect(screen.getByText('Deep Architecture Study 45m')).toBeTruthy();

    // Work in progress on step 2 must survive a refetch (e.g. an SSE `routine_logged` event).
    fireEvent.change(screen.getByTestId('guided-runner-notes-input'), {
      target: { value: 'felt sharp today' },
    });
    fireEvent.change(screen.getByTestId('guided-runner-numeric-input'), {
      target: { value: '30' },
    });
    rerenderWith({
      stacks: buildStacks(),
      todayLogsByItemId: new Map([
        ['item-hydrate', logFor('item-hydrate', 'completed', 3)],
        ['item-other', logFor('item-other', 'completed', null)],
      ]),
    });
    expect(screen.getByText(/STEP 2 OF 3/i)).toBeTruthy();
    expect((screen.getByTestId('guided-runner-notes-input') as HTMLInputElement).value).toBe(
      'felt sharp today',
    );
    expect((screen.getByTestId('guided-runner-numeric-input') as HTMLInputElement).value).toBe('30');

    fireEvent.click(screen.getByTestId('guided-runner-partial-step'));
    await waitFor(() => expect(screen.getByText(/STEP 3 OF 3/i)).toBeTruthy());
    expect(props.onLogStep).toHaveBeenLastCalledWith(
      expect.objectContaining({
        routine_item_id: 'item-study',
        status: 'partial',
        numeric_value: 30,
        notes: 'felt sharp today',
      }),
    );

    rerenderWith({ stacks: buildStacks() });
    fireEvent.click(screen.getByTestId('guided-runner-skip-step'));
    await waitFor(() => expect(screen.getByTestId('guided-runner-summary')).toBeTruthy());

    // The completion summary is session state too: a refetch must not throw the user back to step 1.
    rerenderWith({ stacks: buildStacks(), todayLogsByItemId: new Map() });
    expect(screen.getByTestId('guided-runner-summary')).toBeTruthy();
    expect(screen.getByText('PARTIAL')).toBeTruthy();
    expect(screen.getByText('SKIPPED')).toBeTruthy();
  });

  it('keeps a running countdown going when logs refetch', async () => {
    vi.useFakeTimers();
    const { rerenderWith } = renderRunner();
    fireEvent.click(screen.getByTestId('guided-runner-timer-toggle'));
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getByTestId('guided-runner-timer-readout').textContent).toBe('04:57');

    rerenderWith({
      stacks: buildStacks(),
      todayLogsByItemId: new Map([['item-study', logFor('item-study', 'completed', 45)]]),
    });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByTestId('guided-runner-timer-readout').textContent).toBe('04:56');
  });

  it('starts a fresh run when the modal is reopened', async () => {
    const { rerenderWith } = renderRunner();
    fireEvent.click(screen.getByTestId('guided-runner-complete-step'));
    await waitFor(() => expect(screen.getByText(/STEP 2 OF 3/i)).toBeTruthy());

    rerenderWith({ open: false });
    rerenderWith({ open: true, stacks: buildStacks() });
    await waitFor(() => expect(screen.getByText(/STEP 1 OF 3/i)).toBeTruthy());
    expect(screen.getByText('Hydrate 3L Electrolytes')).toBeTruthy();
  });
});
