import http from 'node:http';
import net from 'node:net';

/**
 * Deterministic stand-in for the finance service's market-data providers, so no spec ever calls
 * Yahoo, Banco Central or Tesouro Transparente:
 *
 * - Yahoo chart API: `GET /v8/finance/chart/{symbol}?interval=1d|15m&range=..|period1=..&period2=..`
 *   for any symbol. Daily bars cover every weekday from {@link MOCK_MARKET_SERIES_START} to today
 *   (UTC), so a given (symbol, date) always has the same price ({@link mockDailyClose}); 15-minute
 *   bars cover the last {@link MOCK_INTRADAY_DAYS} weekdays. `meta.currency` is BRL for `.SA`,
 *   `-BRL`, `^BVSP` and `BRL=X`, USD otherwise. `PETR4.SA` and `MGLU3.SA` carry dividend events and
 *   `MGLU3.SA` a split ({@link MOCK_MARKET_EVENTS}). Symbols starting with `NOPE` answer 404 with
 *   `chart.error` like a delisted ticker. `AAPL` answers `range=max` with a coarse
 *   `dataGranularity` (`3mo`), like Yahoo does for long histories, so the client's
 *   `period1=0` retry is exercised.
 * - BCB SGS: `GET /dados/serie/bcdata.sgs.12/dados` (CDI, `0.040000` % per weekday) and
 *   `bcdata.sgs.433` (IPCA, `0.40` % on the first day of each month), dates `dd/MM/yyyy`.
 * - Tesouro Transparente: `GET /tesouro/PrecoTaxaTesouroDireto.csv`, `;`-separated with Brazilian
 *   decimals: Tesouro IPCA+ 2029, Tesouro Selic 2027 and Tesouro Prefixado 2031 for the last
 *   {@link MOCK_TESOURO_DAYS} weekdays ({@link mockTesouroPuSell}).
 *
 * `setMode('fail')` makes every endpoint answer 503 (offline-provider resilience specs).
 */

export const MOCK_MARKET_SERIES_START = '2023-01-02';
export const MOCK_INTRADAY_DAYS = 5;
export const MOCK_INTRADAY_SLOTS = 26;
export const MOCK_TESOURO_DAYS = 15;
export const MOCK_CDI_DAILY_PCT = '0.040000';
export const MOCK_IPCA_MONTHLY_PCT = '0.40';
export const MOCK_TESOURO_PATH = '/tesouro/PrecoTaxaTesouroDireto.csv';

export interface MockMarketEvent {
  date: string;
  kind: 'dividend' | 'split';
  amount?: number;
  numerator?: number;
  denominator?: number;
}

/** Events per provider symbol (served with the daily bars). */
export const MOCK_MARKET_EVENTS: Record<string, MockMarketEvent[]> = {
  // Matches the Dividendo row of the B3 Movimentação fixture (15/03/2024, 0,755 per share).
  'PETR4.SA': [
    { date: '2024-03-15', kind: 'dividend', amount: 0.755 },
    { date: '2025-03-14', kind: 'dividend', amount: 0.8 },
  ],
  'MGLU3.SA': [
    { date: '2024-06-03', kind: 'split', numerator: 2, denominator: 1 },
    { date: '2025-05-02', kind: 'dividend', amount: 0.12 },
  ],
};

/**
 * Price anchors: `close(anchor date) = price` exactly, so the trades in the B3 / template fixtures
 * (`backend/crates/life-ops/tests/fixtures/finance/`) happen at market prices and the TWR stays
 * sensible. Other symbols get a hash-derived price on {@link DEFAULT_ANCHOR_DATE}.
 */
const PRICE_ANCHORS: Record<string, { price: number; date: string }> = {
  'PETR4.SA': { price: 30.5, date: '2024-01-02' },
  'HGLG11.SA': { price: 160.12, date: '2024-01-03' },
  'IVVB11.SA': { price: 280, date: '2024-01-12' },
  'ITUB4.SA': { price: 30, date: '2024-03-20' },
  'MGLU3.SA': { price: 12, date: '2024-01-02' },
  AAPL: { price: 185.5, date: '2024-01-15' },
  MSFT: { price: 370, date: '2024-01-02' },
  VOO: { price: 400, date: '2024-01-02' },
  'BTC-USD': { price: 42_000, date: '2024-02-01' },
  'BTC-BRL': { price: 205_000, date: '2024-02-01' },
  'ETH-USD': { price: 3_000, date: '2024-05-15' },
  'ETH-BRL': { price: 15_000, date: '2024-05-15' },
  '^BVSP': { price: 132_000, date: '2024-01-02' },
  '^GSPC': { price: 4_700, date: '2024-01-02' },
};

const DEFAULT_ANCHOR_DATE = '2024-01-02';

export interface MockMarketRequest {
  kind: 'yahoo' | 'bcb' | 'tesouro' | 'other';
  path: string;
  /** Yahoo provider symbol or BCB series code (`12`, `433`). */
  symbol?: string;
  query: Record<string, string>;
  userAgent: string;
  status: number;
}

export type MockMarketMode = 'ok' | 'fail';

export interface MockMarketDataHandle {
  host: string;
  port: number;
  /** Base for MARKET_DATA_URL and BCB_SGS_URL. */
  url: string;
  /** TESOURO_PRICES_URL. */
  tesouroUrl: string;
  requests: MockMarketRequest[];
  setMode: (mode: MockMarketMode) => void;
  readonly mode: MockMarketMode;
  clearRequests: () => void;
  close: () => Promise<void>;
}

// =============================================================================
// Deterministic series
// =============================================================================

const DAY_MS = 86_400_000;

function utcDate(iso: string): Date {
  return new Date(`${iso}T00:00:00Z`);
}

function isoOf(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function isWeekday(d: Date): boolean {
  const wd = d.getUTCDay();
  return wd !== 0 && wd !== 6;
}

/** Weekdays between the series start and `d` (exclusive), i.e. the bar index of a weekday `d`. */
function weekdayIndex(d: Date): number {
  const start = utcDate(MOCK_MARKET_SERIES_START).getTime();
  const days = Math.floor((d.getTime() - start) / DAY_MS);
  if (days <= 0) return 0;
  const weeks = Math.floor(days / 7);
  let count = weeks * 5;
  // The start is a Monday: the remaining 0..6 days add min(rem, 5) weekdays.
  count += Math.min(days % 7, 5);
  return count;
}

function todayUtc(): Date {
  return utcDate(new Date().toISOString().slice(0, 10));
}

/** Every weekday of the daily series, oldest first (start → today). */
export function mockDailyDates(): string[] {
  const out: string[] = [];
  const end = todayUtc().getTime();
  for (let t = utcDate(MOCK_MARKET_SERIES_START).getTime(); t <= end; t += DAY_MS) {
    const d = new Date(t);
    if (isWeekday(d)) out.push(isoOf(d));
  }
  return out;
}

function hashOf(symbol: string): number {
  let h = 2166136261;
  for (let i = 0; i < symbol.length; i += 1) {
    h ^= symbol.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

function round(v: number, dp: number): number {
  const f = 10 ** dp;
  return Math.round(v * f) / f;
}

export function mockCurrencyOf(symbol: string): 'BRL' | 'USD' {
  const s = symbol.toUpperCase();
  if (s.endsWith('.SA') || s.endsWith('-BRL') || s === '^BVSP' || s === 'BRL=X') return 'BRL';
  return 'USD';
}

function anchorOf(symbol: string): { price: number; index: number } {
  const anchor = PRICE_ANCHORS[symbol] ?? {
    price: 10 + (hashOf(symbol) % 19_000) / 100,
    date: DEFAULT_ANCHOR_DATE,
  };
  return { price: anchor.price, index: weekdayIndex(utcDate(anchor.date)) };
}

/**
 * Split-adjusted close of `symbol` on the weekday `isoDate` (null on weekends and outside the
 * series). `BRL=X` (BRL per USD) climbs 4.9000 → ~5.7 by 0.0008 a weekday, so a trade-date rate
 * differs from today's.
 */
export function mockDailyClose(symbol: string, isoDate: string): number | null {
  const d = utcDate(isoDate);
  if (!isWeekday(d) || isoDate < MOCK_MARKET_SERIES_START || d.getTime() > todayUtc().getTime()) {
    return null;
  }
  return closeAt(symbol, weekdayIndex(d));
}

function closeAt(symbol: string, i: number): number {
  if (symbol === 'BRL=X') return round(4.9 + 0.0008 * i, 4);
  const { price, index } = anchorOf(symbol);
  const k = i - index;
  // A slow drift (~9 % a year) plus a ±3 % swing, both zero at the anchor.
  const v = price * (1 + 0.00035 * k + 0.03 * Math.sin(k / 9));
  return round(Math.max(v, 0.05), 2);
}

/** `PU Venda Manha` of a Tesouro title on the `k`-th served day (0 = oldest). */
export function mockTesouroPuSell(title: 'IPCA+' | 'Selic' | 'Prefixado', k: number): number {
  if (title === 'IPCA+') return round(3000 + 0.5 * k, 2);
  if (title === 'Selic') return round(15_000 + 2 * k, 2);
  return round(700 + 0.1 * k, 2);
}

/** The latest `PU Venda Manha` the mock serves for a title (what a Tesouro holding is worth). */
export function mockLatestTesouroPuSell(title: 'IPCA+' | 'Selic' | 'Prefixado'): number {
  return mockTesouroPuSell(title, MOCK_TESOURO_DAYS - 1);
}

interface SessionClock {
  /** Seconds after 00:00 UTC of the first bar of a session. */
  openSecs: number;
  gmtoffset: number;
  timezone: string;
}

function clockOf(symbol: string): SessionClock {
  const s = symbol.toUpperCase();
  if (s.endsWith('.SA') || s === '^BVSP') {
    return { openSecs: 13 * 3600, gmtoffset: -10_800, timezone: 'America/Sao_Paulo' };
  }
  if (s.endsWith('=X') || s.includes('-')) {
    return { openSecs: 0, gmtoffset: 0, timezone: 'UTC' };
  }
  return { openSecs: 14 * 3600 + 1800, gmtoffset: -18_000, timezone: 'America/New_York' };
}

const RANGE_DAYS: Record<string, number> = {
  '1d': 1,
  '5d': 5,
  '1mo': 31,
  '3mo': 92,
  '6mo': 183,
  '1y': 366,
  '2y': 731,
  '5y': 1827,
  '10y': 3653,
};

interface Bar {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

function inWindow(t: number, q: Record<string, string>, nowSecs: number): boolean {
  const p1 = q.period1 !== undefined ? Number(q.period1) : null;
  const p2 = q.period2 !== undefined ? Number(q.period2) : null;
  if (p1 !== null && Number.isFinite(p1) && t < p1) return false;
  if (p2 !== null && Number.isFinite(p2) && t > p2) return false;
  if (p1 === null && q.range && q.range !== 'max' && q.range !== 'ytd') {
    const days = RANGE_DAYS[q.range] ?? Number(q.range.replace(/d$/, ''));
    if (Number.isFinite(days) && days > 0 && t < nowSecs - days * 86_400) return false;
  }
  if (p1 === null && q.range === 'ytd') {
    const jan1 = Date.UTC(new Date().getUTCFullYear(), 0, 1) / 1000;
    if (t < jan1) return false;
  }
  return true;
}

function dailyBars(symbol: string, q: Record<string, string>): Bar[] {
  const clock = clockOf(symbol);
  const nowSecs = Math.floor(Date.now() / 1000);
  const bars: Bar[] = [];
  const dates = mockDailyDates();
  for (let i = 0; i < dates.length; i += 1) {
    const t = utcDate(dates[i]).getTime() / 1000 + clock.openSecs;
    if (!inWindow(t, q, nowSecs)) continue;
    const c = closeAt(symbol, i);
    const o = i === 0 ? c : closeAt(symbol, i - 1);
    const dp = symbol === 'BRL=X' ? 4 : 2;
    bars.push({
      t,
      o,
      h: round(Math.max(o, c) * 1.01, dp),
      l: round(Math.min(o, c) * 0.99, dp),
      c,
      v: 1_000_000 + ((i * 7919) % 500_000),
    });
  }
  return bars;
}

function intradayBars(symbol: string, q: Record<string, string>): Bar[] {
  const clock = clockOf(symbol);
  const nowSecs = Math.floor(Date.now() / 1000);
  const dates = mockDailyDates();
  const first = Math.max(0, dates.length - MOCK_INTRADAY_DAYS);
  const bars: Bar[] = [];
  for (let i = first; i < dates.length; i += 1) {
    const dayClose = closeAt(symbol, i);
    const dayOpen = i === 0 ? dayClose : closeAt(symbol, i - 1);
    const start = utcDate(dates[i]).getTime() / 1000 + clock.openSecs;
    let prev = dayOpen;
    for (let slot = 0; slot < MOCK_INTRADAY_SLOTS; slot += 1) {
      const t = start + slot * 900;
      // Like Yahoo, no bars from the future (today's session fills in as the day goes).
      if (t > nowSecs || !inWindow(t, q, nowSecs)) continue;
      const frac = (slot + 1) / MOCK_INTRADAY_SLOTS;
      const dp = symbol === 'BRL=X' ? 4 : 2;
      const c = round(dayOpen + (dayClose - dayOpen) * frac + dayClose * 0.002 * Math.sin(slot), dp);
      bars.push({
        t,
        o: prev,
        h: round(Math.max(prev, c) * 1.002, dp),
        l: round(Math.min(prev, c) * 0.998, dp),
        c,
        v: 10_000 + slot * 100,
      });
      prev = c;
    }
  }
  return bars;
}

function eventsBody(symbol: string, bars: Bar[], clock: SessionClock): Record<string, unknown> {
  const events = MOCK_MARKET_EVENTS[symbol];
  if (!events || bars.length === 0) return {};
  const first = bars[0].t;
  const last = bars[bars.length - 1].t;
  const dividends: Record<string, unknown> = {};
  const splits: Record<string, unknown> = {};
  for (const ev of events) {
    const t = utcDate(ev.date).getTime() / 1000 + clock.openSecs;
    if (t < first || t > last) continue;
    if (ev.kind === 'dividend') {
      dividends[String(t)] = { amount: ev.amount, date: t };
    } else {
      splits[String(t)] = {
        date: t,
        numerator: ev.numerator,
        denominator: ev.denominator,
        splitRatio: `${ev.numerator}:${ev.denominator}`,
      };
    }
  }
  const out: Record<string, unknown> = {};
  if (Object.keys(dividends).length > 0) out.dividends = dividends;
  if (Object.keys(splits).length > 0) out.splits = splits;
  return out;
}

function chartBody(symbol: string, q: Record<string, string>): Record<string, unknown> {
  const interval = q.interval || '1d';
  const clock = clockOf(symbol);
  const bars = interval === '1d' ? dailyBars(symbol, q) : intradayBars(symbol, q);
  const dates = mockDailyDates();
  const lastClose = closeAt(symbol, dates.length - 1);
  const firstIdx = bars.length > 0 ? dates.indexOf(isoOf(new Date((bars[0].t - clock.openSecs) * 1000))) : -1;
  const chartPreviousClose = firstIdx > 0 ? closeAt(symbol, firstIdx - 1) : lastClose;
  const coarse = symbol === 'AAPL' && interval === '1d' && q.range === 'max';
  return {
    chart: {
      error: null,
      result: [
        {
          meta: {
            currency: mockCurrencyOf(symbol),
            symbol,
            exchangeName: 'MOCK',
            instrumentType: symbol.startsWith('^') ? 'INDEX' : 'EQUITY',
            regularMarketPrice: lastClose,
            regularMarketTime: utcDate(dates[dates.length - 1]).getTime() / 1000 + clock.openSecs,
            chartPreviousClose,
            exchangeTimezoneName: clock.timezone,
            gmtoffset: clock.gmtoffset,
            dataGranularity: coarse ? '3mo' : interval,
            range: q.range ?? '',
          },
          timestamp: bars.map((b) => b.t),
          indicators: {
            quote: [
              {
                open: bars.map((b) => b.o),
                high: bars.map((b) => b.h),
                low: bars.map((b) => b.l),
                close: bars.map((b) => b.c),
                volume: bars.map((b) => b.v),
              },
            ],
            ...(interval === '1d' ? { adjclose: [{ adjclose: bars.map((b) => b.c) }] } : {}),
          },
          ...(interval === '1d' ? { events: eventsBody(symbol, bars, clock) } : {}),
        },
      ],
    },
  };
}

function parseBrDate(s: string | undefined): Date | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s ?? '');
  if (!m) return null;
  return new Date(Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1])));
}

function brDate(d: Date): string {
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${dd}/${mm}/${d.getUTCFullYear()}`;
}

function brNumber(v: number): string {
  const [int, frac] = v.toFixed(2).split('.');
  return `${int.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${frac}`;
}

function bcbRows(series: string, q: Record<string, string>): Array<{ data: string; valor: string }> | null {
  const from = parseBrDate(q.dataInicial);
  const to = parseBrDate(q.dataFinal);
  if (!from || !to) return null;
  const rows: Array<{ data: string; valor: string }> = [];
  for (let t = from.getTime(); t <= to.getTime(); t += DAY_MS) {
    const d = new Date(t);
    if (series === '12' && isWeekday(d)) rows.push({ data: brDate(d), valor: MOCK_CDI_DAILY_PCT });
    if (series === '433' && d.getUTCDate() === 1) rows.push({ data: brDate(d), valor: MOCK_IPCA_MONTHLY_PCT });
  }
  return rows;
}

/** Dates (oldest first) the Tesouro CSV covers: the last {@link MOCK_TESOURO_DAYS} weekdays. */
export function mockTesouroDates(): string[] {
  return mockDailyDates().slice(-MOCK_TESOURO_DAYS);
}

function tesouroCsv(): string {
  const lines = [
    'Tipo Titulo;Data Vencimento;Data Base;Taxa Compra Manha;Taxa Venda Manha;PU Compra Manha;PU Venda Manha;PU Base Manha',
  ];
  mockTesouroDates().forEach((iso, k) => {
    const base = brDate(utcDate(iso));
    const ipca = mockTesouroPuSell('IPCA+', k);
    const selic = mockTesouroPuSell('Selic', k);
    const pre = mockTesouroPuSell('Prefixado', k);
    lines.push(`Tesouro IPCA+;15/05/2029;${base};6,10;6,22;${brNumber(ipca + 10)};${brNumber(ipca)};${brNumber(ipca)}`);
    lines.push(`Tesouro Selic;01/03/2027;${base};0,05;0,06;${brNumber(selic + 10)};${brNumber(selic)};${brNumber(selic)}`);
    lines.push(`Tesouro Prefixado;01/01/2031;${base};12,10;12,22;${brNumber(pre + 1)};${brNumber(pre)};${brNumber(pre)}`);
  });
  return `${lines.join('\n')}\n`;
}

// =============================================================================
// Server
// =============================================================================

export async function startMockMarketData(options: { port?: number } = {}): Promise<MockMarketDataHandle> {
  const host = '127.0.0.1';
  const requests: MockMarketRequest[] = [];
  const sockets = new Set<net.Socket>();
  let mode: MockMarketMode = 'ok';
  let closed = false;

  const server = http.createServer((req, res) => {
    req.on('error', () => {});
    req.resume();
    req.on('end', () => {
      const parsed = new URL(req.url || '/', `http://${host}`);
      const query: Record<string, string> = {};
      parsed.searchParams.forEach((v, k) => {
        query[k] = v;
      });
      const userAgent = String(req.headers['user-agent'] ?? '');
      const record = (entry: Omit<MockMarketRequest, 'query' | 'userAgent' | 'path'>) =>
        requests.push({ ...entry, path: parsed.pathname, query, userAgent });
      const send = (status: number, body: string, contentType = 'application/json; charset=utf-8') => {
        if (res.writableEnded || res.destroyed) return;
        res.statusCode = status;
        res.setHeader('Content-Type', contentType);
        res.end(body);
      };

      const yahoo = /^\/v8\/finance\/chart\/([^/]+)$/.exec(parsed.pathname);
      const bcb = /^\/dados\/serie\/bcdata\.sgs\.(\d+)\/dados$/.exec(parsed.pathname);
      if (req.method !== 'GET') {
        record({ kind: 'other', status: 405 });
        send(405, '{"error":"method not allowed"}');
        return;
      }
      if (yahoo) {
        const symbol = decodeURIComponent(yahoo[1]).toUpperCase();
        if (mode === 'fail') {
          record({ kind: 'yahoo', symbol, status: 503 });
          send(503, 'mock market data is offline', 'text/plain; charset=utf-8');
          return;
        }
        if (symbol.startsWith('NOPE')) {
          record({ kind: 'yahoo', symbol, status: 404 });
          send(
            404,
            JSON.stringify({
              chart: {
                result: null,
                error: { code: 'Not Found', description: 'No data found, symbol may be delisted' },
              },
            }),
          );
          return;
        }
        record({ kind: 'yahoo', symbol, status: 200 });
        send(200, JSON.stringify(chartBody(symbol, query)));
        return;
      }
      if (bcb) {
        const series = bcb[1];
        if (mode === 'fail') {
          record({ kind: 'bcb', symbol: series, status: 503 });
          send(503, 'mock BCB is offline', 'text/plain; charset=utf-8');
          return;
        }
        const rows = series === '12' || series === '433' ? bcbRows(series, query) : [];
        if (rows === null) {
          record({ kind: 'bcb', symbol: series, status: 400 });
          send(400, '{"error":"dataInicial and dataFinal are required (dd/MM/yyyy)"}');
          return;
        }
        if (rows.length === 0) {
          // BCB answers an empty window with 404.
          record({ kind: 'bcb', symbol: series, status: 404 });
          send(404, '{"error":"Value(s) not found"}');
          return;
        }
        record({ kind: 'bcb', symbol: series, status: 200 });
        send(200, JSON.stringify(rows));
        return;
      }
      if (parsed.pathname === MOCK_TESOURO_PATH) {
        if (mode === 'fail') {
          record({ kind: 'tesouro', status: 503 });
          send(503, 'mock Tesouro is offline', 'text/plain; charset=utf-8');
          return;
        }
        record({ kind: 'tesouro', status: 200 });
        send(200, tesouroCsv(), 'text/csv; charset=utf-8');
        return;
      }
      record({ kind: 'other', status: 404 });
      send(404, '{"error":"not found"}');
    });
  });

  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
  });
  server.on('error', () => {});

  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, host, () => {
      server.removeListener('error', reject);
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to bind the mock market-data server'));
        return;
      }
      resolve(addr.port);
    });
  });
  server.unref();

  const url = `http://${host}:${port}`;
  return {
    host,
    port,
    url,
    tesouroUrl: `${url}${MOCK_TESOURO_PATH}`,
    requests,
    setMode: (next: MockMarketMode) => {
      mode = next;
    },
    get mode(): MockMarketMode {
      return mode;
    },
    clearRequests: () => {
      requests.length = 0;
    },
    close: async () => {
      if (closed) return;
      closed = true;
      for (const sock of Array.from(sockets)) sock.destroy();
      sockets.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
