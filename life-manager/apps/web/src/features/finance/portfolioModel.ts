/**
 * Pure model of the Portfolio view (`/finance/portfolio`): positions P&L, value history with the
 * invested line, TWR vs benchmarks, allocation drift and the transactions ledger. Normalizers
 * accept small shape differences (envelopes, strings for numbers, ISO dates for unix times).
 */
import {
  ASSET_CLASSES,
  ASSET_CLASS_LABELS,
  normalizeAssetClass,
  normalizeAssetCurrency,
  safeFiniteNumber,
  type AssetClass,
  type AssetCurrency,
  type PortfolioAsset,
} from './financeModel';
import { sortUniqueByTime, toUnixSeconds, toUtcDay, type ChartLinePoint } from './marketModel';

export type PortfolioRangeKey = '1M' | '6M' | '1Y' | 'YTD' | 'ALL';
export const PORTFOLIO_RANGES: readonly PortfolioRangeKey[] = ['1M', '6M', '1Y', 'YTD', 'ALL'];

export function normalizePortfolioRange(raw: unknown): PortfolioRangeKey {
  const s = String(raw ?? '').trim().toUpperCase();
  if (s === '1M' || s === '6M' || s === '1Y' || s === 'YTD' || s === 'ALL') return s;
  return '1Y';
}

function unwrap(raw: any): any {
  return raw?.data && typeof raw.data === 'object' && !Array.isArray(raw.data) ? raw.data : raw;
}

function intOr(value: unknown, fallback: number): number {
  return Math.round(safeFiniteNumber(value, fallback));
}

function nullableInt(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = safeFiniteNumber(value, Number.NaN);
  return Number.isFinite(n) ? Math.round(n) : null;
}

function nullableNum(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = safeFiniteNumber(value, Number.NaN);
  return Number.isFinite(n) ? n : null;
}

// ---------------------------------------------------------------------------
// Positions P&L
// ---------------------------------------------------------------------------

export interface PositionDto {
  asset_id: string;
  symbol: string;
  name: string;
  asset_class: AssetClass;
  currency: AssetCurrency;
  quantity: string;
  avg_cost_cents: number;
  cost_basis_cents: number;
  price_cents: number;
  market_value_cents: number;
  market_value_base_cents: number;
  /** Cost in the base currency at each trade date's FX. */
  cost_basis_base_cents: number;
  /** True when the backend sent no `cost_basis_base_cents` and it was estimated at today's FX. */
  cost_basis_base_estimated: boolean;
  unrealized_pnl_cents: number;
  unrealized_pnl_pct: number;
  /** market value (base) − cost basis (base): includes the currency effect. */
  unrealized_pnl_base_cents: number;
  unrealized_pnl_base_pct: number;
  realized_pnl_cents: number;
  dividends_cents: number;
  total_return_cents: number;
  total_return_pct: number;
  day_change_pct: number | null;
  weight_pct: number;
  closed: boolean;
}

export interface PositionsTotals {
  cost_basis_base_cents: number;
  market_value_base_cents: number;
  unrealized_pnl_base_cents: number;
  unrealized_pnl_base_pct: number;
  realized_pnl_base_cents: number;
  dividends_base_cents: number;
  total_return_pct: number;
}

export interface PositionsResponse {
  currency: AssetCurrency;
  as_of: string | null;
  positions: PositionDto[];
  totals: PositionsTotals;
}

export function normalizePosition(raw: any, baseCurrency: AssetCurrency): PositionDto {
  const currency = normalizeAssetCurrency(raw?.currency);
  const quantityNum = safeFiniteNumber(raw?.quantity, 0);
  const marketValue = intOr(raw?.market_value_cents, 0);
  const marketValueBase = intOr(raw?.market_value_base_cents, currency === baseCurrency ? marketValue : 0);
  const costBasis = intOr(raw?.cost_basis_cents, 0);
  const rawCostBase = nullableInt(raw?.cost_basis_base_cents);
  let costBasisBase: number;
  let estimated = false;
  if (rawCostBase !== null) {
    costBasisBase = rawCostBase;
  } else if (currency === baseCurrency) {
    costBasisBase = costBasis;
  } else {
    // No trade-date FX from the backend: estimate with today's rate implied by the market values.
    const ratio = marketValue > 0 ? marketValueBase / marketValue : 0;
    costBasisBase = Math.round(costBasis * ratio);
    estimated = true;
  }
  const closed = typeof raw?.closed === 'boolean' ? raw.closed : quantityNum === 0;
  const pnlBase = nullableInt(raw?.unrealized_pnl_base_cents) ?? (closed ? 0 : marketValueBase - costBasisBase);
  const pnlBasePct =
    nullableNum(raw?.unrealized_pnl_base_pct) ?? (costBasisBase > 0 ? (pnlBase / costBasisBase) * 100 : 0);
  return {
    asset_id: String(raw?.asset_id ?? raw?.id ?? ''),
    symbol: String(raw?.symbol ?? raw?.ticker ?? 'UNKNOWN').trim().toUpperCase(),
    name: String(raw?.name ?? '').trim(),
    asset_class: normalizeAssetClass(raw?.asset_class),
    currency,
    quantity: String(raw?.quantity ?? '0'),
    avg_cost_cents: intOr(raw?.avg_cost_cents, 0),
    cost_basis_cents: costBasis,
    price_cents: intOr(raw?.price_cents ?? raw?.current_price_cents, 0),
    market_value_cents: marketValue,
    market_value_base_cents: marketValueBase,
    cost_basis_base_cents: costBasisBase,
    cost_basis_base_estimated: estimated,
    unrealized_pnl_cents: intOr(raw?.unrealized_pnl_cents, marketValue - costBasis),
    unrealized_pnl_pct: safeFiniteNumber(raw?.unrealized_pnl_pct, 0),
    unrealized_pnl_base_cents: pnlBase,
    unrealized_pnl_base_pct: pnlBasePct,
    realized_pnl_cents: intOr(raw?.realized_pnl_cents, 0),
    dividends_cents: intOr(raw?.dividends_cents, 0),
    total_return_cents: intOr(raw?.total_return_cents, 0),
    total_return_pct: safeFiniteNumber(raw?.total_return_pct, 0),
    day_change_pct: nullableNum(raw?.day_change_pct),
    weight_pct: safeFiniteNumber(raw?.weight_pct, 0),
    closed,
  };
}

/** Totals over the positions, for when the backend sends none (realized/dividends at today's FX). */
export function computePositionTotals(positions: PositionDto[]): PositionsTotals {
  let cost = 0;
  let value = 0;
  let realized = 0;
  let dividends = 0;
  for (const p of positions) {
    const fxRatio = p.market_value_cents > 0 ? p.market_value_base_cents / p.market_value_cents : 1;
    if (!p.closed) {
      cost += p.cost_basis_base_cents;
      value += p.market_value_base_cents;
    }
    realized += Math.round(p.realized_pnl_cents * fxRatio);
    dividends += Math.round(p.dividends_cents * fxRatio);
  }
  const unrealized = value - cost;
  return {
    cost_basis_base_cents: cost,
    market_value_base_cents: value,
    unrealized_pnl_base_cents: unrealized,
    unrealized_pnl_base_pct: cost > 0 ? (unrealized / cost) * 100 : 0,
    realized_pnl_base_cents: realized,
    dividends_base_cents: dividends,
    total_return_pct: cost > 0 ? ((unrealized + realized + dividends) / cost) * 100 : 0,
  };
}

export function normalizePositionsResponse(raw: any, requestedCurrency: AssetCurrency): PositionsResponse {
  const payload = unwrap(raw);
  const currency = payload?.currency ? normalizeAssetCurrency(payload.currency) : requestedCurrency;
  const rawList: any[] = Array.isArray(payload?.positions) ? payload.positions : Array.isArray(payload) ? payload : [];
  const positions = rawList.filter((p) => p && typeof p === 'object').map((p) => normalizePosition(p, currency));
  const computed = computePositionTotals(positions);
  const t = payload?.totals;
  const totals: PositionsTotals =
    t && typeof t === 'object'
      ? {
          cost_basis_base_cents: intOr(t.cost_basis_base_cents, computed.cost_basis_base_cents),
          market_value_base_cents: intOr(t.market_value_base_cents, computed.market_value_base_cents),
          unrealized_pnl_base_cents: intOr(t.unrealized_pnl_base_cents, computed.unrealized_pnl_base_cents),
          unrealized_pnl_base_pct: 0,
          realized_pnl_base_cents: intOr(t.realized_pnl_base_cents, computed.realized_pnl_base_cents),
          dividends_base_cents: intOr(t.dividends_base_cents, computed.dividends_base_cents),
          total_return_pct: safeFiniteNumber(t.total_return_pct, computed.total_return_pct),
        }
      : computed;
  totals.unrealized_pnl_base_pct =
    nullableNum(t?.unrealized_pnl_base_pct) ??
    (totals.cost_basis_base_cents > 0 ? (totals.unrealized_pnl_base_cents / totals.cost_basis_base_cents) * 100 : 0);
  return {
    currency,
    as_of: payload?.as_of ? String(payload.as_of) : null,
    positions,
    totals,
  };
}

export type PositionSortKey =
  | 'symbol'
  | 'asset_class'
  | 'quantity'
  | 'cost_basis_base_cents'
  | 'market_value_base_cents'
  | 'unrealized_pnl_base_cents'
  | 'unrealized_pnl_base_pct'
  | 'realized_pnl_cents'
  | 'dividends_cents'
  | 'total_return_pct'
  | 'day_change_pct'
  | 'weight_pct';

export type SortDirection = 'asc' | 'desc';

/** Open positions first, then closed ones; each group sorted by `key` (ties by symbol). */
export function sortPositions(positions: PositionDto[], key: PositionSortKey, dir: SortDirection): PositionDto[] {
  const factor = dir === 'asc' ? 1 : -1;
  const valueOf = (p: PositionDto): number | string => {
    if (key === 'symbol') return p.symbol;
    if (key === 'asset_class') return p.asset_class;
    if (key === 'quantity') return safeFiniteNumber(p.quantity, 0);
    if (key === 'day_change_pct') return p.day_change_pct ?? Number.NEGATIVE_INFINITY;
    return p[key];
  };
  return [...positions].sort((a, b) => {
    if (a.closed !== b.closed) return a.closed ? 1 : -1;
    const va = valueOf(a);
    const vb = valueOf(b);
    let cmp: number;
    if (typeof va === 'string' || typeof vb === 'string') {
      cmp = String(va).localeCompare(String(vb));
    } else {
      cmp = va === vb ? 0 : va < vb ? -1 : 1;
    }
    if (cmp === 0) return a.symbol.localeCompare(b.symbol);
    return cmp * factor;
  });
}

// ---------------------------------------------------------------------------
// Value history, invested line, TWR and benchmarks
// ---------------------------------------------------------------------------

export type BenchmarkKey = 'ibov' | 'sp500' | 'cdi' | 'ipca';
export const BENCHMARK_KEYS: readonly BenchmarkKey[] = ['ibov', 'sp500', 'cdi', 'ipca'];
export const BENCHMARK_LABELS: Record<BenchmarkKey, string> = {
  ibov: 'IBOVESPA',
  sp500: 'S&P 500',
  cdi: 'CDI',
  ipca: 'IPCA',
};

/** Value OHLC in base-currency cents. */
export interface ValueCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface PortfolioHistory {
  currency: AssetCurrency;
  interval: '1d' | '1wk';
  candles: ValueCandle[];
  /** Net contributions to date, base-currency cents. */
  invested: ChartLinePoint[];
  /** Time-weighted return index (100 at range start). */
  twr: ChartLinePoint[];
  benchmarks: Record<BenchmarkKey, ChartLinePoint[]>;
  as_of: string | null;
  coverage: { from: string | null; missing: string[] };
  approximate: boolean;
  disabled: boolean;
}

function normalizeLinePoints(raw: unknown): ChartLinePoint[] {
  if (!Array.isArray(raw)) return [];
  const points: ChartLinePoint[] = [];
  for (const p of raw) {
    if (!p || typeof p !== 'object') continue;
    const t = toUnixSeconds((p as any).t ?? (p as any).time ?? (p as any).date);
    const v = safeFiniteNumber((p as any).v ?? (p as any).value, Number.NaN);
    if (t === null || !Number.isFinite(v)) continue;
    points.push({ time: toUtcDay(t), value: v });
  }
  return sortUniqueByTime(points);
}

export function normalizePortfolioHistory(raw: any, requestedCurrency: AssetCurrency): PortfolioHistory {
  const payload = unwrap(raw);
  const rawCandles: any[] = Array.isArray(payload?.candles) ? payload.candles : [];
  const candles: ValueCandle[] = [];
  for (const c of rawCandles) {
    if (!c || typeof c !== 'object') continue;
    const t = toUnixSeconds(c.t ?? c.time ?? c.date);
    const close = safeFiniteNumber(c.c ?? c.close, Number.NaN);
    if (t === null || !Number.isFinite(close)) continue;
    const open = safeFiniteNumber(c.o ?? c.open, close);
    const high = Math.max(safeFiniteNumber(c.h ?? c.high, close), open, close);
    const low = Math.min(safeFiniteNumber(c.l ?? c.low, close), open, close);
    candles.push({ time: toUtcDay(t), open, high, low, close });
  }
  const b = payload?.benchmarks && typeof payload.benchmarks === 'object' ? payload.benchmarks : {};
  const missing = Array.isArray(payload?.coverage?.missing)
    ? payload.coverage.missing.map((s: unknown) => String(s)).filter(Boolean)
    : [];
  const flags = [payload?.source, payload?.market_data, payload?.status];
  return {
    currency: payload?.currency ? normalizeAssetCurrency(payload.currency) : requestedCurrency,
    interval: String(payload?.interval ?? '1d').toLowerCase() === '1wk' ? '1wk' : '1d',
    candles: sortUniqueByTime(candles),
    invested: normalizeLinePoints(payload?.invested),
    twr: normalizeLinePoints(payload?.twr),
    benchmarks: {
      ibov: normalizeLinePoints(b.ibov ?? b.ibovespa ?? b['^BVSP']),
      sp500: normalizeLinePoints(b.sp500 ?? b.spx ?? b['^GSPC']),
      cdi: normalizeLinePoints(b.cdi),
      ipca: normalizeLinePoints(b.ipca),
    },
    as_of: payload?.as_of ? String(payload.as_of) : null,
    coverage: {
      from: payload?.coverage?.from ? String(payload.coverage.from) : null,
      missing,
    },
    approximate: payload?.approximate === true,
    disabled:
      payload?.market_data_enabled === false ||
      flags.some((f) => typeof f === 'string' && f.toLowerCase().includes('disabled')),
  };
}

export function emptyPortfolioHistory(currency: AssetCurrency, disabled = false): PortfolioHistory {
  return {
    currency,
    interval: '1d',
    candles: [],
    invested: [],
    twr: [],
    benchmarks: { ibov: [], sp500: [], cdi: [], ipca: [] },
    as_of: null,
    coverage: { from: null, missing: [] },
    approximate: false,
    disabled,
  };
}

/** Cents → currency units, for the chart (which plots floats). */
export function valueCandlesToUnits(candles: ValueCandle[]): ValueCandle[] {
  return candles.map((c) => ({
    time: c.time,
    open: c.open / 100,
    high: c.high / 100,
    low: c.low / 100,
    close: c.close / 100,
  }));
}

export function linePointsToUnits(points: ChartLinePoint[]): ChartLinePoint[] {
  return points.map((p) => ({ time: p.time, value: p.value / 100 }));
}

// ---------------------------------------------------------------------------
// Allocation drift (weekly 100%-stacked bars + hatched targets, no pies)
// ---------------------------------------------------------------------------

export type AllocationGrouping = 'class' | 'currency';

export interface AllocationHistory {
  points: Array<{ time: number; weights: Record<string, number> }>;
  targets: Record<string, number>;
}

function normalizeWeights(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const n = safeFiniteNumber(v, Number.NaN);
    if (Number.isFinite(n) && n > 0) out[k] = n;
  }
  return out;
}

export function normalizeAllocationHistory(raw: any): AllocationHistory {
  const payload = unwrap(raw);
  const rawPoints: any[] = Array.isArray(payload?.points) ? payload.points : [];
  const points: AllocationHistory['points'] = [];
  for (const p of rawPoints) {
    const t = toUnixSeconds(p?.t ?? p?.time ?? p?.date);
    if (t === null) continue;
    points.push({ time: toUtcDay(t), weights: normalizeWeights(p?.weights) });
  }
  return { points: sortUniqueByTime(points), targets: normalizeWeights(payload?.targets) };
}

export const ALLOCATION_CLASS_COLORS: Record<AssetClass, string> = {
  br_equity: '#F87C18',
  br_fii: '#F59E0B',
  br_fixed_income: '#F6F6F4',
  us_equity: '#2CE5F2',
  global_etf: '#A8F040',
  crypto: '#EB4511',
  cash: '#525866',
};

const CURRENCY_COLORS: Record<string, string> = { BRL: '#F87C18', USD: '#2CE5F2' };
const FALLBACK_COLORS = ['#8A909E', '#9CA3AF', '#E4E6EB', '#2E3440'];

export function allocationKeyLabel(key: string, by: AllocationGrouping): string {
  if (by === 'class' && (ASSET_CLASSES as readonly string[]).includes(key)) {
    return ASSET_CLASS_LABELS[key as AssetClass];
  }
  return key.toUpperCase().replace(/_/g, ' ');
}

export function allocationKeyColor(key: string, by: AllocationGrouping, index = 0): string {
  if (by === 'class' && key in ALLOCATION_CLASS_COLORS) return ALLOCATION_CLASS_COLORS[key as AssetClass];
  if (by === 'currency' && key.toUpperCase() in CURRENCY_COLORS) return CURRENCY_COLORS[key.toUpperCase()]!;
  return FALLBACK_COLORS[index % FALLBACK_COLORS.length]!;
}

export interface StackSegment {
  key: string;
  pct: number;
  /** Cumulative start of the segment, 0–100 from the bottom. */
  start: number;
}

export interface AllocationDriftRow {
  key: string;
  label: string;
  color: string;
  currentPct: number;
  targetPct: number | null;
  /** current − target, percentage points (`null` without a target). */
  driftPp: number | null;
}

export interface AllocationDriftView {
  keys: string[];
  columns: Array<{ time: number; segments: StackSegment[] }>;
  target: StackSegment[] | null;
  targetSumPct: number;
  latest: Record<string, number>;
  rows: AllocationDriftRow[];
  maxAbsDriftPp: number;
}

function stack(weights: Record<string, number>, keys: string[], normalize: boolean): StackSegment[] {
  const total = keys.reduce((acc, k) => acc + (weights[k] ?? 0), 0);
  const scale = normalize && total > 0 ? 100 / total : 1;
  const out: StackSegment[] = [];
  let start = 0;
  for (const key of keys) {
    const pct = (weights[key] ?? 0) * scale;
    if (pct <= 0) continue;
    out.push({ key, pct, start });
    start += pct;
  }
  return out;
}

/** Keeps at most `max` evenly spaced items, always including the last one. */
export function downsampleEvenly<T>(items: T[], max: number): T[] {
  if (items.length <= max || max < 2) return items;
  const step = (items.length - 1) / (max - 1);
  const out: T[] = [];
  for (let i = 0; i < max; i++) out.push(items[Math.round(i * step)]!);
  return out;
}

/**
 * Shapes the weekly allocation history for the stacked bars: stable key order (asset classes in
 * their usual order, then anything else), each week normalised to 100 %, target segments (left as
 * given: a target sum under 100 % shows as a shorter hatched bar) and a drift row per key.
 */
export function shapeAllocationDrift(
  history: AllocationHistory,
  by: AllocationGrouping,
  maxColumns = 104,
): AllocationDriftView {
  const seen = new Set<string>();
  for (const p of history.points) {
    for (const [k, v] of Object.entries(p.weights)) if (v > 0) seen.add(k);
  }
  for (const [k, v] of Object.entries(history.targets)) if (v > 0) seen.add(k);
  const order = by === 'class' ? (ASSET_CLASSES as readonly string[]) : ['BRL', 'USD'];
  const keys = [
    ...order.filter((k) => seen.has(k)),
    ...Array.from(seen).filter((k) => !order.includes(k)).sort(),
  ];
  const columns = downsampleEvenly(history.points, maxColumns).map((p) => ({
    time: p.time,
    segments: stack(p.weights, keys, true),
  }));
  const lastPoint = history.points[history.points.length - 1];
  const latest: Record<string, number> = {};
  if (lastPoint) {
    for (const seg of stack(lastPoint.weights, keys, true)) latest[seg.key] = seg.pct;
  }
  const hasTargets = Object.keys(history.targets).length > 0;
  const targetSumPct = Object.values(history.targets).reduce((acc, v) => acc + v, 0);
  const rows: AllocationDriftRow[] = keys.map((key, idx) => {
    const currentPct = latest[key] ?? 0;
    const targetPct = hasTargets ? history.targets[key] ?? 0 : null;
    return {
      key,
      label: allocationKeyLabel(key, by),
      color: allocationKeyColor(key, by, idx),
      currentPct,
      targetPct,
      driftPp: targetPct === null ? null : currentPct - targetPct,
    };
  });
  rows.sort((a, b) => Math.abs(b.driftPp ?? 0) - Math.abs(a.driftPp ?? 0) || b.currentPct - a.currentPct);
  return {
    keys,
    columns,
    target: hasTargets ? stack(history.targets, keys, false) : null,
    targetSumPct,
    latest,
    rows,
    maxAbsDriftPp: rows.reduce((acc, r) => Math.max(acc, Math.abs(r.driftPp ?? 0)), 0),
  };
}

// ---------------------------------------------------------------------------
// Transactions ledger
// ---------------------------------------------------------------------------

export type TransactionKind =
  | 'buy'
  | 'sell'
  | 'dividend'
  | 'jcp'
  | 'split'
  | 'bonus'
  | 'fee'
  | 'transfer_in'
  | 'transfer_out';

export const TRANSACTION_KINDS: readonly TransactionKind[] = [
  'buy',
  'sell',
  'dividend',
  'jcp',
  'split',
  'bonus',
  'fee',
  'transfer_in',
  'transfer_out',
];

export const TRANSACTION_KIND_LABELS: Record<TransactionKind, string> = {
  buy: 'BUY',
  sell: 'SELL',
  dividend: 'DIVIDEND',
  jcp: 'JCP',
  split: 'SPLIT',
  bonus: 'BONUS',
  fee: 'FEE',
  transfer_in: 'TRANSFER IN',
  transfer_out: 'TRANSFER OUT',
};

export function normalizeTransactionKind(raw: unknown): TransactionKind {
  const s = String(raw ?? '').trim().toLowerCase();
  return (TRANSACTION_KINDS as readonly string[]).includes(s) ? (s as TransactionKind) : 'buy';
}

export interface PortfolioTransaction {
  id: string;
  asset_id: string;
  symbol: string;
  kind: TransactionKind;
  trade_date: string;
  quantity: string;
  split_ratio: string | null;
  price_cents: number | null;
  fees_cents: number;
  total_cents: number | null;
  currency: AssetCurrency;
  broker: string;
  source: string;
  import_batch_id: string | null;
  notes: string;
}

export function normalizeTransaction(raw: any, assets: PortfolioAsset[] = []): PortfolioTransaction {
  const assetId = String(raw?.asset_id ?? raw?.asset?.id ?? '');
  const asset = assets.find((a) => a.id === assetId);
  const symbol = String(raw?.symbol ?? raw?.ticker ?? raw?.asset?.symbol ?? asset?.symbol ?? '').trim().toUpperCase();
  return {
    id: String(raw?.id ?? ''),
    asset_id: assetId,
    symbol: symbol || '—',
    kind: normalizeTransactionKind(raw?.kind),
    trade_date: String(raw?.trade_date ?? raw?.date ?? '').slice(0, 10),
    quantity: String(raw?.quantity ?? '0'),
    split_ratio: raw?.split_ratio !== null && raw?.split_ratio !== undefined ? String(raw.split_ratio) : null,
    price_cents: nullableInt(raw?.price_cents),
    fees_cents: intOr(raw?.fees_cents, 0),
    total_cents: nullableInt(raw?.total_cents),
    currency: normalizeAssetCurrency(raw?.currency ?? asset?.currency),
    broker: String(raw?.broker ?? ''),
    source: String(raw?.source ?? 'manual'),
    import_batch_id: raw?.import_batch_id ? String(raw.import_batch_id) : null,
    notes: String(raw?.notes ?? ''),
  };
}

/** Newest first (then by id, UUIDv7 ids sort by creation). */
export function sortTransactionsDesc(list: PortfolioTransaction[]): PortfolioTransaction[] {
  return [...list].sort((a, b) => b.trade_date.localeCompare(a.trade_date) || b.id.localeCompare(a.id));
}

/** Total of a ledger row: the explicit total, else quantity × price (± fees), in cents. */
export function transactionAmountCents(tx: PortfolioTransaction): number | null {
  if (tx.total_cents !== null) return tx.total_cents;
  if (tx.price_cents === null) return null;
  const gross = Math.round(safeFiniteNumber(tx.quantity, 0) * tx.price_cents);
  if (tx.kind === 'buy') return gross + tx.fees_cents;
  if (tx.kind === 'sell') return gross - tx.fees_cents;
  return gross;
}

/**
 * Reads a decimal typed by a person: `1234.56`, `1.234,56`, `1,234.56`, `30,50`, `R$ 30,50`.
 * `NaN` when it isn't a number.
 */
export function parseDecimalInput(raw: unknown): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : Number.NaN;
  let s = String(raw ?? '').trim().replace(/R\$|US\$|\$|\s/g, '');
  if (!s) return Number.NaN;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma >= 0 && lastDot >= 0) {
    s = lastComma > lastDot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (lastComma >= 0) {
    s = s.replace(',', '.');
  }
  if (!/^-?\d*(\.\d+)?$/.test(s) || s === '' || s === '-') return Number.NaN;
  return Number(s);
}

export interface TransactionFormValues {
  asset_id: string;
  kind: TransactionKind;
  trade_date: string;
  quantity: string;
  split_ratio: string;
  /** Unit price in currency units (e.g. `30,50`). */
  price: string;
  fees: string;
  /** Optional total in currency units (dividends, JCP, fees). */
  total: string;
  broker: string;
  notes: string;
}

export function emptyTransactionForm(today: string, assetId = ''): TransactionFormValues {
  return {
    asset_id: assetId,
    kind: 'buy',
    trade_date: today,
    quantity: '',
    split_ratio: '',
    price: '',
    fees: '',
    total: '',
    broker: '',
    notes: '',
  };
}

function centsToInput(cents: number | null): string {
  return cents === null ? '' : (cents / 100).toFixed(2);
}

export function transactionToFormValues(tx: PortfolioTransaction): TransactionFormValues {
  return {
    asset_id: tx.asset_id,
    kind: tx.kind,
    trade_date: tx.trade_date,
    quantity: tx.quantity,
    split_ratio: tx.split_ratio ?? '',
    price: centsToInput(tx.price_cents),
    fees: tx.fees_cents ? centsToInput(tx.fees_cents) : '',
    total: centsToInput(tx.total_cents),
    broker: tx.broker,
    notes: tx.notes,
  };
}

/** The contract's validation, client side: a reason, or `null` when the form can be sent. */
export function validateTransactionForm(values: TransactionFormValues, opts: { requireAsset?: boolean } = {}): string | null {
  if ((opts.requireAsset ?? true) && !values.asset_id) return 'Choose an asset (or create one first).';
  if (!(TRANSACTION_KINDS as readonly string[]).includes(values.kind)) return 'Unknown transaction kind.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(values.trade_date)) return 'Trade date must be YYYY-MM-DD.';
  const ratio = parseDecimalInput(values.split_ratio);
  const isRatioSplit = (values.kind === 'split' || values.kind === 'bonus') && Number.isFinite(ratio) && ratio > 0;
  const qty = parseDecimalInput(values.quantity);
  if (!isRatioSplit && !(qty > 0)) return 'Quantity must be greater than 0.';
  const price = parseDecimalInput(values.price);
  if ((values.kind === 'buy' || values.kind === 'sell') && !(price > 0)) {
    return 'Buy and sell need a price.';
  }
  if (values.price.trim() && !(price >= 0)) return 'Price must be a number.';
  if (values.fees.trim() && !(parseDecimalInput(values.fees) >= 0)) return 'Fees must be a number ≥ 0.';
  if (values.total.trim() && !Number.isFinite(parseDecimalInput(values.total))) return 'Total must be a number.';
  return null;
}

export interface TransactionPayload {
  asset_id: string;
  symbol?: string;
  kind: TransactionKind;
  trade_date: string;
  quantity: string;
  split_ratio: string | null;
  price_cents: number | null;
  fees_cents: number;
  total_cents: number | null;
  currency: AssetCurrency;
  broker: string | null;
  notes: string;
}

export function buildTransactionPayload(
  values: TransactionFormValues,
  asset: Pick<PortfolioAsset, 'id' | 'symbol' | 'currency'> | null,
): TransactionPayload {
  const toCents = (s: string): number | null => {
    const n = parseDecimalInput(s);
    return Number.isFinite(n) ? Math.round(n * 100) : null;
  };
  const qty = parseDecimalInput(values.quantity);
  const ratio = parseDecimalInput(values.split_ratio);
  return {
    asset_id: asset?.id ?? values.asset_id,
    ...(asset?.symbol ? { symbol: asset.symbol } : {}),
    kind: values.kind,
    trade_date: values.trade_date,
    quantity: Number.isFinite(qty) ? String(qty) : '0',
    split_ratio: (values.kind === 'split' || values.kind === 'bonus') && ratio > 0 ? String(ratio) : null,
    price_cents: values.price.trim() ? toCents(values.price) : null,
    fees_cents: Math.max(0, toCents(values.fees) ?? 0),
    total_cents: values.total.trim() ? toCents(values.total) : null,
    currency: normalizeAssetCurrency(asset?.currency),
    broker: values.broker.trim() || null,
    notes: values.notes,
  };
}

// ---------------------------------------------------------------------------
// Bank fixed income fields (CDB/LCI/LCA)
// ---------------------------------------------------------------------------

export type FixedIncomeIndex = 'cdi' | 'ipca' | 'prefixed';
export const FIXED_INCOME_INDEXES: readonly FixedIncomeIndex[] = ['cdi', 'ipca', 'prefixed'];
export const FIXED_INCOME_INDEX_LABELS: Record<FixedIncomeIndex, string> = {
  cdi: '% OF CDI',
  ipca: 'IPCA + X% A.A.',
  prefixed: 'PREFIXED % A.A.',
};

export function normalizeFixedIncomeIndex(raw: unknown): FixedIncomeIndex | null {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'cdi' || s === 'ipca' || s === 'prefixed') return s;
  if (s === 'pre' || s === 'prefixado' || s === 'fixed') return 'prefixed';
  return null;
}
