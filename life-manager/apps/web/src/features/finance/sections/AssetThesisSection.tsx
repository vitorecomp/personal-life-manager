import { CandlestickChart, FuiBadge, FUI_TOKENS } from '@hermes/ui';
import { formatCandleSourceTag } from '../api';
import { INPUT_STYLE, PRIMARY_BUTTON_STYLE } from '../financeStyles';
import type { FinanceData } from '../hooks/useFinanceData';

type AssetThesisSectionProps = Pick<
  FinanceData,
  | 'candleRange'
  | 'setCandleRange'
  | 'drawerThesisMd'
  | 'setDrawerThesisMd'
  | 'drawerAlertLowCents'
  | 'setDrawerAlertLowCents'
  | 'drawerAlertHighCents'
  | 'setDrawerAlertHighCents'
  | 'resolvedSelectedAsset'
  | 'candleData'
  | 'candleSource'
  | 'isSelectedQuoteCached'
  | 'handleSaveThesisAndAlerts'
>;

/** Selected asset's candlestick chart plus the markdown thesis & alert bands drawer. */
export function AssetThesisSection({
  candleRange,
  setCandleRange,
  drawerThesisMd,
  setDrawerThesisMd,
  drawerAlertLowCents,
  setDrawerAlertLowCents,
  drawerAlertHighCents,
  setDrawerAlertHighCents,
  resolvedSelectedAsset,
  candleData,
  candleSource,
  isSelectedQuoteCached,
  handleSaveThesisAndAlerts,
}: AssetThesisSectionProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', borderRadius: '0px' }}>
      {candleSource && (
        <div style={{ display: 'flex', justifyContent: 'flex-end', borderRadius: '0px' }}>
          <FuiBadge tone={candleSource.includes('synthetic') ? 'amber' : 'cyan'}>
            <span data-testid="finance-candle-source-tag">{formatCandleSourceTag(candleSource)}</span>
          </FuiBadge>
        </div>
      )}
      <CandlestickChart
        symbol={resolvedSelectedAsset?.symbol || 'NO_ASSETS'}
        name={resolvedSelectedAsset?.name}
        candles={candleData}
        range={candleRange}
        onRangeChange={setCandleRange}
        currency={resolvedSelectedAsset?.currency ?? 'BRL'}
        quoteSource={isSelectedQuoteCached ? 'cached' : 'live'}
      />

      <form
        data-testid="asset-thesis-form"
        onSubmit={(e) => void handleSaveThesisAndAlerts(e)}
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
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderRadius: '0px' }}>
          <strong>
            INVESTMENT THESIS &amp; ALERTS // {resolvedSelectedAsset?.symbol || 'NO_ASSET'}
          </strong>
          <FuiBadge tone="amber">
            QUOTE: {isSelectedQuoteCached ? 'CACHED / MANUAL' : 'LIVE'}
          </FuiBadge>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
            gap: '8px',
            borderRadius: '0px',
          }}
        >
          <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', borderRadius: '0px' }}>
            <span>ALERT LOW (CENTS)</span>
            <input
              type="number"
              data-testid="drawer-alert-low-input"
              value={drawerAlertLowCents}
              onChange={(e) => setDrawerAlertLowCents(e.target.value)}
              style={INPUT_STYLE}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', borderRadius: '0px' }}>
            <span>ALERT HIGH (CENTS)</span>
            <input
              type="number"
              data-testid="drawer-alert-high-input"
              value={drawerAlertHighCents}
              onChange={(e) => setDrawerAlertHighCents(e.target.value)}
              style={INPUT_STYLE}
            />
          </label>
        </div>

        <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', borderRadius: '0px' }}>
          <span>MARKDOWN INVESTMENT THESIS</span>
          <textarea
            rows={3}
            data-testid="drawer-thesis-textarea"
            value={drawerThesisMd}
            onChange={(e) => setDrawerThesisMd(e.target.value)}
            placeholder="Document bull case, valuation moat, and exit triggers..."
            style={{ ...INPUT_STYLE, minHeight: '64px', resize: 'vertical' }}
          />
        </label>

        <div style={{ display: 'flex', justifyContent: 'flex-end', borderRadius: '0px' }}>
          <button
            type="submit"
            data-testid="save-thesis-btn"
            disabled={!resolvedSelectedAsset}
            style={PRIMARY_BUTTON_STYLE}
          >
            SAVE THESIS &amp; ALERTS
          </button>
        </div>
      </form>
    </div>
  );
}
