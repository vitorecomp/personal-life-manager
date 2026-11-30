import { FuiButton, FuiInput, FuiModal, FuiSelect } from '@hermes/ui';
import {
  KR_METRIC_LABELS,
  OKR_QUARTERS,
  type KrMetricType,
  type OkrQuarter,
} from '../api';
import type { GoalsData } from '../hooks/useGoalsData';

export interface AddKeyResultModalProps {
  data: GoalsData;
}

/** Modal: add a quarterly key result (7 metric types) to the chosen goal. */
export function AddKeyResultModal({ data }: AddKeyResultModalProps) {
  const {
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
    handleCreateKr,
  } = data;

  return (
    <FuiModal
      open={Boolean(krModalGoalId)}
      onClose={() => setKrModalGoalId(null)}
      title="ADD QUARTERLY KEY RESULT (Q1–Q4)"
    >
      <form
        onSubmit={handleCreateKr}
        style={{ display: 'flex', flexDirection: 'column', gap: '10px', borderRadius: '0px' }}
      >
        <FuiInput
          label="KEY RESULT TITLE"
          placeholder="Complete 12 Deep Systems Benchmarks"
          value={krTitleInput}
          onChange={(e) => setKrTitleInput(e.target.value)}
          required
        />
        <FuiSelect
          label="QUARTER"
          value={krQuarterInput}
          onChange={(e) => setKrQuarterInput(e.target.value as OkrQuarter)}
          options={OKR_QUARTERS.map((q) => ({ value: q, label: q }))}
        />
        <FuiSelect
          label="METRIC TYPE (7 SUPPORTED TYPES)"
          value={krMetricTypeInput}
          onChange={(e) => setKrMetricTypeInput(e.target.value as KrMetricType)}
          options={(Object.keys(KR_METRIC_LABELS) as KrMetricType[]).map((m) => ({
            value: m,
            label: KR_METRIC_LABELS[m],
          }))}
        />
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '8px' }}>
          <FuiInput
            label="START VALUE"
            type="number"
            value={krStartInput}
            onChange={(e) => setKrStartInput(e.target.value)}
          />
          <FuiInput
            label="CURRENT VALUE"
            type="number"
            value={krCurrentInput}
            onChange={(e) => setKrCurrentInput(e.target.value)}
          />
          <FuiInput
            label="TARGET VALUE"
            type="number"
            value={krTargetInput}
            onChange={(e) => setKrTargetInput(e.target.value)}
          />
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
          <FuiInput
            label="UNIT"
            value={krUnitInput}
            onChange={(e) => setKrUnitInput(e.target.value)}
          />
          <FuiInput
            label="WEIGHT (> 0)"
            type="number"
            min={0.1}
            step={0.1}
            value={krWeightInput}
            onChange={(e) => setKrWeightInput(e.target.value)}
          />
        </div>
        {krMetricTypeInput === 'milestones' && (
          <FuiInput
            label="MILESTONES (COMMA SEPARATED)"
            value={krMilestonesInput}
            onChange={(e) => setKrMilestonesInput(e.target.value)}
          />
        )}
        {krMetricTypeInput.startsWith('linked_') && (
          <FuiInput
            label="LINKED ENTITY UUID (PROJECT / COURSE / HABIT / ASSET)"
            placeholder="01963000-0000-7000-8000-000000000001"
            value={krLinkedEntityInput}
            onChange={(e) => setKrLinkedEntityInput(e.target.value)}
          />
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '8px' }}>
          <FuiButton
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setKrModalGoalId(null)}
          >
            CANCEL
          </FuiButton>
          <FuiButton
            type="button"
            variant="primary"
            size="sm"
            data-testid="confirm-create-kr-btn"
            onClick={(e) => void handleCreateKr(e)}
          >
            ADD KEY RESULT
          </FuiButton>
        </div>
      </form>
    </FuiModal>
  );
}
