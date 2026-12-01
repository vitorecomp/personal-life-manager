import React, { useMemo } from 'react';
import { FuiBadge, FuiPanel, FUI_TOKENS, PrivacyValue } from '@hermes/ui';
import { formatChartMoney, formatSignedPct } from '../../api';
import { TradingChart, TRADING_CHART_COLORS, type TradingLine } from '../../components/TradingChart';
import type { PortfolioData } from '../../hooks/usePortfolioData';

type PortfolioCandlesSectionProps = Pick<
  PortfolioData,
  | 'history'
  | 'marketDataDisabled'
  | 'historyLoading'
  | 'historyFailed'
  | 'valueCandles'
  | 'investedLine'
  | 'lastValue'
  | 'lastInvested'
  | 'currency'
  | 'isMasked'
  | 'range'
>;

const KPI_BOX: React.CSSProperties = {
  padding: '8px 10px',
  backgroundColor: FUI_TOKENS.bgCarbon,
  border: `1px solid ${FUI_TOKENS.borderHairline}`,
  fontSize: '12px',
  borderRadius: '0px',
};

/** Banner for the backend's "market data disabled" state (no `MARKET_DATA_URL`). */
export function MarketDataDisabledNotice({ testId }: { testId: string }) {
  return (
    <div
      data-testid={testId}
      style={{
        padding: '6px 10px',
        border: `1px solid ${FUI_TOKENS.accentAmber}`,
        color: FUI_TOKENS.accentAmber,
        fontSize: '12px',
        borderRadius: '0px',
      }}
    >
      MARKET DATA DISABLED // THE SERVER HAS NO MARKET_DATA_URL, SO THERE ARE NO REAL CANDLES OR
      BENCHMARKS: VALUES USE THE MANUAL / LAST KNOWN PRICES.
    </div>
  );
}

/** 1) Portfolio value candles (base currency) with the invested line as an overlay. */
export function PortfolioCandlesSection({
  history,
  marketDataDisabled,
  historyLoading,
  historyFailed,
  valueCandles,
  investedLine,
  lastValue,
  lastInvested,
  currency,
  isMasked,
  range,
}: PortfolioCandlesSectionProps) {
  const lines = useMemo<TradingLine[]>(
    () => [{ id: 'invested', label: 'INVESTED', color: TRADING_CHART_COLORS.overlay, data: investedLine }],
    [investedLine],
  );
  const gain = lastValue !== null && lastInvested !== null ? lastValue - lastInvested : null;
  const gainPct = gain !== null && lastInvested !== null && lastInvested > 0 ? (gain / lastInvested) * 100 : null;
  const missing = history?.coverage.missing ?? [];

  return (
    <FuiPanel
      data-testid="portfolio-candles-section"
      headerProps={{ title: `PORTFOLIO VALUE // OHLC (${currency})`, code: `RANGE_${range}`, accent: 'orange' }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', borderRadius: '0px' }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '8px', borderRadius: '0px' }}>
          <div style={KPI_BOX}>
            <div style={{ color: FUI_TOKENS.inkMuted }}>VALUE (LAST CLOSE)</div>
            <PrivacyValue
              data-testid="portfolio-kpi-value"
              kind="currency"
              currency={currency}
              value={lastValue !== null ? formatChartMoney(lastValue, currency) : '—'}
              style={{ fontSize: '14px', fontWeight: 700 }}
            />
          </div>
          <div style={KPI_BOX}>
            <div style={{ color: FUI_TOKENS.inkMuted }}>INVESTED (NET CONTRIBUTIONS)</div>
            <PrivacyValue
              data-testid="portfolio-kpi-invested"
              kind="currency"
              currency={currency}
              value={lastInvested !== null ? formatChartMoney(lastInvested, currency) : '—'}
              style={{ fontSize: '14px', fontWeight: 700, color: TRADING_CHART_COLORS.overlay }}
            />
          </div>
          <div style={KPI_BOX}>
            <div style={{ color: FUI_TOKENS.inkMuted }}>VALUE − INVESTED</div>
            <span style={{ display: 'flex', gap: '8px', alignItems: 'baseline' }}>
              <PrivacyValue
                data-testid="portfolio-kpi-gain"
                kind="currency"
                currency={currency}
                value={gain !== null ? formatChartMoney(gain, currency) : '—'}
                style={{
                  fontSize: '14px',
                  fontWeight: 700,
                  color: (gain ?? 0) >= 0 ? TRADING_CHART_COLORS.up : TRADING_CHART_COLORS.down,
                }}
              />
              <span data-testid="portfolio-kpi-gain-pct" style={{ color: FUI_TOKENS.inkMuted }}>
                {gainPct !== null ? formatSignedPct(gainPct) : ''}
              </span>
            </span>
          </div>
        </div>

        {marketDataDisabled && <MarketDataDisabledNotice testId="portfolio-market-disabled" />}
        {history?.approximate && (
          <FuiBadge tone="amber">
            <span data-testid="portfolio-approximate-badge">
              APPROXIMATE // NO TRANSACTIONS: TODAY'S QUANTITIES ARE APPLIED TO THE WHOLE RANGE
            </span>
          </FuiBadge>
        )}
        {missing.length > 0 && (
          <div
            data-testid="portfolio-coverage-warning"
            style={{
              padding: '6px 10px',
              border: `1px solid ${FUI_TOKENS.accentAmber}`,
              color: FUI_TOKENS.accentAmber,
              fontSize: '12px',
              borderRadius: '0px',
            }}
          >
            NO MARKET DATA YET FOR {missing.join(', ')} — VALUED AT THEIR MANUAL PRICE / COST UNTIL THE BACKFILL RUNS.
          </div>
        )}

        <TradingChart
          data-testid="portfolio-value-chart"
          ariaLabel="Portfolio value candles with the invested line"
          candles={valueCandles}
          lines={lines}
          valueKind="currency"
          currency={currency}
          privacyMasked={isMasked}
          height={340}
          emptyLabel={
            historyFailed
              ? 'COULD NOT LOAD THE PORTFOLIO HISTORY'
              : historyLoading
                ? 'LOADING PORTFOLIO HISTORY…'
                : 'NO PORTFOLIO HISTORY FOR THIS RANGE'
          }
        />

        <div
          data-testid="portfolio-candles-note"
          style={{ fontSize: '12px', color: FUI_TOKENS.inkMuted, lineHeight: 1.5, borderRadius: '0px' }}
        >
          ⓘ Each candle is the portfolio's value that day: Σ quantity × the holding's open / high / low / close ×
          FX, fixed income at its accrued value. High and low are bounds, not exact: summing each holding's
          high gives an upper bound (the real high is at most that) and summing the lows a lower bound,
          since holdings rarely peak or bottom at the same moment. The cyan line is the money put in (net contributions); performance
          (TWR) is compared with the benchmarks below.
        </div>
      </div>
    </FuiPanel>
  );
}
