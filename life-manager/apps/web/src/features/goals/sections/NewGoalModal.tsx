import { FuiButton, FuiInput, FuiModal, FuiSelect } from '@hermes/ui';
import { GOAL_PILLAR_LABELS, type GoalPillar, type GoalStatus } from '../api';
import type { GoalsData } from '../hooks/useGoalsData';

export interface NewGoalModalProps {
  data: GoalsData;
}

/** Modal: create a strategic objective in the selected cycle. */
export function NewGoalModal({ data }: NewGoalModalProps) {
  const {
    selectedYear,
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
    handleCreateGoal,
  } = data;

  return (
    <FuiModal
      open={newGoalModalOpen}
      onClose={() => setNewGoalModalOpen(false)}
      title={`CREATE STRATEGIC OBJECTIVE // CYCLE ${selectedYear}`}
    >
      <form
        onSubmit={handleCreateGoal}
        style={{ display: 'flex', flexDirection: 'column', gap: '10px', borderRadius: '0px' }}
      >
        <FuiInput
          label="OBJECTIVE TITLE"
          placeholder="Ship Resilient Distributed Core Engine"
          value={goalTitleInput}
          onChange={(e) => setGoalTitleInput(e.target.value)}
          required
        />
        <FuiInput
          label="OBJECTIVE CODE (OPTIONAL, E.G. G01)"
          placeholder="G01"
          value={goalCodeInput}
          onChange={(e) => setGoalCodeInput(e.target.value)}
        />
        <FuiSelect
          label="LIFE PILLAR"
          value={goalPillarInput}
          onChange={(e) => setGoalPillarInput(e.target.value as GoalPillar)}
          options={(Object.keys(GOAL_PILLAR_LABELS) as GoalPillar[]).map((k) => ({
            value: k,
            label: GOAL_PILLAR_LABELS[k],
          }))}
        />
        <FuiSelect
          label="STATUS"
          value={goalStatusInput}
          onChange={(e) => setGoalStatusInput(e.target.value as GoalStatus)}
          options={[
            { value: 'in_progress', label: 'IN PROGRESS' },
            { value: 'not_started', label: 'NOT STARTED' },
            { value: 'completed', label: 'COMPLETED' },
            { value: 'paused', label: 'PAUSED' },
            { value: 'dropped', label: 'DROPPED' },
          ]}
        />
        <FuiInput
          label="PRIORITY RANK (>= 1)"
          type="number"
          min={1}
          max={99}
          value={goalPriorityInput}
          onChange={(e) => setGoalPriorityInput(e.target.value)}
        />
        <FuiInput
          label="CONFIDENCE SCORE (1..10)"
          type="number"
          min={1}
          max={10}
          value={goalConfidenceInput}
          onChange={(e) => setGoalConfidenceInput(e.target.value)}
        />
        <FuiInput
          label="TARGET DATE (YYYY-MM-DD)"
          value={goalTargetDateInput}
          onChange={(e) => setGoalTargetDateInput(e.target.value)}
        />
        <FuiInput
          label="WHY / MOTIVATION"
          value={goalWhyInput}
          onChange={(e) => setGoalWhyInput(e.target.value)}
        />
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '8px' }}>
          <FuiButton
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setNewGoalModalOpen(false)}
          >
            CANCEL
          </FuiButton>
          <FuiButton
            type="button"
            variant="primary"
            size="sm"
            data-testid="confirm-create-goal-btn"
            onClick={(e) => void handleCreateGoal(e)}
          >
            CREATE OBJECTIVE
          </FuiButton>
        </div>
      </form>
    </FuiModal>
  );
}
