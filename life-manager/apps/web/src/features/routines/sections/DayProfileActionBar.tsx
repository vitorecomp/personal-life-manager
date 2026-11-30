import React from 'react';
import { FuiButton, FUI_TOKENS } from '@hermes/ui';
import type { RoutinesData } from '../hooks/useRoutinesData';
import { DAY_PROFILE_OPTIONS } from '../routinesModel';

export type DayProfileActionBarProps = Pick<
  RoutinesData,
  | 'activeProfile'
  | 'handleSelectDayProfile'
  | 'filteredStacks'
  | 'setRunnerStackId'
  | 'setRunnerOpen'
  | 'setShowNewStackForm'
>;

/** Day profile switcher plus the "launch guided runner" / "new routine stack" actions. */
export function DayProfileActionBar({
  activeProfile,
  handleSelectDayProfile,
  filteredStacks,
  setRunnerStackId,
  setRunnerOpen,
  setShowNewStackForm,
}: DayProfileActionBarProps) {
  return (
    <div
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: '10px',
        borderRadius: '0px',
      }}
    >
      <div
        role="tablist"
        aria-label="Day Profile Switcher"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '6px',
          alignItems: 'center',
          borderRadius: '0px',
        }}
      >
        {DAY_PROFILE_OPTIONS.map((opt) => {
          const isActive = activeProfile === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => handleSelectDayProfile(opt.value)}
              data-testid={`day-profile-btn-${opt.value}`}
              style={{
                minHeight: '32px',
                padding: '4px 12px',
                backgroundColor: isActive ? FUI_TOKENS.accentOrange : FUI_TOKENS.bgCarbon,
                color: isActive ? FUI_TOKENS.bgCarbon : FUI_TOKENS.inkStark,
                border: `1px solid ${
                  isActive ? FUI_TOKENS.accentOrange : FUI_TOKENS.borderHairline
                }`,
                fontFamily: FUI_TOKENS.fontMono,
                fontSize: '12px',
                fontWeight: 700,
                cursor: 'pointer',
                borderRadius: '0px',
              }}
            >
              {opt.label}
            </button>
          );
        })}
      </div>

      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '8px',
          alignItems: 'center',
          borderRadius: '0px',
        }}
      >
        <FuiButton
          variant="cyan"
          onClick={() => {
            setRunnerStackId(filteredStacks[0]?.id ?? null);
            setRunnerOpen(true);
          }}
          data-testid="launch-guided-runner-btn"
        >
          ▶ LAUNCH GUIDED RUNNER
        </FuiButton>
        <FuiButton
          variant="primary"
          onClick={() => setShowNewStackForm((s) => !s)}
          data-testid="toggle-new-routine-stack-btn"
        >
          + NEW ROUTINE STACK
        </FuiButton>
      </div>
    </div>
  );
}
