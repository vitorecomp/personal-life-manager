import { FuiPanel, FUI_TOKENS } from '@hermes/ui';
import { GOAL_PILLAR_LABELS, type GoalPillar, type GoalWithDetails } from '../api';
import { GoalCard } from '../components/GoalCard';
import type { GoalsData } from '../hooks/useGoalsData';

export interface OkrMatrixSectionProps {
  data: GoalsData;
}

/** Objectives & Q1–Q4 key results matrix: pillar filter, empty state and goal cards. */
export function OkrMatrixSection({ data }: OkrMatrixSectionProps) {
  const { selectedYear, pillarFilter, setPillarFilter, filteredGoals } = data;

  return (
    <FuiPanel
      surface="carbon"
      headerTitle={`OBJECTIVES & Q1–Q4 KEY RESULTS MATRIX // ${filteredGoals.length} GOALS IN ${selectedYear}`}
      headerProps={{
        title: `OBJECTIVES & Q1–Q4 KEY RESULTS MATRIX // ${filteredGoals.length} GOALS IN ${selectedYear}`,
        code: 'OKR_MATRIX',
        accent: 'cyan',
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', borderRadius: '0px' }}>
        {/* Pillar Filter Strip */}
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
          <span
            style={{
              fontFamily: FUI_TOKENS.fontMono,
              fontSize: '12px',
              color: FUI_TOKENS.inkMuted,
            }}
          >
            FILTER PILLAR:
          </span>
          {(['ALL', ...Object.keys(GOAL_PILLAR_LABELS)] as string[]).map((pillarKey) => {
            const active = pillarFilter === pillarKey;
            return (
              <button
                key={pillarKey}
                type="button"
                onClick={() => setPillarFilter(pillarKey)}
                style={{
                  fontFamily: FUI_TOKENS.fontMono,
                  fontSize: '12px',
                  padding: '4px 8px',
                  backgroundColor: active ? FUI_TOKENS.accentCyan : FUI_TOKENS.bgPanel,
                  color: active ? FUI_TOKENS.bgCarbon : FUI_TOKENS.inkStark,
                  border: `1px solid ${active ? FUI_TOKENS.accentCyan : FUI_TOKENS.borderHairline}`,
                  cursor: 'pointer',
                  borderRadius: '0px',
                }}
              >
                {pillarKey === 'ALL'
                  ? 'ALL PILLARS'
                  : GOAL_PILLAR_LABELS[pillarKey as GoalPillar]}
              </button>
            );
          })}
        </div>

        {filteredGoals.length === 0 ? (
          <div
            data-testid="goals-empty-state"
            style={{
              padding: '16px',
              backgroundColor: FUI_TOKENS.bgPanel,
              border: `1px solid ${FUI_TOKENS.borderHairline}`,
              fontFamily: FUI_TOKENS.fontMono,
              fontSize: '12px',
              color: FUI_TOKENS.inkMuted,
              borderRadius: '0px',
            }}
          >
            NO OBJECTIVES REGISTERED FOR CYCLE {selectedYear} // CLICK &quot;+ NEW GOAL&quot; TO INITIALIZE Q1–Q4 OKRS.
          </div>
        ) : (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
              borderRadius: '0px',
            }}
          >
            {filteredGoals.map((goal: GoalWithDetails) => (
              <GoalCard key={goal.id} goal={goal} data={data} />
            ))}
          </div>
        )}
      </div>
    </FuiPanel>
  );
}
