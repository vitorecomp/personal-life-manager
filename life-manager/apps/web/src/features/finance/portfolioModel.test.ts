import { describe, expect, it } from 'vitest';
import { normalizePortfolioAsset } from './financeModel';
import {
  buildTransactionPayload,
  computePositionTotals,
  downsampleEvenly,
  emptyTransactionForm,
  linePointsToUnits,
  normalizeAllocationHistory,
  normalizePortfolioHistory,
  normalizePositionsResponse,
  normalizeTransaction,
  parseDecimalInput,
  shapeAllocationDrift,
  sortPositions,
  sortTransactionsDesc,
  transactionAmountCents,
  transactionToFormValues,
  validateTransactionForm,
  valueCandlesToUnits,
} from './portfolioModel';

const DAY = 86_400;
const D0 = 1_764_547_200; // 2025-12-01

const POSITIONS_PAYLOAD = {
  currency: 'BRL',
  as_of: '2025-12-01T21:00:00Z',
  positions: [
    {
      asset_id: 'a-petr',
      symbol: 'PETR4',
      name: 'Petrobras PN',
      asset_class: 'br_equity',
      currency: 'BRL',
      quantity: '100',
      avg_cost_cents: 3000,
      cost_basis_cents: 300000,
      price_cents: 3800,
      market_value_cents: 380000,
      market_value_base_cents: 380000,
      cost_basis_base_cents: 300000,
      unrealized_pnl_cents: 80000,
      unrealized_pnl_pct: 26.67,
      realized_pnl_cents: 5000,
      dividends_cents: 12000,
      total_return_cents: 97000,
      total_return_pct: 32.33,
      day_change_pct: 1.2,
      weight_pct: 55.0,
      closed: false,
    },
    {
      asset_id: 'a-voo',
      symbol: 'VOO',
      asset_class: 'global_etf',
      currency: 'USD',
      quantity: '1',
      avg_cost_cents: 40000,
      cost_basis_cents: 40000,
      price_cents: 50000,
      market_value_cents: 50000,
      market_value_base_cents: 275000, // FX 5.5 today
      cost_basis_base_cents: 200000, // FX 5.0 on the trade date
      unrealized_pnl_cents: 10000,
      unrealized_pnl_pct: 25,
      realized_pnl_cents: 0,
      dividends_cents: 300,
      total_return_pct: 25.75,
      day_change_pct: '-0.4',
      weight_pct: '45.0',
      closed: false,
    },
    {
      asset_id: 'a-wege',
      symbol: 'WEGE3',
      asset_class: 'br_equity',
      currency: 'BRL',
      quantity: '0',
      avg_cost_cents: 3500,
      cost_basis_cents: 0,
      price_cents: 4000,
      market_value_cents: 0,
      market_value_base_cents: 0,
      realized_pnl_cents: 25000,
      dividends_cents: 1000,
      total_return_pct: 14.3,
      day_change_pct: null,
      weight_pct: 0,
      closed: true,
    },
  ],
  totals: {
    cost_basis_base_cents: 500000,
    market_value_base_cents: 655000,
    unrealized_pnl_base_cents: 155000,
    realized_pnl_base_cents: 30000,
    dividends_base_cents: 14650,
    total_return_pct: 39.93,
  },
};

describe('portfolioModel — positions P&L', () => {
  it('normalizes positions with base-currency cost and P&L (currency effect included) and closed rows', () => {
    const res = normalizePositionsResponse(POSITIONS_PAYLOAD, 'BRL');
    expect(res.currency).toBe('BRL');
    expect(res.positions).toHaveLength(3);
    const voo = res.positions.find((p) => p.symbol === 'VOO')!;
    expect(voo.cost_basis_base_cents).toBe(200000);
    expect(voo.cost_basis_base_estimated).toBe(false);
    expect(voo.unrealized_pnl_base_cents).toBe(75000);
    expect(voo.unrealized_pnl_base_pct).toBeCloseTo(37.5);
    expect(voo.unrealized_pnl_pct).toBe(25); // native stays as sent
    expect(voo.day_change_pct).toBe(-0.4);
    const wege = res.positions.find((p) => p.symbol === 'WEGE3')!;
    expect(wege.closed).toBe(true);
    expect(wege.unrealized_pnl_base_cents).toBe(0);
    expect(wege.day_change_pct).toBeNull();
    expect(res.totals.unrealized_pnl_base_cents).toBe(155000);
    expect(res.totals.unrealized_pnl_base_pct).toBeCloseTo(31);
  });

  it('estimates the base cost at today’s FX when the backend sends none, and computes totals when missing', () => {
    const res = normalizePositionsResponse(
      {
        positions: [
          { asset_id: 'x', symbol: 'voo', currency: 'USD', quantity: '2', cost_basis_cents: 80000, market_value_cents: 100000, market_value_base_cents: 550000 },
          { asset_id: 'y', symbol: 'BTC', currency: 'BRL', quantity: '0.5', cost_basis_cents: 100000, market_value_cents: 150000 },
        ],
      },
      'BRL',
    );
    const voo = res.positions[0]!;
    expect(voo.symbol).toBe('VOO');
    expect(voo.cost_basis_base_estimated).toBe(true);
    expect(voo.cost_basis_base_cents).toBe(440000);
    expect(res.positions[1]!.market_value_base_cents).toBe(150000);
    expect(res.positions[1]!.cost_basis_base_cents).toBe(100000);
    expect(res.totals.cost_basis_base_cents).toBe(540000);
    expect(res.totals.market_value_base_cents).toBe(700000);
    expect(res.totals.unrealized_pnl_base_cents).toBe(160000);
  });

  it('computes totals over open positions, converting realized/dividends at the implied FX', () => {
    const { positions } = normalizePositionsResponse(POSITIONS_PAYLOAD, 'BRL');
    const totals = computePositionTotals(positions);
    expect(totals.cost_basis_base_cents).toBe(500000);
    expect(totals.market_value_base_cents).toBe(655000);
    expect(totals.realized_pnl_base_cents).toBe(30000);
    expect(totals.dividends_base_cents).toBe(12000 + 1650 + 1000);
  });

  it('sorts open positions before closed ones, by numbers or text, both directions', () => {
    const { positions } = normalizePositionsResponse(POSITIONS_PAYLOAD, 'BRL');
    expect(sortPositions(positions, 'market_value_base_cents', 'desc').map((p) => p.symbol)).toEqual(['PETR4', 'VOO', 'WEGE3']);
    expect(sortPositions(positions, 'market_value_base_cents', 'asc').map((p) => p.symbol)).toEqual(['VOO', 'PETR4', 'WEGE3']);
    expect(sortPositions(positions, 'unrealized_pnl_base_pct', 'desc').map((p) => p.symbol)).toEqual(['VOO', 'PETR4', 'WEGE3']);
    expect(sortPositions(positions, 'symbol', 'desc').map((p) => p.symbol)).toEqual(['VOO', 'PETR4', 'WEGE3']);
    expect(sortPositions(positions, 'day_change_pct', 'asc').map((p) => p.symbol)).toEqual(['VOO', 'PETR4', 'WEGE3']);
  });
});

describe('portfolioModel — value history, benchmarks and allocation drift', () => {
  it('normalizes the history: OHLC cents, invested, TWR, four benchmarks incl. IPCA, coverage and flags', () => {
    const h = normalizePortfolioHistory(
      {
        currency: 'USD',
        interval: '1wk',
        candles: [
          { t: D0 + DAY, o: 1000, h: 1100, l: 950, c: 1050 },
          { t: '2025-12-01', o: 900, h: 800, l: 1000, c: 1000 },
        ],
        invested: [{ t: D0 * 1000, v: 900 }],
        twr: [{ t: D0, v: 100 }, { t: D0 + DAY, v: 104.5 }],
        benchmarks: { ibov: [{ t: D0, v: 100 }], sp500: [], cdi: [{ t: D0, v: 100 }, { t: D0 + DAY, v: 100.04 }], ipca: [{ t: D0, v: 100 }] },
        as_of: '2025-12-02',
        coverage: { from: '2024-01-02', missing: ['XPTO11'] },
        approximate: true,
      },
      'BRL',
    );
    expect(h.currency).toBe('USD');
    expect(h.interval).toBe('1wk');
    expect(h.candles.map((c) => c.time)).toEqual([D0, D0 + DAY]);
    expect(h.candles[0]).toEqual({ time: D0, open: 900, high: 1000, low: 900, close: 1000 });
    expect(h.invested).toEqual([{ time: D0, value: 900 }]);
    expect(h.benchmarks.cdi).toHaveLength(2);
    expect(h.benchmarks.ipca).toHaveLength(1);
    expect(h.coverage.missing).toEqual(['XPTO11']);
    expect(h.approximate).toBe(true);
    expect(h.disabled).toBe(false);
    expect(valueCandlesToUnits(h.candles)[0]!.close).toBe(10);
    expect(linePointsToUnits(h.invested)[0]!.value).toBe(9);
    expect(normalizePortfolioHistory({ market_data_enabled: false }, 'BRL').disabled).toBe(true);
  });

  it('shapes weekly allocation: class order, 100% columns, hatched target segments and drift rows', () => {
    const history = normalizeAllocationHistory({
      points: [
        { t: D0 + 7 * DAY, weights: { us_equity: 30, br_equity: 50, crypto: 10 } },
        { t: D0, weights: { br_equity: 60, us_equity: 20 } },
      ],
      targets: { br_equity: 40, us_equity: 40, br_fixed_income: 15 },
    });
    expect(history.points.map((p) => p.time)).toEqual([D0, D0 + 7 * DAY]);
    const view = shapeAllocationDrift(history, 'class');
    expect(view.keys).toEqual(['br_equity', 'br_fixed_income', 'us_equity', 'crypto']);
    // First week 60/20 normalizes to 75/25
    expect(view.columns[0]!.segments).toEqual([
      { key: 'br_equity', pct: 75, start: 0 },
      { key: 'us_equity', pct: 25, start: 75 },
    ]);
    const lastTotal = view.columns[1]!.segments.reduce((acc, s) => acc + s.pct, 0);
    expect(lastTotal).toBeCloseTo(100);
    expect(view.target).toEqual([
      { key: 'br_equity', pct: 40, start: 0 },
      { key: 'br_fixed_income', pct: 15, start: 40 },
      { key: 'us_equity', pct: 40, start: 55 },
    ]);
    expect(view.targetSumPct).toBe(95);
    expect(view.latest.br_equity).toBeCloseTo(55.56, 1);
    // Rows sorted by absolute drift: fixed income −15, br_equity +15.6, crypto +11.1 (target 0), us_equity −6.7
    expect(view.rows.map((r) => r.key)).toEqual(['br_equity', 'br_fixed_income', 'crypto', 'us_equity']);
    expect(view.rows.find((r) => r.key === 'br_fixed_income')!.driftPp).toBe(-15);
    expect(view.rows[0]!.label).toBe('B3 EQUITY');
    expect(view.maxAbsDriftPp).toBeCloseTo(15.56, 1);
  });

  it('groups by currency, works without targets and downsamples long histories keeping the last week', () => {
    const view = shapeAllocationDrift(
      { points: [{ time: D0, weights: { USD: 30, BRL: 70, EUR: 0 } }], targets: {} },
      'currency',
    );
    expect(view.keys).toEqual(['BRL', 'USD']);
    expect(view.target).toBeNull();
    expect(view.rows[0]!.targetPct).toBeNull();
    expect(view.rows[0]!.driftPp).toBeNull();
    const items = Array.from({ length: 300 }, (_, i) => i);
    const sampled = downsampleEvenly(items, 104);
    expect(sampled).toHaveLength(104);
    expect(sampled[0]).toBe(0);
    expect(sampled[103]).toBe(299);
    expect(downsampleEvenly([1, 2], 104)).toEqual([1, 2]);
  });
});

describe('portfolioModel — transactions ledger', () => {
  const petr4 = normalizePortfolioAsset({ id: 'a-petr', symbol: 'PETR4', currency: 'BRL' });

  it('parses decimals typed the Brazilian or the US way', () => {
    expect(parseDecimalInput('30,50')).toBe(30.5);
    expect(parseDecimalInput('R$ 1.234,56')).toBe(1234.56);
    expect(parseDecimalInput('1,234.56')).toBe(1234.56);
    expect(parseDecimalInput('$ 12')).toBe(12);
    expect(parseDecimalInput('0.00012345')).toBe(0.00012345);
    expect(Number.isNaN(parseDecimalInput('abc'))).toBe(true);
    expect(Number.isNaN(parseDecimalInput(''))).toBe(true);
  });

  it('validates like the backend: asset, kind, date, quantity > 0, price for buy/sell, split ratios', () => {
    const base = { ...emptyTransactionForm('2025-12-01', 'a-petr'), quantity: '10', price: '38,50' };
    expect(validateTransactionForm(base)).toBeNull();
    expect(validateTransactionForm({ ...base, asset_id: '' })).toMatch(/asset/i);
    expect(validateTransactionForm({ ...base, asset_id: '' }, { requireAsset: false })).toBeNull();
    expect(validateTransactionForm({ ...base, trade_date: '01/12/2025' })).toMatch(/YYYY-MM-DD/);
    expect(validateTransactionForm({ ...base, quantity: '0' })).toMatch(/Quantity/);
    expect(validateTransactionForm({ ...base, price: '' })).toMatch(/price/);
    expect(validateTransactionForm({ ...base, kind: 'dividend', price: '', total: '52,00' })).toBeNull();
    expect(validateTransactionForm({ ...base, kind: 'split', quantity: '', split_ratio: '2', price: '' })).toBeNull();
    expect(validateTransactionForm({ ...base, fees: '-1' })).toMatch(/Fees/);
  });

  it('builds the request in cents with the asset id, symbol and currency', () => {
    const values = { ...emptyTransactionForm('2025-12-01', 'a-petr'), quantity: '10', price: '38,50', fees: '4,90', broker: ' XP ' };
    expect(buildTransactionPayload(values, petr4)).toEqual({
      asset_id: 'a-petr',
      symbol: 'PETR4',
      kind: 'buy',
      trade_date: '2025-12-01',
      quantity: '10',
      split_ratio: null,
      price_cents: 3850,
      fees_cents: 490,
      total_cents: null,
      currency: 'BRL',
      broker: 'XP',
      notes: '',
    });
    const split = buildTransactionPayload({ ...values, kind: 'split', quantity: '', split_ratio: '2', price: '' }, petr4);
    expect(split.split_ratio).toBe('2');
    expect(split.price_cents).toBeNull();
  });

  it('normalizes ledger rows (symbol from the assets list), round-trips the form and totals rows', () => {
    const tx = normalizeTransaction(
      { id: 't1', asset_id: 'a-petr', kind: 'BUY', trade_date: '2025-12-01T00:00:00Z', quantity: '10', price_cents: 3850, fees_cents: 490, source: 'b3_import', import_batch_id: 'b1' },
      [petr4],
    );
    expect(tx.symbol).toBe('PETR4');
    expect(tx.kind).toBe('buy');
    expect(tx.trade_date).toBe('2025-12-01');
    expect(tx.import_batch_id).toBe('b1');
    expect(transactionAmountCents(tx)).toBe(38500 + 490);
    expect(transactionAmountCents({ ...tx, kind: 'sell' })).toBe(38500 - 490);
    expect(transactionAmountCents({ ...tx, total_cents: 1234 })).toBe(1234);
    expect(transactionAmountCents({ ...tx, price_cents: null })).toBeNull();
    const form = transactionToFormValues(tx);
    expect(form.price).toBe('38.50');
    expect(form.fees).toBe('4.90');
    const older = { ...tx, id: 't0', trade_date: '2025-11-01' };
    expect(sortTransactionsDesc([older, tx]).map((t) => t.id)).toEqual(['t1', 't0']);
  });
});
