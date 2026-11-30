import { FuiBadge, FuiButton, FUI_TOKENS } from '@hermes/ui';
import { clampPercentage, GOAL_PILLAR_LABELS, type GoalWithDetails } from '../api';
import { getPaceBadgeMeta } from '../goalsModel';
import type { GoalsData } from '../hooks/useGoalsData';
import { KeyResultRow } from './KeyResultRow';

export interface GoalCardProps {
  goal: GoalWithDetails;
  data: GoalsData;
}

/** One objective card: badges, motivation, actions, progress bar and its key results. */
export function GoalCard({ goal, data }: GoalCardProps) {
  const {
    selectedGoalId,
    setSelectedGoalId,
    setErrorMessage,
    setKrModalGoalId,
    setCheckinGoalId,
    setCheckinConfidenceInput,
    deleteGoalMutation,
    handlePinGoalPosition,
  } = data;
  const paceBadge = getPaceBadgeMeta(goal.pace_health);
  const safeGoalPct = clampPercentage(goal.progress_pct_num, 0);

  return (
    <div
      data-testid={`goal-card-${goal.id}`}
      data-goal-code={goal.code}
      style={{
        backgroundColor: FUI_TOKENS.bgPanel,
        border: `1px solid ${
          selectedGoalId === goal.id
            ? FUI_TOKENS.accentOrange
            : FUI_TOKENS.borderHairline
        }`,
        padding: '12px',
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        borderRadius: '0px',
      }}
    >
      {/* Goal Card Header */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: '10px',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <FuiBadge tone="orange">{goal.code}</FuiBadge>
            <FuiBadge tone="cyan">{GOAL_PILLAR_LABELS[goal.pillar]}</FuiBadge>
            <FuiBadge tone={paceBadge.tone}>{paceBadge.label}</FuiBadge>
            <FuiBadge tone="muted">{goal.status.toUpperCase()}</FuiBadge>
            <span
              style={{
                fontFamily: FUI_TOKENS.fontMono,
                fontSize: '12px',
                color: FUI_TOKENS.inkMuted,
              }}
            >
              CONFIDENCE: {goal.confidence_score}/10 · INVESTED (14D): {goal.invested_hours}H
              {goal.target_date ? ` · TARGET: ${goal.target_date}` : ''}
              {goal.blueprint_pos
                ? ` · PINNED (${goal.blueprint_pos.x}, ${goal.blueprint_pos.y})`
                : ''}
            </span>
          </div>
          <div
            style={{
              fontFamily: FUI_TOKENS.fontSans,
              fontSize: '15px',
              fontWeight: 700,
              color: FUI_TOKENS.inkStark,
            }}
          >
            {goal.title}
          </div>
          {goal.why_motivation_md && (
            <div
              style={{
                fontFamily: FUI_TOKENS.fontMono,
                fontSize: '12px',
                color: FUI_TOKENS.inkProse,
              }}
            >
              WHY // {goal.why_motivation_md}
            </div>
          )}
        </div>

        {/* Goal Actions & Progress Readout */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <FuiBadge tone={safeGoalPct >= 100 ? 'phosphor' : 'orange'}>
            {safeGoalPct}% COMPLETE
          </FuiBadge>
          <FuiButton
            size="sm"
            variant="secondary"
            data-testid={`goal-checkin-btn-${goal.id}`}
            onClick={() => {
              setSelectedGoalId(goal.id);
              setCheckinGoalId(goal.id);
              setCheckinConfidenceInput(String(goal.confidence_score));
            }}
          >
            Check-In / Log Progress
          </FuiButton>
          <FuiButton
            size="sm"
            variant="ghost"
            data-testid={`add-kr-btn-${goal.id}`}
            onClick={() => {
              setKrModalGoalId(goal.id);
              setErrorMessage(null);
            }}
          >
            + ADD KR
          </FuiButton>
          <FuiButton
            size="sm"
            variant="ghost"
            data-testid={`pin-goal-btn-${goal.id}`}
            onClick={() =>
              handlePinGoalPosition(goal.id, {
                x: (goal.blueprint_pos?.x ?? 380) + 20,
                y: (goal.blueprint_pos?.y ?? 160) + 20,
              })
            }
          >
            PIN NODE
          </FuiButton>
          <FuiButton
            size="sm"
            variant="danger"
            data-testid={`delete-goal-btn-${goal.id}`}
            onClick={async () => {
              try {
                await deleteGoalMutation.mutateAsync(goal.id);
              } catch {
                // Ignore error
              }
            }}
          >
            DELETE
          </FuiButton>
        </div>
      </div>

      {/* Goal Progress Bar */}
      <div
        style={{
          width: '100%',
          height: '8px',
          backgroundColor: FUI_TOKENS.bgCarbon,
          border: `1px solid ${FUI_TOKENS.borderHairline}`,
          borderRadius: '0px',
        }}
      >
        <div
          style={{
            width: `${safeGoalPct}%`,
            height: '100%',
            backgroundColor:
              safeGoalPct >= 100
                ? FUI_TOKENS.accentPhosphor
                : FUI_TOKENS.accentOrange,
            borderRadius: '0px',
          }}
        />
      </div>

      {/* Q1-Q4 Key Results List */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '6px',
          marginTop: '4px',
          borderRadius: '0px',
        }}
      >
        <div
          style={{
            fontFamily: FUI_TOKENS.fontMono,
            fontSize: '12px',
            color: FUI_TOKENS.accentCyan,
            fontWeight: 700,
          }}
        >
          KEY RESULTS (Q1 / Q2 / Q3 / Q4 / ANNUAL) // {goal.key_results.length} TOTAL
        </div>

        {goal.key_results.length === 0 ? (
          <div
            style={{
              fontFamily: FUI_TOKENS.fontMono,
              fontSize: '12px',
              color: FUI_TOKENS.inkMuted,
              padding: '6px',
              border: `1px solid ${FUI_TOKENS.borderHairline}`,
              borderRadius: '0px',
            }}
          >
            No Key Results defined yet for {goal.code}. Click &quot;+ ADD KR&quot; to attach Q1–Q4 metrics.
          </div>
        ) : (
          goal.key_results.map((kr) => <KeyResultRow key={kr.id} kr={kr} data={data} />)
        )}
      </div>
    </div>
  );
}
