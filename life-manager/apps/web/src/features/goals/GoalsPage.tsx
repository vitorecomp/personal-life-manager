import { FUI_TOKENS } from '@hermes/ui';
import { Ref03BlueprintCanvas } from './components/Ref03BlueprintCanvas';
import { useGoalsData } from './hooks/useGoalsData';
import { AddKeyResultModal } from './sections/AddKeyResultModal';
import { CycleEditorModal } from './sections/CycleEditorModal';
import { GoalCheckinDrawer } from './sections/GoalCheckinDrawer';
import { GoalsCommandHeader } from './sections/GoalsCommandHeader';
import { NewGoalModal } from './sections/NewGoalModal';
import { OkrMatrixSection } from './sections/OkrMatrixSection';

export function GoalsPage() {
  const data = useGoalsData();
  const {
    activeCheckinGoal,
    effectiveBlueprint,
    handlePinGoalPosition,
    selectedGoalId,
    setSelectedGoalId,
  } = data;

  return (
    <div
      data-testid="goals-page"
      style={{
        flex: 1,
        padding: '16px',
        backgroundColor: FUI_TOKENS.bgCarbon,
        color: FUI_TOKENS.inkStark,
        display: 'flex',
        flexDirection: 'column',
        gap: '14px',
        borderRadius: '0px',
      }}
    >
      {/* Top Strategic Command Header & Annual Cycle Switcher */}
      <GoalsCommandHeader data={data} />

      {/* REF-03 90-Degree Orthogonal Architectural Blueprint Canvas (Always rendered & visible on /goals) */}
      <Ref03BlueprintCanvas
        layout={effectiveBlueprint}
        selectedGoalId={selectedGoalId}
        onSelectGoal={(id) => setSelectedGoalId(id)}
        onPinGoalPosition={handlePinGoalPosition}
      />

      {/* Goal Cards & Q1-Q4 Key Result Execution Matrix */}
      <OkrMatrixSection data={data} />

      {/* Inline / Drawer Goal Check-In & Progress Log Panel */}
      {activeCheckinGoal && (
        <GoalCheckinDrawer activeCheckinGoal={activeCheckinGoal} data={data} />
      )}

      {/* Modal: Edit Cycle Vision & Focus Cap */}
      <CycleEditorModal data={data} />

      {/* Modal: Create New Goal */}
      <NewGoalModal data={data} />

      {/* Modal: Add Key Result */}
      <AddKeyResultModal data={data} />
    </div>
  );
}
