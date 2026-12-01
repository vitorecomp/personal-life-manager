import fs from 'node:fs';
import { expect, test } from '@playwright/test';
import {
  CleanupRegistry,
  createApiClient,
  createScratchDatabase,
  ensureStackReady,
  getMarketDataMock,
  startIsolatedBackend,
  waitForAppReady,
} from '../../harness';

/**
 * Boundary and resilience cases of the finance ledger, imports and market data (the happy path
 * is tier1/area-c-finance-portfolio.spec.ts). The managed backend's market settings point at the
 * harness's mock market-data server; "disabled" runs on its own backend and scratch database.
 */

function uniqueSymbol(prefix: string): string {
  return `${prefix}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
}

const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');

test.describe('Area C Tier 2 — Finance Portfolio: ledger, import & market-data boundaries (F17 & F32)', () => {
  test.beforeAll(async () => {
    await ensureStackReady();
  });

  test(
    '[T2][F17] Import boundaries: invalid base64, empty and unrecognised files are 400; error-only templates store nothing',
    { tag: ['@tier2', '@F17'] },
    async () => {
      const api = createApiClient();
      const before = (await api.get('/finance/transactions/imports')).json;

      for (const [label, body] of [
        ['not base64', { filename: 'x.csv', content_base64: '*** not base64 ***', dry_run: true }],
        ['empty file', { filename: 'x.csv', content_base64: '', dry_run: true }],
        ['unknown columns', { filename: 'x.csv', content_base64: b64('foo;bar\n1;2\n'), dry_run: true }],
        ['plain text', { filename: 'x.csv', content_base64: b64('nope'), dry_run: false }],
        ['not a spreadsheet', { filename: 'x.xlsx', content_base64: b64('PK not really a zip'), dry_run: true }],
      ] as const) {
        const res = await api.post('/finance/transactions/import', body);
        expect(res.status, `${label}: ${res.text}`).toBe(400);
        expect(res.json?.error, label).toBeTruthy();
      }

      // A template whose rows all fail: unknown kind, zero quantity, missing price.
      const sym = uniqueSymbol('TPLX');
      const template = [
        'date,kind,symbol,quantity,price,fees,currency,broker,notes',
        `2024-06-01,swap,${sym},1,1,0,USD,,unknown kind`,
        `2024-06-02,buy,${sym},0,10,0,USD,,zero quantity`,
        `2024-06-03,buy,${sym},1,,0,USD,,no price`,
        `31/02/2024,buy,${sym},1,10,0,USD,,impossible date`,
      ].join('\n');
      const dry = await api.post('/finance/transactions/import', {
        filename: 'bad-template.csv',
        content_base64: b64(template),
        dry_run: true,
      });
      expect(dry.status).toBe(200);
      expect(dry.json.kind).toBe('template');
      expect(dry.json.totals).toEqual({ new: 0, duplicate: 0, skipped: 0, error: 4 });
      expect(dry.json.rows.every((r: any) => r.status === 'error' && typeof r.reason === 'string' && r.reason.length > 0)).toBe(true);
      expect(dry.json.rows[0].reason).toMatch(/unknown kind: swap/i);
      expect(dry.json.new_assets).toEqual([]);

      const commit = await api.post('/finance/transactions/import', {
        filename: 'bad-template.csv',
        content_base64: b64(template),
        dry_run: false,
      });
      expect(commit.status).toBe(200);
      expect(commit.json.batch_id).toBeNull();
      expect(commit.json.totals.new).toBe(0);
      expect((await api.get('/finance/transactions/imports')).json).toHaveLength(before.length);
      const assets = (await api.get('/finance/assets')).json;
      expect(assets.some((a: any) => a.symbol === sym)).toBe(false);

      const missingBatch = await api.delete('/finance/transactions/imports/01932b7c-0000-7000-8000-000000009999');
      expect(missingBatch.status).toBe(404);
    },
  );

  test(
    '[T2][F17] Transaction validation: unknown kind, non-positive quantity, buy/sell without price, unknown symbol, currency clash, missing transaction',
    { tag: ['@tier2', '@F17'] },
    async () => {
      const api = createApiClient();
      const cleanup = new CleanupRegistry();
      try {
        const sym = uniqueSymbol('LEDG');
        const created = await api.post('/finance/assets', {
          symbol: sym,
          name: 'Ledger Boundary S.A.',
          asset_class: 'br_equity',
          currency: 'BRL',
          in_portfolio: true,
          quantity: '0',
          avg_cost_cents: 0,
          current_price_cents: 1000,
        });
        expect([200, 201]).toContain(created.status);
        const assetId = created.json.id;
        cleanup.defer(async () => {
          await api.delete(`/finance/assets/${assetId}`);
        });

        const base = { asset_id: assetId, trade_date: '2025-01-10', quantity: '10', price_cents: 1000 };
        const unknownKind = await api.post('/finance/transactions', { ...base, kind: 'swap' });
        expect([400, 422]).toContain(unknownKind.status);
        for (const quantity of ['0', '-5']) {
          const res = await api.post('/finance/transactions', { ...base, kind: 'buy', quantity });
          expect(res.status, `quantity ${quantity}`).toBe(400);
        }
        for (const kind of ['buy', 'sell']) {
          const { price_cents: _omit, ...noPrice } = base;
          const res = await api.post('/finance/transactions', { ...noPrice, kind });
          expect(res.status, `${kind} without price`).toBe(400);
        }
        const unknownSymbol = await api.post('/finance/transactions', {
          symbol: uniqueSymbol('ZZZZ'),
          kind: 'buy',
          trade_date: '2025-01-10',
          quantity: '1',
          price_cents: 1,
        });
        expect(unknownSymbol.status).toBe(404);
        const clash = await api.post('/finance/transactions', { ...base, kind: 'buy', currency: 'USD' });
        expect(clash.status).toBe(400);
        const badDate = await api.post('/finance/transactions', { ...base, kind: 'buy', trade_date: '2025-13-40' });
        expect([400, 422]).toContain(badDate.status);

        // Nothing was stored; the manual quantity is untouched.
        expect((await api.get(`/finance/transactions?asset_id=${assetId}`)).json).toEqual([]);

        // A valid buy drives the holding from the ledger.
        const buy = await api.post('/finance/transactions', { ...base, kind: 'buy' });
        expect(buy.status).toBe(201);
        const asset = (await api.get(`/finance/assets/${assetId}`)).json;
        expect(Number(asset.quantity)).toBe(10);
        expect(asset.avg_cost_cents).toBe(1000);

        const missingId = '01932b7c-0000-7000-8000-000000009999';
        expect((await api.get(`/finance/transactions/${missingId}`)).status).toBe(404);
        expect((await api.patch(`/finance/transactions/${missingId}`, { quantity: '1' })).status).toBe(404);
        expect((await api.delete(`/finance/transactions/${missingId}`)).status).toBe(404);
        const badPatch = await api.patch(`/finance/transactions/${buy.json.id}`, { quantity: '0' });
        expect(badPatch.status).toBe(400);
        expect((await api.get(`/finance/transactions/${buy.json.id}`)).json.quantity).toMatch(/^10(\.0+)?$/);
      } finally {
        await cleanup.runAll();
      }
    },
  );

  test(
    '[T2][F17] Market-data boundaries: bad range/interval/currency are 400, a delisted symbol lands in failed[] without blocking the others',
    { tag: ['@tier2', '@F17'] },
    async () => {
      const api = createApiClient();
      const cleanup = new CleanupRegistry();
      try {
        for (const query of ['symbol=PETR4&range=9Y', 'symbol=PETR4&interval=5m&range=1M', 'range=1M']) {
          const res = await api.get(`/finance/market/candles?${query}`);
          expect(res.status, query).toBe(400);
        }
        expect((await api.get('/finance/portfolio/positions?currency=EUR')).status).toBe(400);
        expect((await api.get('/finance/portfolio/history?range=nope')).status).toBe(400);
        expect((await api.get('/finance/portfolio/allocation-history?range=1Y&by=planet')).status).toBe(400);

        // An unknown symbol with nothing stored answers an empty series, not an error.
        const none = await api.get(`/finance/market/candles?symbol=${uniqueSymbol('NODATA')}&range=1M`);
        expect(none.status).toBe(200);
        expect(none.json.source).toBe('none');
        expect(none.json.candles).toEqual([]);

        const okSym = uniqueSymbol('GOOD');
        const nopeSym = uniqueSymbol('NOPE');
        for (const symbol of [okSym, nopeSym]) {
          const res = await api.post('/finance/assets', {
            symbol,
            name: `${symbol} S.A.`,
            asset_class: 'br_equity',
            currency: 'BRL',
            in_portfolio: false,
            quantity: '0',
            avg_cost_cents: 0,
            current_price_cents: 1234,
          });
          expect([200, 201]).toContain(res.status);
          cleanup.defer(async () => {
            await api.delete(`/finance/assets/${res.json.id}`);
          });
        }
        const refresh = await api.post('/finance/market/refresh', { symbols: [okSym, nopeSym] });
        expect(refresh.status).toBe(200);
        expect(refresh.json.refreshed).toBe(1);
        expect(refresh.json.failed).toHaveLength(1);
        expect(refresh.json.failed[0].symbol).toBe(`${nopeSym}.SA`);
        expect(refresh.json.failed[0].error).toContain('Not Found');
        const assets = (await api.get('/finance/assets')).json;
        const nope = assets.find((a: any) => a.symbol === nopeSym);
        expect(nope.current_price_cents).toBe(1234);
        expect(assets.find((a: any) => a.symbol === okSym).quote_source).toBe('yahoo');
        const mock = getMarketDataMock();
        expect(mock?.requests.some((r) => r.symbol === `${nopeSym}.SA` && r.status === 404)).toBe(true);
      } finally {
        await cleanup.runAll();
      }
    },
  );

  test(
    '[T2][F17][F32] Market data disabled (no MARKET_DATA_URL): refresh answers 503 market_data_disabled and the Portfolio shows the disabled banner; a bad import file shows its error',
    { tag: ['@tier2', '@F17', '@F32'] },
    async ({ page }) => {
      test.setTimeout(90_000);
      const db = await createScratchDatabase('mdoff');
      const backend = await startIsolatedBackend({
        DATABASE_URL: db.url,
        MARKET_DATA_URL: '',
        BCB_SGS_URL: '',
        TESOURO_PRICES_URL: '',
      });
      try {
        const api = createApiClient(backend.apiBaseUrl);
        const created = await api.post('/finance/assets', {
          symbol: 'VALE3',
          name: 'Vale ON',
          asset_class: 'br_equity',
          currency: 'BRL',
          in_portfolio: true,
          quantity: '100',
          avg_cost_cents: 6000,
          current_price_cents: 6500,
          target_weight_pct: '100',
        });
        expect([200, 201]).toContain(created.status);

        const refresh = await api.post('/finance/market/refresh', {});
        expect(refresh.status).toBe(503);
        expect(refresh.json.error).toBe('market_data_disabled');
        // The legacy quote refresh still answers (cached FX, manual prices).
        const quotes = await api.post('/finance/quotes/refresh', {});
        expect(quotes.status).toBe(200);
        expect(Number(quotes.json.fx_usd_brl)).toBeGreaterThan(0);
        expect(quotes.json.refreshed_count).toBe(0);
        const candles = await api.get('/finance/market/candles?symbol=VALE3&range=1M');
        expect(candles.status).toBe(200);
        expect(candles.json.source).toBe('disabled');
        const legacy = await api.get(`/finance/assets/${created.json.id}/candles?range=1M`);
        expect(legacy.json.quote_source).toBe('synthetic_fallback');
        // Positions still value the holding at its manual price.
        const positions = (await api.get('/finance/portfolio/positions')).json;
        expect(positions.positions[0]).toMatchObject({ symbol: 'VALE3', price_cents: 6500, market_value_cents: 650_000 });

        await waitForAppReady(page, `${backend.baseUrl}/finance/portfolio`);
        await expect(page.locator('[data-testid="portfolio-page"]')).toBeVisible();
        await page.locator('[data-testid="portfolio-refresh-btn"]').click();
        await expect(page.locator('[data-testid="portfolio-market-disabled"]')).toBeVisible();
        await expect(page.locator('[data-testid="portfolio-market-disabled"]')).toContainText('MARKET DATA DISABLED');
        await expect(page.locator('[data-testid="portfolio-status-banner"]')).toContainText('QUOTES & FX REFRESHED');
        await expect(page.locator('[data-testid="portfolio-error-banner"]')).toHaveCount(0);

        // A file that is neither a B3 export nor the template: the panel shows the backend's error.
        const badFile = test.info().outputPath('not-a-b3-export.csv');
        fs.writeFileSync(badFile, 'hello;world\n1;2\n');
        await page.locator('[data-testid="tx-import-b3-btn"]').click();
        const panel = page.locator('[data-testid="import-panel"]');
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), panel.getByText('CHOOSE FILE').click()]);
        await chooser.setFiles(badFile);
        await expect(panel.locator('[data-testid="import-error"]')).toBeVisible();
        await expect(panel.locator('[data-testid="import-preview"]')).toHaveCount(0);
        expect((await api.get('/finance/transactions')).json).toEqual([]);

        await waitForAppReady(page, `${backend.baseUrl}/finance/stock-cycle?symbol=VALE3`);
        const chart = page.locator('[data-testid="candlestick-chart"]');
        await expect(chart).toHaveAttribute('data-symbol', 'VALE3');
        await expect(chart).toHaveAttribute('data-candle-count', '0');
        await expect(chart.locator('[data-chart-part="overlay"]')).toContainText(/MARKET DATA DISABLED|NO MARKET DATA FOR VALE3/);
      } finally {
        await backend.stop();
        await db.drop();
      }
    },
  );
});
