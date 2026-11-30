import React, { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createProject,
  createTask,
  createTimeSession,
  deleteTask,
  deleteTimeSession,
  getTaskFlow,
  getTodayCapacity,
  listProjects,
  listTimeSessions,
  startTimer,
  stopTimer,
  updateTask,
  updateTaskStatus,
  type ProjectArea,
  type ProjectItem,
  type TaskEnergyLevel,
  type TaskPriority,
  type TaskStatus,
  type TodoTask,
  type UpdateTaskPayload,
} from '../api';
import {
  computeTodayCapacity,
  extractCycleDetectedError,
  FALLBACK_PROJECTS,
  FALLBACK_TASKS,
  filterTasksForView,
  parseInlineQuickCapture,
  type GtdPerspective,
  type TodoLayoutMode,
} from '../todosModel';
import { activeTimerQueryOptions, tasksQueryOptions } from '../queries';
import { useAppStore } from '../../../shared/store/appStore';

/**
 * State, queries, mutations, derived model and handlers of the Todos page (`/todos`): every
 * piece of page-level state lives here so the sections below stay presentational.
 */
export function useTodosData() {
  const queryClient = useQueryClient();
  const setSelectedEntity = useAppStore((s) => s.setSelectedEntity);
  const pendingInspectTaskId = useAppStore((s) => s.pendingInspectTaskId);
  const requestTaskInspect = useAppStore((s) => s.requestTaskInspect);

  const [perspective, setPerspective] = useState<GtdPerspective>('all');
  const [layoutMode, setLayoutMode] = useState<TodoLayoutMode>('signal');
  const [selectedProjectId, setSelectedProjectId] = useState<string>('all');
  const [priorityFilter, setPriorityFilter] = useState<TaskPriority | 'all'>('all');
  const [energyFilter, setEnergyFilter] = useState<TaskEnergyLevel | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');

  const [quickCaptureText, setQuickCaptureText] = useState<string>('');
  const [pageBannerError, setPageBannerError] = useState<string | null>(null);

  const [showNewProjectForm, setShowNewProjectForm] = useState<boolean>(false);
  const [newProjectName, setNewProjectName] = useState<string>('');
  const [newProjectArea, setNewProjectArea] = useState<ProjectArea>('system');

  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [inspectedTask, setInspectedTask] = useState<TodoTask | null>(null);
  const [inspectorError, setInspectorError] = useState<string | null>(null);

  // 1. Queries
  const { data: fetchedTasks, isError: tasksError } = useQuery(tasksQueryOptions);

  const { data: fetchedProjects } = useQuery({
    queryKey: ['projects'],
    queryFn: async () => {
      try {
        return await listProjects();
      } catch {
        return [];
      }
    },
  });

  const { data: apiCapacity } = useQuery({
    queryKey: ['tasks-capacity'],
    queryFn: async () => {
      try {
        return await getTodayCapacity();
      } catch {
        return null;
      }
    },
  });

  const activeProjectFilterId =
    selectedProjectId && selectedProjectId !== 'all' ? selectedProjectId : null;

  const { data: apiFlow } = useQuery({
    queryKey: ['tasks-flow', activeProjectFilterId],
    queryFn: async () => {
      try {
        return await getTaskFlow(activeProjectFilterId);
      } catch {
        return null;
      }
    },
  });

  const { data: activeTimer } = useQuery(activeTimerQueryOptions);

  const { data: inspectedTaskSessions = [] } = useQuery({
    queryKey: ['time-sessions', inspectedTask?.id],
    queryFn: async () => {
      if (!inspectedTask?.id) return [];
      try {
        return await listTimeSessions({ task_id: inspectedTask.id, limit: 25 });
      } catch {
        return [];
      }
    },
    enabled: Boolean(inspectedTask?.id),
  });

  const projects: readonly ProjectItem[] = useMemo(() => {
    if (fetchedProjects && fetchedProjects.length > 0) return fetchedProjects;
    return FALLBACK_PROJECTS;
  }, [fetchedProjects]);

  const allTasks: readonly TodoTask[] = useMemo(() => {
    if (fetchedTasks && fetchedTasks.length > 0) return fetchedTasks;
    if (tasksError || !fetchedTasks) return FALLBACK_TASKS;
    return FALLBACK_TASKS;
  }, [fetchedTasks, tasksError]);

  const invalidateTodoQueries = () => {
    queryClient.invalidateQueries({ queryKey: ['tasks'] });
    queryClient.invalidateQueries({ queryKey: ['tasks-capacity'] });
    queryClient.invalidateQueries({ queryKey: ['tasks-flow'] });
    queryClient.invalidateQueries({ queryKey: ['projects'] });
    queryClient.invalidateQueries({ queryKey: ['dashboards'] });
    queryClient.invalidateQueries({ queryKey: ['goals'] });
  };

  // 2. Mutations
  const createTaskMutation = useMutation({
    mutationFn: createTask,
    onSuccess: () => {
      setPageBannerError(null);
      invalidateTodoQueries();
    },
    onError: (err: unknown) => {
      setPageBannerError(extractCycleDetectedError(err));
    },
  });

  const updateTaskMutation = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: UpdateTaskPayload }) =>
      updateTask(id, payload),
    onSuccess: (updated) => {
      setInspectorError(null);
      setPageBannerError(null);
      setInspectedTask(updated);
      invalidateTodoQueries();
    },
    onError: (err: unknown) => {
      const formatted = extractCycleDetectedError(err);
      setInspectorError(formatted);
      setPageBannerError(formatted);
    },
  });

  const statusMutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: TaskStatus }) =>
      updateTaskStatus(id, status),
    onSuccess: () => {
      invalidateTodoQueries();
    },
    onError: (err: unknown) => {
      setPageBannerError(extractCycleDetectedError(err));
    },
  });

  const deleteTaskMutation = useMutation({
    mutationFn: (id: string) => deleteTask(id),
    onSuccess: () => {
      setInspectedTask(null);
      invalidateTodoQueries();
    },
    onError: (err: unknown) => {
      setPageBannerError(extractCycleDetectedError(err));
    },
  });

  const createProjectMutation = useMutation({
    mutationFn: createProject,
    onSuccess: (created) => {
      setNewProjectName('');
      setShowNewProjectForm(false);
      setSelectedProjectId(created.id);
      queryClient.invalidateQueries({ queryKey: ['projects'] });
      queryClient.invalidateQueries({ queryKey: ['tasks-flow'] });
    },
    onError: (err: unknown) => {
      setPageBannerError(extractCycleDetectedError(err));
    },
  });

  const toggleTimerMutation = useMutation({
    mutationFn: async (task: TodoTask) => {
      const runningTaskId = activeTimer?.running ? activeTimer?.session?.task_id : null;
      if (activeTimer?.running && runningTaskId && String(runningTaskId) === String(task.id)) {
        await stopTimer({ notes: `Completed focus block on ${task.title}` });
        return { stopped: true };
      }
      await startTimer({
        task_id: task.id,
        category: task.energy_level === 'deep' ? 'deep_work' : 'admin',
        timer_mode: 'pomodoro_25_5',
        work_minutes: 25,
        break_minutes: 5,
      });
      return { stopped: false };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['active-timer'] });
      queryClient.invalidateQueries({ queryKey: ['time-stats'] });
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      queryClient.invalidateQueries({ queryKey: ['tasks-capacity'] });
      queryClient.invalidateQueries({ queryKey: ['tasks-flow'] });
    },
    onError: (err: unknown) => {
      setPageBannerError(extractCycleDetectedError(err));
    },
  });

  const logSessionMutation = useMutation({
    mutationFn: ({
      taskId,
      durationMinutes,
      notes,
    }: {
      taskId: string;
      durationMinutes: number;
      notes: string;
    }) =>
      createTimeSession({
        task_id: taskId,
        category: 'deep_work',
        timer_mode: 'pomodoro_25_5',
        duration_seconds: durationMinutes * 60,
        notes,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['time-sessions'] });
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      queryClient.invalidateQueries({ queryKey: ['tasks-capacity'] });
      queryClient.invalidateQueries({ queryKey: ['time-stats'] });
    },
    onError: (err: unknown) => {
      setPageBannerError(extractCycleDetectedError(err));
    },
  });

  const deleteSessionMutation = useMutation({
    mutationFn: (sessionId: string) => deleteTimeSession(sessionId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['time-sessions'] });
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      queryClient.invalidateQueries({ queryKey: ['tasks-capacity'] });
      queryClient.invalidateQueries({ queryKey: ['time-stats'] });
    },
    onError: (err: unknown) => {
      setPageBannerError(extractCycleDetectedError(err));
    },
  });

  // 3. Derived Model State
  const liveQuickPreview = useMemo(() => {
    const trimmed = quickCaptureText.trim();
    if (!trimmed) return null;
    return parseInlineQuickCapture(trimmed);
  }, [quickCaptureText]);

  const capacity = useMemo(
    () => computeTodayCapacity(allTasks, apiCapacity),
    [allTasks, apiCapacity],
  );

  const filtered = useMemo(
    () =>
      filterTasksForView(
        allTasks,
        {
          perspective,
          selectedProjectId,
          searchQuery,
          priorityFilter,
          energyFilter,
        },
        projects,
      ),
    [allTasks, perspective, selectedProjectId, searchQuery, priorityFilter, energyFilter, projects],
  );

  const selectedProjectObj = useMemo(
    () =>
      selectedProjectId && selectedProjectId !== 'all'
        ? (projects.find((p) => p.id === selectedProjectId) ?? null)
        : null,
    [projects, selectedProjectId],
  );

  // 4. Handlers
  const handleQuickCaptureSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = quickCaptureText.trim();
    // CRITICAL E2E Rule (T2:361-385): Empty or whitespace-only string must do nothing!
    if (!trimmed) {
      return;
    }

    const parsed = parseInlineQuickCapture(trimmed);
    const cleanTitle = (parsed.clean_title || parsed.title || trimmed).trim();
    if (!cleanTitle) {
      return;
    }

    let resolvedProjectId: string | undefined =
      selectedProjectId && selectedProjectId !== 'all' ? selectedProjectId : undefined;
    if (!resolvedProjectId && parsed.project_hint) {
      const hintLower = parsed.project_hint.toLowerCase();
      const matchedProj = projects.find(
        (p) => p.name.toLowerCase().replace(/\s+/g, '') === hintLower.replace(/\s+/g, ''),
      );
      if (matchedProj) {
        resolvedProjectId = matchedProj.id;
      }
    }

    try {
      await createTaskMutation.mutateAsync({
        title: cleanTitle,
        quick_capture: trimmed,
        tags: parsed.tags,
        priority: (parsed.priority as TaskPriority) ?? 'medium',
        energy_level: (parsed.energy_level as TaskEnergyLevel) ?? null,
        scheduled_date: parsed.scheduled_date ?? null,
        due_date: parsed.due_at ?? null,
        estimated_minutes: parsed.estimated_minutes ?? null,
        status: (parsed.status as TaskStatus) ?? 'todo',
        project_id: resolvedProjectId ?? null,
      });

      setQuickCaptureText('');
    } catch {
      // Error already captured by createTaskMutation.onError -> setPageBannerError
    }
  };

  const handleCreateNewProject = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newProjectName.trim();
    if (!clean) return;
    try {
      await createProjectMutation.mutateAsync({
        name: clean,
        area: newProjectArea,
        status: 'active',
        color: '#F87C18',
      });
    } catch {
      // Error already captured by createProjectMutation.onError -> setPageBannerError
    }
  };

  const handleSelectTask = (task: TodoTask) => {
    setSelectedTaskId(task.id);
    setSelectedEntity(task.id, task.title);
  };

  const handleInspectTask = (task: TodoTask) => {
    setSelectedTaskId(task.id);
    setSelectedEntity(task.id, task.title);
    setInspectorError(null);
    setInspectedTask(task);
  };

  // Another surface (the top-bar game's [OPEN]) asked to open a task's inspector: do it once the
  // fetched list has that task, then clear the request.
  useEffect(() => {
    if (!pendingInspectTaskId || fetchedTasks === undefined) return;
    const task = fetchedTasks.find((t) => t.id === pendingInspectTaskId);
    requestTaskInspect(null);
    if (task) {
      setSelectedTaskId(task.id);
      setSelectedEntity(task.id, task.title);
      setInspectorError(null);
      setInspectedTask(task);
    }
  }, [pendingInspectTaskId, fetchedTasks, requestTaskInspect, setSelectedEntity]);

  const handleCreateSubtask = (parentTask: TodoTask, subTitle: string) => {
    const clean = subTitle.trim();
    if (!clean) return;
    createTaskMutation.mutate({
      title: clean,
      status: 'todo',
      priority: parentTask.priority,
      project_id: parentTask.project_id ?? null,
      parent_task_id: parentTask.id,
      scheduled_date: parentTask.scheduled_date ?? null,
      estimated_minutes: 20,
    });
  };

  const plannedHours = Number((capacity.planned_minutes / 60).toFixed(1));
  const capacityHours = Number((capacity.focus_capacity_minutes / 60).toFixed(1));
  const clampedUtilBarPct = Math.min(100, Math.max(0, Math.round(capacity.utilization_pct)));

  const activeTimerTaskId = activeTimer?.running ? activeTimer?.session?.task_id : null;

  const perspectiveTabs = useMemo(
    () => [
      { id: 'all' as const, code: '00', label: 'ALL TASKS' },
      { id: 'inbox' as const, code: '01', label: 'INBOX' },
      { id: 'today' as const, code: '02', label: 'TODAY' },
      { id: 'upcoming' as const, code: '03', label: 'UPCOMING' },
      { id: 'projects' as const, code: '04', label: 'PROJECTS' },
      { id: 'someday' as const, code: '05', label: 'SOMEDAY' },
    ],
    [],
  );

  const layoutTabs = useMemo(
    () => [
      {
        id: 'signal' as const,
        code: 'REF-05',
        label: 'SIGNAL LIST (REF-05)',
      },
      {
        id: 'flow' as const,
        code: 'REF-04',
        label: 'PROJECT FLOW (TERMINAL-I/O)',
      },
      {
        id: 'matrix' as const,
        code: '2x2',
        label: 'EISENHOWER MATRIX (URGENT / IMPORTANT)',
      },
    ],
    [],
  );

  return {
    perspective,
    setPerspective,
    layoutMode,
    setLayoutMode,
    selectedProjectId,
    setSelectedProjectId,
    priorityFilter,
    setPriorityFilter,
    energyFilter,
    setEnergyFilter,
    searchQuery,
    setSearchQuery,
    quickCaptureText,
    setQuickCaptureText,
    pageBannerError,
    showNewProjectForm,
    setShowNewProjectForm,
    newProjectName,
    setNewProjectName,
    newProjectArea,
    setNewProjectArea,
    selectedTaskId,
    inspectedTask,
    setInspectedTask,
    inspectorError,
    setInspectorError,
    apiFlow,
    activeTimer,
    inspectedTaskSessions,
    projects,
    allTasks,
    updateTaskMutation,
    statusMutation,
    deleteTaskMutation,
    toggleTimerMutation,
    logSessionMutation,
    deleteSessionMutation,
    liveQuickPreview,
    capacity,
    filtered,
    selectedProjectObj,
    handleQuickCaptureSubmit,
    handleCreateNewProject,
    handleSelectTask,
    handleInspectTask,
    handleCreateSubtask,
    plannedHours,
    capacityHours,
    clampedUtilBarPct,
    activeTimerTaskId,
    perspectiveTabs,
    layoutTabs,
  };
}

export type TodosData = ReturnType<typeof useTodosData>;
