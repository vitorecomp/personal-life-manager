import { FuiBadge, FUI_TOKENS } from '@hermes/ui';
import { clampPercentage, KR_METRIC_LABELS, type GoalKeyResult } from '../api';
import type { GoalsData } from '../hooks/useGoalsData';

export interface KeyResultRowProps {
  kr: GoalKeyResult;
  data: GoalsData;
}

/** One Q1–Q4 key result row: quarter / code / metric badges, progress and step / delete. */
export function KeyResultRow({ kr, data }: KeyResultRowProps) {
  const { deleteKrMutation, handleStepOrToggleKr } = data;
  const safeKrPct = clampPercentage(kr.progress_pct_num, 0);

  return (
    <div
      data-testid={`kr-row-${kr.id}`}
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '8px',
        padding: '8px 10px',
        backgroundColor: FUI_TOKENS.bgCarbon,
        border: `1px solid ${FUI_TOKENS.borderHairline}`,
        fontFamily: FUI_TOKENS.fontMono,
        fontSize: '12px',
        borderRadius: '0px',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
        <FuiBadge tone="orange">{kr.quarter}</FuiBadge>
        <FuiBadge tone="cyan">{kr.code}</FuiBadge>
        <FuiBadge tone="muted">
          {KR_METRIC_LABELS[kr.metric_type]}
        </FuiBadge>
        <span style={{ color: FUI_TOKENS.inkStark, fontWeight: 600 }}>
          {kr.title}
        </span>
        <span style={{ color: FUI_TOKENS.inkMuted }}>
          ({kr.current_value_num} / {kr.target_value_num} {kr.unit} · W:{kr.weight_num})
        </span>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
        <FuiBadge tone={safeKrPct >= 100 ? 'phosphor' : 'cyan'}>
          {safeKrPct}%
        </FuiBadge>
        <button
          type="button"
          data-testid={`kr-step-btn-${kr.id}`}
          onClick={() => handleStepOrToggleKr(kr)}
          style={{
            fontFamily: FUI_TOKENS.fontMono,
            fontSize: '12px',
            padding: '4px 8px',
            backgroundColor: FUI_TOKENS.bgPanel,
            color: FUI_TOKENS.accentPhosphor,
            border: `1px solid ${FUI_TOKENS.borderHairline}`,
            cursor: 'pointer',
            borderRadius: '0px',
          }}
        >
          {kr.metric_type === 'binary' ? 'TOGGLE 0/1' : '+ PROGRESS'}
        </button>
        <button
          type="button"
          data-testid={`kr-delete-btn-${kr.id}`}
          onClick={async () => {
            try {
              await deleteKrMutation.mutateAsync(kr.id);
            } catch {
              // Ignore error
            }
          }}
          style={{
            fontFamily: FUI_TOKENS.fontMono,
            fontSize: '12px',
            padding: '4px 8px',
            backgroundColor: FUI_TOKENS.bgPanel,
            color: FUI_TOKENS.accentVermilion,
            border: `1px solid ${FUI_TOKENS.borderHairline}`,
            cursor: 'pointer',
            borderRadius: '0px',
          }}
        >
          DEL
        </button>
      </div>
    </div>
  );
}
