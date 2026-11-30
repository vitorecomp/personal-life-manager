import React from 'react';
import { FuiBadge, FuiPanel, FUI_TOKENS } from '@hermes/ui';
import { EisenhowerMatrixView } from '../components/EisenhowerMatrixView';
import { ProjectFlowView } from '../components/ProjectFlowView';
import { SignalListView } from '../components/SignalListView';
import type { TodosData } from '../hooks/useTodosData';

export interface LayoutCanvasSectionProps {
  data: TodosData;
}

/** Active layout canvas: Signal List (REF-05), Project Flow (REF-04) or Eisenhower Matrix. */
export function LayoutCanvasSection({ data }: LayoutCanvasSectionProps) {
  const {
    layoutMode,
    perspective,
    filtered,
    allTasks,
    projects,
    activeTimerTaskId,
    activeTimer,
    selectedTaskId,
    handleSelectTask,
    handleInspectTask,
    statusMutation,
    updateTaskMutation,
    toggleTimerMutation,
    handleCreateSubtask,
    apiFlow,
    selectedProjectObj,
  } = data;

  return (
    <FuiPanel
      padding="md"
      headerProps={{
        title:
          layoutMode === 'signal'
            ? `TACTICAL SIGNAL LIST // REF-05 (${perspective.toUpperCase()})`
            : layoutMode === 'flow'
              ? `PROJECT FLOW TOPOLOGY // REF-04 TERMINAL-I/O`
              : `EISENHOWER MATRIX // 4-QUADRANT PRIORITIZATION`,
        code:
          layoutMode === 'signal'
            ? 'REF_05'
            : layoutMode === 'flow'
              ? 'REF_04'
              : 'MAT_2X2',
        accent: 'orange',
        actions: (
          <FuiBadge tone="stark">
            SHOWING {filtered.allMatchingTasks.length} TASKS
          </FuiBadge>
        ),
      }}
    >
      {filtered.allMatchingTasks.length === 0 ? (
        <div
          data-testid="todos-empty-state"
          style={{
            padding: '24px 16px',
            backgroundColor: FUI_TOKENS.bgCarbon,
            border: `1px dashed ${FUI_TOKENS.borderHairline}`,
            fontFamily: FUI_TOKENS.fontMono,
            fontSize: '12px',
            color: FUI_TOKENS.inkMuted,
            textAlign: 'center',
            borderRadius: '0px',
          }}
        >
          ZERO TASKS MATCH CURRENT PERSPECTIVE ({perspective.toUpperCase()}) OR FILTER QUERY.
        </div>
      ) : layoutMode === 'signal' ? (
        <SignalListView
          tasks={filtered.allMatchingTasks}
          allTasks={allTasks}
          projects={projects}
          activeTimerTaskId={activeTimerTaskId}
          isTimerRunning={Boolean(activeTimer?.running)}
          selectedTaskId={selectedTaskId}
          onSelectTask={handleSelectTask}
          onInspectTask={handleInspectTask}
          onToggleTaskStatus={(task, nextStatus) =>
            statusMutation.mutate({
              id: task.id,
              status: nextStatus ?? (task.status === 'done' ? 'todo' : 'done'),
            })
          }
          onChangePriority={(task, priority) =>
            updateTaskMutation.mutate({
              id: task.id,
              payload: { priority },
            })
          }
          onToggleTimer={(task) => toggleTimerMutation.mutate(task)}
          onCreateSubtask={handleCreateSubtask}
        />
      ) : layoutMode === 'flow' ? (
        <ProjectFlowView
          tasks={filtered.allMatchingTasks}
          allTasks={allTasks}
          apiFlow={apiFlow}
          selectedProject={selectedProjectObj}
          activeTimerTaskId={activeTimerTaskId}
          isTimerRunning={Boolean(activeTimer?.running)}
          onInspectTask={handleInspectTask}
          onTransitionStage={(taskId, nextStatus) =>
            statusMutation.mutate({ id: taskId, status: nextStatus })
          }
          onToggleTimer={(task) => toggleTimerMutation.mutate(task)}
        />
      ) : (
        <EisenhowerMatrixView
          tasks={filtered.allMatchingTasks}
          activeTimerTaskId={activeTimerTaskId}
          isTimerRunning={Boolean(activeTimer?.running)}
          onInspectTask={handleInspectTask}
          onChangePriority={(task, priority) =>
            updateTaskMutation.mutate({
              id: task.id,
              payload: { priority },
            })
          }
          onToggleTaskStatus={(task, nextStatus) =>
            statusMutation.mutate({
              id: task.id,
              status: nextStatus ?? (task.status === 'done' ? 'todo' : 'done'),
            })
          }
          onToggleTimer={(task) => toggleTimerMutation.mutate(task)}
        />
      )}
    </FuiPanel>
  );
}
