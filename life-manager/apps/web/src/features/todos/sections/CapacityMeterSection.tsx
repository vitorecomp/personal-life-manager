import React from 'react';
import { FuiBadge, FuiPanel, FUI_TOKENS, fuiHatchStyle } from '@hermes/ui';
import type { TodosData } from '../hooks/useTodosData';

export interface CapacityMeterSectionProps {
  data: TodosData;
}

/** Today Capacity Meter & top telemetry deck (planned vs focus capacity, overload banner). */
export function CapacityMeterSection({ data }: CapacityMeterSectionProps) {
  const {
    capacity,
    allTasks,
    plannedHours,
    capacityHours,
    clampedUtilBarPct,
  } = data;

  return (
    <FuiPanel
      data-testid="today-capacity-meter"
      padding="md"
      headerProps={{
        title: 'TODO LIST // TERMINAL-I/O EXECUTION MATRIX (MODULE 07)',
        code: 'MOD_07',
        accent: capacity.overloaded ? 'vermilion' : 'orange',
        actions: (
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', borderRadius: '0px' }}>
            <FuiBadge tone={capacity.overloaded ? 'vermilion' : 'phosphor'} solid={capacity.overloaded}>
              {capacity.overloaded ? 'CAPACITY OVERLOAD' : 'CAPACITY NOMINAL'}
            </FuiBadge>
            <FuiBadge tone="cyan">
              {allTasks.length} TASKS
            </FuiBadge>
          </div>
        ),
      }}
    >
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
          borderRadius: '0px',
        }}
      >
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            fontFamily: FUI_TOKENS.fontMono,
            fontSize: '12px',
            borderRadius: '0px',
          }}
        >
          <span style={{ fontWeight: 700, color: FUI_TOKENS.inkStark }}>
            TODAY CAPACITY // PLANNED: {capacity.planned_minutes} MIN ({plannedHours} HR) /{' '}
            {capacity.focus_capacity_minutes} MIN ({capacityHours} HR) • ACTUAL:{' '}
            {capacity.actual_minutes} MIN
          </span>
          <span
            style={{
              fontWeight: 700,
              color: capacity.overloaded
                ? FUI_TOKENS.accentVermilion
                : FUI_TOKENS.accentPhosphor,
            }}
          >
            UTILIZATION: {capacity.utilization_pct}% • REMAINING: {capacity.remaining_minutes} MIN
          </span>
        </div>

        {/* Segmented 0px Capacity Bar */}
        <div
          style={{
            width: '100%',
            height: '10px',
            backgroundColor: FUI_TOKENS.bgCarbon,
            border: `1px solid ${
              capacity.overloaded ? FUI_TOKENS.accentVermilion : FUI_TOKENS.borderHairline
            }`,
            borderRadius: '0px',
          }}
        >
          <div
            style={{
              width: `${clampedUtilBarPct}%`,
              height: '100%',
              backgroundColor: capacity.overloaded
                ? FUI_TOKENS.accentVermilion
                : FUI_TOKENS.accentOrange,
              borderRadius: '0px',
            }}
          />
        </div>

        {/* Overload Warning Banner when planned_minutes > focus_capacity_minutes */}
        {capacity.overloaded && (
          <div
            data-testid="capacity-overload-banner"
            role="status"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              padding: '8px 12px',
              border: `1px solid ${FUI_TOKENS.accentVermilion}`,
              color: FUI_TOKENS.inkStark,
              fontFamily: FUI_TOKENS.fontMono,
              fontSize: '12px',
              fontWeight: 700,
              ...fuiHatchStyle(FUI_TOKENS.accentVermilion, 2, 8, '#2A0D08'),
              borderRadius: '0px',
            }}
          >
            <span>
              OVERLOAD WARNING // PLANNED {capacity.planned_minutes} MIN ({plannedHours} HR) EXCEEDS{' '}
              {capacity.focus_capacity_minutes} MIN ({capacityHours} HR) TODAY FOCUS CAPACITY
            </span>
            <FuiBadge tone="vermilion" solid>
              OVERLOAD {capacity.planned_minutes}M
            </FuiBadge>
          </div>
        )}
      </div>
    </FuiPanel>
  );
}
