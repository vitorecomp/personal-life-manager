//! The market-data worker (finance service's background role; the monolith runs it too) and the
//! manual refresh behind `POST /api/finance/market/refresh` and `POST /api/finance/quotes/refresh`.
//!
//! Each pass, for every asset with market data plus IBOVESPA, the S&P 500 and USD/BRL:
//! - daily candles and dividends/splits: `range=max` the first time, then from a week before the
//!   last stored bar; the asset's current price and previous close (`quote_source = 'yahoo'`),
//!   the USD/BRL rate into `fx_rates_cache`;
//! - 15-minute candles for assets in the portfolio or watchlist, kept for 60 days (the 1D/7D
//!   charts);
//! - outside exchange hours a symbol is skipped, except for one pass after each close (B3
//!   10:00-18:00 America/Sao_Paulo, US 09:30-16:00 America/New_York; crypto always). A manual
//!   refresh ignores the hours.
//!
//! Once a day: CDI and IPCA from BCB (back to the earliest transaction or 10 years), Tesouro
//! Direto prices from Tesouro Transparente (streamed, only new dates kept after the first load).
//! Every pass revalues bank fixed income from its index. Changes are announced with
//! `SystemEvent::PortfolioUpdated` (the web refetches) and price alerts fire as before.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;
use std::time::Duration as StdDuration;

use chrono::{DateTime, Datelike, Duration, NaiveDate, TimeZone, Utc};
use futures::StreamExt;
use hermes_domain::error::ApiError;
use hermes_domain::events::SystemEvent;
use hermes_domain::finance::{AssetClass, PortfolioAsset};
use hermes_domain::portfolio::{MarketRefreshFailure, MarketRefreshResponse};
use rust_decimal::Decimal;
use tokio::task::JoinHandle;
use uuid::Uuid;

use super::market::{
    BCB_SERIES_CDI, BCB_SERIES_IPCA, MARKET_USER_AGENT, MarketThrottle, TESOURO_TIMEOUT,
    TesouroCsvParser, TesouroRow, YahooChart, fetch_bcb_series, fetch_yahoo_chart,
};
use super::symbols::{
    BENCHMARK_SYMBOLS, FX_USD_BRL_SYMBOL, SERIES_CDI, SERIES_IPCA, SERIES_TESOURO, TesouroKey,
    market_of, normalize_tesouro_title, parse_tesouro_name, provider_symbol_for, should_refresh,
    to_cents,
};
use crate::service::LifeOpsService;

/// One stored bar: `(ts, open, high, low, close, volume)`.
pub type Bar = (
    DateTime<Utc>,
    Decimal,
    Decimal,
    Decimal,
    Decimal,
    Option<i64>,
);

/// `(last_ts, last_fetched_at)` of a `market_series` row.
type SeriesRow = (Option<DateTime<Utc>>, Option<DateTime<Utc>>);

/// 15-minute candles are kept this long.
pub const INTRADAY_KEEP_DAYS: i64 = 60;
/// Daily refreshes re-read this much history (late corrections, the in-progress bar).
const DAILY_OVERLAP_DAYS: i64 = 7;
/// Rows per Tesouro insert.
const TESOURO_BATCH: usize = 2_000;

/// Shared state of the market-data client (one per service process).
#[derive(Debug, Default)]
pub struct MarketRuntime {
    pub throttle: MarketThrottle,
    /// One refresh at a time (worker pass, manual refresh, import backfill).
    pub refresh_lock: tokio::sync::Mutex<()>,
}

impl MarketRuntime {
    pub fn shared() -> Arc<Self> {
        Arc::new(Self::default())
    }

    /// Fast retries and spacing, for tests against a local mock server.
    pub fn for_tests() -> Arc<Self> {
        Arc::new(Self {
            throttle: MarketThrottle::new(
                2,
                StdDuration::from_millis(5),
                StdDuration::from_millis(20),
                3,
            ),
            refresh_lock: tokio::sync::Mutex::new(()),
        })
    }
}

/// One provider symbol to fetch and what it feeds.
#[derive(Debug, Clone, PartialEq)]
struct MarketTarget {
    provider_symbol: String,
    /// Assets priced from it.
    asset_ids: Vec<Uuid>,
    /// Keep 15-minute candles (portfolio and watchlist assets).
    intraday: bool,
}

#[derive(Debug, Clone, Default)]
struct SeriesState {
    last_ts: Option<DateTime<Utc>>,
    last_fetched_at: Option<DateTime<Utc>>,
}

/// Midnight UTC of the exchange-local date of a Yahoo timestamp (daily bars are keyed by date).
pub fn daily_key(ts: i64, gmtoffset: i64) -> DateTime<Utc> {
    let local = DateTime::<Utc>::from_timestamp(ts + gmtoffset, 0).unwrap_or_default();
    Utc.from_utc_datetime(&local.date_naive().and_hms_opt(0, 0, 0).unwrap_or_default())
}

fn midnight(date: NaiveDate) -> DateTime<Utc> {
    Utc.from_utc_datetime(&date.and_hms_opt(0, 0, 0).unwrap_or_default())
}

impl LifeOpsService {
    pub fn market_data_enabled(&self) -> bool {
        self.config.market_data_url.is_some()
    }

    /// Every provider symbol the worker keeps: assets with market data, benchmarks, USD/BRL.
    async fn market_targets(&self, only: Option<&[String]>) -> Result<Vec<MarketTarget>, ApiError> {
        let assets =
            sqlx::query_as::<_, PortfolioAsset>("SELECT * FROM portfolio_assets ORDER BY symbol")
                .fetch_all(&self.pool)
                .await?;
        let held: BTreeSet<Uuid> =
            sqlx::query_scalar("SELECT DISTINCT asset_id FROM portfolio_transactions")
                .fetch_all(&self.pool)
                .await?
                .into_iter()
                .collect();
        let mut targets: BTreeMap<String, MarketTarget> = BTreeMap::new();
        for asset in &assets {
            let Some(ps) = provider_symbol_for(
                &asset.symbol,
                asset.asset_class,
                asset.currency,
                asset.provider_symbol.as_deref(),
            ) else {
                continue;
            };
            if let Some(only) = only
                && !only
                    .iter()
                    .any(|s| s.eq_ignore_ascii_case(&ps) || s.eq_ignore_ascii_case(&asset.symbol))
            {
                continue;
            }
            let target = targets.entry(ps.clone()).or_insert(MarketTarget {
                provider_symbol: ps,
                asset_ids: Vec::new(),
                intraday: false,
            });
            target.asset_ids.push(asset.id);
            // Every asset row is either held or watched; closed positions (ledger, quantity 0)
            // only need daily data.
            target.intraday |= asset.in_portfolio || !held.contains(&asset.id);
        }
        for sym in BENCHMARK_SYMBOLS {
            if let Some(only) = only
                && !only.iter().any(|s| s.eq_ignore_ascii_case(sym))
            {
                continue;
            }
            targets.entry(sym.to_string()).or_insert(MarketTarget {
                provider_symbol: sym.to_string(),
                asset_ids: Vec::new(),
                intraday: false,
            });
        }
        Ok(targets.into_values().collect())
    }

    async fn series_state(&self, symbol: &str, interval: &str) -> Result<SeriesState, ApiError> {
        let row: Option<SeriesRow> = sqlx::query_as(
            "SELECT last_ts, last_fetched_at FROM market_series WHERE provider_symbol = $1 AND interval = $2",
        )
        .bind(symbol)
        .bind(interval)
        .fetch_optional(&self.pool)
        .await?;
        Ok(row
            .map(|(last_ts, last_fetched_at)| SeriesState {
                last_ts,
                last_fetched_at,
            })
            .unwrap_or_default())
    }

    #[allow(clippy::too_many_arguments)]
    async fn record_series(
        &self,
        symbol: &str,
        interval: &str,
        currency: Option<&str>,
        first_ts: Option<DateTime<Utc>>,
        last_ts: Option<DateTime<Utc>>,
        error: Option<&str>,
    ) -> Result<(), ApiError> {
        sqlx::query(
            r#"
            INSERT INTO market_series (provider_symbol, interval, currency, first_ts, last_ts, last_fetched_at, last_error)
            VALUES ($1, $2, $3, $4, $5, NOW(), $6)
            ON CONFLICT (provider_symbol, interval) DO UPDATE SET
                currency = COALESCE(EXCLUDED.currency, market_series.currency),
                first_ts = LEAST(market_series.first_ts, EXCLUDED.first_ts),
                last_ts = GREATEST(market_series.last_ts, EXCLUDED.last_ts),
                last_fetched_at = NOW(),
                last_error = EXCLUDED.last_error
            "#,
        )
        .bind(symbol)
        .bind(interval)
        .bind(currency)
        .bind(first_ts)
        .bind(last_ts)
        .bind(error)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Upserts bars (`ts` already keyed: daily bars by date, intraday raw).
    async fn store_candles(
        &self,
        symbol: &str,
        interval: &str,
        bars: &[Bar],
    ) -> Result<(), ApiError> {
        for chunk in bars.chunks(5_000) {
            let ts: Vec<DateTime<Utc>> = chunk.iter().map(|b| b.0).collect();
            let open: Vec<Decimal> = chunk.iter().map(|b| b.1).collect();
            let high: Vec<Decimal> = chunk.iter().map(|b| b.2).collect();
            let low: Vec<Decimal> = chunk.iter().map(|b| b.3).collect();
            let close: Vec<Decimal> = chunk.iter().map(|b| b.4).collect();
            let volume: Vec<Option<i64>> = chunk.iter().map(|b| b.5).collect();
            sqlx::query(
                r#"
                INSERT INTO market_candles (provider_symbol, interval, ts, open, high, low, close, volume)
                SELECT $1, $2, u.ts, u.open, u.high, u.low, u.close, u.volume
                FROM UNNEST($3::timestamptz[], $4::numeric[], $5::numeric[], $6::numeric[], $7::numeric[], $8::int8[])
                    AS u(ts, open, high, low, close, volume)
                ON CONFLICT (provider_symbol, interval, ts) DO UPDATE SET
                    open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low,
                    close = EXCLUDED.close, volume = EXCLUDED.volume
                "#,
            )
            .bind(symbol)
            .bind(interval)
            .bind(&ts)
            .bind(&open)
            .bind(&high)
            .bind(&low)
            .bind(&close)
            .bind(&volume)
            .execute(&self.pool)
            .await?;
        }
        Ok(())
    }

    async fn store_events(&self, symbol: &str, chart: &YahooChart) -> Result<(), ApiError> {
        for (ts, amount) in &chart.dividends {
            sqlx::query(
                "INSERT INTO market_events (provider_symbol, ts, kind, amount) VALUES ($1, $2, 'dividend', $3) \
                 ON CONFLICT (provider_symbol, ts, kind) DO UPDATE SET amount = EXCLUDED.amount",
            )
            .bind(symbol)
            .bind(daily_key(*ts, chart.gmtoffset))
            .bind(amount)
            .execute(&self.pool)
            .await?;
        }
        for (ts, num, den) in &chart.splits {
            sqlx::query(
                "INSERT INTO market_events (provider_symbol, ts, kind, numerator, denominator) \
                 VALUES ($1, $2, 'split', $3, $4) \
                 ON CONFLICT (provider_symbol, ts, kind) DO UPDATE SET numerator = EXCLUDED.numerator, \
                 denominator = EXCLUDED.denominator",
            )
            .bind(symbol)
            .bind(daily_key(*ts, chart.gmtoffset))
            .bind(num)
            .bind(den)
            .execute(&self.pool)
            .await?;
        }
        Ok(())
    }

    /// Fetches one symbol (daily + events, then intraday). `Ok(false)`: skipped (market hours).
    async fn refresh_market_symbol(
        &self,
        base: &str,
        target: &MarketTarget,
        force: bool,
        now: DateTime<Utc>,
    ) -> Result<bool, String> {
        let sym = target.provider_symbol.as_str();
        let daily = self
            .series_state(sym, "1d")
            .await
            .map_err(|e| e.to_string())?;
        if !force && !should_refresh(market_of(sym), now, daily.last_fetched_at) {
            return Ok(false);
        }
        let mut params: Vec<(&str, String)> = vec![
            ("interval", "1d".to_string()),
            ("events", "div,split".to_string()),
            ("includePrePost", "false".to_string()),
        ];
        match daily.last_ts {
            Some(last) => {
                params.push((
                    "period1",
                    (last - Duration::days(DAILY_OVERLAP_DAYS))
                        .timestamp()
                        .to_string(),
                ));
                params.push(("period2", (now + Duration::days(1)).timestamp().to_string()));
            }
            None => params.push(("range", "max".to_string())),
        }
        let mut result =
            fetch_yahoo_chart(&self.http_client, &self.market.throttle, base, sym, &params).await;
        // `range=max` can come back with coarser bars (e.g. 3mo): ask for the period explicitly.
        if daily.last_ts.is_none()
            && let Ok(chart) = &result
            && chart.granularity.as_deref().is_some_and(|g| g != "1d")
        {
            params.retain(|(k, _)| *k != "range");
            params.push(("period1", "0".to_string()));
            params.push(("period2", (now + Duration::days(1)).timestamp().to_string()));
            result =
                fetch_yahoo_chart(&self.http_client, &self.market.throttle, base, sym, &params)
                    .await;
        }
        let chart = match result {
            Ok(chart) => chart,
            Err(e) => {
                let _ = self
                    .record_series(sym, "1d", None, None, None, Some(&e))
                    .await;
                return Err(e);
            }
        };
        let mut by_day: BTreeMap<DateTime<Utc>, Bar> = BTreeMap::new();
        for bar in &chart.bars {
            let key = daily_key(bar.ts, chart.gmtoffset);
            by_day.insert(
                key,
                (key, bar.open, bar.high, bar.low, bar.close, bar.volume),
            );
        }
        let bars: Vec<_> = by_day.into_values().collect();
        self.store_candles(sym, "1d", &bars)
            .await
            .map_err(|e| e.to_string())?;
        self.store_events(sym, &chart)
            .await
            .map_err(|e| e.to_string())?;
        self.record_series(
            sym,
            "1d",
            chart.currency.as_deref(),
            bars.first().map(|b| b.0),
            bars.last().map(|b| b.0),
            None,
        )
        .await
        .map_err(|e| e.to_string())?;

        // Current price and previous close.
        let price = chart
            .regular_market_price
            .or_else(|| bars.last().map(|b| b.4))
            .filter(|p| *p > Decimal::ZERO);
        if let Some(price) = price {
            let session_day = chart
                .regular_market_time
                .map(|t| daily_key(t, chart.gmtoffset))
                .or_else(|| bars.last().map(|b| b.0));
            let previous = match chart.previous_close {
                Some(p) => Some(p),
                None => match session_day {
                    Some(day) => sqlx::query_scalar::<_, Decimal>(
                        "SELECT close FROM market_candles WHERE provider_symbol = $1 AND interval = '1d' \
                         AND ts < $2 ORDER BY ts DESC LIMIT 1",
                    )
                    .bind(sym)
                    .bind(day)
                    .fetch_optional(&self.pool)
                    .await
                    .map_err(|e| e.to_string())?,
                    None => None,
                },
            };
            if !target.asset_ids.is_empty() {
                sqlx::query(
                    "UPDATE portfolio_assets SET current_price_cents = $2, previous_close_cents = $3, \
                     quote_source = 'yahoo', last_quote_at = NOW(), updated_at = NOW() WHERE id = ANY($1)",
                )
                .bind(&target.asset_ids)
                .bind(to_cents(price))
                .bind(previous.map(to_cents))
                .execute(&self.pool)
                .await
                .map_err(|e| e.to_string())?;
            }
            if sym == FX_USD_BRL_SYMBOL {
                let usd_brl = price.round_dp(6);
                let brl_usd = (Decimal::ONE / price).round_dp(6);
                sqlx::query(
                    r#"
                    INSERT INTO fx_rates_cache (pair, rate, source, fetched_at)
                    VALUES ('USD_BRL', $1, 'yahoo', NOW()), ('BRL_USD', $2, 'yahoo', NOW())
                    ON CONFLICT (pair) DO UPDATE SET rate = EXCLUDED.rate, source = EXCLUDED.source,
                        fetched_at = NOW()
                    "#,
                )
                .bind(usd_brl)
                .bind(brl_usd)
                .execute(&self.pool)
                .await
                .map_err(|e| e.to_string())?;
            }
        }

        if target.intraday {
            self.refresh_intraday(base, sym, now).await?;
        }
        Ok(true)
    }

    async fn refresh_intraday(
        &self,
        base: &str,
        sym: &str,
        now: DateTime<Utc>,
    ) -> Result<(), String> {
        let state = self
            .series_state(sym, "15m")
            .await
            .map_err(|e| e.to_string())?;
        let mut params: Vec<(&str, String)> = vec![
            ("interval", "15m".to_string()),
            ("includePrePost", "false".to_string()),
        ];
        match state
            .last_ts
            .filter(|t| *t > now - Duration::days(INTRADAY_KEEP_DAYS - 1))
        {
            Some(last) => {
                params.push((
                    "period1",
                    (last - Duration::hours(1)).timestamp().to_string(),
                ));
                params.push(("period2", now.timestamp().to_string()));
            }
            None => params.push(("range", format!("{INTRADAY_KEEP_DAYS}d"))),
        }
        let chart =
            match fetch_yahoo_chart(&self.http_client, &self.market.throttle, base, sym, &params)
                .await
            {
                Ok(chart) => chart,
                Err(e) => {
                    let _ = self
                        .record_series(sym, "15m", None, None, None, Some(&e))
                        .await;
                    return Err(format!("15m: {e}"));
                }
            };
        let bars: Vec<_> = chart
            .bars
            .iter()
            .filter_map(|b| {
                let ts = DateTime::<Utc>::from_timestamp(b.ts, 0)?;
                Some((ts, b.open, b.high, b.low, b.close, b.volume))
            })
            .collect();
        self.store_candles(sym, "15m", &bars)
            .await
            .map_err(|e| e.to_string())?;
        sqlx::query(
            "DELETE FROM market_candles WHERE provider_symbol = $1 AND interval = '15m' AND ts < $2",
        )
        .bind(sym)
        .bind(now - Duration::days(INTRADAY_KEEP_DAYS))
        .execute(&self.pool)
        .await
        .map_err(|e| e.to_string())?;
        self.record_series(
            sym,
            "15m",
            chart.currency.as_deref(),
            bars.first().map(|b| b.0),
            bars.last().map(|b| b.0),
            None,
        )
        .await
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Yahoo part of a pass: `(fetched symbols, failures)`.
    async fn refresh_yahoo(
        &self,
        only: Option<&[String]>,
        force: bool,
    ) -> Result<(Vec<String>, Vec<MarketRefreshFailure>), ApiError> {
        let Some(base) = self.config.market_data_url.clone() else {
            return Ok((Vec::new(), Vec::new()));
        };
        let targets = self.market_targets(only).await?;
        let now = Utc::now();
        let results: Vec<(String, Result<bool, String>)> = futures::stream::iter(targets)
            .map(|target| {
                let base = base.clone();
                async move {
                    let res = self.refresh_market_symbol(&base, &target, force, now).await;
                    (target.provider_symbol, res)
                }
            })
            .buffer_unordered(2)
            .collect()
            .await;
        let mut fetched = Vec::new();
        let mut failed = Vec::new();
        for (symbol, res) in results {
            match res {
                Ok(true) => fetched.push(symbol),
                Ok(false) => {}
                Err(error) => {
                    tracing::warn!("market data: {symbol}: {error}");
                    failed.push(MarketRefreshFailure { symbol, error });
                }
            }
        }
        fetched.sort();
        failed.sort_by(|a, b| a.symbol.cmp(&b.symbol));
        Ok((fetched, failed))
    }

    /// Fetches now, ignoring exchange hours (`symbols`: app or provider symbols; `None` = all).
    /// Also runs the daily BCB / Tesouro passes when due and revalues fixed income.
    pub async fn refresh_market_data(
        &self,
        symbols: Option<Vec<String>>,
    ) -> Result<MarketRefreshResponse, ApiError> {
        if !self.market_data_enabled() {
            return Err(ApiError::bad_request(
                "market data is disabled (MARKET_DATA_URL is unset)",
            ));
        }
        let _guard = self.market.refresh_lock.lock().await;
        let only = symbols.filter(|s| !s.is_empty());
        let (fetched, failed) = self.refresh_yahoo(only.as_deref(), true).await?;
        if only.is_none() {
            self.refresh_daily_feeds(false).await;
        }
        self.reprice_tesouro_titles().await;
        let revalued = self.revalue_fixed_income().await.unwrap_or_else(|e| {
            tracing::warn!("fixed income revaluation failed: {e}");
            Vec::new()
        });
        self.after_market_refresh(&fetched, &revalued).await?;
        Ok(MarketRefreshResponse {
            refreshed: fetched.len(),
            failed,
            as_of: Utc::now(),
        })
    }

    /// One worker pass (exchange hours respected).
    pub async fn market_tick(&self) {
        let _guard = self.market.refresh_lock.lock().await;
        let fetched = match self.refresh_yahoo(None, false).await {
            Ok((fetched, _)) => fetched,
            Err(e) => {
                tracing::warn!("market data pass failed: {e}");
                Vec::new()
            }
        };
        let daily_changed = self.refresh_daily_feeds(false).await;
        self.reprice_tesouro_titles().await;
        let revalued = self.revalue_fixed_income().await.unwrap_or_else(|e| {
            tracing::warn!("fixed income revaluation failed: {e}");
            Vec::new()
        });
        if (!fetched.is_empty() || daily_changed || !revalued.is_empty())
            && let Err(e) = self.after_market_refresh(&fetched, &revalued).await
        {
            tracing::warn!("market data: post-refresh steps failed: {e}");
        }
    }

    /// Price alerts, the `PortfolioUpdated` event and goal rollups after new prices.
    async fn after_market_refresh(
        &self,
        fetched: &[String],
        revalued: &[String],
    ) -> Result<(), ApiError> {
        let assets =
            sqlx::query_as::<_, PortfolioAsset>("SELECT * FROM portfolio_assets ORDER BY symbol")
                .fetch_all(&self.pool)
                .await?;
        let fetched_set: BTreeSet<&str> = fetched.iter().map(String::as_str).collect();
        let mut symbols: BTreeSet<String> = revalued.iter().cloned().collect();
        for asset in &assets {
            let ps = provider_symbol_for(
                &asset.symbol,
                asset.asset_class,
                asset.currency,
                asset.provider_symbol.as_deref(),
            );
            if ps.as_deref().is_some_and(|p| fetched_set.contains(p)) {
                self.check_and_emit_price_alert(asset);
                symbols.insert(asset.symbol.clone());
            }
        }
        for sym in fetched {
            if BENCHMARK_SYMBOLS.contains(&sym.as_str()) {
                symbols.insert(sym.clone());
            }
        }
        self.emit_event(SystemEvent::PortfolioUpdated {
            reason: "market_refresh".to_string(),
            symbols: symbols.into_iter().collect(),
            timestamp: Utc::now(),
        });
        self.recalculate_linked_finance_goals();
        Ok(())
    }

    /// Queues a history backfill for symbols an import just created (runs after the import's
    /// response; no-op when market data is disabled).
    pub fn spawn_market_backfill(&self, symbols: Vec<String>) {
        if !self.market_data_enabled() || symbols.is_empty() {
            return;
        }
        let svc = self.clone();
        tokio::spawn(async move {
            if let Err(e) = svc.refresh_market_data(Some(symbols)).await {
                tracing::warn!("market data backfill failed: {e}");
            }
        });
    }

    /// Fetches a symbol's history at once when it has none yet (a new asset, a changed symbol or
    /// the first trade of one), instead of leaving its charts empty until the next worker pass.
    /// A no-op when market data is off or the symbol has no market data (fixed income, cash).
    pub fn backfill_if_missing(&self, symbol: &str) {
        if !self.market_data_enabled() {
            return;
        }
        let svc = self.clone();
        let symbol = symbol.to_string();
        tokio::spawn(async move {
            let only = [symbol.clone()];
            let targets = match svc.market_targets(Some(&only)).await {
                Ok(targets) => targets,
                Err(e) => {
                    tracing::warn!("market data backfill for {symbol}: {e}");
                    return;
                }
            };
            let mut missing = false;
            for target in &targets {
                match svc.series_state(&target.provider_symbol, "1d").await {
                    Ok(state) if state.last_fetched_at.is_some() => {}
                    Ok(_) => missing = true,
                    Err(e) => {
                        tracing::warn!("market data backfill for {symbol}: {e}");
                        return;
                    }
                }
            }
            if missing && let Err(e) = svc.refresh_market_data(Some(vec![symbol.clone()])).await {
                tracing::warn!("market data backfill for {symbol} failed: {e}");
            }
        });
    }

    // =========================================================================
    // Daily feeds: BCB (CDI, IPCA) and Tesouro Direto
    // =========================================================================

    /// Runs the BCB and Tesouro passes that are due (once per day; `force` ignores that).
    /// Returns whether anything was stored.
    pub async fn refresh_daily_feeds(&self, force: bool) -> bool {
        let mut changed = false;
        for (key, code, series) in [
            (SERIES_CDI, BCB_SERIES_CDI, "cdi"),
            (SERIES_IPCA, BCB_SERIES_IPCA, "ipca"),
        ] {
            match self.refresh_bcb_series(key, code, series, force).await {
                Ok(n) => changed |= n > 0,
                Err(e) => tracing::warn!("BCB {series}: {e}"),
            }
        }
        match self.refresh_tesouro(force).await {
            Ok(n) => changed |= n > 0,
            Err(e) => tracing::warn!("Tesouro prices: {e}"),
        }
        changed
    }

    async fn due_today(&self, key: &str, interval: &str, force: bool) -> Result<bool, ApiError> {
        if force {
            return Ok(true);
        }
        let state = self.series_state(key, interval).await?;
        Ok(state
            .last_fetched_at
            .is_none_or(|t| t.date_naive() < Utc::now().date_naive()))
    }

    /// Fetches the missing days of a BCB series; returns the rows stored.
    pub async fn refresh_bcb_series(
        &self,
        key: &str,
        code: u32,
        series: &str,
        force: bool,
    ) -> Result<usize, String> {
        let Some(base) = self.config.bcb_sgs_url.clone() else {
            return Ok(0);
        };
        let interval = if series == "ipca" { "1mo" } else { "1d" };
        if !self
            .due_today(key, interval, force)
            .await
            .map_err(|e| e.to_string())?
        {
            return Ok(0);
        }
        let today = Utc::now().date_naive();
        let earliest_tx: Option<NaiveDate> =
            sqlx::query_scalar("SELECT MIN(trade_date) FROM portfolio_transactions")
                .fetch_one(&self.pool)
                .await
                .map_err(|e| e.to_string())?;
        let ten_years = today - Duration::days(3_653);
        let wanted_start = earliest_tx.map_or(ten_years, |d| d.min(ten_years));
        let (min_stored, max_stored): (Option<NaiveDate>, Option<NaiveDate>) =
            sqlx::query_as("SELECT MIN(date), MAX(date) FROM benchmark_rates WHERE series = $1")
                .bind(series)
                .fetch_one(&self.pool)
                .await
                .map_err(|e| e.to_string())?;
        // IPCA is monthly and revised: re-read two months.
        let overlap = if series == "ipca" { 62 } else { 5 };
        let mut windows = Vec::new();
        match (min_stored, max_stored) {
            (Some(min), Some(max)) => {
                if wanted_start < min - Duration::days(overlap) {
                    windows.push((wanted_start, min));
                }
                windows.push((max - Duration::days(overlap), today));
            }
            _ => windows.push((wanted_start, today)),
        }
        let mut rows = Vec::new();
        for (from, to) in windows {
            match fetch_bcb_series(&self.http_client, &base, code, from, to).await {
                Ok(mut chunk) => rows.append(&mut chunk),
                Err(e) => {
                    let _ = self
                        .record_series(key, interval, Some("BRL"), None, None, Some(&e))
                        .await;
                    return Err(e);
                }
            }
        }
        let rows: Vec<(NaiveDate, Decimal)> = if series == "ipca" {
            // Monthly series: key by the first day of the month.
            rows.into_iter()
                .filter_map(|(d, v)| Some((d.with_day0(0)?, v)))
                .collect()
        } else {
            rows
        };
        let dates: Vec<NaiveDate> = rows.iter().map(|r| r.0).collect();
        let rates: Vec<Decimal> = rows.iter().map(|r| r.1).collect();
        if !rows.is_empty() {
            sqlx::query(
                r#"
                INSERT INTO benchmark_rates (series, date, rate_pct)
                SELECT $1, u.date, u.rate FROM UNNEST($2::date[], $3::numeric[]) AS u(date, rate)
                ON CONFLICT (series, date) DO UPDATE SET rate_pct = EXCLUDED.rate_pct
                "#,
            )
            .bind(series)
            .bind(&dates)
            .bind(&rates)
            .execute(&self.pool)
            .await
            .map_err(|e| e.to_string())?;
        }
        self.record_series(
            key,
            interval,
            Some("BRL"),
            dates.first().map(|d| midnight(*d)),
            dates.last().map(|d| midnight(*d)),
            None,
        )
        .await
        .map_err(|e| e.to_string())?;
        Ok(rows.len())
    }

    /// Downloads the Tesouro Direto price file (streamed) and stores the new dates; returns the
    /// rows stored.
    pub async fn refresh_tesouro(&self, force: bool) -> Result<usize, String> {
        let Some(url) = self.config.tesouro_prices_url.clone() else {
            return Ok(0);
        };
        if !self
            .due_today(SERIES_TESOURO, "1d", force)
            .await
            .map_err(|e| e.to_string())?
        {
            return Ok(0);
        }
        let max_date: Option<NaiveDate> =
            sqlx::query_scalar("SELECT MAX(date) FROM tesouro_prices")
                .fetch_one(&self.pool)
                .await
                .map_err(|e| e.to_string())?;
        let keep_from = max_date.map(|d| d - Duration::days(3));
        let result: Result<(usize, Option<NaiveDate>, Option<NaiveDate>), String> = async {
            let mut resp = self
                .http_client
                .get(&url)
                .header(reqwest::header::USER_AGENT, MARKET_USER_AGENT)
                .timeout(TESOURO_TIMEOUT)
                .send()
                .await
                .map_err(|e| format!("request failed: {e}"))?;
            if !resp.status().is_success() {
                return Err(format!("HTTP {}", resp.status().as_u16()));
            }
            let mut parser = TesouroCsvParser::default();
            let mut pending: Vec<TesouroRow> = Vec::new();
            let mut stored = 0usize;
            let (mut first, mut last): (Option<NaiveDate>, Option<NaiveDate>) = (None, None);
            loop {
                let chunk = resp
                    .chunk()
                    .await
                    .map_err(|e| format!("download failed: {e}"))?;
                let done = chunk.is_none();
                match chunk {
                    Some(bytes) => parser.feed(&bytes, &mut pending),
                    None => parser.finish(&mut pending),
                }
                pending.retain(|r| keep_from.is_none_or(|k| r.date >= k));
                if pending.len() >= TESOURO_BATCH || (done && !pending.is_empty()) {
                    for r in &pending {
                        first = Some(first.map_or(r.date, |f| f.min(r.date)));
                        last = Some(last.map_or(r.date, |l| l.max(r.date)));
                    }
                    stored += self.store_tesouro_rows(&pending).await?;
                    pending.clear();
                }
                if done {
                    break;
                }
            }
            if parser.rejected > 1 {
                tracing::debug!("Tesouro prices: {} unreadable line(s)", parser.rejected);
            }
            Ok((stored, first, last))
        }
        .await;
        match result {
            Ok((stored, first, last)) => {
                self.record_series(
                    SERIES_TESOURO,
                    "1d",
                    Some("BRL"),
                    first.map(midnight),
                    last.map(midnight),
                    None,
                )
                .await
                .map_err(|e| e.to_string())?;
                self.reprice_tesouro_assets()
                    .await
                    .map_err(|e| e.to_string())?;
                Ok(stored)
            }
            Err(e) => {
                let _ = self
                    .record_series(SERIES_TESOURO, "1d", Some("BRL"), None, None, Some(&e))
                    .await;
                Err(e)
            }
        }
    }

    async fn store_tesouro_rows(&self, rows: &[TesouroRow]) -> Result<usize, String> {
        // One row per key within a batch (the file has no duplicates, but be safe for UNNEST).
        let mut unique: BTreeMap<(String, NaiveDate, NaiveDate), &TesouroRow> = BTreeMap::new();
        for r in rows {
            unique.insert((r.title_type.clone(), r.maturity, r.date), r);
        }
        let rows: Vec<&TesouroRow> = unique.into_values().collect();
        let titles: Vec<String> = rows.iter().map(|r| r.title_type.clone()).collect();
        let maturities: Vec<NaiveDate> = rows.iter().map(|r| r.maturity).collect();
        let dates: Vec<NaiveDate> = rows.iter().map(|r| r.date).collect();
        let sells: Vec<Option<Decimal>> = rows.iter().map(|r| r.pu_sell).collect();
        let buys: Vec<Option<Decimal>> = rows.iter().map(|r| r.pu_buy).collect();
        let rates: Vec<Option<Decimal>> = rows.iter().map(|r| r.rate_sell).collect();
        sqlx::query(
            r#"
            INSERT INTO tesouro_prices (title_type, maturity, date, pu_sell, pu_buy, rate_sell)
            SELECT * FROM UNNEST($1::text[], $2::date[], $3::date[], $4::numeric[], $5::numeric[], $6::numeric[])
            ON CONFLICT (title_type, maturity, date) DO UPDATE SET
                pu_sell = EXCLUDED.pu_sell, pu_buy = EXCLUDED.pu_buy, rate_sell = EXCLUDED.rate_sell
            "#,
        )
        .bind(&titles)
        .bind(&maturities)
        .bind(&dates)
        .bind(&sells)
        .bind(&buys)
        .bind(&rates)
        .execute(&self.pool)
        .await
        .map_err(|e| e.to_string())?;
        Ok(rows.len())
    }

    /// The Tesouro title (`title_type`, maturity) each asset maps to, by type and maturity year
    /// (exact date when the asset's name gives one).
    pub(crate) async fn tesouro_matches(
        &self,
        assets: &[PortfolioAsset],
    ) -> Result<HashMap<Uuid, (String, NaiveDate)>, ApiError> {
        let candidates: Vec<(&PortfolioAsset, TesouroKey)> = assets
            .iter()
            .filter(|a| {
                matches!(a.asset_class, AssetClass::BrFixedIncome | AssetClass::Cash)
                    || a.symbol.starts_with("TESOURO")
            })
            .filter_map(|a| {
                parse_tesouro_name(&a.symbol)
                    .or_else(|| parse_tesouro_name(&a.name))
                    .map(|k| (a, k))
            })
            .collect();
        if candidates.is_empty() {
            return Ok(HashMap::new());
        }
        let titles: Vec<(String, NaiveDate)> =
            sqlx::query_as("SELECT DISTINCT title_type, maturity FROM tesouro_prices")
                .fetch_all(&self.pool)
                .await?;
        let mut out = HashMap::new();
        for (asset, key) in candidates {
            let found = titles.iter().find(|(title, maturity)| {
                normalize_tesouro_title(title) == key.title
                    && match key.maturity_date {
                        Some(d) => *maturity == d,
                        None => chrono::Datelike::year(maturity) == key.maturity_year,
                    }
            });
            if let Some((title, maturity)) = found {
                out.insert(asset.id, (title.clone(), *maturity));
            }
        }
        Ok(out)
    }

    /// Sets matched Tesouro assets' price to the latest PU Venda (redemption value).
    /// Prices Tesouro titles from the stored rows on every pass: the file is read once a day, and
    /// titles added since (an import, a new asset) would otherwise keep their cost until tomorrow.
    async fn reprice_tesouro_titles(&self) {
        if self.config.tesouro_prices_url.is_none() {
            return;
        }
        if let Err(e) = self.reprice_tesouro_assets().await {
            tracing::warn!("Tesouro repricing failed: {e}");
        }
    }

    async fn reprice_tesouro_assets(&self) -> Result<(), ApiError> {
        let assets = sqlx::query_as::<_, PortfolioAsset>("SELECT * FROM portfolio_assets")
            .fetch_all(&self.pool)
            .await?;
        for (asset_id, (title, maturity)) in self.tesouro_matches(&assets).await? {
            let latest: Vec<Decimal> = sqlx::query_scalar(
                "SELECT pu_sell FROM tesouro_prices WHERE title_type = $1 AND maturity = $2 \
                 AND pu_sell IS NOT NULL ORDER BY date DESC LIMIT 2",
            )
            .bind(&title)
            .bind(maturity)
            .fetch_all(&self.pool)
            .await?;
            if let Some(price) = latest.first() {
                sqlx::query(
                    "UPDATE portfolio_assets SET current_price_cents = $2, previous_close_cents = $3, \
                     quote_source = 'tesouro', last_quote_at = NOW(), updated_at = NOW() WHERE id = $1",
                )
                .bind(asset_id)
                .bind(to_cents(*price))
                .bind(latest.get(1).map(|p| to_cents(*p)))
                .execute(&self.pool)
                .await?;
            }
        }
        Ok(())
    }
}

/// Starts the market-data worker: a pass at startup, then every `MARKET_REFRESH_SECS`.
pub fn spawn_market_data_worker(svc: LifeOpsService) -> JoinHandle<()> {
    tokio::spawn(async move {
        let feeds: Vec<&str> = [
            svc.config
                .market_data_url
                .as_ref()
                .map(|_| "Yahoo chart API"),
            svc.config
                .bcb_sgs_url
                .as_ref()
                .map(|_| "BCB SGS (CDI, IPCA)"),
            svc.config
                .tesouro_prices_url
                .as_ref()
                .map(|_| "Tesouro Transparente"),
        ]
        .into_iter()
        .flatten()
        .collect();
        if feeds.is_empty() {
            tracing::info!(
                "market data: off (MARKET_DATA_URL, BCB_SGS_URL and TESOURO_PRICES_URL are unset)"
            );
        } else {
            tracing::info!(
                "market data: {} every {}s",
                feeds.join(", "),
                svc.config.market_refresh_secs
            );
        }
        let mut ticker =
            tokio::time::interval(StdDuration::from_secs(svc.config.market_refresh_secs));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            ticker.tick().await;
            svc.market_tick().await;
        }
    })
}

/// Integer cents of a decimal price (for tests).
#[cfg(test)]
fn cents_of(d: Decimal) -> i64 {
    use rust_decimal::prelude::ToPrimitive;
    d.round().to_i64().unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn daily_bars_are_keyed_by_exchange_local_date() {
        // 2024-01-02 13:00 UTC with UTC-3 -> 2024-01-02.
        let key = daily_key(1_704_200_400, -10_800);
        assert_eq!(
            key.date_naive(),
            NaiveDate::from_ymd_opt(2024, 1, 2).unwrap()
        );
        assert_eq!(key.timestamp() % 86_400, 0);
        // 23:30 local on the 2nd (02:30 UTC on the 3rd) stays the 2nd.
        let late = Utc
            .with_ymd_and_hms(2024, 1, 3, 2, 30, 0)
            .unwrap()
            .timestamp();
        assert_eq!(
            daily_key(late, -10_800).date_naive(),
            NaiveDate::from_ymd_opt(2024, 1, 2).unwrap()
        );
        assert_eq!(cents_of(Decimal::new(1234, 0)), 1234);
    }
}
