import React from 'react';
import { CandlestickChart, FuiPanel, FUI_TOKENS } from '@hermes/ui';
import { CANDLE_RANGES } from '../../api';
import type { StockCycleData } from '../../hooks/useStockCycleData';
import { ACTIVE_CONTROL_BUTTON_STYLE, CONTROL_BUTTON_STYLE } from '../../stockCycleStyles';

export type StockCycleChartPanelProps = Pick<
  StockCycleData,
  'metrics' | 'candleRange' | 'setCandleRange' | 'chartData'
> & {
  isMasked: boolean;
};

/** Primary candlestick chart panel with its explicit timeframe range bar. */
export function StockCycleChartPanel({
  metrics,
  candleRange,
  setCandleRange,
  chartData,
  isMasked,
}: StockCycleChartPanelProps) {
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
        {/* Explicit Timeframe Range Bar */}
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
          <div style={{ fontSize: '12px', color: FUI_TOKENS.inkMuted, borderRadius: '0px' }}>
            {metrics.nameLabel}
          </div>
          <div style={{ display: 'flex', gap: '4px', borderRadius: '0px' }}>
            {CANDLE_RANGES.map((r) => (
              <button
                key={r}
                type="button"
                data-testid={`stock-cycle-range-${r}`}
                aria-pressed={candleRange === r}
                onClick={() => setCandleRange(r)}
                style={
                  candleRange === r ? ACTIVE_CONTROL_BUTTON_STYLE : CONTROL_BUTTON_STYLE
                }
              >
                {r}
              </button>
            ))}
          </div>
        </div>

        <CandlestickChart
          symbol={metrics.symbolLabel}
          name={metrics.nameLabel}
          candles={chartData}
          range={candleRange}
          onRangeChange={setCandleRange}
          livePrice={metrics.livePriceCents > 0 ? metrics.livePriceCents / 100 : undefined}
          currency={metrics.currency}
          quoteSource={metrics.quoteSource}
          privacyMasked={isMasked}
          height={320}
        />
      </div>
    </FuiPanel>
  );
}
