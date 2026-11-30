import React from 'react';
import { FuiBadge, FuiPanel, FUI_TOKENS } from '@hermes/ui';
import type { RoutinesData } from '../hooks/useRoutinesData';
import { RoutineStackCard } from './RoutineStackCard';

export interface RoutineStacksPanelProps {
  data: RoutinesData;
}

/** Routine stacks grouped by time slot (always rendered so stacks stay visible across views). */
export function RoutineStacksPanel({ data }: RoutineStacksPanelProps) {
  const { groupedSlotStacks, activeProfile } = data;
  return (
    <FuiPanel
      headerTitle="SEQUENCED ROUTINE STACKS // MORNING • AFTERNOON • SHUTDOWN • EVENING"
      headerProps={{
        title: 'SEQUENCED ROUTINE STACKS // MORNING • AFTERNOON • SHUTDOWN • EVENING',
        code: 'MOD_08 // STACKS',
        accent: 'orange',
      }}
    >
      {groupedSlotStacks.length === 0 ? (
        <div
          data-testid="routines-no-stacks-empty"
          style={{
            padding: '20px',
            backgroundColor: FUI_TOKENS.bgCarbon,
            border: `1px solid ${FUI_TOKENS.borderHairline}`,
            fontFamily: FUI_TOKENS.fontMono,
            fontSize: '12px',
            color: FUI_TOKENS.inkMuted,
            borderRadius: '0px',
          }}
        >
          NO ROUTINE STACKS MATCHING PROFILE [{activeProfile.toUpperCase()}] // Click &ldquo;+ NEW
          ROUTINE STACK&rdquo; above or switch Day Profile to WORKDAY / ALL PROFILES.
        </div>
      ) : (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '16px',
            borderRadius: '0px',
          }}
        >
          {groupedSlotStacks.map((group) => (
            <div
              key={group.timeSlot}
              data-testid={`routine-slot-group-${group.timeSlot}`}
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
                  alignItems: 'center',
                  gap: '8px',
                  borderRadius: '0px',
                }}
              >
                <FuiBadge tone={group.badgeTone} code={group.code}>
                  {group.label}
                </FuiBadge>
                <span
                  style={{
                    fontFamily: FUI_TOKENS.fontMono,
                    fontSize: '12px',
                    color: FUI_TOKENS.inkMuted,
                    borderRadius: '0px',
                  }}
                >
                  ({group.stacks.length} STACK{group.stacks.length === 1 ? '' : 'S'})
                </span>
              </div>
              {group.stacks.map((stack) => (
                <RoutineStackCard key={stack.id} stack={stack} data={data} />
              ))}
            </div>
          ))}
        </div>
      )}
    </FuiPanel>
  );
}
