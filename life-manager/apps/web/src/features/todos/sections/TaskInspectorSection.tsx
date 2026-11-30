import React from 'react';
import { TaskInspectorModal } from '../components/TaskInspectorModal';
import type { TodosData } from '../hooks/useTodosData';

export interface TaskInspectorSectionProps {
  data: TodosData;
}

/** Task, dependency and time-session inspector modal. */
export function TaskInspectorSection({ data }: TaskInspectorSectionProps) {
  const {
    inspectedTask,
    allTasks,
    projects,
    inspectedTaskSessions,
    inspectorError,
    updateTaskMutation,
    setInspectedTask,
    setInspectorError,
    deleteTaskMutation,
    logSessionMutation,
    deleteSessionMutation,
  } = data;

  return (
    <TaskInspectorModal
      open={Boolean(inspectedTask)}
      task={inspectedTask}
      allTasks={allTasks}
      projects={projects}
      timeSessions={inspectedTaskSessions}
      errorMessage={inspectorError}
      isSaving={updateTaskMutation.isPending}
      onClose={() => {
        setInspectedTask(null);
        setInspectorError(null);
      }}
      onSaveTask={async (taskId, payload) => {
        try {
          await updateTaskMutation.mutateAsync({ id: taskId, payload });
        } catch {
          // Handled via updateTaskMutation.onError -> setInspectorError
        }
      }}
      onDeleteTask={async (taskId) => {
        try {
          await deleteTaskMutation.mutateAsync(taskId);
        } catch {
          // Handled via mutation state
        }
      }}
      onLogTimeSession={async (taskId, durationMinutes, notes) => {
        try {
          await logSessionMutation.mutateAsync({ taskId, durationMinutes, notes });
        } catch {
          // Handled via mutation state
        }
      }}
      onDeleteTimeSession={async (sessionId) => {
        try {
          await deleteSessionMutation.mutateAsync(sessionId);
        } catch {
          // Handled via mutation state
        }
      }}
    />
  );
}
