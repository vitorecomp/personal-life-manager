import { FuiBadge, FuiButton, FuiInput, FuiPanel, FUI_TOKENS } from '@hermes/ui';
import type { GoalWithDetails } from '../api';
import type { GoalsData } from '../hooks/useGoalsData';

export interface GoalCheckinDrawerProps {
  activeCheckinGoal: GoalWithDetails;
  data: GoalsData;
}

/** Goal check-in form and check-in history for the active check-in goal. */
export function GoalCheckinDrawer({ activeCheckinGoal, data }: GoalCheckinDrawerProps) {
  const {
    checkinConfidenceInput,
    setCheckinConfidenceInput,
    checkinWinsInput,
    setCheckinWinsInput,
    checkinBlockersInput,
    setCheckinBlockersInput,
    checkinNextStepsInput,
    setCheckinNextStepsInput,
    activeGoalCheckins,
    handleSubmitCheckin,
  } = data;

  return (
    <FuiPanel
      surface="carbon"
      data-testid="goal-checkin-drawer"
      headerTitle={`GOAL CHECK-IN & PROGRESS LOG // ${activeCheckinGoal.code} — ${activeCheckinGoal.title}`}
      headerProps={{
        title: `GOAL CHECK-IN & PROGRESS LOG // ${activeCheckinGoal.code} — ${activeCheckinGoal.title}`,
        code: 'CHECKIN_LOG',
        accent: 'phosphor',
      }}
    >
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
          gap: '14px',
          borderRadius: '0px',
        }}
      >
        {/* Log Check-in Form */}
        <form
          onSubmit={handleSubmitCheckin}
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
            fontFamily: FUI_TOKENS.fontMono,
            fontSize: '12px',
            borderRadius: '0px',
          }}
        >
          <div style={{ color: FUI_TOKENS.accentPhosphor, fontWeight: 700 }}>
            SUBMIT PERIODIC CHECK-IN ({activeCheckinGoal.code})
          </div>
          <FuiInput
            label="CONFIDENCE SCORE (1..10)"
            type="number"
            min={1}
            max={10}
            value={checkinConfidenceInput}
            onChange={(e) => setCheckinConfidenceInput(e.target.value)}
          />
          <FuiInput
            label="WINS & MILESTONES ACHIEVED"
            placeholder="Completed initial architecture review..."
            value={checkinWinsInput}
            onChange={(e) => setCheckinWinsInput(e.target.value)}
          />
          <FuiInput
            label="BLOCKERS & DRIFT RISKS"
            placeholder="Waiting on upstream integration..."
            value={checkinBlockersInput}
            onChange={(e) => setCheckinBlockersInput(e.target.value)}
          />
          <FuiInput
            label="NEXT STEPS"
            placeholder="Ship Q2 milestone benchmark..."
            value={checkinNextStepsInput}
            onChange={(e) => setCheckinNextStepsInput(e.target.value)}
          />
          <div style={{ display: 'flex', gap: '8px', marginTop: '4px' }}>
            <FuiButton
              type="button"
              variant="primary"
              size="sm"
              data-testid="submit-goal-checkin-btn"
              onClick={(e) => void handleSubmitCheckin(e)}
            >
              SAVE CHECK-IN
            </FuiButton>
          </div>
        </form>

        {/* Historical Check-ins List */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
            fontFamily: FUI_TOKENS.fontMono,
            fontSize: '12px',
            borderRadius: '0px',
          }}
        >
          <div style={{ color: FUI_TOKENS.accentCyan, fontWeight: 700 }}>
            CHECK-IN HISTORY ({activeGoalCheckins.length})
          </div>
          {activeGoalCheckins.length === 0 ? (
            <div style={{ color: FUI_TOKENS.inkMuted }}>
              No check-ins recorded yet for {activeCheckinGoal.code}.
            </div>
          ) : (
            activeGoalCheckins.map((ci) => (
              <div
                key={ci.id}
                data-testid={`checkin-item-${ci.id}`}
                style={{
                  padding: '8px',
                  backgroundColor: FUI_TOKENS.bgPanel,
                  border: `1px solid ${FUI_TOKENS.borderHairline}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '4px',
                  borderRadius: '0px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: FUI_TOKENS.accentOrange, fontWeight: 700 }}>
                    {ci.checkin_date}
                  </span>
                  <FuiBadge tone="phosphor">CONFIDENCE {ci.confidence_score}/10</FuiBadge>
                </div>
                {ci.wins_md && (
                  <div style={{ color: FUI_TOKENS.inkStark }}>WINS: {ci.wins_md}</div>
                )}
                {ci.blockers_md && (
                  <div style={{ color: FUI_TOKENS.accentAmber }}>
                    BLOCKERS: {ci.blockers_md}
                  </div>
                )}
                {ci.next_steps_md && (
                  <div style={{ color: FUI_TOKENS.inkMuted }}>
                    NEXT: {ci.next_steps_md}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </FuiPanel>
  );
}
