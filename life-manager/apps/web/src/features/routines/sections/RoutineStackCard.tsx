import React from 'react';
import { FuiBadge, FuiButton, FUI_TOKENS } from '@hermes/ui';
import type { RoutineStackWithItems } from '../api';
import type { RoutinesData } from '../hooks/useRoutinesData';
import { AddHabitStepForm } from './AddHabitStepForm';
import { HabitItemRow } from './HabitItemRow';

export interface RoutineStackCardProps {
  stack: RoutineStackWithItems;
  data: RoutinesData;
}

/** One routine stack: header + actions, inline add-habit form, and its habit steps. */
export function RoutineStackCard({ stack, data }: RoutineStackCardProps) {
  const {
    todayLogsByItemId,
    streaksByItemId,
    setRunnerStackId,
    setRunnerOpen,
    addingItemForStackId,
    setAddingItemForStackId,
    deleteStackMutation,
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
    quantDrafts,
    setQuantDrafts,
    handleQuickLogHabit,
    deleteItemMutation,
  } = data;
  const items = stack.items ?? [];
  const completedInStack = items.filter((item) => {
    const st = todayLogsByItemId.get(item.id)?.status;
    return st === 'completed' || st === 'partial';
  }).length;
  const stackAdherencePct =
    items.length > 0 ? Math.round((completedInStack / items.length) * 100) : 0;

  return (
    <div
      data-testid={`routine-stack-card-${stack.id}`}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        padding: '12px',
        backgroundColor: FUI_TOKENS.bgPanel,
        border: `1px solid ${FUI_TOKENS.borderHairline}`,
        borderRadius: '0px',
      }}
    >
      {/* Stack Header */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '8px',
          paddingBottom: '8px',
          borderBottom: `1px solid ${FUI_TOKENS.borderHairline}`,
          borderRadius: '0px',
        }}
      >
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: '8px',
            borderRadius: '0px',
          }}
        >
          <span
            style={{
              fontFamily: FUI_TOKENS.fontMono,
              fontSize: '14px',
              fontWeight: 700,
              color: FUI_TOKENS.inkStark,
              borderRadius: '0px',
            }}
          >
            {stack.name}
          </span>
          <FuiBadge tone="orange">{stack.time_slot.toUpperCase()}</FuiBadge>
          <FuiBadge tone="cyan">PROFILE: {stack.day_profile.toUpperCase()}</FuiBadge>
          {stack.target_start_time && (
            <FuiBadge tone="muted">START: {stack.target_start_time.slice(0, 5)}</FuiBadge>
          )}
          <FuiBadge tone="phosphor">
            {completedInStack}/{items.length} STEPS ({stackAdherencePct}%)
          </FuiBadge>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', borderRadius: '0px' }}>
          <FuiButton
            size="sm"
            variant="cyan"
            onClick={() => {
              setRunnerStackId(stack.id);
              setRunnerOpen(true);
            }}
            data-testid={`run-stack-btn-${stack.id}`}
          >
            ▶ RUN STACK
          </FuiButton>
          <FuiButton
            size="sm"
            variant="secondary"
            onClick={() =>
              setAddingItemForStackId((prev) => (prev === stack.id ? null : stack.id))
            }
            data-testid={`add-habit-toggle-btn-${stack.id}`}
          >
            + ADD HABIT STEP
          </FuiButton>
          <button
            type="button"
            onClick={() => deleteStackMutation.mutate(stack.id)}
            aria-label={`Delete routine stack ${stack.name}`}
            style={{
              minHeight: '28px',
              padding: '4px 8px',
              backgroundColor: 'transparent',
              color: FUI_TOKENS.inkMuted,
              border: `1px solid ${FUI_TOKENS.borderHairline}`,
              fontFamily: FUI_TOKENS.fontMono,
              fontSize: '12px',
              cursor: 'pointer',
              borderRadius: '0px',
            }}
          >
            ✕
          </button>
        </div>
      </div>

      {/* Inline Add Habit Form */}
      {addingItemForStackId === stack.id && (
        <AddHabitStepForm
          stack={stack}
          createItemMutation={createItemMutation}
          newItemTitle={newItemTitle}
          setNewItemTitle={setNewItemTitle}
          newItemTrackingType={newItemTrackingType}
          setNewItemTrackingType={setNewItemTrackingType}
          newItemTargetValue={newItemTargetValue}
          setNewItemTargetValue={setNewItemTargetValue}
          newItemUnit={newItemUnit}
          setNewItemUnit={setNewItemUnit}
          newItemFrequency={newItemFrequency}
          setNewItemFrequency={setNewItemFrequency}
          newItemMinutes={newItemMinutes}
          setNewItemMinutes={setNewItemMinutes}
          newItemMvd={newItemMvd}
          setNewItemMvd={setNewItemMvd}
        />
      )}

      {/* Empty Stack State vs Habit Steps List */}
      {items.length === 0 ? (
        <div
          data-testid={`empty-routine-stack-${stack.id}`}
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '8px',
            padding: '12px',
            backgroundColor: FUI_TOKENS.bgCarbon,
            border: `1px solid ${FUI_TOKENS.borderHairline}`,
            fontFamily: FUI_TOKENS.fontMono,
            fontSize: '12px',
            color: FUI_TOKENS.inkMuted,
            borderRadius: '0px',
          }}
        >
          <span>
            EMPTY ROUTINE STACK ({stack.name}) // 0 HABIT STEPS CONFIGURED FOR THIS RITUAL.
          </span>
          <FuiButton
            size="sm"
            variant="primary"
            onClick={() => setAddingItemForStackId(stack.id)}
            data-testid={`empty-stack-add-first-btn-${stack.id}`}
          >
            + ADD FIRST HABIT STEP
          </FuiButton>
        </div>
      ) : (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
            borderRadius: '0px',
          }}
        >
          {items.map((item) => (
            <HabitItemRow
              key={item.id}
              item={item}
              todayLogsByItemId={todayLogsByItemId}
              streaksByItemId={streaksByItemId}
              quantDrafts={quantDrafts}
              setQuantDrafts={setQuantDrafts}
              handleQuickLogHabit={handleQuickLogHabit}
              deleteItemMutation={deleteItemMutation}
            />
          ))}
        </div>
      )}
    </div>
  );
}
