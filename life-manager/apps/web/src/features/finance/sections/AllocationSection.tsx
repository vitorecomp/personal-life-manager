import { FUI_TOKENS, PrivacyValue, WaffleGrid10x20 } from '@hermes/ui';
import { safeIntCents } from '../api';
import { INPUT_STYLE, formatNativeAssetCurrency } from '../financeStyles';
import type { FinanceData } from '../hooks/useFinanceData';

type AllocationSectionProps = Pick<
  FinanceData,
  | 'baseCurrency'
  | 'surplusInputCents'
  | 'setSurplusInputCents'
  | 'allocation'
  | 'totalBrlCents'
  | 'totalUsdCents'
  | 'waffleSlices'
  | 'driftReport'
>;

/** Allocation drift warning, 10x20 waffle grid and the smart buy-only rebalancer. */
export function AllocationSection({
  baseCurrency,
  surplusInputCents,
  setSurplusInputCents,
  allocation,
  totalBrlCents,
  totalUsdCents,
  waffleSlices,
  driftReport,
}: AllocationSectionProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', borderRadius: '0px' }}>
      {driftReport.hasDrift && (
        <div
          data-waffle-part="drift-warning"
          data-testid="allocation-drift-warning"
          style={{
            padding: '6px 10px',
            backgroundColor: FUI_TOKENS.bgCarbon,
            border: `1px solid ${FUI_TOKENS.accentAmber}`,
            color: FUI_TOKENS.accentAmber,
            fontSize: '12px',
            fontVariantNumeric: 'tabular-nums',
            borderRadius: '0px',
          }}
        >
          ⚠ ALLOCATION DRIFT &gt; 5% FROM TARGET (MAX DRIFT: {driftReport.maxDriftPct.toFixed(1)}% // TARGET SUM: {driftReport.targetSumPct.toFixed(1)}%)
        </div>
      )}

      <WaffleGrid10x20
        items={waffleSlices}
        currency={baseCurrency}
        totalValueCents={baseCurrency === 'USD' ? totalUsdCents : totalBrlCents}
        preserveUnallocated={waffleSlices.length === 0}
      />

      {/* Smart Buy-Only Rebalancer */}
      <div
        data-testid="buy-only-rebalancer-panel"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
          padding: '10px',
          backgroundColor: FUI_TOKENS.bgPanel,
          border: `1px solid ${FUI_TOKENS.borderHairline}`,
          fontSize: '12px',
          borderRadius: '0px',
        }}
      >
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '8px',
            borderRadius: '0px',
          }}
        >
          <strong>SMART BUY-ONLY REBALANCER (ZERO SELLS)</strong>
          <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', borderRadius: '0px' }}>
            <span>SURPLUS (CENTS):</span>
            <input
              type="number"
              data-testid="rebalancer-surplus-input"
              value={surplusInputCents}
              onChange={(e) => setSurplusInputCents(Math.max(0, safeIntCents(e.target.value, 0)))}
              style={{ ...INPUT_STYLE, width: '120px' }}
            />
          </label>
        </div>

        {Array.isArray(allocation?.recommendations) && allocation.recommendations.length > 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', borderRadius: '0px' }}>
            {allocation.recommendations.map((rec) => {
              const buyCents = Math.max(0, safeIntCents(rec.recommended_buy_cents, 0));
              return (
                <div
                  key={rec.asset_id || rec.symbol}
                  data-testid={`rebalance-row-${rec.symbol}`}
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '8px',
                    padding: '6px 8px',
                    backgroundColor: FUI_TOKENS.bgCarbon,
                    border: `1px solid ${FUI_TOKENS.borderHairline}`,
                    fontVariantNumeric: 'tabular-nums',
                    borderRadius: '0px',
                  }}
                >
                  <strong>{rec.symbol}</strong>
                  <span>
                    CUR: <PrivacyValue kind="percent" value={`${rec.current_weight_pct.toFixed(1)}%`} /> → TGT:{' '}
                    <PrivacyValue kind="percent" value={`${rec.target_weight_pct.toFixed(1)}%`} />
                  </span>
                  <span>
                    BUY:{' '}
                    <PrivacyValue
                      kind="currency"
                      currency={baseCurrency}
                      value={formatNativeAssetCurrency(buyCents, baseCurrency)}
                    />{' '}
                    ({rec.recommended_units} UNITS)
                  </span>
                </div>
              );
            })}
          </div>
        ) : (
          <div style={{ color: FUI_TOKENS.inkMuted, borderRadius: '0px' }}>
            [ENTER INVESTABLE SURPLUS ABOVE TO COMPUTE BUY-ONLY ALLOCATIONS]
          </div>
        )}
      </div>
    </div>
  );
}
