import { FUI_TOKENS, PrivacyValue } from '@hermes/ui';
import { formatBrlCents, formatUsdCents } from '../../../shared/format';
import type { FinanceData } from '../hooks/useFinanceData';

type FinanceKpiStripProps = Pick<
  FinanceData,
  | 'totalBrlCents'
  | 'totalUsdCents'
  | 'fiProgressPct'
  | 'passiveCoveragePct'
  | 'fiTargetBrlCents'
  | 'durationLabel'
>;

/** Top KPI strip: BRL equity, USD holdings, FI progress, passive coverage, time to FIRE, FI target. */
export function FinanceKpiStrip({
  totalBrlCents,
  totalUsdCents,
  fiProgressPct,
  passiveCoveragePct,
  fiTargetBrlCents,
  durationLabel,
}: FinanceKpiStripProps) {
  return (
    <div
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        gap: '16px',
        padding: '12px',
        backgroundColor: FUI_TOKENS.bgCarbon,
        border: `1px solid ${FUI_TOKENS.borderHairline}`,
        fontSize: '13px',
        borderRadius: '0px',
      }}
    >
      <div style={{ borderRadius: '0px' }}>
        BRL EQUITY:{' '}
        <PrivacyValue
          kind="currency"
          currency="BRL"
          value={formatBrlCents(totalBrlCents)}
        />
      </div>
      <div style={{ borderRadius: '0px' }}>
        USD HOLDINGS:{' '}
        <PrivacyValue
          kind="currency"
          currency="USD"
          value={formatUsdCents(totalUsdCents)}
        />
      </div>
      <div style={{ borderRadius: '0px' }}>
        FI PROGRESS: <PrivacyValue kind="percent" value={`${fiProgressPct.toFixed(1)}%`} />
      </div>
      <div style={{ borderRadius: '0px' }}>
        PASSIVE COVERAGE:{' '}
        <PrivacyValue kind="percent" value={`${passiveCoveragePct.toFixed(1)}%`} />
      </div>
      <div style={{ borderRadius: '0px' }}>
        TIME TO FIRE: <PrivacyValue kind="duration" value={durationLabel} />
      </div>
      <div style={{ borderRadius: '0px' }}>
        FI TARGET:{' '}
        <PrivacyValue
          kind="currency"
          currency="BRL"
          value={formatBrlCents(fiTargetBrlCents)}
        />
      </div>
    </div>
  );
}
