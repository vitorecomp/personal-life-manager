import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  activeTimerQueryOptions,
  listTimeSessions,
  tasksQueryOptions,
  type TodoTask,
} from '../../todos';
import { gameAssetsQueryOptions, type GameAsset } from './api';
import {
  computeXp,
  focusedSecondsFromSessions,
  levelProgress,
  selectWave,
  type LevelProgress,
  type TimerSnapshot,
  type Wave,
} from './model';
import { useNow } from './hooks';

/** Up to 500 most recent sessions (the API's cap) feed the focus part of the XP. */
export const XP_SESSIONS_QUERY_KEY = ['time-sessions', 'game-xp'] as const;
export const XP_SESSIONS_LIMIT = 500;

export interface GameData {
  tasks: readonly TodoTask[] | undefined;
  /** `null` when the asset API failed (the lane then uses the bundled monsters). */
  assets: readonly GameAsset[] | null;
  timer: TimerSnapshot;
  wave: Wave;
  progress: LevelProgress;
  /** Both XP sources answered (level-up flashes only compare ready values). */
  xpReady: boolean;
  now: number;
}

/**
 * Everything the lane derives from the API: today's wave (with live timer damage), the monster
 * assets and the XP level. Re-renders every second while a timer runs, every minute otherwise
 * (date rollover, overdue), and not at all while the tab is hidden.
 */
export function useGameData(options: { maxVisible: number; visible: boolean }): GameData {
  const tasksQuery = useQuery(tasksQueryOptions);
  const timerQuery = useQuery(activeTimerQueryOptions);
  const assetsQuery = useQuery({ ...gameAssetsQueryOptions, staleTime: 60_000 });
  const sessionsQuery = useQuery({
    queryKey: XP_SESSIONS_QUERY_KEY,
    queryFn: () => listTimeSessions({ limit: XP_SESSIONS_LIMIT }),
  });

  const rawTimer = timerQuery.data;
  const timerTaskId = rawTimer?.running ? (rawTimer.session?.task_id ?? null) : null;
  const running = Boolean(rawTimer?.running && timerTaskId);
  const now = useNow(running ? 1000 : 60_000, options.visible);

  const sinceFetch = running ? Math.max(0, Math.floor((now - timerQuery.dataUpdatedAt) / 1000)) : 0;
  const elapsedSeconds = running ? (rawTimer?.elapsed_seconds ?? 0) + sinceFetch : 0;
  const timer = useMemo<TimerSnapshot>(
    () => ({ running, taskId: running ? String(timerTaskId) : null, elapsedSeconds }),
    [running, timerTaskId, elapsedSeconds],
  );

  const tasks = tasksQuery.data;
  const wave = useMemo(
    () => selectWave(tasks, { now: new Date(now), timer, maxVisible: options.maxVisible }),
    [tasks, now, timer, options.maxVisible],
  );

  const sessions = sessionsQuery.data;
  const progress = useMemo(() => {
    const completedTasks = (tasks ?? []).filter((t) => t.status === 'done').length;
    return levelProgress(
      computeXp({ focusedSeconds: focusedSecondsFromSessions(sessions), completedTasks }),
    );
  }, [tasks, sessions]);

  return {
    tasks,
    assets: assetsQuery.isError ? null : (assetsQuery.data ?? null),
    timer,
    wave,
    progress,
    xpReady: tasksQuery.isSuccess && sessionsQuery.isSuccess,
    now,
  };
}
