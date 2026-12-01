import { describe, expect, it } from 'vitest';
import { normalizePortfolioAsset } from './financeModel';
import {
  alignBarSeries,
  combineMarketSeries,
  computeSma,
  formatCandleSourceTag,
  formatChartMoney,
  formatChartNumber,
  formatChartTime,
  formatCompactVolume,
  formatSignedPct,
  intervalForMarketRange,
  normalizeMarketCandlesResponse,
  normalizeMarketRange,
  periodReturnPct,
  snapEventsToBars,
  toUnixSeconds,
  type MarketBar,
  type MarketCandlesResponse,
} from './marketModel';

const DAY = 86_400;
const D0 = 1_764_547_200; // 2025-12-01T00:00:00Z

function bar(time: number, close: number, extra: Partial<MarketBar> = {}): MarketBar {
  return { time, open: close, high: close, low: close, close, volume: 100, ...extra };
}

function series(symbol: string, currency: 'BRL' | 'USD', bars: MarketBar[], source = 'yahoo'): MarketCandlesResponse {
  return {
    symbol,
    provider_symbol: symbol,
    currency,
    interval: '1d',
    candles: bars,
    events: [],
    source,
    as_of: null,
    disabled: false,
  };
}

describe('marketModel — times, ranges and the market candles normalizer', () => {
  it('reads unix seconds, milliseconds, ISO dates and timestamps', () => {
    expect(toUnixSeconds(D0)).toBe(D0);
    expect(toUnixSeconds(D0 * 1000)).toBe(D0);
    expect(toUnixSeconds(String(D0))).toBe(D0);
    expect(toUnixSeconds('2025-12-01')).toBe(D0);
    expect(toUnixSeconds('2025-12-01T13:00:00Z')).toBe(D0 + 13 * 3600);
    expect(toUnixSeconds('garbage')).toBeNull();
    expect(toUnixSeconds(null)).toBeNull();
    expect(toUnixSeconds(0)).toBeNull();
  });

  it('maps Stock Cycle ranges to the contract intervals', () => {
    expect(intervalForMarketRange('1D')).toBe('15m');
    expect(intervalForMarketRange('7D')).toBe('15m');
    for (const r of ['1M', '6M', '1Y', 'YTD'] as const) expect(intervalForMarketRange(r)).toBe('1d');
    expect(intervalForMarketRange('5Y')).toBe('1wk');
    expect(intervalForMarketRange('ALL')).toBe('1wk');
    expect(normalizeMarketRange('max')).toBe('ALL');
    expect(normalizeMarketRange('ytd')).toBe('YTD');
    expect(normalizeMarketRange('???')).toBe('1Y');
  });

  it('normalizes the contract shape: skips null gaps, sorts, dedupes, floors daily bars to the UTC day', () => {
    const res = normalizeMarketCandlesResponse(
      {
        symbol: 'PETR4',
        provider_symbol: 'PETR4.SA',
        currency: 'BRL',
        interval: '1d',
        source: 'yahoo',
        as_of: '2025-12-03T21:00:00Z',
        candles: [
          { t: D0 + DAY + 46800, o: 38.6, h: 39.4, l: 38.2, c: 39.1, v: 1200 },
          { t: D0 + 46800, o: 38, h: 37, l: 39, c: 38.6, v: 1000 }, // broken high/low get repaired
          { t: D0 + 2 * DAY, o: null, h: null, l: null, c: null, v: null }, // gap
          { t: D0 + DAY + 50000, o: 38.7, h: 39.5, l: 38.3, c: 39.2, v: 1300 }, // same day: last wins
        ],
        events: [
          { t: D0 + DAY, kind: 'split', ratio: 2 },
          { t: D0, kind: 'dividend', amount: '0.52' },
          { t: D0, kind: 'split', numerator: 1, denominator: 4 },
        ],
      },
      { symbol: 'PETR4', currency: 'BRL', interval: '1d' },
    );
    expect(res.provider_symbol).toBe('PETR4.SA');
    expect(res.source).toBe('yahoo');
    expect(res.disabled).toBe(false);
    expect(res.candles.map((c) => c.time)).toEqual([D0, D0 + DAY]);
    expect(res.candles[0]).toMatchObject({ open: 38, close: 38.6, high: 38.6, low: 38 });
    expect(res.candles[1]).toMatchObject({ close: 39.2, volume: 1300 });
    expect(res.events.map((e) => e.kind)).toEqual(['dividend', 'split', 'split']);
    expect(res.events[0]!.amount).toBe(0.52);
    expect(res.events[1]!.ratio).toBe(0.25);
    expect(res.events[2]!.ratio).toBe(2);
  });

  it('keeps intraday times, accepts long field names / cents / ms, and flags disabled payloads', () => {
    const intraday = normalizeMarketCandlesResponse(
      {
        data: {
          interval: '15m',
          candles: [
            { timestamp: (D0 + 900) * 1000, open_cents: 3800, high_cents: 3820, low_cents: 3790, close_cents: 3810, volume: 5 },
            { time: '2025-12-01T00:30:00Z', open: 38.1, high: 38.3, low: 38, close: 38.2 },
          ],
        },
      },
      { symbol: 'PETR4', currency: 'BRL', interval: '15m' },
    );
    expect(intraday.interval).toBe('15m');
    expect(intraday.candles.map((c) => c.time)).toEqual([D0 + 900, D0 + 1800]);
    expect(intraday.candles[0]).toMatchObject({ open: 38, close: 38.1, volume: 5 });
    expect(intraday.currency).toBe('BRL');

    const disabled = normalizeMarketCandlesResponse(
      { source: 'disabled', candles: [] },
      { symbol: 'VOO', currency: 'USD', interval: '1d' },
    );
    expect(disabled.disabled).toBe(true);
    expect(disabled.currency).toBe('USD');
    expect(normalizeMarketCandlesResponse(null, { symbol: 'X' }).candles).toEqual([]);
  });
});

describe('marketModel — indicators, markers and formatting', () => {
  it('computes a simple moving average starting at the period-th bar', () => {
    const bars = [1, 2, 3, 4, 5].map((c, i) => bar(D0 + i * DAY, c));
    expect(computeSma(bars, 3)).toEqual([
      { time: D0 + 2 * DAY, value: 2 },
      { time: D0 + 3 * DAY, value: 3 },
      { time: D0 + 4 * DAY, value: 4 },
    ]);
    expect(computeSma(bars, 6)).toEqual([]);
    expect(computeSma(bars, 0)).toEqual([]);
  });

  it('snaps dividends and splits to the next bar, drops events outside the bars and hides amounts when masked', () => {
    const times = [D0, D0 + 3 * DAY, D0 + 4 * DAY];
    const markers = snapEventsToBars(
      [
        { time: D0 + DAY, kind: 'dividend', amount: 0.52, ratio: null }, // weekend → next bar
        { time: D0 + 4 * DAY, kind: 'split', amount: null, ratio: 2 },
        { time: D0 - 30 * DAY, kind: 'dividend', amount: 1, ratio: null }, // before the range
        { time: D0 + 2 * DAY, kind: 'dividend', amount: 0.1, ratio: null }, // same snapped bar: dropped
      ],
      times,
    );
    expect(markers).toEqual([
      { time: D0 + 3 * DAY, kind: 'dividend', text: 'D 0.52', maskedText: 'D' },
      { time: D0 + 4 * DAY, kind: 'split', text: 'SPLIT 2:1', maskedText: 'SPLIT 2:1' },
    ]);
    expect(snapEventsToBars([{ time: D0, kind: 'split', amount: null, ratio: 0.5 }], [D0])[0]!.text).toBe('SPLIT 1:2');
    expect(snapEventsToBars([], times)).toEqual([]);
  });

  it('formats percentages, prices, axis numbers, volumes, chart times and sources', () => {
    expect(formatSignedPct(1.234)).toBe('+1.23%');
    expect(formatSignedPct(-0.5)).toBe('-0.50%');
    expect(formatSignedPct(0)).toBe('0.00%');
    expect(formatSignedPct('x')).toBe('—');
    expect(formatChartMoney(1234.5, 'BRL')).toBe('R$ 1.234,50');
    expect(formatChartMoney(1234.5, 'USD')).toBe('$ 1,234.50');
    expect(formatChartNumber(1234567.891, 'BRL')).toBe('1.234.567,89');
    expect(formatChartNumber(-1234.5, 'USD')).toBe('-1,234.50');
    expect(formatCompactVolume(12_345_678)).toBe('12.35M');
    expect(formatCompactVolume(4_500)).toBe('4.5K');
    expect(formatCompactVolume(12)).toBe('12');
    expect(formatChartTime(D0)).toBe('2025-12-01');
    expect(formatChartTime(D0 + 14 * 3600 + 15 * 60, true)).toBe('2025-12-01 14:15');
    expect(formatCandleSourceTag('yahoo')).toBe('SOURCE // YAHOO');
    expect(formatCandleSourceTag('synthetic_fallback')).toBe('SYNTHETIC');
    expect(formatCandleSourceTag('pending')).toBe('SOURCE // FETCHING');
    expect(formatCandleSourceTag('disabled')).toBe('MARKET DATA DISABLED');
    expect(formatCandleSourceTag('')).toBe('SOURCE // NONE');
    expect(periodReturnPct([{ value: 100 }, { value: 112.5 }])).toBeCloseTo(12.5);
    expect(periodReturnPct([{ value: 100 }])).toBeNull();
  });
});

describe('marketModel — Stock Cycle series from real candles', () => {
  const petr4 = normalizePortfolioAsset({ id: 'p', symbol: 'PETR4', name: 'Petrobras', currency: 'BRL', quantity: '100' });
  const voo = normalizePortfolioAsset({ id: 'v', symbol: 'VOO', name: 'Vanguard S&P 500', currency: 'USD', quantity: '2' });
  const watch = normalizePortfolioAsset({ id: 'w', symbol: 'WEGE3', currency: 'BRL', in_portfolio: false, quantity: '0' });

  it('aligns series on the union of their days from the latest start, carrying closes forward', () => {
    const a = [bar(D0, 10), bar(D0 + DAY, 11), bar(D0 + 3 * DAY, 13)];
    const b = [bar(D0 + DAY, 100), bar(D0 + 2 * DAY, 102), bar(D0 + 3 * DAY, 103)];
    const [alignedA, alignedB] = alignBarSeries([a, b]);
    expect(alignedA!.map((x) => x.time)).toEqual([D0 + DAY, D0 + 2 * DAY, D0 + 3 * DAY]);
    expect(alignedA![1]).toMatchObject({ close: 11, open: 11, volume: 0 }); // holiday on A
    expect(alignedB!.map((x) => x.close)).toEqual([100, 102, 103]);
    expect(alignBarSeries([a, []])).toEqual([[], []]);
  });

  it('shows one stock in its own currency with its events, and no bars when it has no data (no synthesis)', () => {
    const s = series('VOO', 'USD', [bar(D0, 500, { open: 490, high: 505, low: 488 }), bar(D0 + DAY, 510)]);
    s.events = [{ time: D0, kind: 'dividend', amount: 1.7, ratio: null }];
    const single = combineMarketSeries({ selectedAssets: [voo], seriesBySymbol: { VOO: s }, baseCurrency: 'BRL', fxUsdBrl: 5 });
    expect(single.metrics.symbolLabel).toBe('VOO');
    expect(single.metrics.currency).toBe('USD');
    expect(single.bars).toHaveLength(2);
    expect(single.events).toHaveLength(1);
    expect(single.metrics.periodOpenCents).toBe(49000);
    expect(single.metrics.livePriceCents).toBe(51000);
    expect(single.metrics.periodChangePct).toBeCloseTo(4.08, 2);
    expect(single.metrics.cyclePhase).toBe('MARKUP');
    expect(single.metrics.quoteSource).toBe('live');
    expect(single.source).toBe('yahoo');

    const none = combineMarketSeries({ selectedAssets: [petr4], seriesBySymbol: {} });
    expect(none.bars).toEqual([]);
    expect(none.missingSymbols).toEqual(['PETR4']);
    expect(none.metrics.livePriceCents).toBe(0);
  });

  it('PORTFOLIO_WEIGHTED sums what the holdings are worth in the base currency', () => {
    const res = combineMarketSeries({
      selectedAssets: [petr4, voo],
      seriesBySymbol: {
        PETR4: series('PETR4', 'BRL', [bar(D0, 40), bar(D0 + DAY, 42)]),
        VOO: series('VOO', 'USD', [bar(D0, 500), bar(D0 + DAY, 510)]),
      },
      baseCurrency: 'BRL',
      fxUsdBrl: 5,
      weightingMode: 'PORTFOLIO_WEIGHTED',
    });
    expect(res.metrics.symbolLabel).toBe('COMBINED (PETR4+VOO)');
    expect(res.metrics.currency).toBe('BRL');
    expect(res.valueKind).toBe('currency');
    // 100 × 40 + 2 × 500 × 5 = 9000; 100 × 42 + 2 × 510 × 5 = 9300
    expect(res.bars.map((b) => b.close)).toEqual([9000, 9300]);
    expect(res.bars[0]!.volume).toBe(200);
  });

  it('EQUAL_WEIGHT averages converted prices; INDEX_100 rebases each stock to 100; gaps are reported', () => {
    const seriesBySymbol = {
      PETR4: series('PETR4', 'BRL', [bar(D0, 40), bar(D0 + DAY, 44)]),
      VOO: series('VOO', 'USD', [bar(D0, 10), bar(D0 + DAY, 9)], 'synthetic_fallback'),
    };
    const equal = combineMarketSeries({
      selectedAssets: [petr4, voo, watch],
      seriesBySymbol,
      baseCurrency: 'USD',
      fxUsdBrl: 4,
      weightingMode: 'EQUAL_WEIGHT',
    });
    // (40/4 + 10) / 2 = 10; (44/4 + 9) / 2 = 10
    expect(equal.bars.map((b) => b.close)).toEqual([10, 10]);
    expect(equal.missingSymbols).toEqual(['WEGE3']);
    expect(equal.source).toBe('mixed');
    expect(equal.metrics.quoteSource).toBe('cached');
    expect(equal.metrics.symbolLabel).toBe('COMBINED (PETR4+VOO+WEGE3)');

    const index = combineMarketSeries({
      selectedAssets: [petr4, voo],
      seriesBySymbol,
      weightingMode: 'INDEX_100',
    });
    expect(index.valueKind).toBe('index');
    expect(index.bars[0]!.open).toBeCloseTo(100);
    // (44/40 × 100 + 9/10 × 100) / 2 = 100
    expect(index.bars[1]!.close).toBeCloseTo(100);
    for (const b of index.bars) {
      expect(b.high).toBeGreaterThanOrEqual(Math.max(b.open, b.close));
      expect(b.low).toBeLessThanOrEqual(Math.min(b.open, b.close));
    }
  });

  it('falls back to equal weights when no selected stock is held', () => {
    const w2 = normalizePortfolioAsset({ id: 'x', symbol: 'ITUB4', currency: 'BRL', in_portfolio: false, quantity: '0' });
    const res = combineMarketSeries({
      selectedAssets: [watch, w2],
      seriesBySymbol: {
        WEGE3: series('WEGE3', 'BRL', [bar(D0, 40)]),
        ITUB4: series('ITUB4', 'BRL', [bar(D0, 30)]),
      },
      weightingMode: 'PORTFOLIO_WEIGHTED',
    });
    expect(res.bars[0]!.close).toBe(35);
  });
});
