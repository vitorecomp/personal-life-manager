import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrivacyMaskProvider } from '@hermes/ui';
import { PortfolioPage } from './PortfolioPage';
import { chartMock } from './testing/lightweightChartsMock';

vi.mock('lightweight-charts', () => import('./testing/lightweightChartsMock'));

const DAY = 86_400;
const D0 = 1_764_547_200; // 2025-12-01

const ASSETS = [
  { id: 'a-petr', symbol: 'PETR4', name: 'Petrobras PN', asset_class: 'br_equity', currency: 'BRL', in_portfolio: true, quantity: '100' },
  { id: 'a-voo', symbol: 'VOO', name: 'Vanguard S&P 500', asset_class: 'global_etf', currency: 'USD', in_portfolio: true, quantity: '1' },
  { id: 'a-wege', symbol: 'WEGE3', name: 'WEG ON', asset_class: 'br_equity', currency: 'BRL', in_portfolio: false, quantity: '0' },
];

const POSITIONS = {
  currency: 'BRL',
  as_of: '2025-12-03T21:00:00Z',
  positions: [
    {
      asset_id: 'a-voo', symbol: 'VOO', name: 'Vanguard S&P 500', asset_class: 'global_etf', currency: 'USD', quantity: '1',
      avg_cost_cents: 40000, cost_basis_cents: 40000, price_cents: 50000, market_value_cents: 50000,
      market_value_base_cents: 275000, cost_basis_base_cents: 200000, unrealized_pnl_cents: 10000, unrealized_pnl_pct: 25,
      realized_pnl_cents: 0, dividends_cents: 300, total_return_cents: 10300, total_return_pct: 25.75, day_change_pct: -0.4,
      weight_pct: 42, closed: false,
    },
    {
      asset_id: 'a-petr', symbol: 'PETR4', name: 'Petrobras PN', asset_class: 'br_equity', currency: 'BRL', quantity: '100',
      avg_cost_cents: 3000, cost_basis_cents: 300000, price_cents: 3800, market_value_cents: 380000,
      market_value_base_cents: 380000, cost_basis_base_cents: 300000, unrealized_pnl_cents: 80000, unrealized_pnl_pct: 26.67,
      realized_pnl_cents: 5000, dividends_cents: 12000, total_return_cents: 97000, total_return_pct: 32.33, day_change_pct: 1.2,
      weight_pct: 58, closed: false,
    },
    {
      asset_id: 'a-wege', symbol: 'WEGE3', name: 'WEG ON', asset_class: 'br_equity', currency: 'BRL', quantity: '0',
      avg_cost_cents: 3500, cost_basis_cents: 0, price_cents: 4000, market_value_cents: 0, market_value_base_cents: 0,
      realized_pnl_cents: -25000, dividends_cents: 1000, total_return_pct: -14.3, day_change_pct: null, weight_pct: 0, closed: true,
    },
  ],
  totals: {
    cost_basis_base_cents: 500000, market_value_base_cents: 655000, unrealized_pnl_base_cents: 155000,
    realized_pnl_base_cents: -25000, dividends_base_cents: 14650, total_return_pct: 28.93,
  },
};

const HISTORY = {
  currency: 'BRL',
  interval: '1d',
  candles: [
    { t: D0, o: 600000, h: 610000, l: 590000, c: 605000 },
    { t: D0 + DAY, o: 605000, h: 660000, l: 600000, c: 655000 },
  ],
  invested: [{ t: D0, v: 500000 }, { t: D0 + DAY, v: 500000 }],
  twr: [{ t: D0, v: 100 }, { t: D0 + DAY, v: 108.26 }],
  benchmarks: {
    ibov: [{ t: D0, v: 100 }, { t: D0 + DAY, v: 101.5 }],
    sp500: [{ t: D0, v: 100 }, { t: D0 + DAY, v: 99 }],
    cdi: [{ t: D0, v: 100 }, { t: D0 + DAY, v: 100.04 }],
    ipca: [{ t: D0, v: 100 }, { t: D0 + DAY, v: 100.38 }],
  },
  as_of: '2025-12-02T21:00:00Z',
  coverage: { from: '2025-12-01', missing: ['XPTO11'] },
};

const ALLOCATION = {
  points: [
    { t: D0, weights: { br_equity: 60, global_etf: 40 } },
    { t: D0 + 7 * DAY, weights: { br_equity: 58, global_etf: 42 } },
  ],
  targets: { br_equity: 50, global_etf: 50 },
};

const DRY_RUN = {
  dry_run: true,
  rows: [
    { row: 2, date: '2025-03-10', kind: 'buy', ticker: 'BOVA11', quantity: '10', price_cents: 12000, total_cents: 120000, status: 'new' },
    { row: 3, date: '2025-03-12', kind: 'buy', ticker: 'PETR4', quantity: '100', price_cents: 3850, total_cents: 385000, status: 'duplicate' },
    { row: 4, date: '2025-03-15', kind: '', ticker: 'PETR4', quantity: '100', status: 'skipped', reason: 'Transferência - Liquidação' },
  ],
  new_assets: [{ ticker: 'BOVA11', asset_class: 'global_etf', currency: 'BRL' }],
  totals: { new: 1, duplicate: 1, skipped: 1, error: 0 },
};

interface StubOptions {
  assets?: any[];
  historyStatus?: number;
  marketRefreshStatus?: number;
}

function stubPortfolioApi(options: StubOptions = {}) {
  const calls: Array<{ method: string; url: string; body: any }> = [];
  let transactions: any[] = [
    { id: 't1', asset_id: 'a-petr', kind: 'buy', trade_date: '2025-03-10', quantity: '100', price_cents: 3000, fees_cents: 0, currency: 'BRL', source: 'manual' },
    { id: 't2', asset_id: 'a-voo', kind: 'buy', trade_date: '2025-04-02', quantity: '1', price_cents: 40000, fees_cents: 100, currency: 'USD', source: 'b3_import', import_batch_id: 'b-1' },
  ];
  let batches: any[] = [
    { id: 'b-1', filename: 'negociacao.xlsx', kind: 'b3_negociacao', rows_total: 3, rows_imported: 1, rows_duplicate: 1, rows_skipped: 1, created_at: '2025-04-03T10:00:00Z' },
  ];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ method, url, body });
    if (url.startsWith('/api/finance/assets') && method === 'GET') return json(options.assets ?? ASSETS);
    if (url.startsWith('/api/finance/portfolio/positions')) return json(POSITIONS);
    if (url.startsWith('/api/finance/portfolio/history')) {
      if (options.historyStatus) return json({ error: 'market_data_disabled' }, options.historyStatus);
      return json(HISTORY);
    }
    if (url.startsWith('/api/finance/portfolio/allocation-history')) return json(ALLOCATION);
    if (url === '/api/finance/transactions/imports' && method === 'GET') return json(batches);
    if (url.startsWith('/api/finance/transactions/imports/') && method === 'DELETE') {
      const id = url.split('/').pop();
      batches = batches.filter((b) => b.id !== id);
      transactions = transactions.filter((t) => t.import_batch_id !== id);
      return json({ deleted: 1 });
    }
    if (url === '/api/finance/transactions/import' && method === 'POST') {
      return json(body.dry_run ? DRY_RUN : { ...DRY_RUN, dry_run: false, batch_id: 'b-2' });
    }
    if (url.startsWith('/api/finance/transactions') && method === 'GET') return json({ transactions });
    if (url === '/api/finance/transactions' && method === 'POST') {
      const created = { id: 't3', ...body };
      transactions = [...transactions, created];
      return json(created, 201);
    }
    if (url.startsWith('/api/finance/transactions/') && method === 'DELETE') {
      const id = url.split('/').pop();
      transactions = transactions.filter((t) => t.id !== id);
      return json({ deleted: true });
    }
    if (url === '/api/finance/market/refresh' && method === 'POST') {
      if (options.marketRefreshStatus === 503) {
        return json({ error: 'market_data_disabled', message: 'Market data is disabled' }, 503);
      }
      return json({ refreshed: 3, failed: [{ symbol: 'XPTO11', error: 'not found' }], as_of: '2025-12-03T21:00:00Z' });
    }
    if (url === '/api/finance/quotes/refresh' && method === 'POST') {
      return json({ refreshed_count: 2, fx_usd_brl: '5.50', fx_source: 'yahoo', refreshed_at: '2025-12-03T21:00:00Z' });
    }
    return json([]);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls };
}

function renderPortfolio(onNavigate = vi.fn(), masked = false) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <PrivacyMaskProvider storageKey={null} defaultMasked={masked}>
        <PortfolioPage onNavigate={onNavigate} />
      </PrivacyMaskProvider>
    </QueryClientProvider>,
  );
  return { onNavigate };
}

describe('PortfolioPage (/finance/portfolio)', () => {
  beforeEach(() => {
    chartMock.reset();
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('renders value candles with the invested overlay, benchmarks with period returns (IPCA included) and the chart credit', async () => {
    const { calls } = stubPortfolioApi();
    renderPortfolio();

    await waitFor(() => {
      expect(screen.getByTestId('portfolio-value-chart').getAttribute('data-candle-count')).toBe('2');
    });
    expect(calls.some((c) => c.url === '/api/finance/portfolio/history?range=1Y&currency=BRL')).toBe(true);
    expect(screen.getByTestId('portfolio-candles-note').textContent).toMatch(/upper bound/);
    expect(screen.getByTestId('portfolio-coverage-warning').textContent).toContain('XPTO11');
    expect(screen.getByTestId('portfolio-kpi-value').textContent).toBe('R$ 6.550,00');
    expect(screen.getByTestId('portfolio-kpi-gain-pct').textContent).toBe('+31.00%');

    // Charts: value candles (cents → units) + invested line; then the index chart with 5 lines
    await waitFor(() => expect(chartMock.charts.length).toBe(2));
    const valueChart = chartMock.charts.find((c) => c.series.some((s) => s.kind === 'Candlestick'))!;
    expect(valueChart.series.find((s) => s.kind === 'Candlestick')!.data[1]).toMatchObject({ close: 6550 });
    expect(valueChart.series.find((s) => s.kind === 'Line')!.data[0]).toMatchObject({ value: 5000 });
    for (const chart of chartMock.charts) expect(chart.options.layout.attributionLogo).toBe(false);
    const benchmarkChart = chartMock.charts.find((c) => !c.series.some((s) => s.kind === 'Candlestick'))!;
    expect(benchmarkChart.series.filter((s) => s.kind === 'Line')).toHaveLength(5);

    expect(screen.getByTestId('benchmark-return-twr').textContent).toBe('+8.26%');
    expect(screen.getByTestId('benchmark-return-ibov').textContent).toBe('+1.50%');
    expect(screen.getByTestId('benchmark-return-sp500').textContent).toBe('-1.00%');
    expect(screen.getByTestId('benchmark-return-ipca').textContent).toBe('+0.38%');
    fireEvent.click(screen.getByTestId('benchmark-toggle-ipca'));
    await waitFor(() => expect(benchmarkChart.series.filter((s) => s.kind === 'Line')).toHaveLength(4));
    expect(screen.getByTestId('benchmark-toggle-ipca').getAttribute('aria-pressed')).toBe('false');

    const credit = screen.getByTestId('chart-credit');
    expect(credit.textContent).toContain('Charts by TradingView Lightweight Charts™');
    expect(within(credit).getByRole('link').getAttribute('href')).toBe('https://www.tradingview.com/');

    // Range and currency go to the backend
    fireEvent.click(screen.getByTestId('portfolio-range-YTD'));
    fireEvent.click(screen.getByTestId('portfolio-currency-usd'));
    await waitFor(() => {
      expect(calls.some((c) => c.url === '/api/finance/portfolio/history?range=YTD&currency=USD')).toBe(true);
      expect(calls.some((c) => c.url === '/api/finance/portfolio/positions?currency=USD')).toBe(true);
    });
  });

  it('lists open and closed positions with base-currency P&L, sorts them, totals them and opens Stock Cycle on click', async () => {
    stubPortfolioApi();
    const { onNavigate } = renderPortfolio();

    const table = await screen.findByTestId('positions-table');
    await waitFor(() => expect(within(table).getAllByTestId(/^position-row-/)).toHaveLength(3));
    const symbols = () => within(table).getAllByTestId(/^position-row-/).map((r) => r.getAttribute('data-testid'));
    // Default: value (base) descending, closed last
    expect(symbols()).toEqual(['position-row-PETR4', 'position-row-VOO', 'position-row-WEGE3']);
    expect(screen.getByTestId('position-row-WEGE3').getAttribute('data-closed')).toBe('true');
    // Base P&L includes the currency effect: 275000 − 200000
    expect(screen.getByTestId('position-pnl-VOO').textContent).toBe('R$ 750,00');
    expect(screen.getByTestId('position-pnl-pct-VOO').textContent).toBe('+37.50%');
    expect(screen.getByTestId('positions-total-value').textContent).toBe('R$ 6.550,00');
    expect(screen.getByTestId('positions-total-pnl-pct').textContent).toBe('+31.00%');

    fireEvent.click(screen.getByTestId('positions-sort-unrealized_pnl_base_pct'));
    expect(symbols()).toEqual(['position-row-VOO', 'position-row-PETR4', 'position-row-WEGE3']);
    fireEvent.click(screen.getByTestId('positions-sort-symbol'));
    expect(symbols()).toEqual(['position-row-PETR4', 'position-row-VOO', 'position-row-WEGE3']);
    fireEvent.click(screen.getByTestId('positions-toggle-closed'));
    expect(symbols()).toEqual(['position-row-PETR4', 'position-row-VOO']);

    fireEvent.click(screen.getByTestId('position-row-VOO'));
    expect(onNavigate).toHaveBeenCalledWith('/finance/stock-cycle?symbol=VOO');
  });

  it('privacy mode masks every currency amount (tables, KPIs, chart axis) while percentages stay visible', async () => {
    stubPortfolioApi();
    renderPortfolio(vi.fn(), true);
    await waitFor(() => expect(screen.getByTestId('position-pnl-VOO').textContent).toBe('R$ ••••••'));
    expect(screen.getByTestId('position-pnl-pct-VOO').textContent).toBe('+37.50%');
    expect(screen.getByTestId('positions-total-value').textContent).toBe('R$ ••••••');
    expect(screen.getByTestId('portfolio-kpi-value').textContent).toBe('R$ ••••••');
    expect(screen.getByTestId('benchmark-return-ibov').textContent).toBe('+1.50%');
    expect(screen.getByTestId('portfolio-value-chart').getAttribute('data-privacy-masked')).toBe('true');
    expect(screen.getByTestId('portfolio-benchmark-chart').getAttribute('data-privacy-masked')).toBe('false');
    const ledger = await screen.findByTestId('tx-row-t1');
    expect(ledger.textContent).toContain('R$ ••••••');
    expect(ledger.textContent).not.toContain('30,00');
    expect(document.body.textContent).not.toMatch(/R\$ \d/);

    fireEvent.click(screen.getByTestId('finance-privacy-toggle'));
    await waitFor(() => expect(screen.getByTestId('position-pnl-VOO').textContent).toBe('R$ 750,00'));
  });

  it('draws the allocation drift as stacked bars with hatched targets, a drift table and the current waffle (no pies)', async () => {
    const { calls } = stubPortfolioApi();
    renderPortfolio();
    const bars = await screen.findByTestId('allocation-stacked-bars');
    expect(bars.getAttribute('data-column-count')).toBe('2');
    expect(bars.querySelectorAll('[data-alloc-column="0"] [data-alloc-segment]')).toHaveLength(2);
    const target = bars.querySelector('[data-alloc-target-segment="br_equity"]')!;
    expect(target.getAttribute('fill')).toMatch(/^url\(#.*hatch-0\)$/);
    expect(bars.querySelectorAll('pattern')).toHaveLength(2);
    expect(screen.getByTestId('allocation-drift-row-br_equity').textContent).toContain('+8.0 PP');
    expect(screen.getByTestId('allocation-drift-row-br_equity').getAttribute('data-drift-alert')).toBe('true');
    expect(screen.getByTestId('portfolio-waffle').querySelectorAll('[data-waffle-tile]')).toHaveLength(200);
    expect(document.querySelector('circle, path[d*="A"]')).toBeNull();

    fireEvent.click(screen.getByTestId('allocation-by-currency'));
    await waitFor(() => {
      expect(calls.some((c) => c.url.includes('/api/finance/portfolio/allocation-history?range=1Y&currency=BRL&by=currency'))).toBe(true);
    });
  });

  it('adds, deletes (with confirmation) and filters ledger transactions', async () => {
    const { calls } = stubPortfolioApi();
    renderPortfolio();
    await screen.findByTestId('tx-row-t1');
    expect(screen.getByTestId('tx-row-t1').textContent).toContain('PETR4');

    fireEvent.click(screen.getByTestId('tx-add-btn'));
    const form = await screen.findByTestId('transaction-form');
    fireEvent.change(within(form).getByTestId('tx-asset-select'), { target: { value: 'a-petr' } });
    fireEvent.change(within(form).getByTestId('tx-date-input'), { target: { value: '2025-12-01' } });
    fireEvent.change(within(form).getByTestId('tx-quantity-input'), { target: { value: '10' } });
    fireEvent.change(within(form).getByTestId('tx-price-input'), { target: { value: '38,50' } });
    fireEvent.change(within(form).getByTestId('tx-fees-input'), { target: { value: '4,90' } });
    fireEvent.click(within(form).getByTestId('tx-submit-btn'));
    await waitFor(() => expect(screen.getByTestId('portfolio-status-banner').textContent).toContain('ADDED BUY PETR4'));
    const post = calls.find((c) => c.method === 'POST' && c.url === '/api/finance/transactions')!;
    expect(post.body).toMatchObject({
      asset_id: 'a-petr',
      symbol: 'PETR4',
      kind: 'buy',
      trade_date: '2025-12-01',
      quantity: '10',
      price_cents: 3850,
      fees_cents: 490,
      currency: 'BRL',
    });

    // Buy without a price is refused client-side
    fireEvent.click(screen.getByTestId('tx-add-btn'));
    const form2 = await screen.findByTestId('transaction-form');
    fireEvent.change(within(form2).getByTestId('tx-quantity-input'), { target: { value: '5' } });
    fireEvent.click(within(form2).getByTestId('tx-submit-btn'));
    expect((await screen.findByTestId('tx-form-error')).textContent).toMatch(/price/);
    fireEvent.click(within(form2).getByTestId('tx-cancel-btn'));

    fireEvent.click(screen.getByTestId('tx-delete-t1'));
    fireEvent.click(screen.getByTestId('tx-delete-confirm-t1'));
    await waitFor(() => expect(screen.queryByTestId('tx-row-t1')).toBeNull());
    expect(calls.some((c) => c.method === 'DELETE' && c.url === '/api/finance/transactions/t1')).toBe(true);

    fireEvent.change(screen.getByTestId('tx-filter-asset'), { target: { value: 'a-voo' } });
    await waitFor(() => expect(calls.some((c) => c.url === '/api/finance/transactions?asset_id=a-voo')).toBe(true));
  });

  it('imports a B3 file: dry run preview with statuses, editable class for new assets, confirm with overrides, summary', async () => {
    const { calls } = stubPortfolioApi();
    renderPortfolio();
    fireEvent.click(await screen.findByTestId('tx-import-b3-btn'));
    const panel = await screen.findByTestId('import-panel');
    const file = new File(['fake-xlsx'], 'negociacao.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    fireEvent.change(within(panel).getByTestId('import-file-input'), { target: { files: [file] } });

    await screen.findByTestId('import-preview');
    const dry = calls.find((c) => c.url === '/api/finance/transactions/import' && c.body?.dry_run === true)!;
    expect(dry.body).toEqual({ filename: 'negociacao.xlsx', content_base64: btoa('fake-xlsx'), dry_run: true });
    expect(screen.getByTestId('import-total-new').textContent).toBe('NEW 1');
    expect(screen.getByTestId('import-total-duplicate').textContent).toBe('DUPLICATE 1');
    expect(screen.getByTestId('import-row-3').getAttribute('data-status')).toBe('duplicate');
    expect(screen.getByTestId('import-row-4').textContent).toContain('Transferência - Liquidação');

    fireEvent.change(screen.getByTestId('import-class-BOVA11'), { target: { value: 'br_equity' } });
    fireEvent.click(screen.getByTestId('import-confirm-btn'));
    expect((await screen.findByTestId('import-summary')).textContent).toContain('IMPORTED 1 ROWS');
    const commit = calls.find((c) => c.url === '/api/finance/transactions/import' && c.body?.dry_run === false)!;
    expect(commit.body.overrides).toEqual({ BOVA11: { asset_class: 'br_equity', currency: 'BRL' } });
  });

  it('offers the template download and undoes a past import', async () => {
    const { calls } = stubPortfolioApi();
    renderPortfolio();
    expect((await screen.findByTestId('tx-template-download')).getAttribute('href')).toBe(
      '/api/finance/transactions/template.csv',
    );
    fireEvent.click(screen.getByTestId('tx-import-template-btn'));
    const panel = await screen.findByTestId('import-panel');
    expect(panel.getAttribute('data-import-source')).toBe('template');
    expect(within(panel).getByTestId('import-template-download').getAttribute('href')).toBe(
      '/api/finance/transactions/template.csv',
    );

    await screen.findByTestId('import-batch-b-1');
    expect(screen.getByTestId('import-batch-b-1').textContent).toContain('B3 NEGOCIAÇÃO');
    fireEvent.click(screen.getByTestId('import-undo-b-1'));
    fireEvent.click(screen.getByTestId('import-undo-confirm-b-1'));
    await waitFor(() => expect(screen.queryByTestId('import-batch-b-1')).toBeNull());
    expect(calls.some((c) => c.method === 'DELETE' && c.url === '/api/finance/transactions/imports/b-1')).toBe(true);
    expect(screen.getByTestId('portfolio-status-banner').textContent).toContain('IMPORT UNDONE');
  });

  it('refreshes market data; when the server has it disabled, shows that state and falls back to the quotes refresh', async () => {
    const enabled = stubPortfolioApi();
    renderPortfolio();
    fireEvent.click(await screen.findByTestId('portfolio-refresh-btn'));
    await waitFor(() =>
      expect(screen.getByTestId('portfolio-status-banner').textContent).toContain('MARKET DATA REFRESHED (3 SYMBOLS // FAILED: XPTO11)'),
    );
    expect(enabled.calls.some((c) => c.url === '/api/finance/quotes/refresh')).toBe(false);
    expect(screen.queryByTestId('portfolio-market-disabled')).toBeNull();
    cleanup();

    const disabled = stubPortfolioApi({ marketRefreshStatus: 503 });
    renderPortfolio();
    fireEvent.click(await screen.findByTestId('portfolio-refresh-btn'));
    expect(await screen.findByTestId('portfolio-market-disabled')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('portfolio-status-banner').textContent).toContain('QUOTES & FX REFRESHED'));
    expect(disabled.calls.some((c) => c.method === 'POST' && c.url === '/api/finance/quotes/refresh')).toBe(true);
  });

  it('a 503 history is shown as market data disabled instead of an error', async () => {
    stubPortfolioApi({ historyStatus: 503 });
    renderPortfolio();
    expect(await screen.findByTestId('portfolio-market-disabled')).toBeTruthy();
  });

  it('shows the import / template / add-transaction empty state when there are no assets, and creates an asset with its first transaction', async () => {
    const { calls } = stubPortfolioApi({ assets: [] });
    renderPortfolio();
    const empty = await screen.findByTestId('finance-empty-state');
    expect(empty.getAttribute('data-empty-context')).toBe('portfolio');
    expect(screen.queryByTestId('positions-table')).toBeNull();

    fireEvent.click(screen.getByTestId('empty-add-transaction-btn'));
    const form = await screen.findByTestId('transaction-form');
    fireEvent.change(within(form).getByTestId('tx-new-symbol-input'), { target: { value: 'cdb inter 2027' } });
    fireEvent.change(within(form).getByTestId('tx-new-class-select'), { target: { value: 'br_fixed_income' } });
    fireEvent.change(within(form).getByTestId('tx-fi-index-select'), { target: { value: 'cdi' } });
    fireEvent.change(within(form).getByTestId('tx-fi-rate-input'), { target: { value: '110' } });
    fireEvent.change(within(form).getByTestId('tx-fi-maturity-input'), { target: { value: '2027-01-04' } });
    fireEvent.change(within(form).getByTestId('tx-quantity-input'), { target: { value: '1' } });
    fireEvent.change(within(form).getByTestId('tx-price-input'), { target: { value: '10000' } });
    fireEvent.click(within(form).getByTestId('tx-submit-btn'));

    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/finance/transactions')).toBe(true));
    const assetPost = calls.find((c) => c.method === 'POST' && c.url === '/api/finance/assets')!;
    expect(assetPost.body).toMatchObject({
      symbol: 'CDB INTER 2027',
      asset_class: 'br_fixed_income',
      fi_index: 'cdi',
      fi_rate_pct: '110',
      fi_maturity_date: '2027-01-04',
      fi_start_date: null,
    });
    expect(screen.getByTestId('chart-credit')).toBeTruthy();
  });
});
