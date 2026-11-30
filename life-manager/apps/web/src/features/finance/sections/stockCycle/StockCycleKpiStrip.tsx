import React from 'react';
import { FUI_TOKENS, PrivacyValue } from '@hermes/ui';
import type { StockCycleData } from '../../hooks/useStockCycleData';
import { formatAssetMoney } from '../../stockCycleModel';

export type StockCycleKpiStripProps = Pick<
  StockCycleData,
  'metrics' | 'candleRange' | 'weightingMode'
>;

/** KPI summary strip: active selection, cycle close/live price, period delta and cycle phase. */
export function StockCycleKpiStrip({ metrics, candleRange, weightingMode }: StockCycleKpiStripProps) {
  return (
    <div
      data-testid="stock-cycle-kpis"
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
        gap: '12px',
        borderRadius: '0px',
      }}
    >
      <div
        style={{
          padding: '10px 12px',
          backgroundColor: FUI_TOKENS.bgPanel,
          border: `1px solid ${FUI_TOKENS.borderHairline}`,
          borderLeft: `3px solid ${FUI_TOKENS.accentOrange}`,
          borderRadius: '0px',
        }}
      >
        <div style={{ fontSize: '12px', color: FUI_TOKENS.inkMuted, borderRadius: '0px' }}>
          ACTIVE SELECTION
        </div>
        <div
          data-testid="stock-cycle-active-symbol"
          style={{
            fontSize: '14px',
            fontWeight: 700,
            color: FUI_TOKENS.inkStark,
            marginTop: '4px',
            borderRadius: '0px',
          }}
        >
          {metrics.symbolLabel}
        </div>
        <div style={{ fontSize: '12px', color: FUI_TOKENS.accentCyan, marginTop: '2px', borderRadius: '0px' }}>
          {metrics.selectedCount === 1
            ? '1 INDIVIDUAL STOCK'
            : `${metrics.selectedCount} STOCKS COMBINED`}
        </div>
      </div>

      <div
        style={{
          padding: '10px 12px',
          backgroundColor: FUI_TOKENS.bgPanel,
          border: `1px solid ${FUI_TOKENS.borderHairline}`,
          borderLeft: `3px solid ${FUI_TOKENS.accentCyan}`,
          borderRadius: '0px',
        }}
      >
        <div style={{ fontSize: '12px', color: FUI_TOKENS.inkMuted, borderRadius: '0px' }}>
          CYCLE CLOSE / LIVE ({metrics.currency})
        </div>
        <div
          style={{
            fontSize: '14px',
            fontWeight: 700,
            color: FUI_TOKENS.inkStark,
            marginTop: '4px',
            fontVariantNumeric: 'tabular-nums',
            borderRadius: '0px',
          }}
        >
          <PrivacyValue
            kind="currency"
            currency={metrics.currency}
            value={formatAssetMoney(metrics.livePriceCents, metrics.currency)}
          />
        </div>
        <div style={{ fontSize: '12px', color: FUI_TOKENS.inkMuted, marginTop: '2px', borderRadius: '0px' }}>
          HIGH:{' '}
          <PrivacyValue
            kind="currency"
            currency={metrics.currency}
            value={formatAssetMoney(metrics.periodHighCents, metrics.currency)}
          />{' '}
          · LOW:{' '}
          <PrivacyValue
            kind="currency"
            currency={metrics.currency}
            value={formatAssetMoney(metrics.periodLowCents, metrics.currency)}
          />
        </div>
      </div>

      <div
        style={{
          padding: '10px 12px',
          backgroundColor: FUI_TOKENS.bgPanel,
          border: `1px solid ${FUI_TOKENS.borderHairline}`,
          borderLeft: `3px solid ${
            metrics.periodChangePct >= 0
              ? FUI_TOKENS.accentPhosphor
              : FUI_TOKENS.accentVermilion
          }`,
          borderRadius: '0px',
        }}
      >
        <div style={{ fontSize: '12px', color: FUI_TOKENS.inkMuted, borderRadius: '0px' }}>
          PERIOD DELTA ({candleRange})
        </div>
        <div
          style={{
            fontSize: '14px',
            fontWeight: 700,
            color:
              metrics.periodChangePct >= 0
                ? FUI_TOKENS.accentPhosphor
                : FUI_TOKENS.accentVermilion,
            marginTop: '4px',
            fontVariantNumeric: 'tabular-nums',
            borderRadius: '0px',
          }}
        >
          {metrics.periodChangePct >= 0 ? '+' : ''}
          {metrics.periodChangePct.toFixed(2)}%
        </div>
        <div style={{ fontSize: '12px', color: FUI_TOKENS.inkMuted, marginTop: '2px', borderRadius: '0px' }}>
          VOL: {metrics.totalVolume.toLocaleString('en-US')}
        </div>
      </div>

      <div
        style={{
          padding: '10px 12px',
          backgroundColor: FUI_TOKENS.bgPanel,
          border: `1px solid ${FUI_TOKENS.borderHairline}`,
          borderLeft: `3px solid ${FUI_TOKENS.accentAmber}`,
          borderRadius: '0px',
        }}
      >
        <div style={{ fontSize: '12px', color: FUI_TOKENS.inkMuted, borderRadius: '0px' }}>
          CYCLE PHASE &amp; WEIGHTING
        </div>
        <div
          data-testid="stock-cycle-phase-badge"
          style={{
            fontSize: '14px',
            fontWeight: 700,
            color: FUI_TOKENS.accentAmber,
            marginTop: '4px',
            borderRadius: '0px',
          }}
        >
          {metrics.cyclePhase}
        </div>
        <div style={{ fontSize: '12px', color: FUI_TOKENS.inkMuted, marginTop: '2px', borderRadius: '0px' }}>
          MODE: {weightingMode}
        </div>
      </div>
    </div>
  );
}
