//! Finance, part 2: market data (Yahoo chart candles, BCB benchmark rates, Tesouro Direto prices),
//! the transactions ledger (manual entries and file imports) and the portfolio views built on them
//! (positions, value history with benchmarks, allocation history).
//!
//! Money is integer cents of the stated currency; quantities are decimal strings; market candle
//! prices (`/api/finance/market/candles`) are plain numbers in the asset's currency.

use std::collections::BTreeMap;

use chrono::{DateTime, NaiveDate, Utc};
use rust_decimal::Decimal;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::finance::{AssetClass, CurrencyCode};

/// How a bank fixed-income asset (CDB, LCI, LCA) grows: a percentage of CDI, IPCA plus a real
/// rate, or a fixed annual rate.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema, sqlx::Type,
)]
#[sqlx(type_name = "TEXT", rename_all = "snake_case")]
#[serde(rename_all = "snake_case")]
pub enum FixedIncomeIndex {
    /// `fi_rate_pct` = % of CDI (e.g. 110).
    Cdi,
    /// IPCA + `fi_rate_pct` % a.a.
    Ipca,
    /// `fi_rate_pct` % a.a.
    Prefixed,
}

// =============================================================================
// Market data
// =============================================================================

/// One OHLCV bar. `t` is unix seconds (daily bars: 00:00 UTC of the exchange-local date).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct MarketCandle {
    pub t: i64,
    pub o: f64,
    pub h: f64,
    pub l: f64,
    pub c: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub v: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum MarketEventKind {
    Dividend,
    Split,
}

/// A dividend (`amount` per share, asset currency) or a split (`ratio` = numerator / denominator,
/// e.g. 2 for a 2:1 split, 0.1 for a 1:10 reverse split).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct MarketEvent {
    pub t: i64,
    pub kind: MarketEventKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub amount: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ratio: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub numerator: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub denominator: Option<f64>,
}

/// `GET /api/finance/market/candles`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct MarketCandlesResponse {
    /// The symbol asked for (an app symbol such as `PETR4`, or a provider symbol such as `^BVSP`).
    pub symbol: String,
    /// The provider symbol the data belongs to (`PETR4.SA`, `BTC-BRL`, `^BVSP`, `BRL=X`;
    /// `TESOURO:<title>:<maturity>` for Tesouro Direto titles).
    pub provider_symbol: Option<String>,
    pub currency: Option<CurrencyCode>,
    /// `15m`, `1d` or `1wk` (weekly bars are aggregated from the daily ones).
    pub interval: String,
    pub range: String,
    pub candles: Vec<MarketCandle>,
    pub events: Vec<MarketEvent>,
    /// `yahoo`, `tesouro`, or `none` when nothing is stored for the symbol.
    pub source: String,
    pub as_of: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct MarketRefreshRequest {
    /// App or provider symbols; absent = every asset, benchmark and the USD/BRL rate.
    #[serde(default)]
    pub symbols: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct MarketRefreshFailure {
    pub symbol: String,
    pub error: String,
}

/// `POST /api/finance/market/refresh`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct MarketRefreshResponse {
    /// How many provider symbols were fetched successfully.
    pub refreshed: usize,
    pub failed: Vec<MarketRefreshFailure>,
    pub as_of: DateTime<Utc>,
}

// =============================================================================
// Transactions ledger
// =============================================================================

#[derive(
    Debug,
    Clone,
    Copy,
    PartialEq,
    Eq,
    Hash,
    Serialize,
    Deserialize,
    ToSchema,
    JsonSchema,
    sqlx::Type,
)]
#[sqlx(type_name = "TEXT", rename_all = "snake_case")]
#[serde(rename_all = "snake_case")]
pub enum TransactionKind {
    Buy,
    Sell,
    Dividend,
    Jcp,
    Split,
    Bonus,
    Fee,
    TransferIn,
    TransferOut,
}

impl TransactionKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Buy => "buy",
            Self::Sell => "sell",
            Self::Dividend => "dividend",
            Self::Jcp => "jcp",
            Self::Split => "split",
            Self::Bonus => "bonus",
            Self::Fee => "fee",
            Self::TransferIn => "transfer_in",
            Self::TransferOut => "transfer_out",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw
            .trim()
            .to_ascii_lowercase()
            .replace(['-', ' '], "_")
            .as_str()
        {
            "buy" => Some(Self::Buy),
            "sell" => Some(Self::Sell),
            "dividend" | "dividends" => Some(Self::Dividend),
            "jcp" => Some(Self::Jcp),
            "split" => Some(Self::Split),
            "bonus" => Some(Self::Bonus),
            "fee" | "fees" => Some(Self::Fee),
            "transfer_in" => Some(Self::TransferIn),
            "transfer_out" => Some(Self::TransferOut),
            _ => None,
        }
    }
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema, sqlx::Type,
)]
#[sqlx(type_name = "TEXT", rename_all = "snake_case")]
#[serde(rename_all = "snake_case")]
pub enum TransactionSource {
    Manual,
    B3Import,
    TemplateImport,
}

/// One ledger entry. For `split` / `bonus` `quantity` is the shares added (or `split_ratio` new
/// shares per old share); for `dividend` / `jcp` / `fee` the amount is `total_cents` (else
/// `quantity × price_cents`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema, sqlx::FromRow)]
pub struct PortfolioTransaction {
    pub id: Uuid,
    pub asset_id: Uuid,
    /// The asset's symbol (joined, for display).
    #[sqlx(default)]
    #[serde(default)]
    pub symbol: String,
    pub kind: TransactionKind,
    pub trade_date: NaiveDate,
    pub quantity: Decimal,
    pub split_ratio: Option<Decimal>,
    pub price_cents: Option<i64>,
    pub fees_cents: i64,
    pub total_cents: Option<i64>,
    pub currency: CurrencyCode,
    pub broker: Option<String>,
    pub source: TransactionSource,
    pub import_batch_id: Option<Uuid>,
    pub external_ref: Option<String>,
    pub notes: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// `POST /api/finance/transactions`. The asset is given by `asset_id` or by its `symbol`; it must
/// exist (create it first).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct CreateTransactionRequest {
    #[serde(default)]
    pub asset_id: Option<Uuid>,
    #[serde(default, alias = "ticker")]
    pub symbol: Option<String>,
    pub kind: TransactionKind,
    #[serde(alias = "date")]
    pub trade_date: NaiveDate,
    #[serde(default)]
    pub quantity: Decimal,
    #[serde(default)]
    pub split_ratio: Option<Decimal>,
    #[serde(default)]
    pub price_cents: Option<i64>,
    #[serde(default)]
    pub fees_cents: i64,
    #[serde(default)]
    pub total_cents: Option<i64>,
    /// Defaults to the asset's currency (and must match it).
    #[serde(default)]
    pub currency: Option<CurrencyCode>,
    #[serde(default)]
    pub broker: Option<String>,
    #[serde(default)]
    pub notes: String,
}

/// `PATCH /api/finance/transactions/{id}`: absent fields stay; `null` clears the nullable ones.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct UpdateTransactionRequest {
    #[serde(default)]
    pub kind: Option<TransactionKind>,
    #[serde(default, alias = "date")]
    pub trade_date: Option<NaiveDate>,
    #[serde(default)]
    pub quantity: Option<Decimal>,
    #[serde(
        default,
        deserialize_with = "crate::nullable::deserialize",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(value_type = Option<String>, nullable)]
    #[schemars(with = "Option<Decimal>")]
    pub split_ratio: Option<Option<Decimal>>,
    #[serde(
        default,
        deserialize_with = "crate::nullable::deserialize",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(value_type = Option<i64>, nullable)]
    #[schemars(with = "Option<i64>")]
    pub price_cents: Option<Option<i64>>,
    #[serde(default)]
    pub fees_cents: Option<i64>,
    #[serde(
        default,
        deserialize_with = "crate::nullable::deserialize",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(value_type = Option<i64>, nullable)]
    #[schemars(with = "Option<i64>")]
    pub total_cents: Option<Option<i64>>,
    #[serde(
        default,
        deserialize_with = "crate::nullable::deserialize",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(value_type = Option<String>, nullable)]
    #[schemars(with = "Option<String>")]
    pub broker: Option<Option<String>>,
    #[serde(default)]
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct TransactionListQuery {
    #[serde(default)]
    pub asset_id: Option<Uuid>,
    /// Inclusive `YYYY-MM-DD`.
    #[serde(default)]
    pub from: Option<NaiveDate>,
    /// Inclusive `YYYY-MM-DD`.
    #[serde(default)]
    pub to: Option<NaiveDate>,
}

// =============================================================================
// Imports (B3 Investor Area exports and the generic template)
// =============================================================================

/// Class and currency to use for a ticker the import would create.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct ImportOverride {
    #[serde(default)]
    pub asset_class: Option<AssetClass>,
    #[serde(default)]
    pub currency: Option<CurrencyCode>,
}

/// `POST /api/finance/transactions/import`. The file is parsed, never stored.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct ImportTransactionsRequest {
    pub filename: String,
    /// The `.xlsx` or `.csv` file, base64.
    pub content_base64: String,
    /// `true`: only report what would happen.
    #[serde(default)]
    pub dry_run: bool,
    /// Per ticker (upper case), for tickers the import creates.
    #[serde(default)]
    pub overrides: BTreeMap<String, ImportOverride>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ImportRowStatus {
    New,
    Duplicate,
    Skipped,
    Error,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct ImportRow {
    /// 1-based line of the file (the header is a line too).
    pub row: usize,
    pub date: Option<NaiveDate>,
    pub kind: Option<TransactionKind>,
    pub ticker: Option<String>,
    pub quantity: Option<Decimal>,
    pub price_cents: Option<i64>,
    pub total_cents: Option<i64>,
    pub status: ImportRowStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct ImportNewAsset {
    pub ticker: String,
    pub name: String,
    pub asset_class: AssetClass,
    pub currency: CurrencyCode,
}

#[derive(
    Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema,
)]
pub struct ImportTotals {
    pub new: usize,
    pub duplicate: usize,
    pub skipped: usize,
    pub error: usize,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema, sqlx::Type,
)]
#[sqlx(type_name = "TEXT", rename_all = "snake_case")]
#[serde(rename_all = "snake_case")]
pub enum ImportBatchKind {
    B3Negociacao,
    B3Movimentacao,
    Template,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct ImportTransactionsResponse {
    /// Set when the import was committed.
    pub batch_id: Option<Uuid>,
    pub dry_run: bool,
    /// The format recognised.
    pub kind: ImportBatchKind,
    pub rows: Vec<ImportRow>,
    pub new_assets: Vec<ImportNewAsset>,
    pub totals: ImportTotals,
}

/// One committed import (`GET /api/finance/transactions/imports`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema, sqlx::FromRow)]
pub struct ImportBatch {
    pub id: Uuid,
    pub filename: String,
    pub kind: ImportBatchKind,
    pub rows_total: i32,
    pub rows_imported: i32,
    pub rows_duplicate: i32,
    pub rows_skipped: i32,
    /// Assets the import created (removed again by undo when nothing else uses them).
    pub created_asset_ids: Vec<Uuid>,
    /// Transactions of this batch still in the ledger.
    #[sqlx(default)]
    #[serde(default)]
    pub transactions_count: i64,
    pub created_at: DateTime<Utc>,
}

/// `DELETE /api/finance/transactions/imports/{batch_id}`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct DeleteImportBatchResponse {
    pub batch_id: Uuid,
    /// Transactions removed.
    pub deleted: usize,
    /// Assets the import had created that were removed with it.
    pub deleted_assets: usize,
}

// =============================================================================
// Portfolio views
// =============================================================================

/// One holding (open, or closed with `closed: true`). Native amounts are cents of the asset's
/// currency; `_base_` amounts are cents of the requested base currency (market value at today's
/// FX, cost basis at the FX of each trade date).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct PortfolioPosition {
    pub asset_id: Uuid,
    pub symbol: String,
    pub name: Option<String>,
    pub asset_class: AssetClass,
    pub currency: CurrencyCode,
    pub quantity: Decimal,
    pub avg_cost_cents: i64,
    pub cost_basis_cents: i64,
    pub cost_basis_base_cents: i64,
    pub price_cents: i64,
    pub market_value_cents: i64,
    pub market_value_base_cents: i64,
    pub unrealized_pnl_cents: i64,
    pub unrealized_pnl_base_cents: i64,
    pub unrealized_pnl_pct: f64,
    pub realized_pnl_cents: i64,
    pub dividends_cents: i64,
    pub total_return_cents: i64,
    pub total_return_pct: f64,
    pub day_change_pct: Option<f64>,
    pub weight_pct: f64,
    pub closed: bool,
    /// `yahoo`, `tesouro`, `fixed_income`, `manual`, ... (where `price_cents` came from).
    pub price_source: String,
    /// Whether the position comes from the ledger (else the asset's manual quantity and cost).
    pub from_ledger: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct PositionTotals {
    pub cost_basis_base_cents: i64,
    pub market_value_base_cents: i64,
    pub unrealized_pnl_base_cents: i64,
    pub realized_pnl_base_cents: i64,
    pub dividends_base_cents: i64,
    pub total_return_base_cents: i64,
    pub total_return_pct: f64,
}

/// `GET /api/finance/portfolio/positions`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct PositionsResponse {
    pub currency: CurrencyCode,
    pub as_of: DateTime<Utc>,
    /// BRL per 1 USD used for today's values.
    pub fx_usd_brl: Decimal,
    pub positions: Vec<PortfolioPosition>,
    pub totals: PositionTotals,
}

/// Portfolio value OHLC in base-currency cents.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct ValueCandle {
    pub t: i64,
    pub o: i64,
    pub h: i64,
    pub l: i64,
    pub c: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct TimeValue {
    pub t: i64,
    pub v: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct HistoryBenchmarks {
    pub ibov: Vec<TimeValue>,
    pub sp500: Vec<TimeValue>,
    pub cdi: Vec<TimeValue>,
    pub ipca: Vec<TimeValue>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct HistoryCoverage {
    /// First date with portfolio data in the range.
    pub from: Option<NaiveDate>,
    /// Holdings without price data (valued flat at their last known / manual price).
    pub missing: Vec<String>,
    /// Benchmarks without data (`ibov`, `sp500`, `cdi`, `ipca`).
    pub missing_benchmarks: Vec<String>,
}

/// `GET /api/finance/portfolio/history`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct PortfolioHistoryResponse {
    pub currency: CurrencyCode,
    pub range: String,
    /// `1d`, or `1wk` when the range spans more than two years.
    pub interval: String,
    /// Σ quantity × split factor × OHLC × FX per day. `o`/`c` are exact sums; `h`/`l` sum each
    /// holding's high/low, so they are an upper/lower bound of the portfolio's intraday range.
    pub candles: Vec<ValueCandle>,
    /// Net contributions to date (buys minus sell proceeds), base-currency cents.
    pub invested: Vec<TimeValue>,
    /// Time-weighted return index, 100 at the range start.
    pub twr: Vec<TimeValue>,
    /// Indexed to 100 at the range start, in the base currency.
    pub benchmarks: HistoryBenchmarks,
    pub as_of: DateTime<Utc>,
    pub coverage: HistoryCoverage,
    /// No transactions: today's quantities are used for the whole range.
    pub approximate: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct AllocationPoint {
    pub t: i64,
    /// Percent per key (class or currency), summing to 100 when the portfolio has value.
    pub weights: BTreeMap<String, f64>,
}

/// `GET /api/finance/portfolio/allocation-history`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct AllocationHistoryResponse {
    pub currency: CurrencyCode,
    pub range: String,
    /// `class` or `currency`.
    pub by: String,
    /// Weekly points.
    pub points: Vec<AllocationPoint>,
    /// Target percent per key: the retirement macro-class targets when set (by class), else the
    /// summed `target_weight_pct` of the holdings.
    pub targets: BTreeMap<String, f64>,
}
