import { FuiButton, FuiInput, FuiModal, FuiSelect } from '@hermes/ui';
import type { CycleStatus } from '../api';
import type { GoalsData } from '../hooks/useGoalsData';

export interface CycleEditorModalProps {
  data: GoalsData;
}

/** Modal: edit the annual cycle theme, vision, anti-goals, focus cap and status. */
export function CycleEditorModal({ data }: CycleEditorModalProps) {
  const {
    selectedYear,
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
    handleSaveCycle,
  } = data;

  return (
    <FuiModal
      open={cycleModalOpen}
      onClose={() => setCycleModalOpen(false)}
      title={`EDIT ANNUAL CYCLE // ${selectedYear}`}
    >
      <form
        onSubmit={handleSaveCycle}
        style={{ display: 'flex', flexDirection: 'column', gap: '10px', borderRadius: '0px' }}
      >
        <FuiInput
          label="ANNUAL THEME"
          value={cycleThemeInput}
          onChange={(e) => setCycleThemeInput(e.target.value)}
          required
        />
        <FuiInput
          label="STRATEGIC VISION (MARKDOWN)"
          value={cycleVisionInput}
          onChange={(e) => setCycleVisionInput(e.target.value)}
        />
        <FuiInput
          label="ANTI-GOALS (GUARDRAILS)"
          value={cycleAntiGoalsInput}
          onChange={(e) => setCycleAntiGoalsInput(e.target.value)}
        />
        <FuiInput
          label="FOCUS CAP LIMIT (MAX ACTIVE GOALS)"
          type="number"
          min={1}
          max={20}
          value={cycleFocusCapInput}
          onChange={(e) => setCycleFocusCapInput(e.target.value)}
        />
        <FuiSelect
          label="CYCLE STATUS"
          value={cycleStatusInput}
          onChange={(e) => setCycleStatusInput(e.target.value as CycleStatus)}
          options={[
            { value: 'planning', label: 'PLANNING' },
            { value: 'active', label: 'ACTIVE' },
            { value: 'closed', label: 'CLOSED' },
          ]}
        />
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '8px' }}>
          <FuiButton
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setCycleModalOpen(false)}
          >
            CANCEL
          </FuiButton>
          <FuiButton
            type="button"
            variant="primary"
            size="sm"
            data-testid="save-cycle-btn"
            onClick={(e) => void handleSaveCycle(e)}
          >
            SAVE CYCLE
          </FuiButton>
        </div>
      </form>
    </FuiModal>
  );
}
