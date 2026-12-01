/**
 * Pure helpers for real market data (`/api/finance/market/candles`) and the `<TradingChart>`:
 * tolerant normalizers, time handling, SMA, event markers, chart formatting and the Stock Cycle's
 * single / combined series built from real candles (no client-side synthesis).
 */
import { formatBrlCents, formatUsdCents } from '../../shared/format';
import {
  isCachedOrManualQuoteSource,
  normalizeAssetCurrency,
  safeFiniteNumber,
  type AssetCurrency,
  type PortfolioAsset,
  type StockCycleMetrics,
  type StockCycleWeightingMode,
} from './financeModel';

export type MarketRangeKey = '1D' | '7D' | '1M' | '6M' | '1Y' | 'YTD' | '5Y' | 'ALL';
export type MarketInterval = '15m' | '1h' | '1d' | '1wk';

/** Stock Cycle ranges, in display order. */
export const MARKET_RANGES: readonly MarketRangeKey[] = ['1D', '7D', '1M', '6M', '1Y', 'YTD', '5Y', 'ALL'];

/** One OHLCV bar on the chart: `time` in unix seconds (UTC), prices in currency units (not cents). */
export interface MarketBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface MarketEvent {
  time: number;
  kind: string;
  amount: number | null;
  ratio: number | null;
}

export interface MarketCandlesResponse {
  symbol: string;
  provider_symbol: string;
  currency: AssetCurrency;
  interval: MarketInterval;
  candles: MarketBar[];
  events: MarketEvent[];
  source: string;
  as_of: string | null;
  /** True when the backend reports market data as disabled (`MARKET_DATA_URL` unset). */
  disabled: boolean;
}

export interface ChartLinePoint {
  time: number;
  value: number;
}

const DAY_SECONDS = 86_400;

export function normalizeMarketRange(raw: unknown): MarketRangeKey {
  const s = String(raw ?? '').trim().toUpperCase();
  if (s === '1D' || s === '24H') return '1D';
  if (s === '7D' || s === '1W' || s === '5D') return '7D';
  if (s === '1M' || s === '30D') return '1M';
  if (s === '6M' || s === '3M') return '6M';
  if (s === '1Y' || s === '12M') return '1Y';
  if (s === 'YTD') return 'YTD';
  if (s === '5Y') return '5Y';
  if (s === 'ALL' || s === 'MAX') return 'ALL';
  return '1Y';
}

/** The candle interval each Stock Cycle range asks for (contract: 1D/7D→15m, …, 5Y/ALL→1wk). */
export function intervalForMarketRange(range: MarketRangeKey): MarketInterval {
  if (range === '1D' || range === '7D') return '15m';
  if (range === '5Y' || range === 'ALL') return '1wk';
  return '1d';
}

export function normalizeMarketInterval(raw: unknown, fallback: MarketInterval = '1d'): MarketInterval {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === '15m' || s === '1h' || s === '1d' || s === '1wk') return s;
  if (s === '60m') return '1h';
  if (s === '1w' || s === 'week' || s === 'weekly') return '1wk';
  if (s === 'day' || s === 'daily') return '1d';
  return fallback;
}

export function isIntradayInterval(interval: MarketInterval): boolean {
  return interval === '15m' || interval === '1h';
}

/**
 * Unix seconds from a number (seconds or milliseconds), a numeric string, an ISO date
 * (`2026-11-28`, read as UTC midnight) or an ISO timestamp. `null` when unreadable.
 */
export function toUnixSeconds(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number' || (typeof raw === 'string' && /^-?\d+(\.\d+)?$/.test(raw.trim()))) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return null;
    return Math.floor(n > 1e11 ? n / 1000 : n);
  }
  if (typeof raw === 'string') {
    const s = raw.trim();
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (day) {
      return Math.floor(Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3])) / 1000);
    }
    const parsed = Date.parse(s);
    return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : null;
  }
  return null;
}

/** Midnight (UTC) of the day holding `seconds`: daily/weekly bars are plotted by calendar day. */
export function toUtcDay(seconds: number): number {
  return Math.floor(seconds / DAY_SECONDS) * DAY_SECONDS;
}

function firstNumber(...values: unknown[]): number {
  for (const v of values) {
    if (v === null || v === undefined || v === '') continue;
    const n = safeFiniteNumber(v, Number.NaN);
    if (Number.isFinite(n)) return n;
  }
  return Number.NaN;
}

function centsToUnits(v: unknown): number {
  const n = safeFiniteNumber(v, Number.NaN);
  return Number.isFinite(n) ? n / 100 : Number.NaN;
}

/** Sorts by time and keeps the last item of each timestamp (the chart needs strictly ascending times). */
export function sortUniqueByTime<T extends { time: number }>(items: T[]): T[] {
  const byTime = new Map<number, T>();
  for (const item of items) byTime.set(item.time, item);
  return Array.from(byTime.values()).sort((a, b) => a.time - b.time);
}

/**
 * Reads one OHLCV bar from the contract shape (`{t, o, h, l, c, v}`) or the long names
 * (`open`, `open_cents`, `timestamp`, …). Returns `null` for gaps (null closes) and garbage.
 */
export function normalizeMarketBar(raw: any, intraday: boolean): MarketBar | null {
  if (!raw || typeof raw !== 'object') return null;
  const t = toUnixSeconds(raw.t ?? raw.time ?? raw.ts ?? raw.timestamp ?? raw.date);
  if (t === null) return null;
  const close = firstNumber(raw.c, raw.close, centsToUnits(raw.close_cents));
  if (!Number.isFinite(close) || close <= 0) return null;
  const openRaw = firstNumber(raw.o, raw.open, centsToUnits(raw.open_cents));
  const open = Number.isFinite(openRaw) && openRaw > 0 ? openRaw : close;
  const highRaw = firstNumber(raw.h, raw.high, centsToUnits(raw.high_cents));
  const lowRaw = firstNumber(raw.l, raw.low, centsToUnits(raw.low_cents));
  const high = Math.max(Number.isFinite(highRaw) ? highRaw : close, open, close);
  const lowCandidate = Number.isFinite(lowRaw) && lowRaw > 0 ? lowRaw : Math.min(open, close);
  const low = Math.min(lowCandidate, open, close);
  const volumeRaw = firstNumber(raw.v, raw.volume);
  return {
    time: intraday ? t : toUtcDay(t),
    open,
    high,
    low,
    close,
    volume: Number.isFinite(volumeRaw) && volumeRaw > 0 ? Math.round(volumeRaw) : 0,
  };
}

export function normalizeMarketEvent(raw: any): MarketEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const t = toUnixSeconds(raw.t ?? raw.time ?? raw.ts ?? raw.date);
  if (t === null) return null;
  const kind = String(raw.kind ?? raw.type ?? '').trim().toLowerCase();
  if (!kind) return null;
  const amount = firstNumber(raw.amount, centsToUnits(raw.amount_cents));
  let ratio = firstNumber(raw.ratio, raw.split_ratio);
  if (!Number.isFinite(ratio)) {
    const num = firstNumber(raw.numerator);
    const den = firstNumber(raw.denominator);
    ratio = Number.isFinite(num) && Number.isFinite(den) && den > 0 ? num / den : Number.NaN;
  }
  return {
    time: t,
    kind: kind === 'div' || kind === 'dividends' ? 'dividend' : kind === 'splits' ? 'split' : kind,
    amount: Number.isFinite(amount) ? amount : null,
    ratio: Number.isFinite(ratio) && ratio > 0 ? ratio : null,
  };
}

function isDisabledPayload(payload: any): boolean {
  if (!payload || typeof payload !== 'object') return false;
  if (payload.market_data_enabled === false || payload.enabled === false) return true;
  const flags = [payload.source, payload.market_data, payload.status, payload.error, payload.code];
  return flags.some((f) => typeof f === 'string' && f.toLowerCase().includes('disabled'));
}

export function emptyMarketCandles(
  symbol: string,
  currency: AssetCurrency = 'BRL',
  interval: MarketInterval = '1d',
  disabled = false,
): MarketCandlesResponse {
  return {
    symbol,
    provider_symbol: symbol,
    currency,
    interval,
    candles: [],
    events: [],
    source: disabled ? 'disabled' : 'none',
    as_of: null,
    disabled,
  };
}

export function normalizeMarketCandlesResponse(
  raw: any,
  fallback: { symbol: string; currency?: AssetCurrency; interval?: MarketInterval },
): MarketCandlesResponse {
  const payload = raw?.data && typeof raw.data === 'object' && !Array.isArray(raw.data) ? raw.data : raw;
  const interval = normalizeMarketInterval(payload?.interval, fallback.interval ?? '1d');
  const intraday = isIntradayInterval(interval);
  const rawCandles: any[] = Array.isArray(payload?.candles)
    ? payload.candles
    : Array.isArray(payload)
      ? payload
      : [];
  const candles = sortUniqueByTime(
    rawCandles.map((c) => normalizeMarketBar(c, intraday)).filter((c): c is MarketBar => c !== null),
  );
  const rawEvents: any[] = Array.isArray(payload?.events) ? payload.events : [];
  const events = rawEvents
    .map((e) => normalizeMarketEvent(e))
    .filter((e): e is MarketEvent => e !== null)
    .sort((a, b) => a.time - b.time);
  const symbol = String(payload?.symbol ?? fallback.symbol).trim() || fallback.symbol;
  return {
    symbol,
    provider_symbol: String(payload?.provider_symbol ?? symbol).trim() || symbol,
    currency: payload?.currency ? normalizeAssetCurrency(payload.currency) : fallback.currency ?? 'BRL',
    interval,
    candles,
    events,
    source: String(payload?.source ?? payload?.quote_source ?? 'unknown').trim().toLowerCase() || 'unknown',
    as_of: payload?.as_of ? String(payload.as_of) : null,
    disabled: isDisabledPayload(payload),
  };
}

/** Simple moving average of the closes; the first point lands on the `period`-th bar. */
export function computeSma(bars: ReadonlyArray<{ time: number; close: number }>, period: number): ChartLinePoint[] {
  const p = Math.floor(period);
  if (!Array.isArray(bars) || p < 1 || bars.length < p) return [];
  const out: ChartLinePoint[] = [];
  let sum = 0;
  for (let i = 0; i < bars.length; i++) {
    sum += bars[i]!.close;
    if (i >= p) sum -= bars[i - p]!.close;
    if (i >= p - 1) out.push({ time: bars[i]!.time, value: sum / p });
  }
  return out;
}

export interface ChartMarker {
  time: number;
  kind: string;
  /** Marker text when values may be shown. */
  text: string;
  /** Marker text in privacy mode (no amounts). */
  maskedText: string;
}

function formatRatio(ratio: number): string {
  if (ratio >= 1) {
    const r = Number(ratio.toFixed(4));
    return `${r}:1`;
  }
  const inv = Number((1 / ratio).toFixed(4));
  return `1:${inv}`;
}

/**
 * Puts each dividend/split on the first bar at or after it (events between bars, or on a
 * non-trading day, still show). Events outside the bars' span are dropped.
 */
export function snapEventsToBars(events: ReadonlyArray<MarketEvent>, barTimes: ReadonlyArray<number>): ChartMarker[] {
  if (!Array.isArray(events) || events.length === 0 || barTimes.length === 0) return [];
  const times = [...barTimes].sort((a, b) => a - b);
  const first = times[0]!;
  const last = times[times.length - 1]!;
  const out: ChartMarker[] = [];
  const seen = new Set<string>();
  for (const ev of events) {
    if (ev.time < first - DAY_SECONDS || ev.time > last + DAY_SECONDS) continue;
    const snapped = times.find((t) => t >= ev.time) ?? last;
    const key = `${snapped}:${ev.kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (ev.kind === 'split') {
      const label = ev.ratio ? `SPLIT ${formatRatio(ev.ratio)}` : 'SPLIT';
      out.push({ time: snapped, kind: 'split', text: label, maskedText: label });
    } else {
      out.push({
        time: snapped,
        kind: ev.kind,
        text: ev.amount !== null ? `D ${ev.amount.toFixed(2)}` : 'D',
        maskedText: 'D',
      });
    }
  }
  return out.sort((a, b) => a.time - b.time);
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

export function formatSignedPct(value: unknown, digits = 2): string {
  const n = safeFiniteNumber(value, Number.NaN);
  if (!Number.isFinite(n)) return '—';
  const rounded = Number(n.toFixed(digits));
  const sign = rounded > 0 ? '+' : '';
  return `${sign}${rounded.toFixed(digits)}%`;
}

/** A price in currency units, formatted like the rest of the app (`R$ 1.234,56` / `$ 1,234.56`). */
export function formatChartMoney(value: number, currency: AssetCurrency = 'BRL'): string {
  const cents = Math.round(safeFiniteNumber(value, 0) * 100);
  return currency === 'USD' ? formatUsdCents(cents) : formatBrlCents(cents);
}

/** Axis label: the number without the currency symbol, grouped per the currency's convention. */
export function formatChartNumber(value: number, currency: AssetCurrency = 'BRL', digits = 2): string {
  const n = safeFiniteNumber(value, 0);
  const sign = n < 0 ? '-' : '';
  const fixed = Math.abs(n).toFixed(digits);
  const [whole = '0', frac] = fixed.split('.');
  const sep = currency === 'USD' ? ',' : '.';
  const dec = currency === 'USD' ? '.' : ',';
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, sep);
  return frac !== undefined ? `${sign}${grouped}${dec}${frac}` : `${sign}${grouped}`;
}

export function formatCompactVolume(value: unknown): string {
  const n = Math.max(0, safeFiniteNumber(value, 0));
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(Math.round(n));
}

/** `2026-11-28` (daily) or `2026-11-28 14:15` (intraday) of a chart time, read as UTC. */
export function formatChartTime(seconds: number, intraday = false): string {
  const d = new Date(seconds * 1000);
  if (Number.isNaN(d.getTime())) return '—';
  const iso = d.toISOString();
  return intraday ? `${iso.slice(0, 10)} ${iso.slice(11, 16)}` : iso.slice(0, 10);
}

/** Percentage change from the first to the last value (`null` when undefined). */
export function periodReturnPct(points: ReadonlyArray<{ value: number }>): number | null {
  if (!Array.isArray(points) || points.length < 2) return null;
  const first = points[0]!.value;
  const last = points[points.length - 1]!.value;
  if (!Number.isFinite(first) || !Number.isFinite(last) || first <= 0) return null;
  return ((last - first) / first) * 100;
}

// ---------------------------------------------------------------------------
// Stock Cycle: one stock or several combined, from real candles
// ---------------------------------------------------------------------------

export interface CombineMarketSeriesInput {
  selectedAssets: PortfolioAsset[];
  seriesBySymbol: Record<string, MarketCandlesResponse | undefined>;
  baseCurrency?: AssetCurrency;
  fxUsdBrl?: number;
  weightingMode?: StockCycleWeightingMode;
}

export interface CombinedMarketSeries {
  bars: MarketBar[];
  /** Dividends/splits of the single selected stock (none for combinations). */
  events: MarketEvent[];
  metrics: StockCycleMetrics;
  /** Selected symbols that have no candles in this range (left out of the combination). */
  missingSymbols: string[];
  /** `index` for INDEX_100 combinations (points, not money). */
  valueKind: 'currency' | 'index';
  intraday: boolean;
  /** Lower-cased source of the series (`yahoo`, `synthetic_fallback`, …; `mixed` when they differ). */
  source: string;
}

function convertUnits(value: number, from: AssetCurrency, to: AssetCurrency, fxUsdBrl: number): number {
  if (from === to) return value;
  return from === 'USD' ? value * fxUsdBrl : value / fxUsdBrl;
}

/**
 * Aligns several bar series on the union of their timestamps from the latest first bar onwards,
 * carrying a series' last close forward (flat bar, no volume) where it has no bar (holidays differ
 * between exchanges).
 */
export function alignBarSeries(series: MarketBar[][]): MarketBar[][] {
  const nonEmpty = series.filter((s) => s.length > 0);
  if (nonEmpty.length === 0 || nonEmpty.length !== series.length) return series.map(() => []);
  const start = Math.max(...series.map((s) => s[0]!.time));
  const times = Array.from(new Set(series.flatMap((s) => s.map((b) => b.time))))
    .filter((t) => t >= start)
    .sort((a, b) => a - b);
  return series.map((s) => {
    const out: MarketBar[] = [];
    let idx = 0;
    let prev: MarketBar | null = null;
    for (const t of times) {
      while (idx < s.length && s[idx]!.time < t) {
        prev = s[idx]!;
        idx++;
      }
      const bar = s[idx];
      if (bar && bar.time === t) {
        out.push(bar);
        prev = bar;
        idx++;
      } else if (prev) {
        out.push({ time: t, open: prev.close, high: prev.close, low: prev.close, close: prev.close, volume: 0 });
      }
    }
    return out;
  });
}

function emptyMetrics(baseCurrency: AssetCurrency): StockCycleMetrics {
  return {
    symbolLabel: 'NO_ASSETS',
    nameLabel: 'No stocks selected',
    selectedCount: 0,
    isCombined: false,
    currency: baseCurrency,
    livePriceCents: 0,
    periodOpenCents: 0,
    periodCloseCents: 0,
    periodHighCents: 0,
    periodLowCents: 0,
    periodChangePct: 0,
    totalVolume: 0,
    cyclePhase: 'ACCUMULATION',
    quoteSource: 'cached',
  };
}

/**
 * Single stock (native currency) or a combination: PORTFOLIO_WEIGHTED sums what the held
 * quantities are worth (Σ qty × price × FX; equal weights when nothing is held), EQUAL_WEIGHT
 * averages the converted prices, INDEX_100 averages each stock rebased to 100 at its first bar.
 */
export function combineMarketSeries(input: CombineMarketSeriesInput): CombinedMarketSeries {
  const selectedAssets = Array.isArray(input?.selectedAssets)
    ? input.selectedAssets.filter((a): a is PortfolioAsset => Boolean(a && a.symbol))
    : [];
  const baseCurrency = normalizeAssetCurrency(input?.baseCurrency ?? 'BRL');
  const fx = Math.max(0.01, safeFiniteNumber(input?.fxUsdBrl, 5.0));
  const mode: StockCycleWeightingMode =
    input?.weightingMode === 'EQUAL_WEIGHT' || input?.weightingMode === 'INDEX_100'
      ? input.weightingMode
      : 'PORTFOLIO_WEIGHTED';
  const seriesBySymbol = input?.seriesBySymbol ?? {};

  if (selectedAssets.length === 0) {
    return {
      bars: [],
      events: [],
      metrics: emptyMetrics(baseCurrency),
      missingSymbols: [],
      valueKind: 'currency',
      intraday: false,
      source: 'none',
    };
  }

  const withData = selectedAssets
    .map((asset) => ({ asset, series: seriesBySymbol[asset.symbol] }))
    .filter((x): x is { asset: PortfolioAsset; series: MarketCandlesResponse } =>
      Boolean(x.series && x.series.candles.length > 0),
    );
  const missingSymbols = selectedAssets
    .filter((a) => !withData.some((x) => x.asset.symbol === a.symbol))
    .map((a) => a.symbol);

  const isCombined = selectedAssets.length > 1;
  const sources = Array.from(new Set(withData.map((x) => x.series.source)));
  const source = sources.length === 0 ? 'none' : sources.length === 1 ? sources[0]! : 'mixed';
  const intraday = withData.some((x) => isIntradayInterval(x.series.interval));

  let bars: MarketBar[] = [];
  let currency: AssetCurrency = baseCurrency;
  let valueKind: 'currency' | 'index' = 'currency';
  let events: MarketEvent[] = [];

  if (!isCombined && mode !== 'INDEX_100') {
    const only = withData[0];
    if (only) {
      bars = only.series.candles;
      currency = only.series.currency ?? normalizeAssetCurrency(only.asset.currency);
      events = only.series.events;
    } else {
      currency = normalizeAssetCurrency(selectedAssets[0]!.currency);
    }
  } else if (withData.length > 0) {
    const aligned = alignBarSeries(withData.map((x) => x.series.candles));
    const len = Math.min(...aligned.map((s) => s.length));
    const quantities = withData.map((x) => Math.max(0, safeFiniteNumber(x.asset.quantity, 0)));
    const anyHeld = quantities.some((q) => q > 0);
    const count = withData.length;
    if (mode === 'INDEX_100') valueKind = 'index';
    for (let t = 0; t < len; t++) {
      let o = 0;
      let h = 0;
      let l = 0;
      let c = 0;
      let v = 0;
      for (let k = 0; k < count; k++) {
        const bar = aligned[k]![t]!;
        const seriesCurrency = withData[k]!.series.currency;
        let factor: number;
        if (mode === 'INDEX_100') {
          const baseOpen = aligned[k]![0]!.open || aligned[k]![0]!.close;
          factor = (100 / baseOpen) / count;
        } else {
          const toBase = convertUnits(1, seriesCurrency, baseCurrency, fx);
          const weight = mode === 'PORTFOLIO_WEIGHTED' && anyHeld ? quantities[k]! : 1 / count;
          factor = toBase * weight;
        }
        o += bar.open * factor;
        h += bar.high * factor;
        l += bar.low * factor;
        c += bar.close * factor;
        v += bar.volume;
      }
      bars.push({
        time: aligned[0]![t]!.time,
        open: o,
        high: Math.max(h, o, c),
        low: Math.min(l, o, c),
        close: c,
        volume: v,
      });
    }
  }

  const first = bars[0];
  const last = bars[bars.length - 1];
  const toCents = (n: number) => Math.round(n * 100);
  const periodOpen = first?.open ?? 0;
  const periodClose = last?.close ?? 0;
  const periodChangePct = periodOpen > 0 ? Number((((periodClose - periodOpen) / periodOpen) * 100).toFixed(2)) : 0;
  let cyclePhase: StockCycleMetrics['cyclePhase'] = 'ACCUMULATION';
  if (periodChangePct >= 3) cyclePhase = 'MARKUP';
  else if (periodChangePct <= -3) cyclePhase = 'MARKDOWN';
  else if (periodChangePct < 0) cyclePhase = 'DISTRIBUTION';

  const symbols = selectedAssets.map((a) => a.symbol);
  const symbolLabel = !isCombined
    ? symbols[0] || 'NO_ASSETS'
    : symbols.length <= 3
      ? `COMBINED (${symbols.join('+')})`
      : `COMBINED // ${symbols.length} STOCKS`;
  const nameLabel = !isCombined
    ? selectedAssets[0]?.name || symbols[0] || ''
    : `${symbols.length} STOCKS COMBINED CYCLE (${symbols.join(' · ')})`;
  const live =
    withData.length > 0 &&
    withData.every((x) => x.series.source === 'yahoo' || !isCachedOrManualQuoteSource(x.series.source));

  return {
    bars,
    events,
    missingSymbols,
    valueKind,
    intraday,
    source,
    metrics: {
      symbolLabel,
      nameLabel,
      selectedCount: selectedAssets.length,
      isCombined,
      currency,
      livePriceCents: toCents(periodClose),
      periodOpenCents: toCents(periodOpen),
      periodCloseCents: toCents(periodClose),
      periodHighCents: bars.length > 0 ? toCents(Math.max(...bars.map((b) => b.high))) : 0,
      periodLowCents: bars.length > 0 ? toCents(Math.min(...bars.map((b) => b.low))) : 0,
      periodChangePct,
      totalVolume: bars.reduce((acc, b) => acc + b.volume, 0),
      cyclePhase,
      quoteSource: live ? 'live' : 'cached',
    },
  };
}

/** Badge text for where candles came from: `SOURCE // YAHOO`, `SYNTHETIC`, … */
export function formatCandleSourceTag(rawSource: unknown): string {
  const s = String(rawSource ?? '').trim().toLowerCase();
  if (!s || s === 'none' || s === 'unknown') return 'SOURCE // NONE';
  if (s.includes('synthetic')) return 'SYNTHETIC';
  if (s.includes('disabled')) return 'MARKET DATA DISABLED';
  if (s === 'pending') return 'SOURCE // FETCHING';
  return `SOURCE // ${s.toUpperCase().replace(/_/g, ' ')}`;
}
