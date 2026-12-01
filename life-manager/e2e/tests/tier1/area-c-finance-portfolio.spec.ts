import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  E2E_PATHS,
  auditInteractiveFontFloor,
  auditZeroBorderRadius,
  createApiClient,
  createMcpClient,
  createScratchDatabase,
  getMarketDataMock,
  mockDailyClose,
  mockDailyDates,
  mockLatestTesouroPuSell,
  startIsolatedBackend,
  waitForAppReady,
  type ApiClient,
  type IsolatedBackendHandle,
  type ScratchDatabase,
} from '../../harness';

/**
 * Finance with real market data, the transactions ledger and the portfolio views, against the
 * harness's mock market-data server (Yahoo chart API, BCB SGS, Tesouro CSV; never the real
 * providers). One isolated backend on a scratch database runs the whole journey in order: empty
 * screens → B3 imports → template import → market refresh → positions, history, Stock Cycle,
 * privacy mode → undo. Import files are the backend's own fixtures.
 */

const FIXTURES = path.join(E2E_PATHS.repoRoot, 'backend', 'crates', 'life-ops', 'tests', 'fixtures', 'finance');
const fixture = (name: string) => path.join(FIXTURES, name);
const fixtureB64 = (name: string) => fs.readFileSync(fixture(name)).toString('base64');

const MASK = '••••••';

function lastServedDate(): string {
  const dates = mockDailyDates();
  return dates[dates.length - 1];
}

/** Today's price in cents as the backend stores it (`regularMarketPrice` = the last daily close). */
function lastCloseCents(providerSymbol: string): number {
  return Math.round((mockDailyClose(providerSymbol, lastServedDate()) as number) * 100);
}

function position(positions: any, symbol: string): any {
  const found = (positions?.positions ?? []).find((p: any) => p.symbol === symbol);
  expect(found, `position ${symbol} in ${JSON.stringify(positions?.positions?.map((p: any) => p.symbol))}`).toBeTruthy();
  return found;
}

function asset(assets: any[], symbol: string): any {
  const found = assets.find((a: any) => a.symbol === symbol);
  expect(found, `asset ${symbol}`).toBeTruthy();
  return found;
}

/** Picks a file through the browser's file chooser (the input sits inside a "CHOOSE FILE" label). */
async function chooseImportFile(page: Page, file: string): Promise<void> {
  const panel = page.locator('[data-testid="import-panel"]');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    panel.getByText(/CHOOSE (ANOTHER )?FILE/).click(),
  ]);
  await chooser.setFiles(file);
}

test.describe.serial('Area C Tier 1 — Finance Portfolio: market data, ledger & B3/template imports, portfolio views (F17, F22, F32)', () => {
  let db: ScratchDatabase | null = null;
  let backend: IsolatedBackendHandle | null = null;
  let api: ApiClient;
  let baseUrl = '';
  /** `import_batches` ids by kind, filled as the journey goes. */
  const batches: Record<string, string> = {};

  test.beforeAll(async () => {
    test.setTimeout(90_000);
    db = await createScratchDatabase('portfolio');
    backend = await startIsolatedBackend({ DATABASE_URL: db.url });
    baseUrl = backend.baseUrl;
    api = createApiClient(backend.apiBaseUrl);
    // The backend's market settings point at the harness mock, never at a real provider.
    const mock = getMarketDataMock();
    expect(mock).toBeTruthy();
    expect(backend.env.MARKET_DATA_URL).toBe(mock!.url);
    expect(backend.env.BCB_SGS_URL).toBe(mock!.url);
    expect(backend.env.TESOURO_PRICES_URL).toBe(mock!.tesouroUrl);
  });

  test.afterAll(async () => {
    await backend?.stop();
    await db?.drop();
  });

  test(
    '[T1][F32] Empty finance screens offer IMPORT B3 FILE / IMPORT TEMPLATE / ADD TRANSACTION instead of sample data, with the TradingView credit',
    { tag: ['@tier1', '@F17', '@F32'] },
    async ({ page }) => {
      expect((await api.get('/finance/assets')).json).toEqual([]);
      const positions = await api.get('/finance/portfolio/positions?currency=BRL');
      expect(positions.status).toBe(200);
      expect(positions.json.positions).toEqual([]);
      expect((await api.get('/finance/transactions/imports')).json).toEqual([]);

      await waitForAppReady(page, `${baseUrl}/finance/portfolio`);
      const portfolioEmpty = page.locator('[data-testid="finance-empty-state"]');
      await expect(portfolioEmpty).toBeVisible();
      await expect(portfolioEmpty).toHaveAttribute('data-empty-context', 'portfolio');
      await expect(portfolioEmpty.locator('[data-testid="empty-import-b3-btn"]')).toHaveText('IMPORT B3 FILE');
      await expect(portfolioEmpty.locator('[data-testid="empty-import-template-btn"]')).toHaveText('IMPORT TEMPLATE');
      await expect(portfolioEmpty.locator('[data-testid="empty-add-transaction-btn"]')).toHaveText('ADD TRANSACTION');
      await expect(page.locator('[data-testid="positions-table"]')).toHaveCount(0);
      await expect(page.locator('[data-testid="portfolio-value-chart"]')).toHaveCount(0);
      await expect(page.locator('[data-testid="chart-credit"]')).toContainText('Charts by TradingView Lightweight Charts™');
      await expect(page.locator('[data-testid="chart-credit"] a')).toHaveAttribute('href', 'https://www.tradingview.com/');

      await waitForAppReady(page, `${baseUrl}/finance`);
      const financeEmpty = page.locator('[data-testid="finance-empty-state"]');
      await expect(financeEmpty).toHaveAttribute('data-empty-context', 'finance');
      // The main page also keeps its add-asset form; no sample holdings are rendered.
      await expect(financeEmpty.locator('[data-testid="empty-add-asset-btn"]')).toBeVisible();
      await expect(page.locator('[data-testid^="holding-row-"]')).toHaveCount(0);
      await expect(page.locator('[data-testid^="watchlist-row-"]')).toHaveCount(0);

      await waitForAppReady(page, `${baseUrl}/finance/stock-cycle`);
      const cycleEmpty = page.locator('[data-testid="finance-empty-state"]');
      await expect(cycleEmpty).toHaveAttribute('data-empty-context', 'stock-cycle');
      await expect(page.locator('[data-testid^="stock-cycle-item-"]')).toHaveCount(0);
      await expect(page.locator('[data-testid="chart-credit"]')).toContainText('TradingView Lightweight Charts™');

      // Opening an import from the empty state shows the B3 picker; no request is made yet.
      await waitForAppReady(page, `${baseUrl}/finance/portfolio`);
      await page.locator('[data-testid="empty-import-template-btn"]').click();
      const panel = page.locator('[data-testid="import-panel"]');
      await expect(panel).toHaveAttribute('data-import-source', 'template');
      await expect(panel.locator('[data-testid="import-template-download"]')).toHaveAttribute(
        'href',
        '/api/finance/transactions/template.csv',
      );
      await expect(page.locator('[data-testid="import-preview"]')).toHaveCount(0);
    },
  );

  test(
    '[T1][F17][F32] B3 Negociação XLSX import through the file chooser: dry-run statuses, class override, confirm creates PETR4/HGLG11/IVVB11',
    { tag: ['@tier1', '@F17', '@F32'] },
    async ({ page }) => {
      await waitForAppReady(page, `${baseUrl}/finance/portfolio`);
      await page.locator('[data-testid="empty-import-b3-btn"]').click();
      const panel = page.locator('[data-testid="import-panel"]');
      await expect(panel).toHaveAttribute('data-import-source', 'b3');

      await chooseImportFile(page, fixture('b3_negociacao.xlsx'));
      await expect(panel.locator('[data-testid="import-filename"]')).toHaveText('b3_negociacao.xlsx');
      const preview = panel.locator('[data-testid="import-preview"]');
      await expect(preview).toBeVisible();
      await expect(panel).toHaveAttribute('data-import-phase', 'preview');
      await expect(preview.locator('[data-testid="import-total-new"]')).toHaveText('NEW 5');
      await expect(preview.locator('[data-testid="import-total-duplicate"]')).toHaveText('DUPLICATE 0');
      await expect(preview.locator('[data-testid="import-total-skipped"]')).toHaveText('SKIPPED 1');
      await expect(preview.locator('[data-testid="import-total-error"]')).toHaveText('ERROR 0');
      for (const row of [2, 3, 4, 5, 7]) {
        await expect(preview.locator(`[data-testid="import-row-${row}"]`)).toHaveAttribute('data-status', 'new');
      }
      // The option trade (PETRA400) is skipped with a reason; the fractional PETR4F row is PETR4.
      const optionRow = preview.locator('[data-testid="import-row-6"]');
      await expect(optionRow).toHaveAttribute('data-status', 'skipped');
      await expect(optionRow).toContainText('PETRA400');
      await expect(optionRow).toContainText(/unsupported market/i);
      await expect(preview.locator('[data-testid="import-row-3"]')).toContainText('PETR4');
      await expect(preview.locator('[data-testid="import-row-3"]')).not.toContainText('PETR4F');

      // New assets with their guessed classes; IVVB11 is overridden in the dry run.
      await expect(preview.locator('[data-testid="import-class-PETR4"]')).toHaveValue('br_equity');
      await expect(preview.locator('[data-testid="import-class-HGLG11"]')).toHaveValue('br_fii');
      await expect(preview.locator('[data-testid="import-class-IVVB11"]')).toHaveValue('global_etf');
      await expect(preview.locator('[data-testid="import-currency-IVVB11"]')).toHaveValue('BRL');
      await preview.locator('[data-testid="import-class-IVVB11"]').selectOption('us_equity');

      // A dry run stores nothing.
      expect((await api.get('/finance/transactions/imports')).json).toEqual([]);

      const confirm = preview.locator('[data-testid="import-confirm-btn"]');
      await expect(confirm).toHaveText('CONFIRM IMPORT (5 NEW)');
      await confirm.click();

      // The assets now exist: the empty state gives way to the portfolio view.
      await expect(page.locator('[data-testid="positions-table"]')).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('[data-testid="finance-empty-state"]')).toHaveCount(0);
      for (const sym of ['PETR4', 'HGLG11', 'IVVB11']) {
        await expect(page.locator(`[data-testid="position-row-${sym}"]`)).toBeVisible();
      }

      const imports = (await api.get('/finance/transactions/imports')).json;
      expect(imports).toHaveLength(1);
      expect(imports[0]).toMatchObject({
        filename: 'b3_negociacao.xlsx',
        kind: 'b3_negociacao',
        rows_total: 6,
        rows_imported: 5,
        rows_duplicate: 0,
        rows_skipped: 1,
        transactions_count: 5,
      });
      expect(imports[0].created_asset_ids).toHaveLength(3);
      batches.negociacao = imports[0].id;

      const assets = (await api.get('/finance/assets')).json;
      expect(asset(assets, 'IVVB11').asset_class).toBe('us_equity');
      expect(asset(assets, 'IVVB11').currency).toBe('BRL');
      expect(Number(asset(assets, 'IVVB11').quantity)).toBe(10);
      // 100 + 7 (fractional) bought at 30,50, 50 sold: Brazilian average cost keeps 30,50.
      expect(Number(asset(assets, 'PETR4').quantity)).toBe(57);
      expect(asset(assets, 'PETR4').avg_cost_cents).toBe(3050);
      expect(Number(asset(assets, 'HGLG11').quantity)).toBe(1000);
      expect(asset(assets, 'HGLG11').avg_cost_cents).toBe(16012);
      expect(asset(assets, 'HGLG11').asset_class).toBe('br_fii');

      const txs = (await api.get('/finance/transactions')).json;
      expect(txs).toHaveLength(5);
      expect(txs.every((t: any) => t.source === 'b3_import' && t.import_batch_id === batches.negociacao)).toBe(true);
    },
  );

  test(
    '[T1][F17][F32] B3 Movimentação XLSX import from the ledger panel ends in a summary; the same trades as CSV are duplicates',
    { tag: ['@tier1', '@F17', '@F32'] },
    async ({ page }) => {
      await waitForAppReady(page, `${baseUrl}/finance/portfolio`);
      const ledger = page.locator('[data-testid="portfolio-transactions-section"]');
      await expect(ledger).toBeVisible();
      await expect(ledger.locator('[data-testid^="tx-row-"]')).toHaveCount(5);
      await ledger.locator('[data-testid="tx-import-b3-btn"]').click();

      await chooseImportFile(page, fixture('b3_movimentacao.xlsx'));
      const preview = page.locator('[data-testid="import-preview"]');
      await expect(preview.locator('[data-testid="import-total-new"]')).toHaveText('NEW 6');
      await expect(preview.locator('[data-testid="import-total-skipped"]')).toHaveText('SKIPPED 2');
      await expect(preview.locator('[data-testid="import-total-error"]')).toHaveText('ERROR 0');
      const statuses: Array<[string, string]> = await preview
        .locator('[data-testid^="import-row-"]')
        .evaluateAll((rows) => rows.map((r) => [r.textContent ?? '', r.getAttribute('data-status') ?? ''] as [string, string]));
      const skipped = statuses.filter(([, s]) => s === 'skipped').map(([t]) => t);
      expect(skipped).toHaveLength(2);
      expect(skipped.some((t) => /settlement/i.test(t) && /Negocia/i.test(t))).toBe(true);
      expect(skipped.some((t) => /Leil/i.test(t))).toBe(true);
      const kinds = statuses.filter(([, s]) => s === 'new').map(([t]) => t);
      for (const kind of ['DIVIDEND', 'JCP', 'SPLIT', 'BONUS', 'BUY']) {
        expect(kinds.some((t) => t.includes(kind)), `${kind} row in ${JSON.stringify(kinds)}`).toBe(true);
      }
      await expect(preview.locator('[data-testid="import-new-asset-ITUB4"]')).toBeVisible();
      await expect(preview.locator('[data-testid="import-class-TESOURO IPCA+ 2029"]')).toHaveValue('br_fixed_income');

      await preview.locator('[data-testid="import-confirm-btn"]').click();
      const summary = page.locator('[data-testid="import-summary"]');
      await expect(summary).toBeVisible();
      await expect(summary).toContainText('IMPORTED 6 ROWS · 0 DUPLICATE · 2 SKIPPED · 0 ERROR');
      await expect(ledger.locator('[data-testid^="tx-row-"]')).toHaveCount(11);
      await expect(ledger.locator('[data-testid^="import-batch-"]')).toHaveCount(2);
      await expect(page.locator('[data-testid="position-row-ITUB4"]')).toBeVisible();
      await expect(page.locator('[data-testid="position-row-TESOURO IPCA+ 2029"]')).toBeVisible();

      const imports = (await api.get('/finance/transactions/imports')).json;
      const mov = imports.find((b: any) => b.kind === 'b3_movimentacao');
      expect(mov).toMatchObject({ rows_total: 8, rows_imported: 6, rows_skipped: 2, transactions_count: 6 });
      batches.movimentacao = mov.id;

      // Desdobro adds 100 PETR4 shares and lowers the average cost proportionally; the bonus adds
      // 5 ITUB4 at zero cost.
      const assets = (await api.get('/finance/assets')).json;
      expect(Number(asset(assets, 'PETR4').quantity)).toBe(157);
      expect(asset(assets, 'PETR4').avg_cost_cents).toBe(Math.round((57 * 3050) / 157));
      expect(Number(asset(assets, 'ITUB4').quantity)).toBe(5);
      expect(Number(asset(assets, 'TESOURO IPCA+ 2029').quantity)).toBe(0.5);

      // Dedupe is format-independent: the Negociação CSV repeats the XLSX rows.
      const again = await api.post('/finance/transactions/import', {
        filename: 'b3_negociacao.csv',
        content_base64: fixtureB64('b3_negociacao.csv'),
        dry_run: true,
      });
      expect(again.status).toBe(200);
      expect(again.json.kind).toBe('b3_negociacao');
      expect(again.json.totals).toEqual({ new: 0, duplicate: 5, skipped: 1, error: 0 });
      expect(again.json.new_assets).toEqual([]);
    },
  );

  test(
    '[T1][F17][F32] DOWNLOAD TEMPLATE serves the generic CSV and IMPORT TEMPLATE reports the failing rows (currency clash, unknown kind, missing price)',
    { tag: ['@tier1', '@F17', '@F32'] },
    async ({ page }) => {
      // BTC exists as a BRL asset, so the template's BTC row in USD must be refused.
      const btc = await api.post('/finance/assets', {
        symbol: 'BTC',
        name: 'Bitcoin',
        asset_class: 'crypto',
        currency: 'BRL',
        in_portfolio: false,
        quantity: '0',
        avg_cost_cents: 0,
        current_price_cents: 0,
      });
      expect([200, 201]).toContain(btc.status);

      await waitForAppReady(page, `${baseUrl}/finance/portfolio`);
      const ledger = page.locator('[data-testid="portfolio-transactions-section"]');
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        ledger.locator('[data-testid="tx-template-download"]').click(),
      ]);
      expect(download.suggestedFilename()).toBe('transactions-template.csv');
      const templateText = fs.readFileSync(await download.path(), 'utf8');
      const lines = templateText.trim().split(/\r?\n/);
      expect(lines[0]).toBe('date,kind,symbol,quantity,price,fees,currency,broker,notes');
      expect(lines.length).toBeGreaterThan(1);
      const served = await api.get('/finance/transactions/template.csv');
      expect(served.status).toBe(200);
      expect(served.headers.get('content-type') ?? '').toMatch(/^text\/csv/);
      expect(served.text).toBe(templateText);

      await ledger.locator('[data-testid="tx-import-template-btn"]').click();
      await expect(page.locator('[data-testid="import-panel"]')).toHaveAttribute('data-import-source', 'template');
      await chooseImportFile(page, fixture('template.csv'));
      const preview = page.locator('[data-testid="import-preview"]');
      await expect(preview.locator('[data-testid="import-total-new"]')).toHaveText('NEW 4');
      await expect(preview.locator('[data-testid="import-total-error"]')).toHaveText('ERROR 3');
      const btcRow = preview.locator('[data-testid="import-row-3"]');
      await expect(btcRow).toHaveAttribute('data-status', 'error');
      await expect(btcRow).toContainText('BTC is a BRL asset; this row is in USD');
      await expect(preview.locator('[data-testid="import-row-7"]')).toHaveAttribute('data-status', 'error');
      await expect(preview.locator('[data-testid="import-row-7"]')).toContainText(/unknown kind: swap/i);
      await expect(preview.locator('[data-testid="import-row-8"]')).toHaveAttribute('data-status', 'error');
      await expect(preview.locator('[data-testid="import-row-8"]')).toContainText(/price/i);
      for (const row of [2, 4, 5, 6]) {
        await expect(preview.locator(`[data-testid="import-row-${row}"]`)).toHaveAttribute('data-status', 'new');
      }
      // Unknown symbols: AAPL → us_equity in USD, ETH → crypto in the row's BRL.
      await expect(preview.locator('[data-testid="import-class-AAPL"]')).toHaveValue('us_equity');
      await expect(preview.locator('[data-testid="import-currency-AAPL"]')).toHaveValue('USD');
      await expect(preview.locator('[data-testid="import-class-ETH"]')).toHaveValue('crypto');
      await expect(preview.locator('[data-testid="import-currency-ETH"]')).toHaveValue('BRL');

      await preview.locator('[data-testid="import-confirm-btn"]').click();
      await expect(page.locator('[data-testid="import-summary"]')).toContainText(
        'IMPORTED 4 ROWS · 0 DUPLICATE · 0 SKIPPED · 3 ERROR',
      );
      const imports = (await api.get('/finance/transactions/imports')).json;
      const tpl = imports.find((b: any) => b.kind === 'template');
      expect(tpl).toMatchObject({ rows_total: 7, rows_imported: 4, transactions_count: 4 });
      batches.template = tpl.id;

      const assets = (await api.get('/finance/assets')).json;
      // AAPL: 10 bought at 185,50 + 1,00 fee, 5 sold → average 185,60 on the 5 left.
      expect(Number(asset(assets, 'AAPL').quantity)).toBe(5);
      expect(asset(assets, 'AAPL').avg_cost_cents).toBe(18560);
      expect(asset(assets, 'AAPL').currency).toBe('USD');
      expect(asset(assets, 'ETH').currency).toBe('BRL');
      expect(Number(asset(assets, 'BTC').quantity)).toBe(0);
    },
  );

  test(
    '[T1][F17][F22][F32] Market refresh feeds real candles: portfolio value candles with the invested overlay, the four benchmark lines and allocation drift (no pie)',
    { tag: ['@tier1', '@F17', '@F22', '@F32'] },
    async ({ page }) => {
      test.setTimeout(90_000);
      const mock = getMarketDataMock()!;
      mock.clearRequests();
      const refresh = await api.post('/finance/market/refresh', {});
      expect(refresh.status).toBe(200);
      // PETR4.SA, HGLG11.SA, IVVB11.SA, ITUB4.SA, AAPL, ETH-BRL, BTC-BRL + ^BVSP, ^GSPC, BRL=X.
      expect(refresh.json.refreshed).toBe(10);
      expect(refresh.json.failed).toEqual([]);
      const yahooSymbols = new Set(mock.requests.filter((r) => r.kind === 'yahoo').map((r) => r.symbol));
      for (const sym of ['PETR4.SA', 'HGLG11.SA', 'IVVB11.SA', 'ITUB4.SA', 'AAPL', 'ETH-BRL', 'BTC-BRL', '^BVSP', '^GSPC', 'BRL=X']) {
        expect(yahooSymbols.has(sym), `${sym} fetched`).toBe(true);
      }
      expect(mock.requests.every((r) => r.userAgent === 'Mozilla/5.0 (compatible; personal-life-manager)')).toBe(true);

      await waitForAppReady(page, `${baseUrl}/finance/portfolio`);
      // The header's refresh runs the same refresh and reports it.
      await page.locator('[data-testid="portfolio-refresh-btn"]').click();
      await expect(page.locator('[data-testid="portfolio-status-banner"]')).toContainText(
        'MARKET DATA REFRESHED (10 SYMBOLS)',
        { timeout: 45_000 },
      );

      const valueChart = page.locator('[data-testid="portfolio-value-chart"]');
      await expect(valueChart).toHaveAttribute('data-status', 'ready', { timeout: 20_000 });
      await expect
        .poll(async () => Number(await valueChart.getAttribute('data-candle-count')), { timeout: 15_000 })
        .toBeGreaterThan(200);
      // The invested line is the overlay; the chart draws on canvas (Lightweight Charts).
      expect(Number(await valueChart.getAttribute('data-line-count'))).toBeGreaterThanOrEqual(1);
      expect(await valueChart.locator('[data-chart-part="canvas"] canvas').count()).toBeGreaterThan(0);
      await expect(valueChart.locator('[data-candle]')).toHaveCount(0);
      await expect(page.locator('[data-testid="portfolio-candles-note"]')).toBeVisible();
      await expect(page.locator('[data-testid="portfolio-coverage-warning"]')).toHaveCount(0);

      const benchmarkSection = page.locator('[data-testid="portfolio-benchmark-section"]');
      for (const key of ['ibov', 'sp500', 'cdi', 'ipca']) {
        const toggle = benchmarkSection.locator(`[data-testid="benchmark-toggle-${key}"]`);
        await expect(toggle).toBeEnabled();
        await expect(toggle).toHaveAttribute('aria-pressed', 'true');
        await expect(benchmarkSection.locator(`[data-testid="benchmark-return-${key}"]`)).toHaveText(/^[+-]?\d+(\.\d+)?%$/);
      }
      await expect(benchmarkSection.locator('[data-testid="benchmark-return-twr"]')).toHaveText(/^[+-]?\d+(\.\d+)?%$/);
      await expect(benchmarkSection).toContainText('IBOVESPA');
      await expect(benchmarkSection).toContainText('S&P 500');
      await expect(benchmarkSection).toContainText('CDI');
      await expect(benchmarkSection).toContainText('IPCA');
      const benchmarkChart = page.locator('[data-testid="portfolio-benchmark-chart"]');
      await expect(benchmarkChart).toHaveAttribute('data-line-count', '5');
      // Toggling a benchmark removes its line.
      await benchmarkSection.locator('[data-testid="benchmark-toggle-ipca"]').click();
      await expect(benchmarkChart).toHaveAttribute('data-line-count', '4');
      await benchmarkSection.locator('[data-testid="benchmark-toggle-ipca"]').click();
      await expect(benchmarkChart).toHaveAttribute('data-line-count', '5');

      const allocation = page.locator('[data-testid="portfolio-allocation-section"]');
      await expect(allocation.locator('[data-testid="allocation-stacked-bars"]')).toBeVisible();
      await expect(allocation.locator('[data-testid="allocation-drift-table"]')).toBeVisible();
      await expect(allocation.locator('[data-testid="portfolio-waffle"]')).toBeVisible();
      await expect(allocation.locator('[data-testid="allocation-drift-row-br_equity_fii"]')).toBeVisible();
      await allocation.locator('[data-testid="allocation-by-currency"]').click();
      await expect(allocation.locator('[data-testid="allocation-drift-row-BRL"]')).toBeVisible();
      await expect(allocation.locator('[data-testid="allocation-drift-row-USD"]')).toBeVisible();
      await expect(page.locator('[data-testid*="pie" i], [data-fui*="pie" i], [class*="pie" i]')).toHaveCount(0);

      const [radius, fonts] = await Promise.all([auditZeroBorderRadius(page), auditInteractiveFontFloor(page, 12)]);
      expect(radius.violations).toEqual([]);
      expect(fonts.violations).toEqual([]);
    },
  );

  test(
    '[T1][F17][F32] Positions P&L from the ledger: table values, closed position after a full sell, transaction add/edit/delete',
    { tag: ['@tier1', '@F17', '@F32'] },
    async ({ page }) => {
      const pos = (await api.get('/finance/portfolio/positions?currency=BRL')).json;
      const petr = position(pos, 'PETR4');
      expect(Number(petr.quantity)).toBe(157);
      expect(petr.cost_basis_cents).toBe(57 * 3050);
      expect(petr.price_cents).toBe(lastCloseCents('PETR4.SA'));
      expect(petr.market_value_cents).toBe(157 * lastCloseCents('PETR4.SA'));
      expect(petr.realized_pnl_cents).toBe((3825 - 3050) * 50);
      expect(petr.dividends_cents).toBe(7550);
      expect(petr.price_source).toBe('yahoo');
      expect(petr.from_ledger).toBe(true);
      expect(petr.closed).toBe(false);
      expect(position(pos, 'HGLG11').dividends_cents).toBe(110_000);
      expect(position(pos, 'ITUB4').dividends_cents).toBe(1234);
      expect(position(pos, 'ITUB4').avg_cost_cents).toBe(0);
      const tesouro = position(pos, 'TESOURO IPCA+ 2029');
      expect(tesouro.price_source).toBe('tesouro');
      expect(tesouro.price_cents).toBe(Math.round(mockLatestTesouroPuSell('IPCA+') * 100));
      expect(tesouro.market_value_cents).toBe(Math.round(0.5 * tesouro.price_cents));
      const weights = pos.positions.filter((p: any) => !p.closed).reduce((s: number, p: any) => s + p.weight_pct, 0);
      expect(Math.abs(weights - 100)).toBeLessThan(0.1);

      await waitForAppReady(page, `${baseUrl}/finance/portfolio`);
      const table = page.locator('[data-testid="positions-table"]');
      await expect(table.locator('[data-testid="position-row-PETR4"]')).toContainText('157');
      await expect(table.locator('[data-testid="position-row-PETR4"]')).toHaveAttribute('data-closed', 'false');
      await expect(table.locator('[data-testid="positions-totals-row"]')).toBeVisible();
      await expect(table.locator('[data-testid="positions-total-return-pct"]')).toHaveText(/^[+-]?\d+(\.\d+)?%$/);

      // Sell all 10 IVVB11 by hand → a closed position with its realized P&L.
      const ledger = page.locator('[data-testid="portfolio-transactions-section"]');
      await ledger.locator('[data-testid="tx-add-btn"]').click();
      const form = ledger.locator('[data-testid="transaction-form"]');
      await form.locator('[data-testid="tx-asset-select"]').selectOption({ label: 'IVVB11 — IVVB11' });
      await form.locator('[data-testid="tx-kind-select"]').selectOption('sell');
      await form.locator('[data-testid="tx-date-input"]').fill('2025-06-02');
      await form.locator('[data-testid="tx-quantity-input"]').fill('10');
      await form.locator('[data-testid="tx-price-input"]').fill('300,00');
      await form.locator('[data-testid="tx-submit-btn"]').click();
      await expect(page.locator('[data-testid="portfolio-status-banner"]')).toContainText('ADDED');
      await expect(form).toHaveCount(0);

      const ivvbRow = table.locator('[data-testid="position-row-IVVB11"]');
      await expect(ivvbRow).toHaveAttribute('data-closed', 'true');
      await expect(ivvbRow).toContainText('CLOSED');
      await expect(page.locator('[data-testid="positions-toggle-closed"]')).toHaveText('HIDE CLOSED (1)');
      let ivvb = position((await api.get('/finance/portfolio/positions')).json, 'IVVB11');
      expect(ivvb.closed).toBe(true);
      expect(Number(ivvb.quantity)).toBe(0);
      expect(ivvb.realized_pnl_cents).toBe((30_000 - 28_000) * 10);
      const ivvbAsset = asset((await api.get('/finance/assets')).json, 'IVVB11');
      expect(ivvbAsset.in_portfolio).toBe(false);

      // Edit the sell price: the realized P&L follows.
      const sell = (await api.get(`/finance/transactions?asset_id=${ivvbAsset.id}`)).json.find(
        (t: any) => t.kind === 'sell',
      );
      expect(sell).toBeTruthy();
      await ledger.locator(`[data-testid="tx-edit-${sell.id}"]`).click();
      const editForm = ledger.locator('[data-testid="transaction-form"]');
      await expect(editForm.locator('[data-testid="tx-asset-select"]')).toBeDisabled();
      await editForm.locator('[data-testid="tx-price-input"]').fill('310,00');
      await editForm.locator('[data-testid="tx-submit-btn"]').click();
      await expect(page.locator('[data-testid="portfolio-status-banner"]')).toContainText('UPDATED');
      await expect
        .poll(async () => position((await api.get('/finance/portfolio/positions')).json, 'IVVB11').realized_pnl_cents)
        .toBe((31_000 - 28_000) * 10);

      // Hiding closed positions hides the row.
      await page.locator('[data-testid="positions-toggle-closed"]').click();
      await expect(ivvbRow).toHaveCount(0);
      await page.locator('[data-testid="positions-toggle-closed"]').click();
      await expect(ivvbRow).toBeVisible();

      // Add then delete a PETR4 buy: the holding goes back to 157.
      await ledger.locator('[data-testid="tx-add-btn"]').click();
      const addForm = ledger.locator('[data-testid="transaction-form"]');
      await addForm.locator('[data-testid="tx-asset-select"]').selectOption({ label: 'PETR4 — PETR4' });
      await addForm.locator('[data-testid="tx-kind-select"]').selectOption('buy');
      await addForm.locator('[data-testid="tx-date-input"]').fill('2025-07-01');
      await addForm.locator('[data-testid="tx-quantity-input"]').fill('3');
      await addForm.locator('[data-testid="tx-price-input"]').fill('35.10');
      await addForm.locator('[data-testid="tx-submit-btn"]').click();
      await expect(page.locator('[data-testid="portfolio-status-banner"]')).toContainText('ADDED');
      const petrAsset = asset((await api.get('/finance/assets')).json, 'PETR4');
      expect(Number(petrAsset.quantity)).toBe(160);
      const manualBuy = (await api.get(`/finance/transactions?asset_id=${petrAsset.id}`)).json.find(
        (t: any) => t.source === 'manual',
      );
      expect(manualBuy).toMatchObject({ kind: 'buy', price_cents: 3510, trade_date: '2025-07-01' });
      await ledger.locator(`[data-testid="tx-delete-${manualBuy.id}"]`).click();
      await ledger.locator(`[data-testid="tx-delete-confirm-${manualBuy.id}"]`).click();
      await expect(page.locator('[data-testid="portfolio-status-banner"]')).toContainText('TRANSACTION DELETED');
      await expect(ledger.locator(`[data-testid="tx-row-${manualBuy.id}"]`)).toHaveCount(0);
      expect(Number(asset((await api.get('/finance/assets')).json, 'PETR4').quantity)).toBe(157);
      ivvb = position((await api.get('/finance/portfolio/positions')).json, 'IVVB11');
      expect(ivvb.closed).toBe(true);
    },
  );

  test(
    '[T1][F17] Portfolio history and positions APIs: TWR and benchmarks start at 100, values in cents, cost basis converted at the trade-date BRL=X',
    { tag: ['@tier1', '@F17'] },
    async () => {
      const brl = (await api.get('/finance/portfolio/positions?currency=BRL')).json;
      expect(brl.currency).toBe('BRL');
      const usdBrlToday = mockDailyClose('BRL=X', lastServedDate()) as number;
      expect(Number(brl.fx_usd_brl)).toBeCloseTo(usdBrlToday, 4);

      // AAPL: 5 shares left from the 2024-01-15 buy (cost 5 × 185,60 = 928,00 USD).
      const aapl = position(brl, 'AAPL');
      expect(aapl.currency).toBe('USD');
      expect(aapl.cost_basis_cents).toBe(92_800);
      const tradeDateFx = mockDailyClose('BRL=X', '2024-01-15') as number;
      expect(tradeDateFx).not.toBeCloseTo(usdBrlToday, 2);
      expect(Math.abs(aapl.cost_basis_base_cents - Math.round(92_800 * tradeDateFx))).toBeLessThanOrEqual(1);
      expect(aapl.price_cents).toBe(lastCloseCents('AAPL'));
      expect(Math.abs(aapl.market_value_base_cents - Math.round(5 * lastCloseCents('AAPL') * usdBrlToday))).toBeLessThanOrEqual(1);
      // Base-currency P&L includes the currency effect.
      expect(aapl.unrealized_pnl_base_cents).toBe(aapl.market_value_base_cents - aapl.cost_basis_base_cents);
      expect(aapl.realized_pnl_cents).toBe(Math.round((17_025 - 18_560) * 5 - 100));

      const usd = (await api.get('/finance/portfolio/positions?currency=USD')).json;
      expect(usd.currency).toBe('USD');
      expect(position(usd, 'AAPL').market_value_base_cents).toBe(position(usd, 'AAPL').market_value_cents);

      for (const range of ['1Y', 'ALL']) {
        const h = (await api.get(`/finance/portfolio/history?range=${range}&currency=BRL`)).json;
        expect(h.currency).toBe('BRL');
        expect(h.interval).toBe(range === 'ALL' ? '1wk' : '1d');
        expect(h.candles.length).toBeGreaterThan(range === 'ALL' ? 100 : 200);
        expect(h.twr[0].v).toBe(100);
        for (const key of ['ibov', 'sp500', 'cdi', 'ipca']) {
          expect(h.benchmarks[key].length, `${range} ${key}`).toBeGreaterThan(0);
          expect(h.benchmarks[key][0].v, `${range} ${key}`).toBe(100);
        }
        expect(h.coverage.missing).toEqual([]);
        expect(h.approximate).toBe(false);
        for (const c of h.candles) {
          expect(c.h).toBeGreaterThanOrEqual(c.l);
        }
        // Every TWR point stays in a sane band (no unit mix-up between cents and prices).
        for (const p of h.twr) {
          expect(p.v).toBeGreaterThan(50);
          expect(p.v).toBeLessThan(300);
        }
        // Base-currency cents: the last close is today's market value of the open positions.
        const lastClose = h.candles[h.candles.length - 1].c;
        expect(Math.abs(lastClose - brl.totals.market_value_base_cents) / brl.totals.market_value_base_cents).toBeLessThan(0.005);
        expect(h.invested[h.invested.length - 1].v).toBeGreaterThan(0);
      }
      const all = (await api.get('/finance/portfolio/history?range=ALL&currency=BRL')).json;
      expect(all.coverage.from).toBe('2024-01-02');
      // CDI compounds the mock's 0.04 % a business day: above 100 by the end.
      expect(all.benchmarks.cdi[all.benchmarks.cdi.length - 1].v).toBeGreaterThan(100);

      const alloc = (await api.get('/finance/portfolio/allocation-history?range=6M&by=class')).json;
      expect(alloc.points.length).toBeGreaterThanOrEqual(25);
      const last = alloc.points[alloc.points.length - 1].weights;
      const sum = Object.values(last).reduce((s: number, v: any) => s + Number(v), 0);
      expect(Math.abs(sum - 100)).toBeLessThan(0.1);
      expect(Object.keys(alloc.targets)).toEqual(expect.arrayContaining(['br_equity_fii', 'us_equity', 'fixed_income', 'crypto']));
      // The Tesouro holding is a small slice (valued in cents like everything else).
      expect(Number(last.fixed_income)).toBeLessThan(5);

      // Candles API: real bars, events, 15-minute intraday, Tesouro series.
      const petr = (await api.get('/finance/market/candles?symbol=PETR4&range=ALL')).json;
      expect(petr).toMatchObject({ provider_symbol: 'PETR4.SA', currency: 'BRL', interval: '1wk', source: 'yahoo' });
      expect(petr.events.filter((e: any) => e.kind === 'dividend').map((e: any) => e.amount)).toEqual([0.755, 0.8]);
      const daily = (await api.get('/finance/market/candles?symbol=PETR4&range=1M')).json;
      expect(daily.interval).toBe('1d');
      expect(daily.candles[daily.candles.length - 1].c).toBe(mockDailyClose('PETR4.SA', lastServedDate()));
      const intraday = (await api.get('/finance/market/candles?symbol=PETR4&range=7D')).json;
      expect(intraday.interval).toBe('15m');
      expect(intraday.candles.length).toBeGreaterThan(0);
      const td = (await api.get(`/finance/market/candles?symbol=${encodeURIComponent('TESOURO IPCA+ 2029')}&range=1M`)).json;
      expect(td.source).toBe('tesouro');
      expect(td.candles[td.candles.length - 1].c).toBe(mockLatestTesouroPuSell('IPCA+'));
      const legacy = (await api.get(`/finance/assets/${asset((await api.get('/finance/assets')).json, 'PETR4').id}/candles?range=1M`)).json;
      expect(legacy.quote_source).toBe('yahoo');
      expect(legacy.candles[legacy.candles.length - 1].close_cents).toBe(lastCloseCents('PETR4.SA'));
    },
  );

  test(
    '[T1][F10][F17] MCP read tools finance_get_positions and finance_get_market_candles (63 tools) answer from the ledger and stored candles',
    { tag: ['@tier1', '@F10', '@F17'] },
    async () => {
      const mcp = createMcpClient(backend!.mcpUrl);
      try {
        const tools = await mcp.listTools();
        const names = tools.map((t) => t.name);
        expect(names).toContain('finance_get_positions');
        expect(names).toContain('finance_get_market_candles');
        expect(tools.length).toBe(63);

        const positions = await mcp.callTool('finance_get_positions', { currency: 'USD' });
        expect(positions.ok).toBe(true);
        const posBody = (positions.parsed as any)?.result ?? positions.parsed;
        expect(JSON.stringify(posBody)).toContain('PETR4');
        expect(JSON.stringify(posBody)).toContain('"currency":"USD"');

        const candles = await mcp.callTool('finance_get_market_candles', { symbol: 'PETR4', interval: '1d', range: 'ALL' });
        expect(candles.ok).toBe(true);
        const body = (candles.parsed as any)?.result ?? candles.parsed;
        expect(body.provider_symbol).toBe('PETR4.SA');
        expect(body.candles.length).toBeLessThanOrEqual(400);
        expect(body.candles.length).toBeGreaterThan(300);
      } finally {
        await mcp.closeSession();
      }
    },
  );

  test(
    '[T1][F32] A positions row opens Stock Cycle on that symbol (?symbol=) with real canvas candles and dividend markers',
    { tag: ['@tier1', '@F32'] },
    async ({ page }) => {
      await waitForAppReady(page, `${baseUrl}/finance/portfolio`);
      await page.locator('[data-testid="position-row-PETR4"]').click();
      await expect(page).toHaveURL(/\/finance\/stock-cycle\?symbol=PETR4$/);
      await expect(page.locator('[data-testid="stock-cycle-page"]')).toBeVisible();
      const chart = page.locator('[data-testid="candlestick-chart"]');
      await expect(chart).toHaveAttribute('data-symbol', 'PETR4');
      await expect(chart).toHaveAttribute('data-status', 'ready', { timeout: 20_000 });
      await expect.poll(async () => Number(await chart.getAttribute('data-candle-count'))).toBeGreaterThan(0);
      expect(await chart.locator('[data-chart-part="canvas"] canvas').count()).toBeGreaterThan(0);
      await expect(page.locator('[data-testid="stock-cycle-source-tag"]')).toHaveText('SOURCE // YAHOO');

      await page.locator('[data-testid="stock-cycle-range-ALL"]').click();
      await expect(page.locator('[data-testid="stock-cycle-candlestick-panel"]')).toContainText('2 DIVIDEND / SPLIT MARKERS');
      await page.locator('[data-testid="stock-cycle-range-1D"]').click();
      await expect.poll(async () => Number(await chart.getAttribute('data-candle-count'))).toBeGreaterThan(0);
      await page.locator('[data-testid="stock-cycle-toggle-sma-20"]').click();
      await expect(page.locator('[data-testid="stock-cycle-toggle-sma-20"]')).toHaveAttribute('aria-pressed', 'true');
      await expect(page.locator('[data-testid="chart-credit"]')).toBeVisible();
    },
  );

  test(
    '[T1][F18][F32] Privacy mode on Portfolio masks money (KPIs, tables, value axis) and keeps percentages',
    { tag: ['@tier1', '@F18', '@F32'] },
    async ({ page }) => {
      await waitForAppReady(page, `${baseUrl}/finance/portfolio`);
      const kpi = page.locator('[data-testid="portfolio-kpi-value"]');
      await expect(kpi).toBeVisible();
      await expect(kpi).not.toContainText(MASK);
      const valueChart = page.locator('[data-testid="portfolio-value-chart"]');
      await expect(valueChart).toHaveAttribute('data-privacy-masked', 'false');

      await page.locator('[data-testid="finance-privacy-toggle"]').click();
      await expect(kpi).toContainText(MASK);
      await expect(page.locator('[data-testid="portfolio-kpi-invested"]')).toContainText(MASK);
      await expect(valueChart).toHaveAttribute('data-privacy-masked', 'true');
      // Index points are not money.
      await expect(page.locator('[data-testid="portfolio-benchmark-chart"]')).toHaveAttribute('data-privacy-masked', 'false');
      const petrRow = page.locator('[data-testid="position-row-PETR4"]');
      await expect(petrRow).toContainText(MASK);
      await expect(page.locator('[data-testid="position-pnl-pct-PETR4"]')).toHaveText(/^[+-]?\d+(\.\d+)?%$/);
      await expect(page.locator('[data-testid="positions-total-return-pct"]')).toHaveText(/^[+-]?\d+(\.\d+)?%$/);
      await expect(page.locator('[data-testid="benchmark-return-ibov"]')).toHaveText(/%$/);
      const ledgerText = await page.locator('[data-testid="transactions-table"]').innerText();
      expect(ledgerText).toContain(MASK);
      expect(ledgerText).not.toMatch(/R\$\s?\d/);
      const rowText = await petrRow.innerText();
      expect(rowText).not.toMatch(/R\$\s?\d/);

      await page.locator('[data-testid="finance-privacy-toggle"]').click();
      await expect(kpi).not.toContainText(MASK);
      await expect(valueChart).toHaveAttribute('data-privacy-masked', 'false');
    },
  );

  test(
    '[T1][F17][F32] Undoing the template import removes its transactions and the assets it created',
    { tag: ['@tier1', '@F17', '@F32'] },
    async ({ page }) => {
      expect(batches.template).toBeTruthy();
      await waitForAppReady(page, `${baseUrl}/finance/portfolio`);
      const ledger = page.locator('[data-testid="portfolio-transactions-section"]');
      const row = ledger.locator(`[data-testid="import-batch-${batches.template}"]`);
      await expect(row).toContainText('template.csv');
      await row.locator(`[data-testid="import-undo-${batches.template}"]`).click();
      await row.locator(`[data-testid="import-undo-confirm-${batches.template}"]`).click();
      await expect(page.locator('[data-testid="portfolio-status-banner"]')).toContainText(
        'IMPORT UNDONE // 4 TRANSACTIONS AND 2 ASSETS IT CREATED REMOVED',
      );
      await expect(row).toHaveCount(0);
      await expect(page.locator('[data-testid="position-row-AAPL"]')).toHaveCount(0);

      const assets = (await api.get('/finance/assets')).json;
      expect(assets.some((a: any) => a.symbol === 'AAPL' || a.symbol === 'ETH')).toBe(false);
      // BTC existed before the import and stays.
      expect(assets.some((a: any) => a.symbol === 'BTC')).toBe(true);
      const imports = (await api.get('/finance/transactions/imports')).json;
      expect(imports.map((b: any) => b.kind).sort()).toEqual(['b3_movimentacao', 'b3_negociacao']);
      const gone = await api.delete(`/finance/transactions/imports/${batches.template}`);
      expect(gone.status).toBe(404);
      // The B3 holdings are untouched.
      expect(Number(asset(assets, 'PETR4').quantity)).toBe(157);
    },
  );
});
