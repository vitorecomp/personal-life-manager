import React from 'react';
import { FuiButton, FuiInput, FuiSelect, FUI_TOKENS } from '@hermes/ui';
import type { RoutineFrequencyType, RoutineStackWithItems, RoutineTrackingType } from '../api';
import type { RoutinesData } from '../hooks/useRoutinesData';

export type AddHabitStepFormProps = {
  stack: RoutineStackWithItems;
} & Pick<
  RoutinesData,
  | 'createItemMutation'
  | 'newItemTitle'
  | 'setNewItemTitle'
  | 'newItemTrackingType'
  | 'setNewItemTrackingType'
  | 'newItemTargetValue'
  | 'setNewItemTargetValue'
  | 'newItemUnit'
  | 'setNewItemUnit'
  | 'newItemFrequency'
  | 'setNewItemFrequency'
  | 'newItemMinutes'
  | 'setNewItemMinutes'
  | 'newItemMvd'
  | 'setNewItemMvd'
>;

/** Inline "add habit step" form of a routine stack card. */
export function AddHabitStepForm({
  stack,
  createItemMutation,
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
}: AddHabitStepFormProps) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        createItemMutation.mutate(stack.id);
      }}
      data-testid={`add-habit-form-${stack.id}`}
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
        gap: '8px',
        alignItems: 'end',
        padding: '10px',
        backgroundColor: FUI_TOKENS.bgCarbon,
        border: `1px solid ${FUI_TOKENS.accentCyan}`,
        borderRadius: '0px',
      }}
    >
      <FuiInput
        label="HABIT STEP TITLE"
        type="text"
        value={newItemTitle}
        onChange={(e) => setNewItemTitle(e.target.value)}
        placeholder="Hydrate 500ml + Electrolytes..."
        data-testid={`new-habit-title-input-${stack.id}`}
      />
      <FuiSelect
        label="TRACKING TYPE"
        value={newItemTrackingType}
        onChange={(e) => setNewItemTrackingType(e.target.value as RoutineTrackingType)}
        options={[
          { value: 'boolean', label: 'BOOLEAN (CHECKMARK)' },
          { value: 'numeric', label: 'NUMERIC (TARGET)' },
          { value: 'duration', label: 'DURATION (MINUTES)' },
        ]}
      />
      {(newItemTrackingType === 'numeric' || newItemTrackingType === 'duration') && (
        <>
          <FuiInput
            label="TARGET VALUE"
            type="number"
            step="0.5"
            value={newItemTargetValue}
            onChange={(e) => setNewItemTargetValue(e.target.value)}
          />
          <FuiInput
            label="UNIT"
            type="text"
            value={newItemUnit}
            onChange={(e) => setNewItemUnit(e.target.value)}
            placeholder="pages / L / min"
          />
        </>
      )}
      <FuiSelect
        label="CADENCE"
        value={newItemFrequency}
        onChange={(e) => setNewItemFrequency(e.target.value as RoutineFrequencyType)}
        options={[
          { value: 'daily', label: 'DAILY' },
          { value: 'weekdays', label: 'WEEKDAYS (MON–FRI)' },
          { value: 'times_per_week', label: 'TIMES PER WEEK' },
        ]}
      />
      <FuiInput
        label="EST. MINUTES"
        type="number"
        min="1"
        value={newItemMinutes}
        onChange={(e) => setNewItemMinutes(e.target.value)}
      />
      <div style={{ display: 'flex', gap: '6px', alignItems: 'center', borderRadius: '0px' }}>
        <button
          type="button"
          onClick={() => setNewItemMvd((m) => !m)}
          style={{
            minHeight: '34px',
            padding: '4px 10px',
            backgroundColor: newItemMvd ? FUI_TOKENS.accentPhosphor : FUI_TOKENS.bgPanel,
            color: newItemMvd ? FUI_TOKENS.bgCarbon : FUI_TOKENS.inkStark,
            border: `1px solid ${
              newItemMvd ? FUI_TOKENS.accentPhosphor : FUI_TOKENS.borderHairline
            }`,
            fontFamily: FUI_TOKENS.fontMono,
            fontSize: '12px',
            fontWeight: 700,
            cursor: 'pointer',
            borderRadius: '0px',
          }}
        >
          {newItemMvd ? '✓ MVD CORE' : 'OPTIONAL'}
        </button>
        <FuiButton
          type="submit"
          variant="primary"
          loading={createItemMutation.isPending}
          data-testid={`submit-habit-btn-${stack.id}`}
        >
          SAVE STEP
        </FuiButton>
      </div>
    </form>
  );
}
