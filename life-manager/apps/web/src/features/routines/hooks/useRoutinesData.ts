import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createRoutine,
  createRoutineItem,
  deleteRoutine,
  deleteRoutineItem,
  exportWeeklyReviewByKey,
  getDailyCheckin,
  getIdealWeek,
  getRoutineAnalytics,
  getWeeklyReviewSummary,
  listRoutineLogs,
  listRoutines,
  logRoutineItem,
  setActiveDayProfile,
  upsertDailyCheckin,
  upsertIdealWeek,
  upsertWeeklyReviewByKey,
  type IdealWeekBlock,
  type RoutineDayProfile,
  type RoutineFrequencyType,
  type RoutineItem,
  type RoutineLog,
  type RoutineLogStatus,
  type RoutineTimeSlot,
  type RoutineTrackingType,
  type UpsertDailyCheckinPayload,
  type UpsertWeeklyReviewPayload,
} from '../api';
import {
  computeTopHabitStreak,
  filterRoutinesByDayProfile,
  groupRoutinesByTimeSlot,
  normalizeHeatmap365d,
  normalizeMatrix8x12,
  safeNumber,
} from '../routinesModel';

export type RoutinesWorkspaceTab = 'stacks' | 'ideal_week' | 'daily_pulse' | 'weekly_review';

/**
 * State, queries, mutations and derived telemetry of the Routines workspace (`/routines`):
 * day profile, selected date, guided runner, the new-stack / new-habit forms, quantitative habit
 * drafts, and every `/api/routines`, `/api/routine-logs`, `/api/ideal-week`, `/api/checkins` and
 * weekly-review call the page makes.
 */
export function useRoutinesData() {
  const queryClient = useQueryClient();
  const todayIso = useMemo(() => new Date().toISOString().slice(0, 10), []);

  const [activeProfile, setActiveProfile] = useState<RoutineDayProfile>('workday');
  const [activeTab, setActiveTab] = useState<RoutinesWorkspaceTab>('stacks');
  const [selectedDate, setSelectedDate] = useState<string>(todayIso);

  // Guided Routine Runner state
  const [runnerOpen, setRunnerOpen] = useState<boolean>(false);
  const [runnerStackId, setRunnerStackId] = useState<string | null>(null);

  // New Routine Stack form state
  const [showNewStackForm, setShowNewStackForm] = useState<boolean>(false);
  const [newStackName, setNewStackName] = useState<string>('');
  const [newStackSlot, setNewStackSlot] = useState<RoutineTimeSlot>('morning');
  const [newStackProfile, setNewStackProfile] = useState<RoutineDayProfile>('workday');
  const [newStackStartTime, setNewStackStartTime] = useState<string>('07:00');

  // Inline Add Habit Item state per stack
  const [addingItemForStackId, setAddingItemForStackId] = useState<string | null>(null);
  const [newItemTitle, setNewItemTitle] = useState<string>('');
  const [newItemTrackingType, setNewItemTrackingType] =
    useState<RoutineTrackingType>('boolean');
  const [newItemTargetValue, setNewItemTargetValue] = useState<string>('20');
  const [newItemUnit, setNewItemUnit] = useState<string>('min');
  const [newItemFrequency, setNewItemFrequency] = useState<RoutineFrequencyType>('daily');
  const [newItemMinutes, setNewItemMinutes] = useState<string>('10');
  const [newItemMvd, setNewItemMvd] = useState<boolean>(true);

  // Quantitative habit numeric draft values keyed by item.id
  const [quantDrafts, setQuantDrafts] = useState<Record<string, string>>({});

  // Queries
  const { data: routines = [] } = useQuery({
    queryKey: ['routines'],
    queryFn: async () => {
      try {
        return await listRoutines();
      } catch {
        return [];
      }
    },
  });

  const { data: routineLogs = [] } = useQuery({
    queryKey: ['routine-logs', selectedDate],
    queryFn: async () => {
      try {
        return await listRoutineLogs(selectedDate);
      } catch {
        return [];
      }
    },
  });

  const { data: analytics } = useQuery({
    queryKey: ['routines-analytics'],
    queryFn: async () => {
      try {
        return await getRoutineAnalytics();
      } catch {
        return null;
      }
    },
  });

  const { data: idealWeek } = useQuery({
    queryKey: ['ideal-week'],
    queryFn: async () => {
      try {
        return await getIdealWeek();
      } catch {
        return null;
      }
    },
  });

  const { data: dailyCheckin } = useQuery({
    queryKey: ['daily-checkin', selectedDate],
    queryFn: async () => {
      try {
        return await getDailyCheckin(selectedDate);
      } catch {
        return null;
      }
    },
  });

  const { data: weeklyReviewSummary } = useQuery({
    queryKey: ['weekly-review'],
    queryFn: async () => {
      try {
        return await getWeeklyReviewSummary();
      } catch {
        return null;
      }
    },
  });

  const invalidateAllRoutineQueries = () => {
    queryClient.invalidateQueries({ queryKey: ['routines'] });
    queryClient.invalidateQueries({ queryKey: ['routine-logs'] });
    queryClient.invalidateQueries({ queryKey: ['routines-analytics'] });
    queryClient.invalidateQueries({ queryKey: ['ideal-week'] });
    queryClient.invalidateQueries({ queryKey: ['daily-checkin'] });
    queryClient.invalidateQueries({ queryKey: ['weekly-review'] });
    queryClient.invalidateQueries({ queryKey: ['dashboards'] });
    queryClient.invalidateQueries({ queryKey: ['life-score'] });
  };

  // Mutations
  const switchDayProfileMutation = useMutation({
    mutationFn: async (profile: RoutineDayProfile) => {
      if (profile === 'all') return null;
      return setActiveDayProfile(profile, selectedDate);
    },
    onSuccess: () => {
      invalidateAllRoutineQueries();
    },
  });

  const logHabitMutation = useMutation({
    mutationFn: async (payload: {
      routine_item_id: string;
      log_date: string;
      status: RoutineLogStatus;
      numeric_value?: number | null;
      notes?: string;
    }) => {
      return logRoutineItem(payload);
    },
    onSuccess: () => {
      invalidateAllRoutineQueries();
    },
  });

  const createStackMutation = useMutation({
    mutationFn: async () => {
      const trimmed = newStackName.trim();
      if (!trimmed) throw new Error('Routine stack name cannot be empty.');
      return createRoutine({
        name: trimmed,
        time_slot: newStackSlot,
        day_profile: newStackProfile === 'all' ? 'workday' : newStackProfile,
        target_start_time:
          newStackStartTime.length === 5 ? `${newStackStartTime}:00` : newStackStartTime,
        active: true,
      });
    },
    onSuccess: () => {
      setNewStackName('');
      setShowNewStackForm(false);
      invalidateAllRoutineQueries();
    },
  });

  const deleteStackMutation = useMutation({
    mutationFn: async (stackId: string) => deleteRoutine(stackId),
    onSuccess: () => {
      invalidateAllRoutineQueries();
    },
  });

  const createItemMutation = useMutation({
    mutationFn: async (routineId: string) => {
      const trimmed = newItemTitle.trim();
      if (!trimmed) throw new Error('Habit title cannot be empty.');
      const isQuant =
        newItemTrackingType === 'numeric' || newItemTrackingType === 'duration';
      return createRoutineItem(routineId, {
        title: trimmed,
        tracking_type: newItemTrackingType,
        target_value: isQuant ? safeNumber(newItemTargetValue, 20) : null,
        unit: isQuant ? newItemUnit.trim() || 'min' : null,
        frequency_type: newItemFrequency,
        frequency_config: { mvd_included: newItemMvd },
        estimated_minutes: Math.max(1, Math.round(safeNumber(newItemMinutes, 10))),
      });
    },
    onSuccess: () => {
      setNewItemTitle('');
      setAddingItemForStackId(null);
      invalidateAllRoutineQueries();
    },
  });

  const deleteItemMutation = useMutation({
    mutationFn: async (itemId: string) => deleteRoutineItem(itemId),
    onSuccess: () => {
      invalidateAllRoutineQueries();
    },
  });

  const saveIdealWeekMutation = useMutation({
    mutationFn: async (blocks: IdealWeekBlock[]) => upsertIdealWeek(blocks),
    onSuccess: () => {
      invalidateAllRoutineQueries();
    },
  });

  const saveCheckinMutation = useMutation({
    mutationFn: async ({
      date,
      payload,
    }: {
      date: string;
      payload: UpsertDailyCheckinPayload;
    }) => upsertDailyCheckin(date, payload),
    onSuccess: () => {
      invalidateAllRoutineQueries();
    },
  });

  const exportWeeklyReviewMutation = useMutation({
    mutationFn: async ({
      isoWeek,
      payload,
      date,
    }: {
      isoWeek: string;
      payload: UpsertWeeklyReviewPayload;
      date: string;
    }) => {
      let exported: any = null;
      try {
        exported = await exportWeeklyReviewByKey(isoWeek, payload);
      } catch {
        exported = await upsertWeeklyReviewByKey(isoWeek, payload);
      }
      try {
        await upsertDailyCheckin(date, {
          day_profile_used: activeProfile === 'all' ? 'workday' : activeProfile,
          weekly_review_json: {
            week: isoWeek,
            wins_md: payload.wins_md ?? payload.wins,
            blockers_md: payload.blockers_md ?? payload.challenges_md,
            next_week_priorities: payload.next_week_priorities,
          },
        });
      } catch {
        // Non-fatal if checkin mirror already written by /reviews/{iso_week}/export
      }
      return {
        vaultPath:
          exported?.obsidian_vault_path ||
          exported?.vault_export_path ||
          `Reviews/${isoWeek}.md`,
      };
    },
    onSuccess: () => {
      invalidateAllRoutineQueries();
    },
  });

  // Lookup maps
  const todayLogsByItemId = useMemo(() => {
    const map = new Map<string, RoutineLog>();
    for (const stack of routines) {
      for (const l of stack.today_logs ?? []) {
        if (l?.routine_item_id) map.set(l.routine_item_id, l);
      }
    }
    for (const l of routineLogs) {
      if (l?.routine_item_id) map.set(l.routine_item_id, l);
    }
    return map;
  }, [routines, routineLogs]);

  const streaksByItemId = useMemo(() => {
    const map = new Map<
      string,
      { currentStreak: number; longestStreak: number; rate30d: number }
    >();
    for (const s of analytics?.streaks ?? []) {
      const id = s.routine_item_id || s.item_id || '';
      if (!id) continue;
      map.set(id, {
        currentStreak: Math.max(0, Math.round(safeNumber(s.current_streak, 0))),
        longestStreak: Math.max(
          0,
          Math.round(safeNumber(s.longest_streak ?? s.best_streak, 0)),
        ),
        rate30d: Math.max(0, Math.min(100, safeNumber(s.completion_rate_30d_pct, 0))),
      });
    }
    return map;
  }, [analytics]);

  const filteredStacks = useMemo(() => {
    return filterRoutinesByDayProfile(routines, activeProfile, {
      todayLogs: Array.from(todayLogsByItemId.values()),
      includeNonMatchingStacksInWorkday: true,
    });
  }, [routines, activeProfile, todayLogsByItemId]);

  const groupedSlotStacks = useMemo(() => {
    return groupRoutinesByTimeSlot(filteredStacks);
  }, [filteredStacks]);

  const matrix96 = useMemo(() => {
    return normalizeMatrix8x12(analytics?.matrix_8x12);
  }, [analytics]);

  const heatmap365 = useMemo(() => {
    return normalizeHeatmap365d(analytics?.heatmap_365d);
  }, [analytics]);

  const { maxCurrentStreak, maxLongestStreak } = useMemo(() => {
    return computeTopHabitStreak(analytics);
  }, [analytics]);

  const liveAdherencePct = useMemo(() => {
    return Math.max(0, Math.min(100, safeNumber(analytics?.consistency_score_pct, 0)));
  }, [analytics]);

  const totalHabitItemsCount = useMemo(() => {
    return routines.reduce((sum, r) => sum + (r.items?.length ?? 0), 0);
  }, [routines]);

  const handleSelectDayProfile = (profile: RoutineDayProfile) => {
    setActiveProfile(profile);
    if (profile !== 'all') {
      switchDayProfileMutation.mutate(profile);
    }
  };

  const handleQuickLogHabit = async (
    item: RoutineItem,
    status: RoutineLogStatus,
  ) => {
    const isQuant =
      item.tracking_type === 'numeric' || item.tracking_type === 'duration';
    const rawDraft = quantDrafts[item.id];
    let numericValue: number | null = null;

    if (isQuant) {
      if (rawDraft !== undefined && rawDraft.trim() !== '' && Number.isFinite(Number(rawDraft))) {
        numericValue = Number(rawDraft);
      } else if (status === 'completed') {
        numericValue = safeNumber(
          item.target_value,
          Math.max(1, safeNumber(item.estimated_minutes, 10)),
        );
      } else if (status === 'partial') {
        const target = safeNumber(
          item.target_value,
          Math.max(1, safeNumber(item.estimated_minutes, 10)),
        );
        numericValue = Number((target * 0.5).toFixed(1));
      }
    }

    try {
      await logHabitMutation.mutateAsync({
        routine_item_id: item.id,
        log_date: selectedDate,
        status,
        numeric_value: numericValue,
      });
    } catch {
      // Handled via mutation state
    }
  };

  return {
    selectedDate,
    setSelectedDate,
    activeProfile,
    activeTab,
    setActiveTab,
    runnerOpen,
    setRunnerOpen,
    runnerStackId,
    setRunnerStackId,
    showNewStackForm,
    setShowNewStackForm,
    newStackName,
    setNewStackName,
    newStackSlot,
    setNewStackSlot,
    newStackProfile,
    setNewStackProfile,
    newStackStartTime,
    setNewStackStartTime,
    addingItemForStackId,
    setAddingItemForStackId,
    newItemTitle,
    setNewItemTitle,
    newItemTrackingType,
    setNewItemTrackingType,
    newItemTargetValue,
    setNewItemTargetValue,
    newItemUnit,
    setNewItemUnit,
    newItemFrequency,
    setNewItemFrequency,
    newItemMinutes,
    setNewItemMinutes,
    newItemMvd,
    setNewItemMvd,
    quantDrafts,
    setQuantDrafts,
    routines,
    analytics,
    idealWeek,
    dailyCheckin,
    weeklyReviewSummary,
    logHabitMutation,
    createStackMutation,
    deleteStackMutation,
    createItemMutation,
    deleteItemMutation,
    saveIdealWeekMutation,
    saveCheckinMutation,
    exportWeeklyReviewMutation,
    todayLogsByItemId,
    streaksByItemId,
    filteredStacks,
    groupedSlotStacks,
    matrix96,
    heatmap365,
    maxCurrentStreak,
    maxLongestStreak,
    liveAdherencePct,
    totalHabitItemsCount,
    handleSelectDayProfile,
    handleQuickLogHabit,
  };
}

export type RoutinesData = ReturnType<typeof useRoutinesData>;
