import React from 'react';
import { FuiBadge, FuiPanel, FUI_TOKENS } from '@hermes/ui';
import { MARKET_RANGES, formatCandleSourceTag } from '../../api';
import { TradingChart } from '../../components/TradingChart';
import type { StockCycleData } from '../../hooks/useStockCycleData';
import { ACTIVE_CONTROL_BUTTON_STYLE, CONTROL_BUTTON_STYLE } from '../../stockCycleStyles';

export type StockCycleChartPanelProps = Pick<
  StockCycleData,
  | 'metrics'
  | 'candleRange'
  | 'setCandleRange'
  | 'bars'
  | 'markers'
  | 'showVolume'
  | 'setShowVolume'
  | 'smaPeriods'
  | 'toggleSma'
  | 'valueKind'
  | 'intraday'
  | 'candleSource'
  | 'historyPending'
  | 'isLoadingCandles'
  | 'candlesFailed'
  | 'missingSymbols'
  | 'marketDataDisabled'
> & {
  isMasked: boolean;
};

const SMA_OPTIONS = [20, 50] as const;

/** Real candles (`/api/finance/market/candles`) with volume, SMA 20/50 and dividend/split markers. */
export function StockCycleChartPanel({
  metrics,
  candleRange,
  setCandleRange,
  bars,
  markers,
  showVolume,
  setShowVolume,
  smaPeriods,
  toggleSma,
  valueKind,
  intraday,
  candleSource,
  historyPending = false,
  isLoadingCandles,
  candlesFailed,
  missingSymbols,
  marketDataDisabled,
  isMasked,
}: StockCycleChartPanelProps) {
  const emptyLabel = marketDataDisabled
    ? 'MARKET DATA DISABLED // SET MARKET_DATA_URL ON THE SERVER'
    : candlesFailed
      ? 'COULD NOT LOAD CANDLES'
      : isLoadingCandles
        ? 'LOADING CANDLES…'
        : historyPending
          ? `FETCHING PRICE HISTORY FOR ${metrics.symbolLabel}…`
          : `NO MARKET DATA FOR ${metrics.symbolLabel} IN ${candleRange}`;

  return (
    <FuiPanel
      headerProps={{
        title: `CANDLESTICK TELEMETRY // ${metrics.symbolLabel}`,
        code: `RANGE_${candleRange}`,
        accent: 'orange',
      }}
    >
      <div
        data-testid="stock-cycle-candlestick-panel"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
          borderRadius: '0px',
        }}
      >
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            borderRadius: '0px',
          }}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', borderRadius: '0px' }}>
            <span style={{ fontSize: '12px', color: FUI_TOKENS.inkMuted, borderRadius: '0px' }}>
              {metrics.nameLabel}
            </span>
            <FuiBadge tone={candleSource.includes('synthetic') ? 'amber' : 'cyan'}>
              <span data-testid="stock-cycle-source-tag">{formatCandleSourceTag(candleSource)}</span>
            </FuiBadge>
            {valueKind === 'index' && <FuiBadge tone="muted">INDEX 100 POINTS</FuiBadge>}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', borderRadius: '0px' }}>
            {MARKET_RANGES.map((r) => (
              <button
                key={r}
                type="button"
                data-testid={`stock-cycle-range-${r}`}
                aria-pressed={candleRange === r}
                onClick={() => setCandleRange(r)}
                style={candleRange === r ? ACTIVE_CONTROL_BUTTON_STYLE : CONTROL_BUTTON_STYLE}
              >
                {r}
              </button>
            ))}
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', borderRadius: '0px' }}>
          <button
            type="button"
            data-testid="stock-cycle-toggle-volume"
            aria-pressed={showVolume}
            onClick={() => setShowVolume((prev) => !prev)}
            style={showVolume ? ACTIVE_CONTROL_BUTTON_STYLE : CONTROL_BUTTON_STYLE}
          >
            VOLUME
          </button>
          {SMA_OPTIONS.map((p) => (
            <button
              key={p}
              type="button"
              data-testid={`stock-cycle-toggle-sma-${p}`}
              aria-pressed={smaPeriods.includes(p)}
              onClick={() => toggleSma(p)}
              style={smaPeriods.includes(p) ? ACTIVE_CONTROL_BUTTON_STYLE : CONTROL_BUTTON_STYLE}
            >
              SMA {p}
            </button>
          ))}
          {markers.length > 0 && (
            <span style={{ fontSize: '12px', color: FUI_TOKENS.inkMuted, alignSelf: 'center', borderRadius: '0px' }}>
              {markers.length} DIVIDEND / SPLIT MARKER{markers.length === 1 ? '' : 'S'}
            </span>
          )}
        </div>

        {missingSymbols.length > 0 && bars.length > 0 && (
          <div
            data-testid="stock-cycle-missing-warning"
            style={{
              padding: '6px 10px',
              border: `1px solid ${FUI_TOKENS.accentAmber}`,
              color: FUI_TOKENS.accentAmber,
              fontSize: '12px',
              borderRadius: '0px',
            }}
          >
            NO DATA IN THIS RANGE FOR {missingSymbols.join(', ')}: LEFT OUT OF THE COMBINATION
          </div>
        )}

        <TradingChart
          data-testid="candlestick-chart"
          data-symbol={metrics.symbolLabel}
          ariaLabel={`${metrics.symbolLabel} candlestick chart`}
          candles={bars}
          markers={markers}
          showVolume={showVolume}
          smaPeriods={smaPeriods}
          valueKind={valueKind}
          currency={metrics.currency}
          privacyMasked={isMasked}
          intraday={intraday}
          height={360}
          emptyLabel={emptyLabel}
        />
      </div>
    </FuiPanel>
  );
}
