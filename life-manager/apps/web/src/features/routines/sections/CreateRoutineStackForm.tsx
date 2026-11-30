import React from 'react';
import { FuiButton, FuiInput, FuiSelect, FUI_TOKENS } from '@hermes/ui';
import type { RoutineDayProfile, RoutineTimeSlot } from '../api';
import type { RoutinesData } from '../hooks/useRoutinesData';
import { ROUTINE_TIME_SLOT_ORDER } from '../routinesModel';

export type CreateRoutineStackFormProps = Pick<
  RoutinesData,
  | 'createStackMutation'
  | 'newStackName'
  | 'setNewStackName'
  | 'newStackSlot'
  | 'setNewStackSlot'
  | 'newStackProfile'
  | 'setNewStackProfile'
  | 'newStackStartTime'
  | 'setNewStackStartTime'
>;

/** Inline "create routine stack" form toggled from the action bar. */
export function CreateRoutineStackForm({
  createStackMutation,
  newStackName,
  setNewStackName,
  newStackSlot,
  setNewStackSlot,
  newStackProfile,
  setNewStackProfile,
  newStackStartTime,
  setNewStackStartTime,
}: CreateRoutineStackFormProps) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        createStackMutation.mutate();
      }}
      data-testid="create-routine-stack-form"
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
        gap: '10px',
        alignItems: 'end',
        padding: '12px',
        backgroundColor: FUI_TOKENS.bgCarbon,
        border: `1px solid ${FUI_TOKENS.accentOrange}`,
        borderRadius: '0px',
      }}
    >
      <FuiInput
        label="ROUTINE STACK NAME"
        type="text"
        value={newStackName}
        onChange={(e) => setNewStackName(e.target.value)}
        placeholder="Morning Launch Ritual..."
        data-testid="new-stack-name-input"
      />
      <FuiSelect
        label="TIME SLOT"
        value={newStackSlot}
        onChange={(e) => setNewStackSlot(e.target.value as RoutineTimeSlot)}
        options={ROUTINE_TIME_SLOT_ORDER.map((slot) => ({
          value: slot,
          label: slot.toUpperCase(),
        }))}
      />
      <FuiSelect
        label="DAY PROFILE"
        value={newStackProfile}
        onChange={(e) => setNewStackProfile(e.target.value as RoutineDayProfile)}
        options={[
          { value: 'workday', label: 'WORKDAY' },
          { value: 'weekend', label: 'WEEKEND' },
          { value: 'travel', label: 'TRAVEL' },
          { value: 'minimum_viable', label: 'MINIMUM VIABLE (MVD)' },
        ]}
      />
      <FuiInput
        label="TARGET START (HH:MM)"
        type="text"
        value={newStackStartTime}
        onChange={(e) => setNewStackStartTime(e.target.value)}
        placeholder="07:00"
      />
      <FuiButton
        type="submit"
        variant="primary"
        loading={createStackMutation.isPending}
        data-testid="create-stack-submit-btn"
      >
        CREATE STACK
      </FuiButton>
    </form>
  );
}
