/**
 * The shared TanStack Query entries of the todos domain. Every screen that reads the task list
 * (Todos page, the shell's timer bar, the Room Monitor, the top-bar game) or the running timer
 * goes through these options, so one cache key always holds one fetcher's normalized shape.
 */
import { queryOptions } from '@tanstack/react-query';
import { getActiveTimer, listTasks, type ActiveTimerResponse } from './api';

export const TASKS_QUERY_KEY = ['tasks'] as const;

/** `GET /api/tasks` normalized to `TodoTask[]` (deleted rows dropped). Errors surface as the query error. */
export const tasksQueryOptions = queryOptions({
  queryKey: TASKS_QUERY_KEY,
  queryFn: () => listTasks(),
});

export const ACTIVE_TIMER_QUERY_KEY = ['active-timer'] as const;

export const IDLE_TIMER: ActiveTimerResponse = {
  running: false,
  session: null,
  elapsed_seconds: 0,
};

/** `GET /api/time/timer` normalized; an unreachable backend reads as "no timer running". */
export const activeTimerQueryOptions = queryOptions({
  queryKey: ACTIVE_TIMER_QUERY_KEY,
  queryFn: async (): Promise<ActiveTimerResponse> => {
    try {
      return await getActiveTimer();
    } catch {
      return IDLE_TIMER;
    }
  },
});
