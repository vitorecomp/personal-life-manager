import React, { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createGoal,
  createGoalCheckin,
  createKeyResult,
  deleteGoal,
  deleteKeyResult,
  getGoalBlueprint,
  listGoalCheckins,
  listGoals,
  listYearlyCycles,
  normalizeBlueprintLayout,
  normalizeYearlyCycle,
  safeFiniteNumber,
  updateGoal,
  updateGoalBlueprintPos,
  updateKeyResult,
  upsertYearlyCycle,
  type BlueprintPos,
  type CycleStatus,
  type GoalKeyResult,
  type GoalPillar,
  type GoalStatus,
  type KrMetricType,
  type OkrQuarter,
} from '../api';

export type GoalsViewMode = 'all' | 'blueprint' | 'okr';

/**
 * State, queries, mutations and handlers of the Goals page (`/goals`): the selected annual cycle,
 * view mode and pillar filter, the cycle / goal / key-result / check-in forms, the derived focus
 * cap and blueprint layout, and every write against `/api/goals/*`.
 */
export function useGoalsData() {
  const queryClient = useQueryClient();

  const [selectedYear, setSelectedYear] = useState<number>(2026);
  const [viewMode, setViewMode] = useState<GoalsViewMode>('all');
  const [pillarFilter, setPillarFilter] = useState<string>('ALL');
  const [selectedGoalId, setSelectedGoalId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Cycle Editor Modal state
  const [cycleModalOpen, setCycleModalOpen] = useState(false);
  const [cycleThemeInput, setCycleThemeInput] = useState('');
  const [cycleVisionInput, setCycleVisionInput] = useState('');
  const [cycleAntiGoalsInput, setCycleAntiGoalsInput] = useState('');
  const [cycleFocusCapInput, setCycleFocusCapInput] = useState('6');
  const [cycleStatusInput, setCycleStatusInput] = useState<CycleStatus>('active');

  // New Goal Modal state
  const [newGoalModalOpen, setNewGoalModalOpen] = useState(false);
  const [goalTitleInput, setGoalTitleInput] = useState('');
  const [goalCodeInput, setGoalCodeInput] = useState('');
  const [goalPillarInput, setGoalPillarInput] = useState<GoalPillar>('systems');
  const [goalStatusInput, setGoalStatusInput] = useState<GoalStatus>('in_progress');
  const [goalPriorityInput, setGoalPriorityInput] = useState('1');
  const [goalConfidenceInput, setGoalConfidenceInput] = useState('8');
  const [goalTargetDateInput, setGoalTargetDateInput] = useState('2026-12-31');
  const [goalWhyInput, setGoalWhyInput] = useState('');

  // Add Key Result Modal state
  const [krModalGoalId, setKrModalGoalId] = useState<string | null>(null);
  const [krTitleInput, setKrTitleInput] = useState('');
  const [krCodeInput, setKrCodeInput] = useState('');
  const [krQuarterInput, setKrQuarterInput] = useState<OkrQuarter>('Q1');
  const [krMetricTypeInput, setKrMetricTypeInput] = useState<KrMetricType>('numeric');
  const [krStartInput, setKrStartInput] = useState('0');
  const [krCurrentInput, setKrCurrentInput] = useState('0');
  const [krTargetInput, setKrTargetInput] = useState('100');
  const [krUnitInput, setKrUnitInput] = useState('%');
  const [krWeightInput, setKrWeightInput] = useState('1');
  const [krLinkedEntityInput, setKrLinkedEntityInput] = useState('');
  const [krMilestonesInput, setKrMilestonesInput] = useState(
    'Design Spec, Implement Engine, Verify Telemetry',
  );

  // Goal Check-in Drawer/Modal state
  const [checkinGoalId, setCheckinGoalId] = useState<string | null>(null);
  const [checkinConfidenceInput, setCheckinConfidenceInput] = useState('8');
  const [checkinWinsInput, setCheckinWinsInput] = useState('');
  const [checkinBlockersInput, setCheckinBlockersInput] = useState('');
  const [checkinNextStepsInput, setCheckinNextStepsInput] = useState('');
  const [checkinKrIdInput, setCheckinKrIdInput] = useState('');
  const [checkinKrValueInput, setCheckinKrValueInput] = useState('');

  // Queries
  const { data: cycles = [] } = useQuery({
    queryKey: ['goals', 'cycles'],
    queryFn: async () => {
      try {
        return await listYearlyCycles();
      } catch {
        return [
          normalizeYearlyCycle({ year: 2026 }, 2026),
          normalizeYearlyCycle({ year: 2027, status: 'planning' }, 2027),
        ];
      }
    },
  });

  const activeCycle = useMemo(() => {
    const found = cycles.find((c) => c.year === selectedYear);
    return found ?? normalizeYearlyCycle({ year: selectedYear }, selectedYear);
  }, [cycles, selectedYear]);

  const { data: goals = [] } = useQuery({
    queryKey: ['goals', 'list', selectedYear],
    queryFn: async () => {
      try {
        return await listGoals({ year: selectedYear });
      } catch {
        return [];
      }
    },
  });

  const filteredGoals = useMemo(() => {
    if (pillarFilter === 'ALL') return goals;
    return goals.filter((g) => g.pillar === pillarFilter);
  }, [goals, pillarFilter]);

  const { data: blueprintData } = useQuery({
    queryKey: ['goals-blueprint', selectedYear, goals.length],
    queryFn: async () => {
      try {
        return await getGoalBlueprint(selectedYear, goals, activeCycle);
      } catch {
        return normalizeBlueprintLayout({}, selectedYear, goals, activeCycle);
      }
    },
  });

  const effectiveBlueprint = useMemo(() => {
    return normalizeBlueprintLayout(blueprintData ?? {}, selectedYear, goals, activeCycle);
  }, [blueprintData, selectedYear, goals, activeCycle]);

  const activeCheckinGoal = useMemo(() => {
    const targetId = checkinGoalId ?? selectedGoalId ?? goals[0]?.id ?? null;
    return goals.find((g) => g.id === targetId) ?? null;
  }, [checkinGoalId, selectedGoalId, goals]);

  const { data: activeGoalCheckins = [] } = useQuery({
    queryKey: ['goals', 'checkins', activeCheckinGoal?.id],
    enabled: Boolean(activeCheckinGoal?.id),
    queryFn: async () => {
      if (!activeCheckinGoal?.id) return [];
      try {
        return await listGoalCheckins(activeCheckinGoal.id);
      } catch {
        return activeCheckinGoal.checkins ?? [];
      }
    },
  });

  // Focus Cap calculation
  const activeGoalsCount = useMemo(() => {
    const localActive = goals.filter(
      (g) => g.status === 'not_started' || g.status === 'in_progress',
    ).length;
    const serverReported = goals.reduce(
      (max, g) => Math.max(max, safeFiniteNumber(g.active_goals_in_cycle, 0)),
      0,
    );
    return Math.max(localActive, serverReported);
  }, [goals]);

  const focusCapLimit = useMemo(() => {
    const goalCap = goals[0]?.focus_cap_limit;
    return Math.max(1, safeFiniteNumber(goalCap ?? activeCycle.focus_cap_limit, 6));
  }, [goals, activeCycle.focus_cap_limit]);

  const focusCapExceeded = useMemo(() => {
    return (
      activeGoalsCount > focusCapLimit || goals.some((g) => Boolean(g.focus_cap_exceeded))
    );
  }, [activeGoalsCount, focusCapLimit, goals]);

  const refreshGoalsQueries = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['goals'] }),
      queryClient.invalidateQueries({ queryKey: ['goals-blueprint'] }),
    ]);
  };

  // Mutations
  const upsertCycleMutation = useMutation({
    mutationFn: (payload: {
      year: number;
      theme: string;
      vision_md: string;
      anti_goals_md: string;
      focus_cap_limit: number;
      status: CycleStatus;
    }) => upsertYearlyCycle(payload.year, payload),
    onSuccess: async () => {
      await refreshGoalsQueries();
    },
  });

  const createGoalMutation = useMutation({
    mutationFn: createGoal,
    onSuccess: async () => {
      await refreshGoalsQueries();
    },
  });

  const updateGoalMutation = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: Parameters<typeof updateGoal>[1] }) =>
      updateGoal(id, payload),
    onSuccess: async () => {
      await refreshGoalsQueries();
    },
  });

  const deleteGoalMutation = useMutation({
    mutationFn: deleteGoal,
    onSuccess: async () => {
      await refreshGoalsQueries();
    },
  });

  const pinGoalPosMutation = useMutation({
    mutationFn: ({ goalId, pos }: { goalId: string; pos: BlueprintPos }) =>
      updateGoalBlueprintPos(goalId, pos),
    onSuccess: async () => {
      await refreshGoalsQueries();
    },
  });

  const createKrMutation = useMutation({
    mutationFn: ({
      goalId,
      payload,
    }: {
      goalId: string;
      payload: Parameters<typeof createKeyResult>[1];
    }) => createKeyResult(goalId, payload),
    onSuccess: async () => {
      await refreshGoalsQueries();
    },
  });

  const updateKrMutation = useMutation({
    mutationFn: ({
      krId,
      payload,
    }: {
      krId: string;
      payload: Parameters<typeof updateKeyResult>[1];
    }) => updateKeyResult(krId, payload),
    onSuccess: async () => {
      await refreshGoalsQueries();
    },
  });

  const deleteKrMutation = useMutation({
    mutationFn: deleteKeyResult,
    onSuccess: async () => {
      await refreshGoalsQueries();
    },
  });

  const createCheckinMutation = useMutation({
    mutationFn: ({
      goalId,
      payload,
    }: {
      goalId: string;
      payload: Parameters<typeof createGoalCheckin>[1];
    }) => createGoalCheckin(goalId, payload),
    onSuccess: async () => {
      await refreshGoalsQueries();
    },
  });

  // Handlers
  const handleOpenCycleEditor = () => {
    setCycleThemeInput(activeCycle.theme);
    setCycleVisionInput(activeCycle.vision_md);
    setCycleAntiGoalsInput(activeCycle.anti_goals_md);
    setCycleFocusCapInput(String(activeCycle.focus_cap_limit));
    setCycleStatusInput(activeCycle.status);
    setErrorMessage(null);
    setCycleModalOpen(true);
  };

  const handleSaveCycle = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    const trimmedTheme = cycleThemeInput.trim();
    if (!trimmedTheme) {
      setErrorMessage('Cycle theme must not be empty.');
      return;
    }
    const cap = Math.max(1, Math.round(safeFiniteNumber(cycleFocusCapInput, 6)));
    try {
      await upsertCycleMutation.mutateAsync({
        year: selectedYear,
        theme: trimmedTheme,
        vision_md: cycleVisionInput.trim(),
        anti_goals_md: cycleAntiGoalsInput.trim(),
        focus_cap_limit: cap,
        status: cycleStatusInput,
      });
      setCycleModalOpen(false);
      setStatusMessage(`Cycle ${selectedYear} strategic blueprint updated.`);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to update annual cycle.');
    }
  };

  const handleCreateGoal = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    const cleanTitle = goalTitleInput.trim();
    if (!cleanTitle) {
      setErrorMessage('Goal title must not be empty.');
      return;
    }
    try {
      const created = await createGoalMutation.mutateAsync({
        year: selectedYear,
        pillar: goalPillarInput,
        code: goalCodeInput.trim() || undefined,
        title: cleanTitle,
        status: goalStatusInput,
        priority_rank: Math.max(1, Math.round(safeFiniteNumber(goalPriorityInput, 1))),
        confidence_score: Math.min(
          10,
          Math.max(1, Math.round(safeFiniteNumber(goalConfidenceInput, 8))),
        ),
        target_date: goalTargetDateInput.trim() || null,
        why_motivation_md: goalWhyInput.trim(),
      });
      setSelectedGoalId(created.id);
      setGoalTitleInput('');
      setGoalCodeInput('');
      setGoalWhyInput('');
      setNewGoalModalOpen(false);
      setStatusMessage(`Objective ${created.code} (${created.title}) created.`);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to create objective.');
    }
  };

  const handlePinGoalPosition = async (goalId: string, pos: BlueprintPos) => {
    if (!goalId || goalId.startsWith('cycle-')) return;
    try {
      await pinGoalPosMutation.mutateAsync({ goalId, pos });
      setStatusMessage(`Pinned room node coordinates (${pos.x}, ${pos.y}).`);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to persist blueprint node position.');
    }
  };

  const handleCreateKr = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!krModalGoalId) return;
    setErrorMessage(null);
    const cleanTitle = krTitleInput.trim();
    if (!cleanTitle) {
      setErrorMessage('Key Result title must not be empty.');
      return;
    }
    const milestones_json =
      krMetricTypeInput === 'milestones'
        ? krMilestonesInput
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
            .map((title, idx) => ({
              id: `ms-${idx + 1}`,
              title,
              done: false,
              weight: 1,
            }))
        : undefined;

    try {
      await createKrMutation.mutateAsync({
        goalId: krModalGoalId,
        payload: {
          quarter: krQuarterInput,
          code: krCodeInput.trim() || undefined,
          title: cleanTitle,
          metric_type: krMetricTypeInput,
          start_value: safeFiniteNumber(krStartInput, 0),
          current_value: safeFiniteNumber(krCurrentInput, 0),
          target_value:
            krMetricTypeInput === 'binary' ? 1 : safeFiniteNumber(krTargetInput, 100),
          unit: krUnitInput.trim() || '%',
          weight: Math.max(0.1, safeFiniteNumber(krWeightInput, 1)),
          linked_entity_id: krLinkedEntityInput.trim() || null,
          milestones_json,
        },
      });
      setKrTitleInput('');
      setKrCodeInput('');
      setKrModalGoalId(null);
      setStatusMessage('Key Result added and weighted rollup recalculated.');
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to create Key Result.');
    }
  };

  const handleStepOrToggleKr = async (kr: GoalKeyResult) => {
    setErrorMessage(null);
    try {
      if (kr.metric_type === 'binary') {
        const nextVal = kr.current_value_num >= 1 ? 0 : 1;
        await updateKrMutation.mutateAsync({
          krId: kr.id,
          payload: { current_value: nextVal },
        });
        return;
      }
      if (kr.metric_type === 'milestones' && kr.milestones_json.length > 0) {
        const firstIncompleteIdx = kr.milestones_json.findIndex((m) => !m.done);
        const updatedMilestones = kr.milestones_json.map((m, idx) =>
          idx === (firstIncompleteIdx === -1 ? 0 : firstIncompleteIdx)
            ? { ...m, done: firstIncompleteIdx !== -1, completed: firstIncompleteIdx !== -1 }
            : m,
        );
        await updateKrMutation.mutateAsync({
          krId: kr.id,
          payload: { milestones_json: updatedMilestones },
        });
        return;
      }
      const step = Math.max(1, Math.abs(kr.target_value_num - kr.start_value_num) * 0.25);
      const nextVal = Math.min(kr.target_value_num, kr.current_value_num + step);
      await updateKrMutation.mutateAsync({
        krId: kr.id,
        payload: { current_value: Math.round(nextVal * 100) / 100 },
      });
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to update Key Result.');
    }
  };

  const handleSubmitCheckin = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetGoal = activeCheckinGoal;
    if (!targetGoal) return;
    setErrorMessage(null);
    const conf = Math.min(
      10,
      Math.max(1, Math.round(safeFiniteNumber(checkinConfidenceInput, 8))),
    );
    try {
      await createCheckinMutation.mutateAsync({
        goalId: targetGoal.id,
        payload: {
          confidence_score: conf,
          wins_md: checkinWinsInput.trim() || 'Maintained execution cadence.',
          blockers_md: checkinBlockersInput.trim(),
          next_steps_md: checkinNextStepsInput.trim(),
          ...(checkinKrIdInput
            ? {
                kr_id: checkinKrIdInput,
                kr_current_value: safeFiniteNumber(checkinKrValueInput, 0),
              }
            : {}),
        },
      });
      setCheckinWinsInput('');
      setCheckinBlockersInput('');
      setCheckinNextStepsInput('');
      setCheckinKrIdInput('');
      setCheckinKrValueInput('');
      setStatusMessage(`Check-in logged for ${targetGoal.code}.`);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to submit goal check-in.');
    }
  };

  const cycleYears = useMemo(() => {
    const set = new Set<number>([2026, 2027, ...cycles.map((c) => c.year)]);
    return Array.from(set).sort((a, b) => a - b);
  }, [cycles]);

  return {
    selectedYear,
    setSelectedYear,
    viewMode,
    setViewMode,
    pillarFilter,
    setPillarFilter,
    selectedGoalId,
    setSelectedGoalId,
    statusMessage,
    setStatusMessage,
    errorMessage,
    setErrorMessage,
    cycleModalOpen,
    setCycleModalOpen,
    cycleThemeInput,
    setCycleThemeInput,
    cycleVisionInput,
    setCycleVisionInput,
    cycleAntiGoalsInput,
    setCycleAntiGoalsInput,
    cycleFocusCapInput,
    setCycleFocusCapInput,
    cycleStatusInput,
    setCycleStatusInput,
    newGoalModalOpen,
    setNewGoalModalOpen,
    goalTitleInput,
    setGoalTitleInput,
    goalCodeInput,
    setGoalCodeInput,
    goalPillarInput,
    setGoalPillarInput,
    goalStatusInput,
    setGoalStatusInput,
    goalPriorityInput,
    setGoalPriorityInput,
    goalConfidenceInput,
    setGoalConfidenceInput,
    goalTargetDateInput,
    setGoalTargetDateInput,
    goalWhyInput,
    setGoalWhyInput,
    krModalGoalId,
    setKrModalGoalId,
    krTitleInput,
    setKrTitleInput,
    krQuarterInput,
    setKrQuarterInput,
    krMetricTypeInput,
    setKrMetricTypeInput,
    krStartInput,
    setKrStartInput,
    krCurrentInput,
    setKrCurrentInput,
    krTargetInput,
    setKrTargetInput,
    krUnitInput,
    setKrUnitInput,
    krWeightInput,
    setKrWeightInput,
    krLinkedEntityInput,
    setKrLinkedEntityInput,
    krMilestonesInput,
    setKrMilestonesInput,
    setCheckinGoalId,
    checkinConfidenceInput,
    setCheckinConfidenceInput,
    checkinWinsInput,
    setCheckinWinsInput,
    checkinBlockersInput,
    setCheckinBlockersInput,
    checkinNextStepsInput,
    setCheckinNextStepsInput,
    activeCycle,
    goals,
    filteredGoals,
    effectiveBlueprint,
    activeCheckinGoal,
    activeGoalCheckins,
    activeGoalsCount,
    focusCapLimit,
    focusCapExceeded,
    deleteGoalMutation,
    deleteKrMutation,
    handleOpenCycleEditor,
    handleSaveCycle,
    handleCreateGoal,
    handlePinGoalPosition,
    handleCreateKr,
    handleStepOrToggleKr,
    handleSubmitCheckin,
    cycleYears,
  };
}

export type GoalsData = ReturnType<typeof useGoalsData>;
