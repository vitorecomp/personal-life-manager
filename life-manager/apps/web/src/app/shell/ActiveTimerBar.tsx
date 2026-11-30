import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FuiBadge, FuiButton, FUI_TOKENS, MicroAnimIcon } from '@hermes/ui';
import { apiPost } from '../../shared/api/http';
import { activeTimerQueryOptions, tasksQueryOptions } from '../../features/todos';

function formatClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

type PomodoroPresetKey = 'pomodoro_25_5' | 'pomodoro_50_10' | 'pomodoro_90_15';

const POMODORO_PRESETS: Record<
  PomodoroPresetKey,
  { work_minutes: number; break_minutes: number; shortLabel: string; badgeLabel: string }
> = {
  pomodoro_25_5: {
    work_minutes: 25,
    break_minutes: 5,
    shortLabel: '25/5',
    badgeLabel: 'POMODORO 25/5',
  },
  pomodoro_50_10: {
    work_minutes: 50,
    break_minutes: 10,
    shortLabel: '50/10',
    badgeLabel: 'POMODORO 50/10',
  },
  pomodoro_90_15: {
    work_minutes: 90,
    break_minutes: 15,
    shortLabel: '90/15',
    badgeLabel: 'POMODORO 90/15',
  },
};

export function ActiveTimerBar() {
  const queryClient = useQueryClient();
  const [pomodoroPreset, setPomodoroPreset] = useState<PomodoroPresetKey>('pomodoro_25_5');

  const { data: rawTimer } = useQuery({
    ...activeTimerQueryOptions,
    refetchInterval: 4000,
    refetchOnWindowFocus: true,
  });

  const { data: tasks = [] } = useQuery(tasksQueryOptions);

  // `getActiveTimer` already normalized `running` and `session`; the session keeps any extra
  // fields the backend sent (`mode`, `task_title`), read loosely below.
  const session = (rawTimer?.session ?? null) as any;
  const isRunning = rawTimer?.running === true;

  const [tickOffset, setTickOffset] = useState(0);

  useEffect(() => {
    setTickOffset(0);
    if (!isRunning) return undefined;
    const id = window.setInterval(() => {
      setTickOffset((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [isRunning, session?.id, rawTimer?.elapsed_seconds]);

  const baseElapsed = Number(
    rawTimer?.elapsed_seconds ??
      session?.duration_seconds ??
      (session?.started_at
        ? Math.max(0, Math.floor((Date.now() - new Date(session.started_at).getTime()) / 1000))
        : 0),
  );
  const elapsedSeconds = isRunning ? baseElapsed + tickOffset : 0;

  const activeTaskId = isRunning ? String(session?.task_id ?? (rawTimer as any)?.task_id ?? '') : '';
  const matchedTask = activeTaskId ? tasks.find((t) => String(t.id) === activeTaskId) : undefined;
  const activeTaskTitle = isRunning
    ? matchedTask?.title ||
      String(rawTimer?.task_title ?? session?.task_title ?? '') ||
      (activeTaskId ? `TASK:${activeTaskId.slice(0, 8)}` : 'FOCUS_SESSION')
    : '';

  const rawMode = String(
    session?.timer_mode ?? session?.mode ?? (rawTimer as any)?.mode ?? 'pomodoro_25_5',
  ).toLowerCase();
  const modeLabel = rawMode.includes('stopwatch')
    ? 'STOPWATCH'
    : rawMode.includes('90_15') || Number(session?.work_minutes) === 90
      ? 'POMODORO 90/15'
      : rawMode.includes('50_10') || Number(session?.work_minutes) === 50
        ? 'POMODORO 50/10'
        : 'POMODORO 25/5';

  const startMutation = useMutation({
    mutationFn: async (targetMode: 'stopwatch' | PomodoroPresetKey) => {
      if (targetMode === 'stopwatch') {
        return apiPost('/api/time/timer/start', {
          timer_mode: 'stopwatch',
        });
      }
      const cfg = POMODORO_PRESETS[targetMode] ?? POMODORO_PRESETS.pomodoro_25_5;
      return apiPost('/api/time/timer/start', {
        timer_mode: targetMode,
        work_minutes: cfg.work_minutes,
        break_minutes: cfg.break_minutes,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['active-timer'] });
      queryClient.invalidateQueries({ queryKey: ['time-stats'] });
    },
  });

  const stopMutation = useMutation({
    mutationFn: async () => {
      return apiPost('/api/time/timer/stop', {
        notes: 'Completed via ActiveTimerBar',
      });
    },
    onSuccess: () => {
      queryClient.setQueryData(['active-timer'], {
        running: false,
        session: null,
        elapsed_seconds: 0,
      });
      queryClient.invalidateQueries({ queryKey: ['active-timer'] });
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      queryClient.invalidateQueries({ queryKey: ['time-stats'] });
    },
  });

  const discardMutation = useMutation({
    mutationFn: async () => {
      return apiPost('/api/time/timer/discard', {});
    },
    onSuccess: () => {
      queryClient.setQueryData(['active-timer'], {
        running: false,
        session: null,
        elapsed_seconds: 0,
      });
      queryClient.invalidateQueries({ queryKey: ['active-timer'] });
      queryClient.invalidateQueries({ queryKey: ['time-stats'] });
    },
  });

  return (
    <div
      data-testid="active-timer-bar"
      data-fui="active-timer-bar"
      data-active-timer={isRunning ? 'true' : 'false'}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '8px',
        padding: '4px 8px',
        backgroundColor: FUI_TOKENS.bgPanel,
        border: `1px solid ${isRunning ? FUI_TOKENS.accentOrange : FUI_TOKENS.borderHairline}`,
        fontFamily: FUI_TOKENS.fontMono,
        fontSize: '12px',
        color: FUI_TOKENS.inkStark,
        borderRadius: '0px',
      }}
    >
      <MicroAnimIcon variant="TIME" size={16} active={isRunning} ariaLabel="Focus timer status" />

      {isRunning ? (
        <>
          <FuiBadge tone="orange">{modeLabel}</FuiBadge>
          <span
            data-testid="active-timer-task-title"
            style={{
              fontWeight: 700,
              color: FUI_TOKENS.inkStark,
              maxWidth: '220px',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {activeTaskTitle}
          </span>
          <span
            data-testid="active-timer-clock"
            style={{
              fontVariantNumeric: 'tabular-nums',
              color: FUI_TOKENS.accentPhosphor,
              fontWeight: 700,
            }}
          >
            {formatClock(elapsedSeconds)}
          </span>
          <FuiButton
            data-testid="timer-stop-btn"
            variant="primary"
            size="sm"
            onClick={() => stopMutation.mutate()}
          >
            STOP
          </FuiButton>
          <FuiButton
            data-testid="timer-discard-btn"
            variant="danger"
            size="sm"
            onClick={() => discardMutation.mutate()}
          >
            DISCARD
          </FuiButton>
        </>
      ) : (
        <>
          <span style={{ color: FUI_TOKENS.inkMuted }}>TIMER // IDLE 00:00</span>
          <select
            data-testid="timer-pomodoro-preset"
            aria-label="Pomodoro Preset"
            value={pomodoroPreset}
            onChange={(e) => setPomodoroPreset(e.target.value as PomodoroPresetKey)}
            style={{
              padding: '3px 6px',
              fontSize: '12px',
              fontFamily: FUI_TOKENS.fontMono,
              backgroundColor: FUI_TOKENS.bgCarbon,
              color: FUI_TOKENS.inkStark,
              border: `1px solid ${FUI_TOKENS.borderHairline}`,
              borderRadius: '0px',
            }}
          >
            <option value="pomodoro_25_5">25/5</option>
            <option value="pomodoro_50_10">50/10</option>
            <option value="pomodoro_90_15">90/15</option>
          </select>
          <FuiButton
            data-testid="timer-start-pomodoro-btn"
            variant="secondary"
            size="sm"
            onClick={() => startMutation.mutate(pomodoroPreset)}
          >
            ▶ POMODORO
          </FuiButton>
          <FuiButton
            data-testid="timer-start-stopwatch-btn"
            variant="ghost"
            size="sm"
            onClick={() => startMutation.mutate('stopwatch')}
          >
            STOPWATCH
          </FuiButton>
        </>
      )}
    </div>
  );
}
