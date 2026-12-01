-- =============================================================================
-- 0010_market_data_ledger.sql
-- Finance, part 2: real market data, the transactions ledger and the portfolio views. Owned by the
-- finance service.
--
-- 1. portfolio_assets: `provider_symbol` (market-data symbol, NULL = derived from symbol, class and
--    currency) and the bank fixed-income terms `fi_index` (cdi | ipca | prefixed), `fi_rate_pct`,
--    `fi_start_date`, `fi_maturity_date`.
-- 2. market_candles / market_series / market_events: OHLCV bars (daily for every symbol, 15-minute
--    bars for the last 60 days of held and watched assets), what was fetched when (also the BCB and
--    Tesouro feeds), and dividends / splits. Filled by the finance service's market-data worker
--    (Yahoo chart API, MARKET_DATA_URL).
-- 3. benchmark_rates: CDI (BCB SGS 12, % per business day) and IPCA (SGS 433, % per month, dated the
--    first day of the month).
-- 4. tesouro_prices: Tesouro Direto prices from Tesouro Transparente (TESOURO_PRICES_URL).
-- 5. portfolio_import_batches / portfolio_transactions: the ledger. Holdings of an asset with
--    transactions are recomputed from it (average cost); imported files are never stored, only
--    the parsed rows and the batch record.
--
-- Grants (see 0005): svc_finance writes the new tables, every service role reads them. The new
-- tables have UUID / natural keys, so there is no sequence to grant.
-- =============================================================================

-- 1. portfolio_assets ----------------------------------------------------------------
ALTER TABLE portfolio_assets
    ADD COLUMN provider_symbol TEXT NULL CHECK (provider_symbol IS NULL OR length(provider_symbol) BETWEEN 1 AND 64),
    ADD COLUMN fi_index TEXT NULL CHECK (fi_index IN ('cdi', 'ipca', 'prefixed')),
    ADD COLUMN fi_rate_pct NUMERIC(10,4) NULL CHECK (fi_rate_pct IS NULL OR (fi_rate_pct > -100 AND fi_rate_pct <= 1000)),
    ADD COLUMN fi_start_date DATE NULL,
    ADD COLUMN fi_maturity_date DATE NULL;

-- 2. market data ---------------------------------------------------------------------
CREATE TABLE market_candles (
    provider_symbol TEXT NOT NULL,
    interval TEXT NOT NULL CHECK (interval IN ('1d', '1h', '15m')),
    ts TIMESTAMPTZ NOT NULL,
    open NUMERIC NOT NULL,
    high NUMERIC NOT NULL,
    low NUMERIC NOT NULL,
    close NUMERIC NOT NULL,
    volume BIGINT NULL,
    PRIMARY KEY (provider_symbol, interval, ts)
);

CREATE TABLE market_series (
    provider_symbol TEXT NOT NULL,
    interval TEXT NOT NULL CHECK (interval IN ('1d', '1h', '15m', '1mo')),
    currency TEXT NULL,
    first_ts TIMESTAMPTZ NULL,
    last_ts TIMESTAMPTZ NULL,
    last_fetched_at TIMESTAMPTZ NULL,
    last_error TEXT NULL,
    PRIMARY KEY (provider_symbol, interval)
);

CREATE TABLE market_events (
    provider_symbol TEXT NOT NULL,
    ts TIMESTAMPTZ NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('dividend', 'split')),
    amount NUMERIC NULL,
    numerator NUMERIC NULL,
    denominator NUMERIC NULL,
    PRIMARY KEY (provider_symbol, ts, kind)
);

-- 3. benchmark rates -----------------------------------------------------------------
CREATE TABLE benchmark_rates (
    series TEXT NOT NULL CHECK (series IN ('cdi', 'ipca')),
    date DATE NOT NULL,
    rate_pct NUMERIC NOT NULL,
    PRIMARY KEY (series, date)
);

-- 4. Tesouro Direto prices -------------------------------------------------------------
CREATE TABLE tesouro_prices (
    title_type TEXT NOT NULL,
    maturity DATE NOT NULL,
    date DATE NOT NULL,
    pu_sell NUMERIC NULL,
    pu_buy NUMERIC NULL,
    rate_sell NUMERIC NULL,
    PRIMARY KEY (title_type, maturity, date)
);

CREATE INDEX idx_tesouro_prices_date ON tesouro_prices (date);

-- 5. the ledger ------------------------------------------------------------------------
CREATE TABLE portfolio_import_batches (
    id UUID PRIMARY KEY,
    filename TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('b3_negociacao', 'b3_movimentacao', 'template')),
    rows_total INTEGER NOT NULL DEFAULT 0,
    rows_imported INTEGER NOT NULL DEFAULT 0,
    rows_duplicate INTEGER NOT NULL DEFAULT 0,
    rows_skipped INTEGER NOT NULL DEFAULT 0,
    -- Assets the import created; undoing the batch removes those left without transactions.
    created_asset_ids UUID[] NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE portfolio_transactions (
    id UUID PRIMARY KEY,
    asset_id UUID NOT NULL REFERENCES portfolio_assets(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN (
        'buy', 'sell', 'dividend', 'jcp', 'split', 'bonus', 'fee', 'transfer_in', 'transfer_out'
    )),
    trade_date DATE NOT NULL,
    quantity NUMERIC(24,8) NOT NULL DEFAULT 0 CHECK (quantity >= 0),
    split_ratio NUMERIC(18,8) NULL CHECK (split_ratio IS NULL OR split_ratio > 0),
    price_cents BIGINT NULL CHECK (price_cents IS NULL OR price_cents >= 0),
    fees_cents BIGINT NOT NULL DEFAULT 0 CHECK (fees_cents >= 0),
    total_cents BIGINT NULL,
    currency TEXT NOT NULL CHECK (currency IN ('BRL', 'USD')),
    broker TEXT NULL,
    source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'b3_import', 'template_import')),
    import_batch_id UUID NULL REFERENCES portfolio_import_batches(id) ON DELETE SET NULL,
    -- Import dedupe key (hash of date, kind, ticker, quantity, price, institution, occurrence).
    external_ref TEXT NULL UNIQUE,
    notes TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_portfolio_transactions_asset ON portfolio_transactions (asset_id, trade_date);
CREATE INDEX idx_portfolio_transactions_batch ON portfolio_transactions (import_batch_id)
    WHERE import_batch_id IS NOT NULL;

-- Grants --------------------------------------------------------------------------
DO $grants$
DECLARE
    svc TEXT;
    role_name TEXT;
    tbl TEXT;
BEGIN
    FOREACH svc IN ARRAY ARRAY['platform', 'sync', 'todos', 'routines', 'goals', 'courses',
                               'finance', 'dashboards', 'servers', 'intelligence'] LOOP
        role_name := 'svc_' || svc;
        -- 0005 skips the roles when the migrating user lacks CREATEROLE.
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
            CONTINUE;
        END IF;
        FOREACH tbl IN ARRAY ARRAY['market_candles', 'market_series', 'market_events',
                                   'benchmark_rates', 'tesouro_prices',
                                   'portfolio_import_batches', 'portfolio_transactions'] LOOP
            -- Normally already granted by 0005's default privileges; explicit in case another
            -- user runs this migration.
            EXECUTE format('GRANT SELECT ON TABLE %I TO %I', tbl, role_name);
            IF svc = 'finance' THEN
                EXECUTE format('GRANT INSERT, UPDATE, DELETE ON TABLE %I TO %I', tbl, role_name);
            END IF;
        END LOOP;
    END LOOP;
END
$grants$;
