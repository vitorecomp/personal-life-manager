import React, { useMemo } from 'react';
import { FuiPanel, FUI_TOKENS } from '@hermes/ui';
import { BENCHMARK_KEYS, BENCHMARK_LABELS, formatSignedPct, type BenchmarkKey } from '../../api';
import { TradingChart, type TradingLine } from '../../components/TradingChart';
import type { PortfolioData } from '../../hooks/usePortfolioData';
import { ACTIVE_CONTROL_BUTTON_STYLE, CONTROL_BUTTON_STYLE } from '../../stockCycleStyles';

type BenchmarkSectionProps = Pick<
  PortfolioData,
  'history' | 'twr' | 'benchmarksOn' | 'toggleBenchmark' | 'benchmarkReturns' | 'historyLoading' | 'range'
>;

export const BENCHMARK_COLORS: Record<BenchmarkKey | 'twr', string> = {
  twr: FUI_TOKENS.accentOrange,
  ibov: FUI_TOKENS.accentCyan,
  sp500: FUI_TOKENS.accentPhosphor,
  cdi: FUI_TOKENS.inkStark,
  ipca: FUI_TOKENS.accentAmber,
};

const DASHED: Record<BenchmarkKey, boolean> = { ibov: false, sp500: false, cdi: true, ipca: true };

/** 2) Time-weighted return of the portfolio vs IBOVESPA / S&P 500 / CDI / IPCA, all indexed to 100. */
export function BenchmarkSection({
  history,
  twr,
  benchmarksOn,
  toggleBenchmark,
  benchmarkReturns,
  historyLoading,
  range,
}: BenchmarkSectionProps) {
  const lines = useMemo<TradingLine[]>(() => {
    const out: TradingLine[] = [
      { id: 'twr', label: 'PORTFOLIO (TWR)', color: BENCHMARK_COLORS.twr, data: twr, lineWidth: 2 },
    ];
    for (const key of BENCHMARK_KEYS) {
      const data = history?.benchmarks[key] ?? [];
      if (benchmarksOn[key] && data.length > 0) {
        out.push({ id: key, label: BENCHMARK_LABELS[key], color: BENCHMARK_COLORS[key], data, dashed: DASHED[key], lineWidth: 1 });
      }
    }
    return out;
  }, [history, twr, benchmarksOn]);

  const legend: Array<{ key: BenchmarkKey | 'twr'; label: string }> = [
    { key: 'twr', label: 'PORTFOLIO (TWR)' },
    ...BENCHMARK_KEYS.map((key) => ({ key, label: BENCHMARK_LABELS[key] })),
  ];

  return (
    <FuiPanel
      data-testid="portfolio-benchmark-section"
      headerProps={{ title: 'PERFORMANCE // TWR VS BENCHMARKS (INDEX = 100)', code: `RANGE_${range}`, accent: 'cyan' }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', borderRadius: '0px' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', borderRadius: '0px' }}>
          {legend.map(({ key, label }) => {
            const ret = benchmarkReturns[key];
            const hasData = key === 'twr' ? twr.length > 0 : (history?.benchmarks[key]?.length ?? 0) > 0;
            const active = key === 'twr' ? true : benchmarksOn[key];
            const content = (
              <>
                <span
                  aria-hidden="true"
                  style={{
                    display: 'inline-block',
                    width: '14px',
                    height: '0px',
                    borderTop: `2px ${key !== 'twr' && DASHED[key] ? 'dashed' : 'solid'} ${BENCHMARK_COLORS[key]}`,
                    marginRight: '6px',
                    verticalAlign: 'middle',
                  }}
                />
                {label}
                <span
                  data-testid={`benchmark-return-${key}`}
                  style={{ fontVariantNumeric: 'tabular-nums', marginLeft: '8px' }}
                >
                  {hasData && ret !== null ? formatSignedPct(ret) : 'NO DATA'}
                </span>
              </>
            );
            if (key === 'twr') {
              return (
                <span key={key} style={{ ...CONTROL_BUTTON_STYLE, cursor: 'default', display: 'inline-flex', alignItems: 'center' }}>
                  {content}
                </span>
              );
            }
            return (
              <button
                key={key}
                type="button"
                data-testid={`benchmark-toggle-${key}`}
                aria-pressed={active}
                disabled={!hasData}
                onClick={() => toggleBenchmark(key)}
                style={{
                  ...(active && hasData ? ACTIVE_CONTROL_BUTTON_STYLE : CONTROL_BUTTON_STYLE),
                  ...(active && hasData
                    ? { backgroundColor: FUI_TOKENS.bgPanel, color: FUI_TOKENS.inkStark, border: `1px solid ${BENCHMARK_COLORS[key]}` }
                    : {}),
                  opacity: hasData ? 1 : 0.5,
                  display: 'inline-flex',
                  alignItems: 'center',
                }}
              >
                {content}
              </button>
            );
          })}
        </div>
        <TradingChart
          data-testid="portfolio-benchmark-chart"
          ariaLabel="Portfolio time-weighted return against benchmarks"
          lines={lines}
          valueKind="index"
          height={280}
          emptyLabel={historyLoading ? 'LOADING…' : 'NO PERFORMANCE DATA FOR THIS RANGE'}
        />
        <div style={{ fontSize: '12px', color: FUI_TOKENS.inkMuted, lineHeight: 1.5, borderRadius: '0px' }}>
          ⓘ TWR removes the effect of deposits and withdrawals (buys are inflows, sells outflows, dividends
          income). Benchmarks are converted to the base currency with daily FX; CDI and IPCA compound their
          official BCB rates.
        </div>
      </div>
    </FuiPanel>
  );
}
