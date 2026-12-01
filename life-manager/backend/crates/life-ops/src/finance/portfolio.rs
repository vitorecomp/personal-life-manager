//! Portfolio views on top of the ledger and the stored market data: positions with P&L, the value
//! history (OHLC candles, invested line, time-weighted return, benchmarks), the allocation
//! history, and the candle endpoints (`/market/candles`, the upgraded `/assets/{id}/candles`).
//!
//! Valuation of one holding on a day:
//! - market data (Yahoo): quantity × split factor × OHLC; `close` is split-adjusted, so a ledger
//!   quantity (actual shares then) is scaled by the splits after that day; today's quantities
//!   (approximate mode) aren't;
//! - Tesouro Direto: quantity × PU Venda (redemption value) of that day;
//! - bank fixed income (`fi_index`): principal grown by its index (see [`FiGrowth`]); a manual price
//!   set today overrides today's value;
//! - anything else: a flat value (current price, else average cost).
//!
//! Everything is converted with the day's USD/BRL close (`BRL=X`, the nearest earlier day when
//! missing). Missing days carry the last close forward.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use chrono::{DateTime, Datelike, Duration, Months, NaiveDate, TimeZone, Utc, Weekday};
use hermes_domain::error::ApiError;
use hermes_domain::finance::{AssetClass, CandlestickBar, CurrencyCode, PortfolioAsset};
use hermes_domain::portfolio::{
    AllocationHistoryResponse, AllocationPoint, FixedIncomeIndex, HistoryBenchmarks,
    HistoryCoverage, MarketCandle, MarketCandlesResponse, MarketEvent, MarketEventKind,
    PortfolioHistoryResponse, PortfolioPosition, PortfolioTransaction, PositionTotals,
    PositionsResponse, TimeValue, TransactionKind, ValueCandle,
};
use rust_decimal::Decimal;
use rust_decimal::prelude::{FromPrimitive, ToPrimitive};
use uuid::Uuid;

use super::ledger::{LedgerEntry, LedgerState, sort_entries};
use super::symbols::{
    FX_USD_BRL_SYMBOL, IBOV_SYMBOL, SP500_SYMBOL, local_date, market_of, provider_symbol_for,
    tesouro_provider_symbol,
};
use crate::service::LifeOpsService;

// =============================================================================
// Small helpers
// =============================================================================

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Ohlc {
    pub o: f64,
    pub h: f64,
    pub l: f64,
    pub c: f64,
}

impl Ohlc {
    pub fn flat(v: f64) -> Self {
        Self {
            o: v,
            h: v,
            l: v,
            c: v,
        }
    }
    fn scale(self, k: f64) -> Self {
        Self {
            o: self.o * k,
            h: self.h * k,
            l: self.l * k,
            c: self.c * k,
        }
    }
}

fn f(d: Decimal) -> f64 {
    d.to_f64().unwrap_or(0.0)
}

/// The value at `date`, else the nearest earlier one.
pub fn at_or_before<T: Copy>(series: &BTreeMap<NaiveDate, T>, date: NaiveDate) -> Option<T> {
    series.range(..=date).next_back().map(|(_, v)| *v)
}

fn day_ts(date: NaiveDate) -> i64 {
    Utc.from_utc_datetime(&date.and_hms_opt(0, 0, 0).unwrap_or_default())
        .timestamp()
}

fn is_weekday(d: NaiveDate) -> bool {
    !matches!(d.weekday(), Weekday::Sat | Weekday::Sun)
}

/// Weekdays from `from` to `to` (inclusive); `to` is always included.
pub fn weekday_grid(from: NaiveDate, to: NaiveDate) -> Vec<NaiveDate> {
    let mut out = Vec::new();
    let mut d = from;
    while d <= to {
        if is_weekday(d) || d == to {
            out.push(d);
        }
        d += Duration::days(1);
    }
    out
}

/// Multiplier from `ccy` cents to `base` cents at `fx_brl_per_usd`.
pub fn fx_factor(ccy: CurrencyCode, base: CurrencyCode, fx_brl_per_usd: f64) -> f64 {
    match (ccy, base) {
        (CurrencyCode::Usd, CurrencyCode::Brl) => fx_brl_per_usd,
        (CurrencyCode::Brl, CurrencyCode::Usd) if fx_brl_per_usd > 0.0 => 1.0 / fx_brl_per_usd,
        _ => 1.0,
    }
}

/// `1M`, `6M`, `1Y`, `YTD`, `ALL` (also `1W`/`7D`, `3M`, `2Y`, `5Y`) -> start date (`None` = all).
pub fn range_start(range: &str, today: NaiveDate) -> Result<(String, Option<NaiveDate>), ApiError> {
    let key = range.trim().to_ascii_uppercase();
    let months = |n: u32| today.checked_sub_months(Months::new(n));
    let start = match key.as_str() {
        "1D" => Some(today - Duration::days(1)),
        "7D" | "1W" => Some(today - Duration::days(7)),
        "1M" | "" => months(1),
        "3M" => months(3),
        "6M" => months(6),
        "1Y" => months(12),
        "2Y" => months(24),
        "5Y" => months(60),
        "YTD" => NaiveDate::from_ymd_opt(today.year(), 1, 1),
        "ALL" | "MAX" => None,
        other => {
            return Err(ApiError::bad_request(format!(
                "range must be one of 1D, 7D, 1M, 3M, 6M, 1Y, YTD, 2Y, 5Y, ALL (got '{other}')"
            )));
        }
    };
    let key = match key.as_str() {
        "" => "1M".to_string(),
        "1W" => "7D".to_string(),
        "MAX" => "ALL".to_string(),
        _ => key,
    };
    Ok((key, start))
}

/// Groups ascending dates by ISO week: `(first date, last date)` of each week.
fn weeks(dates: &[NaiveDate]) -> Vec<(NaiveDate, NaiveDate)> {
    let mut out: Vec<(NaiveDate, NaiveDate)> = Vec::new();
    for d in dates {
        let week = d.iso_week();
        match out.last_mut() {
            Some((first, last)) if first.iso_week() == week => *last = *d,
            _ => out.push((*d, *d)),
        }
    }
    out
}

// =============================================================================
// Rate indices: CDI, IPCA, and bank fixed-income growth
// =============================================================================

/// Cumulative CDI: `Π (1 + rate·k/100)` over business days, `k` = % of CDI / 100.
#[derive(Debug, Clone, Default)]
pub struct CdiCurve {
    dates: Vec<NaiveDate>,
    /// Factor after each date's accrual.
    cumulative: Vec<f64>,
}

impl CdiCurve {
    pub fn new(cdi: &BTreeMap<NaiveDate, Decimal>, pct_of_cdi: f64) -> Self {
        let mut acc = 1.0;
        let mut dates = Vec::with_capacity(cdi.len());
        let mut cumulative = Vec::with_capacity(cdi.len());
        for (d, r) in cdi {
            acc *= 1.0 + f(*r) / 100.0 * pct_of_cdi / 100.0;
            dates.push(*d);
            cumulative.push(acc);
        }
        Self { dates, cumulative }
    }

    pub fn is_empty(&self) -> bool {
        self.dates.is_empty()
    }

    /// Factor of all accruals on days strictly before `d`.
    pub fn at(&self, d: NaiveDate) -> f64 {
        let n = self.dates.partition_point(|x| *x < d);
        if n == 0 { 1.0 } else { self.cumulative[n - 1] }
    }

    /// Business days in `[a, b)`: CDI dates, then weekdays past the last CDI date.
    pub fn business_days(&self, a: NaiveDate, b: NaiveDate) -> i64 {
        if b <= a {
            return 0;
        }
        let lo = self.dates.partition_point(|x| *x < a);
        let hi = self.dates.partition_point(|x| *x < b);
        let mut n = (hi - lo) as i64;
        let tail_from = match self.dates.last() {
            Some(last) => (*last + Duration::days(1)).max(a),
            None => a,
        };
        let mut d = tail_from;
        while d < b {
            if is_weekday(d) {
                n += 1;
            }
            d += Duration::days(1);
        }
        n
    }
}

/// IPCA price index from monthly rates (dated the first of the month), compounded geometrically
/// through each month (calendar-day pro rata). Months after the last published one repeat the
/// last rate (a projection until IBGE publishes); months before the first are flat.
#[derive(Debug, Clone, Default)]
pub struct IpcaIndex {
    /// Index at the first day of each month.
    month_start: BTreeMap<NaiveDate, f64>,
    rates: BTreeMap<NaiveDate, f64>,
    last_rate: f64,
}

impl IpcaIndex {
    pub fn new(ipca: &BTreeMap<NaiveDate, Decimal>, until: NaiveDate) -> Self {
        let rates: BTreeMap<NaiveDate, f64> =
            ipca.iter().map(|(d, r)| (*d, f(*r) / 100.0)).collect();
        let mut month_start = BTreeMap::new();
        let Some(first) = rates.keys().next().copied() else {
            return Self::default();
        };
        let last_rate = rates.values().next_back().copied().unwrap_or(0.0);
        let mut idx = 1.0;
        let mut m = first;
        let end = until.with_day(1).unwrap_or(until) + Months::new(1);
        while m <= end {
            month_start.insert(m, idx);
            let r = rates.get(&m).copied().unwrap_or(last_rate);
            idx *= 1.0 + r;
            m = m + Months::new(1);
        }
        Self {
            month_start,
            rates,
            last_rate,
        }
    }

    pub fn is_empty(&self) -> bool {
        self.month_start.is_empty()
    }

    pub fn at(&self, d: NaiveDate) -> f64 {
        let Some((&m, &base)) = self.month_start.range(..=d).next_back() else {
            return 1.0;
        };
        let r = self.rates.get(&m).copied().unwrap_or(self.last_rate);
        let days_in_month = ((m + Months::new(1)) - m).num_days() as f64;
        let elapsed = (d - m).num_days() as f64;
        base * (1.0 + r).powf(elapsed / days_in_month)
    }
}

/// Growth of a bank fixed-income asset between two days.
#[derive(Debug, Clone)]
pub struct FiGrowth {
    index: FixedIncomeIndex,
    rate: f64,
    curve: CdiCurve,
    calendar: CdiCurve,
    ipca: IpcaIndex,
    maturity: Option<NaiveDate>,
}

impl FiGrowth {
    pub fn new(
        index: FixedIncomeIndex,
        rate_pct: f64,
        maturity: Option<NaiveDate>,
        cdi: &BTreeMap<NaiveDate, Decimal>,
        ipca: &IpcaIndex,
    ) -> Self {
        let curve = if index == FixedIncomeIndex::Cdi {
            CdiCurve::new(cdi, rate_pct)
        } else {
            CdiCurve::default()
        };
        Self {
            index,
            rate: rate_pct,
            curve,
            calendar: CdiCurve::new(cdi, 0.0),
            ipca: ipca.clone(),
            maturity,
        }
    }

    /// Value multiplier from `a` to `b` (growth stops at maturity).
    pub fn factor(&self, a: NaiveDate, b: NaiveDate) -> f64 {
        let b = self.maturity.map_or(b, |m| b.min(m));
        let a = self.maturity.map_or(a, |m| a.min(m));
        if b <= a {
            return 1.0;
        }
        match self.index {
            FixedIncomeIndex::Cdi => self.curve.at(b) / self.curve.at(a),
            FixedIncomeIndex::Prefixed => {
                let bd = self.calendar.business_days(a, b) as f64;
                (1.0 + self.rate / 100.0).powf(bd / 252.0)
            }
            FixedIncomeIndex::Ipca => {
                let bd = self.calendar.business_days(a, b) as f64;
                (self.ipca.at(b) / self.ipca.at(a)) * (1.0 + self.rate / 100.0).powf(bd / 252.0)
            }
        }
    }
}

// =============================================================================
// Inputs
// =============================================================================

/// How one holding is valued.
#[derive(Debug, Clone)]
pub enum Pricing {
    /// Daily OHLC (native cents per share, like every other price here) and splits
    /// `(date, ratio)`.
    Market {
        candles: BTreeMap<NaiveDate, Ohlc>,
        splits: Vec<(NaiveDate, f64)>,
        fallback: f64,
    },
    /// A daily price series (Tesouro Direto PU Venda).
    Series {
        prices: BTreeMap<NaiveDate, f64>,
        fallback: f64,
    },
    /// Bank fixed income: principal grown from `start`; `override_today` = manual value per unit.
    FixedIncome {
        growth: Box<FiGrowth>,
        start: NaiveDate,
        principal_per_unit: f64,
        override_today: Option<f64>,
    },
    Flat(f64),
}

impl Pricing {
    fn has_data(&self) -> bool {
        match self {
            Pricing::Market { candles, .. } => !candles.is_empty(),
            Pricing::Series { prices, .. } => !prices.is_empty(),
            Pricing::FixedIncome { .. } | Pricing::Flat(_) => true,
        }
    }
}

#[derive(Debug, Clone)]
pub struct ValuationAsset {
    pub id: Uuid,
    pub symbol: String,
    pub class: AssetClass,
    pub currency: CurrencyCode,
    /// Ledger entries (sorted, with native `fx = 1`); empty = use `fixed_quantity` throughout.
    pub entries: Vec<LedgerEntry>,
    pub fixed_quantity: Decimal,
    /// Native cents per unit of the manual average cost (approximate mode's invested line).
    pub approx_cost_per_unit: f64,
    pub pricing: Pricing,
    /// Whether the symbol is expected to have market data (for coverage warnings).
    pub expects_market_data: bool,
}

#[derive(Debug, Clone, Default)]
pub struct MarketContext {
    /// BRL per USD by day.
    pub fx: BTreeMap<NaiveDate, f64>,
    pub fx_today: f64,
    pub ibov: BTreeMap<NaiveDate, f64>,
    pub sp500: BTreeMap<NaiveDate, f64>,
    pub cdi: BTreeMap<NaiveDate, Decimal>,
    pub ipca: BTreeMap<NaiveDate, Decimal>,
}

impl MarketContext {
    /// The day's rate, else the nearest earlier, else the first known, else today's.
    pub fn fx_at(&self, d: NaiveDate) -> f64 {
        at_or_before(&self.fx, d)
            .or_else(|| self.fx.values().next().copied())
            .filter(|v| *v > 0.0)
            .unwrap_or(self.fx_today)
    }
}

// =============================================================================
// Value matrix: per day, per holding
// =============================================================================

/// Per-day totals of the portfolio (base-currency cents).
#[derive(Debug, Clone, Default)]
pub struct DayValues {
    pub date: NaiveDate,
    pub total: Ohlc,
    /// Close value per asset id.
    pub per_asset: Vec<(Uuid, f64)>,
    /// Net contributions that day (buys +, sells −).
    pub flow: f64,
    /// Dividends/jcp (+) and fees (−) that day.
    pub income: f64,
    /// Net contributions to date.
    pub invested: f64,
}

struct AssetCursor<'a> {
    asset: &'a ValuationAsset,
    next: usize,
    state: LedgerState,
    /// Fixed-income units (principal in start-day money).
    units: f64,
}

fn split_factor_after(splits: &[(NaiveDate, f64)], d: NaiveDate) -> f64 {
    splits
        .iter()
        .filter(|(sd, _)| *sd > d)
        .map(|(_, r)| *r)
        .product()
}

/// Values every asset on every day of `dates` (ascending). Ledger entries before the first day
/// are replayed first (their contributions count in `invested`).
pub fn value_matrix(
    assets: &[ValuationAsset],
    ctx: &MarketContext,
    base: CurrencyCode,
    dates: &[NaiveDate],
    today: NaiveDate,
) -> Vec<DayValues> {
    let mut cursors: Vec<AssetCursor> = assets
        .iter()
        .map(|a| AssetCursor {
            asset: a,
            next: 0,
            state: LedgerState::default(),
            units: 0.0,
        })
        .collect();
    // Approximate holdings (no ledger): their cost basis counts as invested from the start.
    let mut invested: f64 = assets
        .iter()
        .filter(|a| a.entries.is_empty())
        .map(|a| {
            f(a.fixed_quantity) * a.approx_cost_per_unit * fx_factor(a.currency, base, ctx.fx_today)
        })
        .sum();
    let mut out = Vec::with_capacity(dates.len());
    for (i, &d) in dates.iter().enumerate() {
        let fx = ctx.fx_at(d);
        let mut day = DayValues {
            date: d,
            ..DayValues::default()
        };
        for c in cursors.iter_mut() {
            let a = c.asset;
            let conv = fx_factor(a.currency, base, fx);
            // Apply ledger entries up to `d` (all earlier ones on the first day).
            while c.next < a.entries.len() && a.entries[c.next].date <= d {
                let e = &a.entries[c.next];
                let q_before = c.state.quantity;
                let flow = c.state.apply(e);
                let tx_conv = fx_factor(a.currency, base, ctx.fx_at(e.date));
                let flow_base = f(flow.flow) * tx_conv;
                invested += flow_base;
                if i > 0 {
                    day.flow += flow_base;
                    day.income += f(flow.income) * tx_conv;
                }
                if let Pricing::FixedIncome { growth, start, .. } = &a.pricing {
                    match e.kind {
                        TransactionKind::Buy | TransactionKind::TransferIn => {
                            let amount = f(flow.flow.max(Decimal::ZERO));
                            let u = growth.factor(*start, e.date.max(*start));
                            if u > 0.0 {
                                c.units += amount / u;
                            }
                        }
                        TransactionKind::Sell | TransactionKind::TransferOut
                            if q_before > Decimal::ZERO =>
                        {
                            let frac = f((e.quantity / q_before).min(Decimal::ONE));
                            c.units *= 1.0 - frac;
                        }
                        _ => {}
                    }
                }
                c.next += 1;
            }
            let ledger = !a.entries.is_empty();
            let qty = if ledger {
                c.state.quantity
            } else {
                a.fixed_quantity
            };
            let q = f(qty);
            let native = match &a.pricing {
                Pricing::Market {
                    candles,
                    splits,
                    fallback,
                } => {
                    let px = match candles.range(..=d).next_back() {
                        Some((cd, ohlc)) if *cd == d => *ohlc,
                        Some((_, ohlc)) => Ohlc::flat(ohlc.c),
                        None => match candles.values().next() {
                            Some(first) => Ohlc::flat(first.o),
                            None => Ohlc::flat(*fallback),
                        },
                    };
                    let k = if ledger {
                        split_factor_after(splits, d)
                    } else {
                        1.0
                    };
                    px.scale(q * k)
                }
                Pricing::Series { prices, fallback } => {
                    let px = at_or_before(prices, d)
                        .or_else(|| prices.values().next().copied())
                        .unwrap_or(*fallback);
                    Ohlc::flat(px * q)
                }
                Pricing::FixedIncome {
                    growth,
                    start,
                    principal_per_unit,
                    override_today,
                } => {
                    let value = if d == today
                        && let Some(unit) = override_today
                    {
                        unit * q
                    } else if ledger {
                        c.units * growth.factor(*start, d.max(*start))
                    } else if d < *start {
                        principal_per_unit * q
                    } else {
                        principal_per_unit * q * growth.factor(*start, d)
                    };
                    Ohlc::flat(value)
                }
                Pricing::Flat(price) => Ohlc::flat(price * q),
            };
            let v = native.scale(conv);
            day.total.o += v.o;
            day.total.h += v.h;
            day.total.l += v.l;
            day.total.c += v.c;
            day.per_asset.push((a.id, v.c));
        }
        day.invested = invested;
        out.push(day);
    }
    out
}

/// Drops the days before the portfolio held anything (no value, nothing invested), so a range
/// that starts before the first buy begins at it. Without holdings at all, nothing is left.
pub fn trim_leading_empty_days(mut days: Vec<DayValues>) -> Vec<DayValues> {
    let first = days
        .iter()
        .position(|d| d.total.c > 0.0 || d.invested > 0.0)
        .unwrap_or(days.len());
    days.drain(..first);
    days
}

/// Time-weighted return index (100 at the first day): `r = (V_t + D_t − F_t) / V_{t−1} − 1`.
pub fn twr_index(days: &[DayValues]) -> Vec<f64> {
    let mut out = Vec::with_capacity(days.len());
    let mut idx = 100.0;
    for (i, day) in days.iter().enumerate() {
        if i > 0 {
            let prev = days[i - 1].total.c;
            if prev > 0.0 {
                let r = (day.total.c + day.income - day.flow) / prev - 1.0;
                if r.is_finite() {
                    idx *= 1.0 + r;
                }
            }
        }
        out.push(idx);
    }
    out
}

/// A benchmark indexed to 100 at its first point on or after the range start, converted to the
/// base currency (`ccy` = the benchmark's currency).
fn index_series(
    dates: &[NaiveDate],
    value_at: impl Fn(NaiveDate) -> Option<f64>,
    ccy: CurrencyCode,
    base: CurrencyCode,
    ctx: &MarketContext,
) -> Vec<(NaiveDate, f64)> {
    let mut out = Vec::new();
    let mut first: Option<f64> = None;
    for &d in dates {
        let Some(v) = value_at(d).filter(|v| *v > 0.0) else {
            continue;
        };
        let conv = v * fx_factor(ccy, base, ctx.fx_at(d));
        let start = *first.get_or_insert(conv);
        if start > 0.0 {
            out.push((d, 100.0 * conv / start));
        }
    }
    out
}

/// Benchmarks over the grid (BRL-denominated except the S&P 500).
pub fn benchmark_series(
    dates: &[NaiveDate],
    ctx: &MarketContext,
    base: CurrencyCode,
    today: NaiveDate,
) -> BTreeMap<&'static str, Vec<(NaiveDate, f64)>> {
    let mut out = BTreeMap::new();
    let first_date = dates.first().copied().unwrap_or(today);
    let ibov_has = ctx.ibov.range(..=today).next().is_some();
    out.insert(
        "ibov",
        if ibov_has {
            index_series(
                dates,
                |d| at_or_before(&ctx.ibov, d),
                CurrencyCode::Brl,
                base,
                ctx,
            )
        } else {
            Vec::new()
        },
    );
    out.insert(
        "sp500",
        if ctx.sp500.is_empty() {
            Vec::new()
        } else {
            index_series(
                dates,
                |d| at_or_before(&ctx.sp500, d),
                CurrencyCode::Usd,
                base,
                ctx,
            )
        },
    );
    let cdi = CdiCurve::new(&ctx.cdi, 100.0);
    out.insert(
        "cdi",
        if cdi.is_empty() || ctx.cdi.keys().next().is_some_and(|d| *d > today) {
            Vec::new()
        } else {
            let first_cdi = ctx.cdi.keys().next().copied().unwrap_or(first_date);
            index_series(
                dates,
                |d| (d >= first_cdi).then(|| cdi.at(d + Duration::days(1))),
                CurrencyCode::Brl,
                base,
                ctx,
            )
        },
    );
    let ipca = IpcaIndex::new(&ctx.ipca, today);
    out.insert(
        "ipca",
        if ipca.is_empty() {
            Vec::new()
        } else {
            let first_ipca = ctx.ipca.keys().next().copied().unwrap_or(first_date);
            index_series(
                dates,
                |d| (d >= first_ipca).then(|| ipca.at(d)),
                CurrencyCode::Brl,
                base,
                ctx,
            )
        },
    );
    out
}

/// Daily points, or one point per week (`sample`) holding the week's last value. An index
/// (`indexed`: TWR, benchmarks) keeps its starting 100 as its first weekly point instead.
fn to_points(
    series: &[(NaiveDate, f64)],
    sample: &[(NaiveDate, NaiveDate)],
    weekly: bool,
    indexed: bool,
) -> Vec<TimeValue> {
    if !weekly {
        return series
            .iter()
            .map(|(d, v)| TimeValue {
                t: day_ts(*d),
                v: round4(*v),
            })
            .collect();
    }
    let map: BTreeMap<NaiveDate, f64> = series.iter().copied().collect();
    let mut out: Vec<TimeValue> = Vec::with_capacity(sample.len());
    for (first, last) in sample {
        let mut week = map.range(*first..=*last);
        let point = if indexed && out.is_empty() {
            week.next()
        } else {
            week.next_back()
        };
        if let Some((_, v)) = point {
            out.push(TimeValue {
                t: day_ts(*first),
                v: round4(*v),
            });
        }
    }
    out
}

fn round4(v: f64) -> f64 {
    (v * 10_000.0).round() / 10_000.0
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

/// The history response from a value matrix (`days` on the daily grid).
pub fn build_history(
    days: &[DayValues],
    ctx: &MarketContext,
    base: CurrencyCode,
    today: NaiveDate,
) -> (
    String,
    Vec<ValueCandle>,
    Vec<TimeValue>,
    Vec<TimeValue>,
    HistoryBenchmarks,
) {
    let dates: Vec<NaiveDate> = days.iter().map(|d| d.date).collect();
    let weekly = match (dates.first(), dates.last()) {
        (Some(a), Some(b)) => (*b - *a).num_days() > 730,
        _ => false,
    };
    let sample = weeks(&dates);
    let twr = twr_index(days);
    let candles: Vec<ValueCandle> = if weekly {
        let by_date: BTreeMap<NaiveDate, &DayValues> = days.iter().map(|d| (d.date, d)).collect();
        sample
            .iter()
            .map(|(first, last)| {
                let group: Vec<&&DayValues> =
                    by_date.range(*first..=*last).map(|(_, v)| v).collect();
                let o = group.first().map_or(0.0, |d| d.total.o);
                let c = group.last().map_or(0.0, |d| d.total.c);
                let h = group.iter().map(|d| d.total.h).fold(f64::MIN, f64::max);
                let l = group.iter().map(|d| d.total.l).fold(f64::MAX, f64::min);
                ValueCandle {
                    t: day_ts(*first),
                    o: o.round() as i64,
                    h: h.round() as i64,
                    l: l.round() as i64,
                    c: c.round() as i64,
                }
            })
            .collect()
    } else {
        days.iter()
            .map(|d| ValueCandle {
                t: day_ts(d.date),
                o: d.total.o.round() as i64,
                h: d.total.h.round() as i64,
                l: d.total.l.round() as i64,
                c: d.total.c.round() as i64,
            })
            .collect()
    };
    let invested: Vec<(NaiveDate, f64)> =
        days.iter().map(|d| (d.date, d.invested.round())).collect();
    let twr: Vec<(NaiveDate, f64)> = dates.iter().copied().zip(twr).collect();
    let bench = benchmark_series(&dates, ctx, base, today);
    let pts = |k: &str| {
        to_points(
            bench.get(k).map(Vec::as_slice).unwrap_or(&[]),
            &sample,
            weekly,
            true,
        )
    };
    let benchmarks = HistoryBenchmarks {
        ibov: pts("ibov"),
        sp500: pts("sp500"),
        cdi: pts("cdi"),
        ipca: pts("ipca"),
    };
    (
        if weekly { "1wk" } else { "1d" }.to_string(),
        candles,
        to_points(&invested, &sample, weekly, false),
        to_points(&twr, &sample, weekly, true),
        benchmarks,
    )
}

/// Macro group of an asset class for allocation targets keyed like
/// `retirement_config.macro_class_targets_json` (`us_equity`, `br_equity_fii`, `fixed_income`,
/// `crypto`): an exact class key wins, else its macro group.
pub fn target_key_for_class(class: AssetClass, target_keys: &BTreeSet<String>) -> String {
    let exact = serde_json::to_value(class)
        .ok()
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_default();
    if target_keys.is_empty() || target_keys.contains(&exact) {
        return exact;
    }
    let macro_key = match class {
        AssetClass::BrEquity | AssetClass::BrFii => "br_equity_fii",
        AssetClass::BrFixedIncome | AssetClass::Cash => "fixed_income",
        AssetClass::UsEquity | AssetClass::GlobalEtf => "us_equity",
        AssetClass::Crypto => "crypto",
    };
    if target_keys.contains(macro_key) {
        macro_key.to_string()
    } else {
        exact
    }
}

/// Weekly weights (percent) per key from a value matrix.
pub fn allocation_points(
    days: &[DayValues],
    key_of: &HashMap<Uuid, String>,
) -> Vec<AllocationPoint> {
    let dates: Vec<NaiveDate> = days.iter().map(|d| d.date).collect();
    let by_date: BTreeMap<NaiveDate, &DayValues> = days.iter().map(|d| (d.date, d)).collect();
    weeks(&dates)
        .into_iter()
        .filter_map(|(first, last)| {
            let day = by_date.get(&last)?;
            let total: f64 = day.per_asset.iter().map(|(_, v)| v.max(0.0)).sum();
            let mut weights: BTreeMap<String, f64> = BTreeMap::new();
            if total > 0.0 {
                for (id, v) in &day.per_asset {
                    if *v > 0.0
                        && let Some(k) = key_of.get(id)
                    {
                        *weights.entry(k.clone()).or_insert(0.0) += v / total * 100.0;
                    }
                }
                for w in weights.values_mut() {
                    *w = round2(*w);
                }
            }
            Some(AllocationPoint {
                t: day_ts(first),
                weights,
            })
        })
        .collect()
}

// =============================================================================
// Positions (pure)
// =============================================================================

/// What positions need besides the assets.
pub struct PositionInputs<'a> {
    pub assets: &'a [PortfolioAsset],
    pub txs: &'a HashMap<Uuid, Vec<PortfolioTransaction>>,
    /// Today's per-unit price override per asset (fixed income, Tesouro), native cents.
    pub prices: &'a HashMap<Uuid, (f64, String)>,
    pub ctx: &'a MarketContext,
}

pub fn compute_positions(
    input: &PositionInputs,
    base: CurrencyCode,
) -> (Vec<PortfolioPosition>, PositionTotals) {
    let fx_today = input.ctx.fx_today;
    let mut rows = Vec::new();
    let mut gross_base_total = 0.0;
    for a in input.assets {
        let txs = input.txs.get(&a.id).map(Vec::as_slice).unwrap_or(&[]);
        if !a.in_portfolio && txs.is_empty() {
            continue;
        }
        let conv_today = fx_factor(a.currency, base, fx_today);
        let (state, from_ledger) = if txs.is_empty() {
            let cb = a.quantity * Decimal::from(a.avg_cost_cents);
            let cb_base = Decimal::from_f64(f(cb) * conv_today).unwrap_or_default();
            (
                LedgerState {
                    quantity: a.quantity,
                    avg_cost: Decimal::from(a.avg_cost_cents),
                    avg_cost_base: if a.quantity > Decimal::ZERO {
                        cb_base / a.quantity
                    } else {
                        Decimal::ZERO
                    },
                    gross_cost: cb,
                    gross_cost_base: cb_base,
                    ..LedgerState::default()
                },
                false,
            )
        } else {
            let mut entries: Vec<LedgerEntry> = txs
                .iter()
                .map(|tx| {
                    let fx = fx_factor(a.currency, base, input.ctx.fx_at(tx.trade_date));
                    LedgerEntry::from_transaction(tx, Decimal::from_f64(fx).unwrap_or(Decimal::ONE))
                })
                .collect();
            sort_entries(&mut entries);
            let mut st = LedgerState::default();
            for e in &entries {
                st.apply(e);
            }
            (st, true)
        };
        let q = f(state.quantity);
        let (price, source) = match input.prices.get(&a.id) {
            Some((p, s)) => (*p, s.clone()),
            None if a.current_price_cents > 0 => {
                (a.current_price_cents as f64, a.quote_source.clone())
            }
            None => (a.avg_cost_cents as f64, "cost".to_string()),
        };
        let mv = q * price;
        let cb = q * f(state.avg_cost);
        let mv_base = mv * conv_today;
        let cb_base = q * f(state.avg_cost_base);
        let unrealized = mv - cb;
        let realized = f(state.realized);
        let dividends = f(state.dividends);
        let total_return = unrealized + realized + dividends;
        let gross = f(state.gross_cost);
        gross_base_total += f(state.gross_cost_base);
        let pct = |num: f64, den: f64| {
            if den > 0.0 {
                round2(num / den * 100.0)
            } else {
                0.0
            }
        };
        let day_change_pct = a
            .previous_close_cents
            .filter(|p| *p > 0)
            .map(|p| round2((price - p as f64) / p as f64 * 100.0));
        rows.push((
            PortfolioPosition {
                asset_id: a.id,
                symbol: a.symbol.clone(),
                name: Some(a.name.clone()).filter(|n| !n.is_empty()),
                asset_class: a.asset_class,
                currency: a.currency,
                quantity: state.quantity.round_dp(8).normalize(),
                avg_cost_cents: f(state.avg_cost).round() as i64,
                cost_basis_cents: cb.round() as i64,
                cost_basis_base_cents: cb_base.round() as i64,
                price_cents: price.round() as i64,
                market_value_cents: mv.round() as i64,
                market_value_base_cents: mv_base.round() as i64,
                unrealized_pnl_cents: unrealized.round() as i64,
                unrealized_pnl_base_cents: (mv_base - cb_base).round() as i64,
                unrealized_pnl_pct: pct(unrealized, cb),
                realized_pnl_cents: realized.round() as i64,
                dividends_cents: dividends.round() as i64,
                total_return_cents: total_return.round() as i64,
                total_return_pct: pct(total_return, gross),
                day_change_pct,
                weight_pct: 0.0,
                closed: from_ledger && state.quantity <= Decimal::ZERO,
                price_source: source,
                from_ledger,
            },
            f(state.realized_base),
            f(state.dividends_base),
        ));
    }
    let total_mv: f64 = rows
        .iter()
        .map(|(p, _, _)| p.market_value_base_cents.max(0) as f64)
        .sum();
    let mut totals = PositionTotals {
        cost_basis_base_cents: 0,
        market_value_base_cents: 0,
        unrealized_pnl_base_cents: 0,
        realized_pnl_base_cents: 0,
        dividends_base_cents: 0,
        total_return_base_cents: 0,
        total_return_pct: 0.0,
    };
    let (mut realized_b, mut dividends_b) = (0.0, 0.0);
    for (p, rb, db) in rows.iter_mut() {
        if total_mv > 0.0 {
            p.weight_pct = round2(p.market_value_base_cents.max(0) as f64 / total_mv * 100.0);
        }
        totals.cost_basis_base_cents += p.cost_basis_base_cents;
        totals.market_value_base_cents += p.market_value_base_cents;
        totals.unrealized_pnl_base_cents += p.unrealized_pnl_base_cents;
        realized_b += *rb;
        dividends_b += *db;
    }
    totals.realized_pnl_base_cents = realized_b.round() as i64;
    totals.dividends_base_cents = dividends_b.round() as i64;
    totals.total_return_base_cents = totals.unrealized_pnl_base_cents
        + totals.realized_pnl_base_cents
        + totals.dividends_base_cents;
    totals.total_return_pct = if gross_base_total > 0.0 {
        round2(totals.total_return_base_cents as f64 / gross_base_total * 100.0)
    } else {
        0.0
    };
    let mut positions: Vec<PortfolioPosition> = rows.into_iter().map(|(p, _, _)| p).collect();
    positions.sort_by(|a, b| {
        a.closed
            .cmp(&b.closed)
            .then(b.market_value_base_cents.cmp(&a.market_value_base_cents))
            .then(a.symbol.cmp(&b.symbol))
    });
    (positions, totals)
}

// =============================================================================
// Database: loading and the endpoints
// =============================================================================

type CandleRow = (
    String,
    DateTime<Utc>,
    Decimal,
    Decimal,
    Decimal,
    Decimal,
    Option<i64>,
);
/// `(provider_symbol, ts, numerator, denominator)` of a split.
type SplitRow = (String, DateTime<Utc>, Option<Decimal>, Option<Decimal>);
/// `(ts, kind, amount, numerator, denominator)` of a market event.
type EventRow = (
    DateTime<Utc>,
    String,
    Option<Decimal>,
    Option<Decimal>,
    Option<Decimal>,
);

/// Everything the views read, loaded once per request.
struct Loaded {
    assets: Vec<PortfolioAsset>,
    txs: HashMap<Uuid, Vec<PortfolioTransaction>>,
    ctx: MarketContext,
    tesouro: HashMap<Uuid, (String, NaiveDate)>,
}

impl LifeOpsService {
    async fn load_daily_closes(
        &self,
        symbols: &[String],
        from: Option<NaiveDate>,
    ) -> Result<HashMap<String, BTreeMap<NaiveDate, Ohlc>>, ApiError> {
        let from_ts =
            from.map(|d| Utc.from_utc_datetime(&d.and_hms_opt(0, 0, 0).unwrap_or_default()));
        let rows: Vec<CandleRow> = sqlx::query_as(
            "SELECT provider_symbol, ts, open, high, low, close, volume FROM market_candles \
             WHERE interval = '1d' AND provider_symbol = ANY($1) AND ($2::timestamptz IS NULL OR ts >= $2) \
             ORDER BY ts",
        )
        .bind(symbols)
        .bind(from_ts)
        .fetch_all(&self.pool)
        .await?;
        let mut out: HashMap<String, BTreeMap<NaiveDate, Ohlc>> = HashMap::new();
        for (sym, ts, o, h, l, c, _) in rows {
            out.entry(sym).or_default().insert(
                ts.date_naive(),
                Ohlc {
                    o: f(o),
                    h: f(h),
                    l: f(l),
                    c: f(c),
                },
            );
        }
        Ok(out)
    }

    async fn load_market_context(
        &self,
        from: Option<NaiveDate>,
    ) -> Result<MarketContext, ApiError> {
        let lookback = from.map(|d| d - Duration::days(30));
        let series = self
            .load_daily_closes(
                &[
                    FX_USD_BRL_SYMBOL.to_string(),
                    IBOV_SYMBOL.to_string(),
                    SP500_SYMBOL.to_string(),
                ],
                lookback,
            )
            .await?;
        let closes = |sym: &str| -> BTreeMap<NaiveDate, f64> {
            series
                .get(sym)
                .map(|m| m.iter().map(|(d, o)| (*d, o.c)).collect())
                .unwrap_or_default()
        };
        // FX: the full history (cost basis at each trade date needs old rates too).
        let fx_rows: Vec<(DateTime<Utc>, Decimal)> = sqlx::query_as(
            "SELECT ts, close FROM market_candles WHERE provider_symbol = $1 AND interval = '1d' ORDER BY ts",
        )
        .bind(FX_USD_BRL_SYMBOL)
        .fetch_all(&self.pool)
        .await?;
        let fx: BTreeMap<NaiveDate, f64> = fx_rows
            .into_iter()
            .map(|(ts, c)| (ts.date_naive(), f(c)))
            .collect();
        let (fx_today, _) = self.get_cached_fx_usd_brl().await?;
        let rates: Vec<(String, NaiveDate, Decimal)> =
            sqlx::query_as("SELECT series, date, rate_pct FROM benchmark_rates ORDER BY date")
                .fetch_all(&self.pool)
                .await?;
        let mut cdi = BTreeMap::new();
        let mut ipca = BTreeMap::new();
        for (series, date, rate) in rates {
            match series.as_str() {
                "cdi" => {
                    cdi.insert(date, rate);
                }
                "ipca" => {
                    ipca.insert(date, rate);
                }
                _ => {}
            }
        }
        Ok(MarketContext {
            fx,
            fx_today: f(fx_today),
            ibov: closes(IBOV_SYMBOL),
            sp500: closes(SP500_SYMBOL),
            cdi,
            ipca,
        })
    }

    async fn load_portfolio(&self, from: Option<NaiveDate>) -> Result<Loaded, ApiError> {
        let assets =
            sqlx::query_as::<_, PortfolioAsset>("SELECT * FROM portfolio_assets ORDER BY symbol")
                .fetch_all(&self.pool)
                .await?;
        let all_txs = sqlx::query_as::<_, PortfolioTransaction>(
            "SELECT t.*, a.symbol FROM portfolio_transactions t JOIN portfolio_assets a ON a.id = t.asset_id \
             ORDER BY t.trade_date, t.created_at, t.id",
        )
        .fetch_all(&self.pool)
        .await?;
        let mut txs: HashMap<Uuid, Vec<PortfolioTransaction>> = HashMap::new();
        for tx in all_txs {
            txs.entry(tx.asset_id).or_default().push(tx);
        }
        let ctx = self.load_market_context(from).await?;
        let tesouro = self.tesouro_matches(&assets).await?;
        Ok(Loaded {
            assets,
            txs,
            ctx,
            tesouro,
        })
    }

    /// Builds the valuation inputs of the holdings to chart (held now, or with a ledger).
    async fn valuation_assets(
        &self,
        loaded: &Loaded,
        candles_from: Option<NaiveDate>,
        today: NaiveDate,
    ) -> Result<Vec<ValuationAsset>, ApiError> {
        let included: Vec<&PortfolioAsset> = loaded
            .assets
            .iter()
            .filter(|a| a.in_portfolio || loaded.txs.contains_key(&a.id))
            .collect();
        let providers: HashMap<Uuid, String> = included
            .iter()
            .filter_map(|a| {
                provider_symbol_for(
                    &a.symbol,
                    a.asset_class,
                    a.currency,
                    a.provider_symbol.as_deref(),
                )
                .map(|p| (a.id, p))
            })
            .collect();
        let symbols: Vec<String> = providers
            .values()
            .cloned()
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        let candles = self
            .load_daily_closes(&symbols, candles_from.map(|d| d - Duration::days(30)))
            .await?;
        let split_rows: Vec<SplitRow> = sqlx::query_as(
            "SELECT provider_symbol, ts, numerator, denominator FROM market_events \
             WHERE kind = 'split' AND provider_symbol = ANY($1) ORDER BY ts",
        )
        .bind(&symbols)
        .fetch_all(&self.pool)
        .await?;
        let mut splits: HashMap<String, Vec<(NaiveDate, f64)>> = HashMap::new();
        for (sym, ts, num, den) in split_rows {
            if let (Some(n), Some(d)) = (num, den)
                && n > Decimal::ZERO
                && d > Decimal::ZERO
            {
                splits
                    .entry(sym)
                    .or_default()
                    .push((ts.date_naive(), f(n / d)));
            }
        }
        let ipca = IpcaIndex::new(&loaded.ctx.ipca, today);
        let mut out = Vec::new();
        for a in included {
            let entries: Vec<LedgerEntry> = {
                let mut e: Vec<LedgerEntry> = loaded
                    .txs
                    .get(&a.id)
                    .map(|txs| {
                        txs.iter()
                            .map(|t| LedgerEntry::from_transaction(t, Decimal::ONE))
                            .collect()
                    })
                    .unwrap_or_default();
                sort_entries(&mut e);
                e
            };
            let fallback = if a.current_price_cents > 0 {
                a.current_price_cents
            } else {
                a.avg_cost_cents
            } as f64;
            let (pricing, expects) = if let Some(ps) = providers.get(&a.id) {
                (
                    Pricing::Market {
                        // Stored candles are prices in currency units; ledger flows, Tesouro
                        // prices and the fallback are cents.
                        candles: candles
                            .get(ps)
                            .map(|m| m.iter().map(|(d, o)| (*d, o.scale(100.0))).collect())
                            .unwrap_or_default(),
                        splits: splits.get(ps).cloned().unwrap_or_default(),
                        fallback,
                    },
                    true,
                )
            } else if let Some((title, maturity)) = loaded.tesouro.get(&a.id) {
                let rows: Vec<(NaiveDate, Decimal)> = sqlx::query_as(
                    "SELECT date, pu_sell FROM tesouro_prices WHERE title_type = $1 AND maturity = $2 \
                     AND pu_sell IS NOT NULL AND ($3::date IS NULL OR date >= $3) ORDER BY date",
                )
                .bind(title)
                .bind(maturity)
                .bind(candles_from.map(|d| d - Duration::days(30)))
                .fetch_all(&self.pool)
                .await?;
                let prices = rows.into_iter().map(|(d, p)| (d, f(p) * 100.0)).collect();
                (Pricing::Series { prices, fallback }, false)
            } else if let Some(index) = a.fi_index {
                (
                    self.fi_pricing(a, index, &loaded.ctx, &ipca, &entries, today),
                    false,
                )
            } else {
                (Pricing::Flat(fallback), false)
            };
            out.push(ValuationAsset {
                id: a.id,
                symbol: a.symbol.clone(),
                class: a.asset_class,
                currency: a.currency,
                entries,
                fixed_quantity: a.quantity,
                approx_cost_per_unit: a.avg_cost_cents as f64,
                pricing,
                expects_market_data: expects,
            });
        }
        Ok(out)
    }

    fn fi_pricing(
        &self,
        a: &PortfolioAsset,
        index: FixedIncomeIndex,
        ctx: &MarketContext,
        ipca: &IpcaIndex,
        entries: &[LedgerEntry],
        today: NaiveDate,
    ) -> Pricing {
        let growth = FiGrowth::new(
            index,
            a.fi_rate_pct.map(f).unwrap_or(100.0),
            a.fi_maturity_date,
            &ctx.cdi,
            ipca,
        );
        let start = a
            .fi_start_date
            .or_else(|| entries.first().map(|e| e.date))
            .unwrap_or_else(|| a.created_at.date_naive());
        let manual_today = a.quote_source == "manual"
            && a.current_price_cents > 0
            && a.last_quote_at.is_some_and(|t| t.date_naive() == today);
        Pricing::FixedIncome {
            growth: Box::new(growth),
            start,
            principal_per_unit: a.avg_cost_cents as f64,
            override_today: manual_today.then_some(a.current_price_cents as f64),
        }
    }

    /// Today's price per unit of fixed-income assets (native cents) and its source.
    async fn todays_fi_prices(
        &self,
        loaded: &Loaded,
        today: NaiveDate,
    ) -> Result<HashMap<Uuid, (f64, String)>, ApiError> {
        let mut out = HashMap::new();
        let fi_assets: Vec<&PortfolioAsset> = loaded
            .assets
            .iter()
            .filter(|a| a.fi_index.is_some() && !loaded.tesouro.contains_key(&a.id))
            .filter(|a| {
                provider_symbol_for(
                    &a.symbol,
                    a.asset_class,
                    a.currency,
                    a.provider_symbol.as_deref(),
                )
                .is_none()
            })
            .collect();
        if fi_assets.is_empty() {
            return Ok(out);
        }
        let ipca = IpcaIndex::new(&loaded.ctx.ipca, today);
        for a in fi_assets {
            let mut entries: Vec<LedgerEntry> = loaded
                .txs
                .get(&a.id)
                .map(|txs| {
                    txs.iter()
                        .map(|t| LedgerEntry::from_transaction(t, Decimal::ONE))
                        .collect()
                })
                .unwrap_or_default();
            sort_entries(&mut entries);
            let pricing = self.fi_pricing(
                a,
                a.fi_index.unwrap_or(FixedIncomeIndex::Cdi),
                &loaded.ctx,
                &ipca,
                &entries,
                today,
            );
            let manual = matches!(
                &pricing,
                Pricing::FixedIncome {
                    override_today: Some(_),
                    ..
                }
            );
            let asset = ValuationAsset {
                id: a.id,
                symbol: a.symbol.clone(),
                class: a.asset_class,
                currency: a.currency,
                entries,
                fixed_quantity: a.quantity,
                approx_cost_per_unit: a.avg_cost_cents as f64,
                pricing,
                expects_market_data: false,
            };
            let days = value_matrix(
                std::slice::from_ref(&asset),
                &loaded.ctx,
                a.currency,
                &[today],
                today,
            );
            let value = days.first().map_or(0.0, |d| d.total.c);
            let qty = if asset.entries.is_empty() {
                f(a.quantity)
            } else {
                let mut st = LedgerState::default();
                for e in &asset.entries {
                    st.apply(e);
                }
                f(st.quantity)
            };
            if qty > 0.0 && value > 0.0 {
                out.insert(
                    a.id,
                    (
                        value / qty,
                        if manual { "manual" } else { "fixed_income" }.to_string(),
                    ),
                );
            }
        }
        Ok(out)
    }

    /// `GET /api/finance/portfolio/positions`.
    pub async fn get_portfolio_positions(
        &self,
        base: Option<CurrencyCode>,
    ) -> Result<PositionsResponse, ApiError> {
        let base = base.unwrap_or(CurrencyCode::Brl);
        let today = Utc::now().date_naive();
        let loaded = self.load_portfolio(None).await?;
        let prices = self.todays_fi_prices(&loaded, today).await?;
        let (positions, totals) = compute_positions(
            &PositionInputs {
                assets: &loaded.assets,
                txs: &loaded.txs,
                prices: &prices,
                ctx: &loaded.ctx,
            },
            base,
        );
        Ok(PositionsResponse {
            currency: base,
            as_of: Utc::now(),
            fx_usd_brl: Decimal::from_f64(loaded.ctx.fx_today)
                .unwrap_or_default()
                .round_dp(6),
            positions,
            totals,
        })
    }

    /// Start of the `ALL` range: the first transaction, else the first stored candle of a holding.
    async fn all_range_start(
        &self,
        loaded: &Loaded,
        today: NaiveDate,
    ) -> Result<NaiveDate, ApiError> {
        if let Some(first) = loaded.txs.values().flatten().map(|t| t.trade_date).min() {
            return Ok(first);
        }
        let symbols: Vec<String> = loaded
            .assets
            .iter()
            .filter(|a| a.in_portfolio)
            .filter_map(|a| {
                provider_symbol_for(
                    &a.symbol,
                    a.asset_class,
                    a.currency,
                    a.provider_symbol.as_deref(),
                )
            })
            .collect();
        let first: Option<DateTime<Utc>> = sqlx::query_scalar(
            "SELECT MIN(ts) FROM market_candles WHERE interval = '1d' AND provider_symbol = ANY($1)",
        )
        .bind(&symbols)
        .fetch_one(&self.pool)
        .await?;
        Ok(first
            .map(|t| t.date_naive())
            .unwrap_or_else(|| today.checked_sub_months(Months::new(12)).unwrap_or(today)))
    }

    async fn history_days(
        &self,
        range: &str,
        base: CurrencyCode,
    ) -> Result<
        (
            String,
            Loaded,
            Vec<ValuationAsset>,
            Vec<DayValues>,
            NaiveDate,
        ),
        ApiError,
    > {
        let today = Utc::now().date_naive();
        let (key, start) = range_start(range, today)?;
        let loaded = self.load_portfolio(start).await?;
        let start = match start {
            Some(s) => s,
            None => self.all_range_start(&loaded, today).await?,
        };
        let assets = self.valuation_assets(&loaded, Some(start), today).await?;
        let dates = weekday_grid(start, today);
        let days = trim_leading_empty_days(value_matrix(&assets, &loaded.ctx, base, &dates, today));
        Ok((key, loaded, assets, days, today))
    }

    /// `GET /api/finance/portfolio/history`.
    pub async fn get_portfolio_history(
        &self,
        range: &str,
        base: Option<CurrencyCode>,
    ) -> Result<PortfolioHistoryResponse, ApiError> {
        let base = base.unwrap_or(CurrencyCode::Brl);
        let (key, loaded, assets, days, today) = self.history_days(range, base).await?;
        let (interval, candles, invested, twr, benchmarks) =
            build_history(&days, &loaded.ctx, base, today);
        let missing: Vec<String> = assets
            .iter()
            .filter(|a| a.expects_market_data && !a.pricing.has_data())
            .map(|a| a.symbol.clone())
            .collect();
        let mut missing_benchmarks = Vec::new();
        for (name, series) in [
            ("ibov", &benchmarks.ibov),
            ("sp500", &benchmarks.sp500),
            ("cdi", &benchmarks.cdi),
            ("ipca", &benchmarks.ipca),
        ] {
            if series.is_empty() {
                missing_benchmarks.push(name.to_string());
            }
        }
        let from = days.iter().find(|d| d.total.c > 0.0).map(|d| d.date);
        let approximate = assets
            .iter()
            .any(|a| a.entries.is_empty() && a.fixed_quantity > Decimal::ZERO)
            || loaded.txs.is_empty();
        Ok(PortfolioHistoryResponse {
            currency: base,
            range: key,
            interval,
            candles,
            invested,
            twr,
            benchmarks,
            as_of: Utc::now(),
            coverage: HistoryCoverage {
                from,
                missing,
                missing_benchmarks,
            },
            approximate,
        })
    }

    /// `GET /api/finance/portfolio/allocation-history`.
    pub async fn get_allocation_history(
        &self,
        range: &str,
        base: Option<CurrencyCode>,
        by: &str,
    ) -> Result<AllocationHistoryResponse, ApiError> {
        let base = base.unwrap_or(CurrencyCode::Brl);
        let by = match by.trim().to_ascii_lowercase().as_str() {
            "" | "class" => "class",
            "currency" => "currency",
            other => {
                return Err(ApiError::bad_request(format!(
                    "by must be 'class' or 'currency' (got '{other}')"
                )));
            }
        };
        let (key, loaded, assets, days, _) = self.history_days(range, base).await?;
        let cfg = self.get_retirement_config().await?;
        let macro_targets: BTreeMap<String, f64> = cfg
            .macro_class_targets_json
            .as_object()
            .map(|o| {
                o.iter()
                    .filter_map(|(k, v)| {
                        v.as_f64()
                            .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
                            .map(|n| (k.clone(), n))
                    })
                    .filter(|(_, n)| *n > 0.0)
                    .collect()
            })
            .unwrap_or_default();
        let mut targets: BTreeMap<String, f64> = BTreeMap::new();
        let mut key_of: HashMap<Uuid, String> = HashMap::new();
        if by == "class" {
            let target_keys: BTreeSet<String> = macro_targets.keys().cloned().collect();
            for a in &assets {
                key_of.insert(a.id, target_key_for_class(a.class, &target_keys));
            }
            if macro_targets.is_empty() {
                for a in loaded.assets.iter().filter(|a| a.in_portfolio) {
                    *targets
                        .entry(target_key_for_class(a.asset_class, &BTreeSet::new()))
                        .or_insert(0.0) += f(a.target_weight_pct);
                }
            } else {
                targets = macro_targets;
            }
        } else {
            for a in &assets {
                key_of.insert(a.id, format!("{:?}", a.currency).to_ascii_uppercase());
            }
            for a in loaded.assets.iter().filter(|a| a.in_portfolio) {
                *targets
                    .entry(format!("{:?}", a.currency).to_ascii_uppercase())
                    .or_insert(0.0) += f(a.target_weight_pct);
            }
        }
        targets.retain(|_, v| *v > 0.0);
        for v in targets.values_mut() {
            *v = round2(*v);
        }
        Ok(AllocationHistoryResponse {
            currency: base,
            range: key,
            by: by.to_string(),
            points: allocation_points(&days, &key_of),
            targets,
        })
    }

    // =========================================================================
    // Candles
    // =========================================================================

    /// The candles stored for `provider_symbol` (or a Tesouro title) in a window.
    async fn stored_candles(
        &self,
        provider_symbol: &str,
        interval: &str,
        from: Option<DateTime<Utc>>,
    ) -> Result<Vec<Row6>, ApiError> {
        let rows: Vec<CandleRow> = sqlx::query_as(
            "SELECT provider_symbol, ts, open, high, low, close, volume FROM market_candles \
             WHERE provider_symbol = $1 AND interval = $2 AND ($3::timestamptz IS NULL OR ts >= $3) ORDER BY ts",
        )
        .bind(provider_symbol)
        .bind(interval)
        .bind(from)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows
            .into_iter()
            .map(|(_, ts, o, h, l, c, v)| (ts, o, h, l, c, v))
            .collect())
    }

    async fn tesouro_candles(
        &self,
        title: &str,
        maturity: NaiveDate,
        from: Option<NaiveDate>,
    ) -> Result<Vec<Row6>, ApiError> {
        let rows: Vec<(NaiveDate, Decimal)> = sqlx::query_as(
            "SELECT date, pu_sell FROM tesouro_prices WHERE title_type = $1 AND maturity = $2 \
             AND pu_sell IS NOT NULL AND ($3::date IS NULL OR date >= $3) ORDER BY date",
        )
        .bind(title)
        .bind(maturity)
        .bind(from)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows
            .into_iter()
            .map(|(d, p)| {
                (
                    Utc.from_utc_datetime(&d.and_hms_opt(0, 0, 0).unwrap_or_default()),
                    p,
                    p,
                    p,
                    p,
                    None,
                )
            })
            .collect())
    }

    /// `GET /api/finance/market/candles`.
    pub async fn get_market_candles(
        &self,
        symbol: &str,
        interval: Option<&str>,
        range: &str,
    ) -> Result<MarketCandlesResponse, ApiError> {
        let input = symbol.trim();
        if input.is_empty() {
            return Err(ApiError::bad_request("symbol is required"));
        }
        let today = Utc::now().date_naive();
        let (range_key, start) = range_start(range, today)?;
        let interval = match interval.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
            None | Some("") => match range_key.as_str() {
                "1D" | "7D" => "15m",
                "5Y" | "ALL" | "2Y" => "1wk",
                _ => "1d",
            }
            .to_string(),
            Some("15m") => "15m".to_string(),
            Some("1d") => "1d".to_string(),
            Some("1wk") | Some("1w") => "1wk".to_string(),
            Some(other) => {
                return Err(ApiError::bad_request(format!(
                    "interval must be 15m, 1d or 1wk (got '{other}')"
                )));
            }
        };
        let asset = sqlx::query_as::<_, PortfolioAsset>(
            "SELECT * FROM portfolio_assets WHERE UPPER(symbol) = UPPER($1)",
        )
        .bind(input)
        .fetch_optional(&self.pool)
        .await?;
        let tesouro = match &asset {
            Some(a) => self
                .tesouro_matches(std::slice::from_ref(a))
                .await?
                .remove(&a.id),
            None => None,
        };
        let provider = match &asset {
            Some(a) => provider_symbol_for(
                &a.symbol,
                a.asset_class,
                a.currency,
                a.provider_symbol.as_deref(),
            ),
            None => Some(input.to_ascii_uppercase()),
        };
        let currency_of_series = |s: Option<String>| match s.as_deref() {
            Some("BRL") => Some(CurrencyCode::Brl),
            Some("USD") => Some(CurrencyCode::Usd),
            _ => None,
        };

        if provider.is_none()
            && let Some((title, maturity)) = &tesouro
        {
            let from = start.filter(|_| interval != "15m");
            let rows = self.tesouro_candles(title, *maturity, from).await?;
            let rows = if interval == "1wk" {
                weekly_rows(&rows)
            } else {
                rows
            };
            return Ok(MarketCandlesResponse {
                symbol: input.to_string(),
                provider_symbol: Some(tesouro_provider_symbol(title, *maturity)),
                currency: Some(CurrencyCode::Brl),
                interval: if interval == "15m" {
                    "1d".to_string()
                } else {
                    interval
                },
                range: range_key,
                as_of: rows.last().map(|r| r.0),
                source: if rows.is_empty() { "none" } else { "tesouro" }.to_string(),
                candles: rows.iter().map(to_market_candle).collect(),
                events: Vec::new(),
            });
        }
        let Some(provider) = provider else {
            return Ok(MarketCandlesResponse {
                symbol: input.to_string(),
                provider_symbol: None,
                currency: asset.as_ref().map(|a| a.currency),
                interval,
                range: range_key,
                candles: Vec::new(),
                events: Vec::new(),
                source: "none".to_string(),
                as_of: None,
            });
        };
        let (rows, interval_used) = self
            .candles_in_range(&provider, &interval, &range_key, start)
            .await?;
        let series: Option<(Option<String>, Option<DateTime<Utc>>)> = sqlx::query_as(
            "SELECT currency, last_fetched_at FROM market_series WHERE provider_symbol = $1 AND interval = '1d'",
        )
        .bind(&provider)
        .fetch_optional(&self.pool)
        .await?;
        // A series row exists once a fetch was attempted (even a failed one: delisted symbols).
        let attempted = series.is_some();
        let (series_currency, fetched_at) = series.unwrap_or((None, None));
        let window_from = rows.first().map(|r| r.0);
        let events: Vec<EventRow> = sqlx::query_as(
            "SELECT ts, kind, amount, numerator, denominator FROM market_events WHERE provider_symbol = $1 \
             AND ($2::timestamptz IS NULL OR ts >= $2) ORDER BY ts",
        )
        .bind(&provider)
        .bind(window_from)
        .fetch_all(&self.pool)
        .await?;
        let events = events
            .into_iter()
            .map(|(ts, kind, amount, num, den)| {
                let split = kind == "split";
                MarketEvent {
                    t: ts.timestamp(),
                    kind: if split {
                        MarketEventKind::Split
                    } else {
                        MarketEventKind::Dividend
                    },
                    amount: amount.map(f),
                    ratio: match (num, den) {
                        (Some(n), Some(d)) if d > Decimal::ZERO => Some(f(n / d)),
                        _ => None,
                    },
                    numerator: num.map(f),
                    denominator: den.map(f),
                }
            })
            .collect();
        Ok(MarketCandlesResponse {
            symbol: input.to_string(),
            provider_symbol: Some(provider),
            currency: currency_of_series(series_currency).or(asset.as_ref().map(|a| a.currency)),
            interval: interval_used,
            range: range_key,
            // `pending`: an asset's market symbol never fetched yet (new assets are fetched at once);
            // `disabled`: market data is off; `none`: fetched (or failed), nothing in range.
            source: if !rows.is_empty() {
                "yahoo"
            } else if !self.market_data_enabled() {
                "disabled"
            } else if !attempted && asset.is_some() {
                "pending"
            } else {
                "none"
            }
            .to_string(),
            as_of: fetched_at.or(rows.last().map(|r| r.0)),
            candles: rows.iter().map(to_market_candle).collect(),
            events,
        })
    }

    /// Candles of a range: 15m for the last session (1D) or 7 days (7D), daily otherwise, weekly
    /// when asked (or for `ALL` spans over two years in the legacy endpoint). Falls back from 15m to
    /// daily when no intraday bars are stored.
    async fn candles_in_range(
        &self,
        provider: &str,
        interval: &str,
        range_key: &str,
        start: Option<NaiveDate>,
    ) -> Result<(Vec<Row6>, String), ApiError> {
        if interval == "15m" {
            let recent = self
                .stored_candles(
                    provider,
                    "15m",
                    Some(Utc::now() - Duration::days(super::refresh::INTRADAY_KEEP_DAYS + 1)),
                )
                .await?;
            if let Some(last) = recent.last().map(|r| r.0) {
                let market = market_of(provider);
                let rows: Vec<_> = match range_key {
                    "1D" => {
                        let session = local_date(market, last);
                        recent
                            .into_iter()
                            .filter(|r| local_date(market, r.0) == session)
                            .collect()
                    }
                    "7D" => recent
                        .into_iter()
                        .filter(|r| r.0 > last - Duration::days(7))
                        .collect(),
                    _ => {
                        let from = start.map(|d| {
                            Utc.from_utc_datetime(&d.and_hms_opt(0, 0, 0).unwrap_or_default())
                        });
                        recent
                            .into_iter()
                            .filter(|r| from.is_none_or(|f| r.0 >= f))
                            .collect()
                    }
                };
                return Ok((rows, "15m".to_string()));
            }
        }
        let from = match range_key {
            // Daily fallback of the intraday ranges: the last few sessions.
            "1D" => Some(Utc::now() - Duration::days(5)),
            "7D" => Some(Utc::now() - Duration::days(8)),
            _ => start.map(|d| Utc.from_utc_datetime(&d.and_hms_opt(0, 0, 0).unwrap_or_default())),
        };
        let mut rows = self.stored_candles(provider, "1d", from).await?;
        if range_key == "1D" && rows.len() > 2 {
            rows.drain(..rows.len() - 2);
        }
        if interval == "1wk" {
            return Ok((weekly_rows(&rows), "1wk".to_string()));
        }
        Ok((rows, "1d".to_string()))
    }

    /// Stored candles for the legacy `/assets/{id}/candles` ranges (`None` when nothing is stored).
    pub(crate) async fn stored_asset_candles(
        &self,
        asset: &PortfolioAsset,
        range_key: &str,
    ) -> Result<Option<(Vec<CandlestickBar>, String)>, ApiError> {
        let today = Utc::now().date_naive();
        let start = match range_key {
            "1D" | "7D" => None,
            "1M" => today.checked_sub_months(Months::new(1)),
            "1Y" => today.checked_sub_months(Months::new(12)),
            _ => None,
        };
        let interval = if matches!(range_key, "1D" | "7D") {
            "15m"
        } else {
            "1d"
        };
        let (rows, source) = match provider_symbol_for(
            &asset.symbol,
            asset.asset_class,
            asset.currency,
            asset.provider_symbol.as_deref(),
        ) {
            Some(provider) => {
                let (mut rows, _) = self
                    .candles_in_range(&provider, interval, range_key, start)
                    .await?;
                if range_key == "ALL"
                    && let (Some(first), Some(last)) = (rows.first(), rows.last())
                    && (last.0 - first.0).num_days() > 730
                {
                    rows = weekly_rows(&rows);
                }
                (rows, "yahoo")
            }
            None => match self
                .tesouro_matches(std::slice::from_ref(asset))
                .await?
                .remove(&asset.id)
            {
                Some((title, maturity)) => {
                    let from = match range_key {
                        "1D" => Some(today - Duration::days(5)),
                        "7D" => Some(today - Duration::days(8)),
                        _ => start,
                    };
                    let mut rows = self.tesouro_candles(&title, maturity, from).await?;
                    if range_key == "ALL"
                        && let (Some(first), Some(last)) = (rows.first(), rows.last())
                        && (last.0 - first.0).num_days() > 730
                    {
                        rows = weekly_rows(&rows);
                    }
                    (rows, "tesouro")
                }
                None => return Ok(None),
            },
        };
        if rows.is_empty() {
            return Ok(None);
        }
        let to_cents = |d: Decimal| super::symbols::to_cents(d).max(1);
        let bars = rows
            .iter()
            .map(|(ts, o, h, l, c, v)| CandlestickBar {
                timestamp: ts.to_rfc3339(),
                open_cents: to_cents(*o),
                high_cents: to_cents(*h),
                low_cents: to_cents(*l),
                close_cents: to_cents(*c),
                volume: v.unwrap_or(0),
            })
            .collect();
        Ok(Some((bars, source.to_string())))
    }

    /// Writes today's value of bank fixed-income assets into their price (`quote_source =
    /// 'fixed_income'`), except where the operator set a price by hand today. Returns the symbols
    /// changed.
    pub async fn revalue_fixed_income(&self) -> Result<Vec<String>, ApiError> {
        let has_fi: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM portfolio_assets WHERE fi_index IS NOT NULL)",
        )
        .fetch_one(&self.pool)
        .await?;
        if !has_fi {
            return Ok(Vec::new());
        }
        let today = Utc::now().date_naive();
        let loaded = self.load_portfolio(Some(today)).await?;
        let prices = self.todays_fi_prices(&loaded, today).await?;
        let mut changed = Vec::new();
        for a in &loaded.assets {
            let Some((price, source)) = prices.get(&a.id) else {
                continue;
            };
            if source == "manual" {
                continue;
            }
            let cents = price.round() as i64;
            if cents == a.current_price_cents && a.quote_source == "fixed_income" {
                continue;
            }
            let previous = if a.quote_source == "fixed_income"
                && a.last_quote_at.is_some_and(|t| t.date_naive() < today)
            {
                Some(a.current_price_cents)
            } else {
                a.previous_close_cents
            };
            sqlx::query(
                "UPDATE portfolio_assets SET current_price_cents = $2, previous_close_cents = $3, \
                 quote_source = 'fixed_income', last_quote_at = NOW(), updated_at = NOW() WHERE id = $1",
            )
            .bind(a.id)
            .bind(cents)
            .bind(previous)
            .execute(&self.pool)
            .await?;
            changed.push(a.symbol.clone());
        }
        Ok(changed)
    }
}

use super::refresh::Bar as Row6;

fn to_market_candle(r: &Row6) -> MarketCandle {
    MarketCandle {
        t: r.0.timestamp(),
        o: f(r.1),
        h: f(r.2),
        l: f(r.3),
        c: f(r.4),
        v: r.5,
    }
}

/// Daily rows -> ISO-week rows (open of the first day, close of the last, extremes, summed volume).
fn weekly_rows(rows: &[Row6]) -> Vec<Row6> {
    let mut out: Vec<Row6> = Vec::new();
    let mut week: Option<chrono::IsoWeek> = None;
    for r in rows {
        let w = r.0.date_naive().iso_week();
        if week == Some(w)
            && let Some(last) = out.last_mut()
        {
            last.2 = last.2.max(r.2);
            last.3 = last.3.min(r.3);
            last.4 = r.4;
            last.5 = match (last.5, r.5) {
                (Some(a), Some(b)) => Some(a + b),
                (a, b) => a.or(b),
            };
        } else {
            out.push(*r);
            week = Some(w);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::str::FromStr;

    fn d(s: &str) -> Decimal {
        Decimal::from_str(s).unwrap()
    }
    fn day(y: i32, m: u32, dd: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(y, m, dd).unwrap()
    }
    fn buy(date: NaiveDate, qty: &str, price: i64) -> LedgerEntry {
        LedgerEntry {
            kind: TransactionKind::Buy,
            date,
            quantity: d(qty),
            split_ratio: None,
            price: Some(Decimal::from(price)),
            fees: Decimal::ZERO,
            total: None,
            fx: Decimal::ONE,
        }
    }
    fn market(
        id: u128,
        ccy: CurrencyCode,
        entries: Vec<LedgerEntry>,
        fixed: &str,
        candles: &[(NaiveDate, f64)],
        splits: Vec<(NaiveDate, f64)>,
    ) -> ValuationAsset {
        ValuationAsset {
            id: Uuid::from_u128(id),
            symbol: format!("A{id}"),
            class: AssetClass::BrEquity,
            currency: ccy,
            entries,
            fixed_quantity: d(fixed),
            approx_cost_per_unit: 0.0,
            pricing: Pricing::Market {
                candles: candles
                    .iter()
                    .map(|(dt, c)| {
                        (
                            *dt,
                            Ohlc {
                                o: *c,
                                h: c + 1.0,
                                l: c - 1.0,
                                c: *c,
                            },
                        )
                    })
                    .collect(),
                splits,
                fallback: 0.0,
            },
            expects_market_data: true,
        }
    }

    #[test]
    fn split_factor_scales_ledger_quantities_only() {
        // Adjusted closes: 50 before and after a 2:1 split on Jan 4 (real price 100 before).
        let candles = [
            (day(2024, 1, 2), 50.0),
            (day(2024, 1, 3), 50.0),
            (day(2024, 1, 4), 50.0),
        ];
        let splits = vec![(day(2024, 1, 4), 2.0)];
        let mut split_tx = buy(day(2024, 1, 4), "10", 0);
        split_tx.kind = TransactionKind::Split;
        split_tx.price = None;
        split_tx.split_ratio = Some(d("2"));
        let ledger = market(
            1,
            CurrencyCode::Brl,
            vec![buy(day(2024, 1, 2), "10", 10_000), split_tx],
            "0",
            &candles,
            splits.clone(),
        );
        let ctx = MarketContext {
            fx_today: 5.0,
            ..MarketContext::default()
        };
        let dates = weekday_grid(day(2024, 1, 2), day(2024, 1, 4));
        let days = value_matrix(&[ledger], &ctx, CurrencyCode::Brl, &dates, day(2024, 1, 4));
        // 10 shares × 50 × 2 (split after) = 1000 before; 20 × 50 after.
        assert_eq!(days[0].total.c, 1000.0);
        assert_eq!(days[1].total.c, 1000.0);
        assert_eq!(days[2].total.c, 1000.0);
        // Approximate: today's 20 shares × adjusted close, no factor.
        let approx = market(2, CurrencyCode::Brl, Vec::new(), "20", &candles, splits);
        let days = value_matrix(&[approx], &ctx, CurrencyCode::Brl, &dates, day(2024, 1, 4));
        assert_eq!(days[0].total.c, 1000.0);
        assert_eq!(days[0].total.h, 20.0 * 51.0);
    }

    #[test]
    fn fx_conversion_uses_each_days_rate_and_carries_forward() {
        let candles = [(day(2024, 1, 2), 100.0), (day(2024, 1, 3), 110.0)];
        let usd = market(
            1,
            CurrencyCode::Usd,
            vec![buy(day(2024, 1, 2), "1", 10_000)],
            "0",
            &candles,
            Vec::new(),
        );
        let ctx = MarketContext {
            fx: [(day(2024, 1, 2), 5.0), (day(2024, 1, 3), 5.5)]
                .into_iter()
                .collect(),
            fx_today: 6.0,
            ..MarketContext::default()
        };
        let dates = weekday_grid(day(2024, 1, 2), day(2024, 1, 5));
        let days = value_matrix(
            std::slice::from_ref(&usd),
            &ctx,
            CurrencyCode::Brl,
            &dates,
            day(2024, 1, 5),
        );
        assert_eq!(days[0].total.c, 500.0);
        assert_eq!(days[1].total.c, 605.0);
        // Jan 4-5: no candle, no FX -> last close and last rate.
        assert_eq!(days[3].total.c, 605.0);
        assert_eq!(days[0].invested, 50_000.0, "the buy at Jan 2's rate");
        let usd_days = value_matrix(&[usd], &ctx, CurrencyCode::Usd, &dates, day(2024, 1, 5));
        assert_eq!(usd_days[1].total.c, 110.0);
        // A BRL asset in a USD base divides by the rate.
        assert!((fx_factor(CurrencyCode::Brl, CurrencyCode::Usd, 5.0) - 0.2).abs() < 1e-12);
    }

    #[test]
    fn twr_ignores_contributions_and_counts_income() {
        let candles = [
            (day(2024, 1, 1), 100.0),
            (day(2024, 1, 2), 110.0),
            (day(2024, 1, 3), 110.0),
            (day(2024, 1, 4), 121.0),
        ];
        // 1 share on day 1, another bought on day 3 at 110, and 5.5 cents of dividend on day 4.
        let mut div = buy(day(2024, 1, 4), "2", 0);
        div.kind = TransactionKind::Dividend;
        div.price = None;
        div.total = Some(d("22"));
        let a = market(
            1,
            CurrencyCode::Brl,
            vec![
                buy(day(2024, 1, 1), "1", 100),
                buy(day(2024, 1, 3), "1", 110),
                div,
            ],
            "0",
            &candles,
            Vec::new(),
        );
        let ctx = MarketContext {
            fx_today: 5.0,
            ..MarketContext::default()
        };
        let dates = vec![
            day(2024, 1, 1),
            day(2024, 1, 2),
            day(2024, 1, 3),
            day(2024, 1, 4),
        ];
        let days = value_matrix(&[a], &ctx, CurrencyCode::Brl, &dates, day(2024, 1, 4));
        assert_eq!(days[2].flow, 110.0);
        assert_eq!(days[3].income, 22.0);
        let twr = twr_index(&days);
        assert!((twr[1] - 110.0).abs() < 1e-9);
        assert!((twr[2] - 110.0).abs() < 1e-9, "the day-3 buy is not a gain");
        // Day 4: (242 + 22 − 0) / 220 − 1 = 20 %.
        assert!((twr[3] - 132.0).abs() < 1e-9, "{twr:?}");
        assert_eq!(days[3].invested, 210.0);
    }

    #[test]
    fn history_starts_at_the_first_holding() {
        let candles = [(day(2024, 1, 1), 10.0), (day(2024, 1, 4), 12.0)];
        let a = market(
            1,
            CurrencyCode::Brl,
            vec![buy(day(2024, 1, 3), "1", 1_000)],
            "0",
            &candles,
            Vec::new(),
        );
        let dates = weekday_grid(day(2024, 1, 1), day(2024, 1, 5));
        let days = value_matrix(
            &[a],
            &MarketContext::default(),
            CurrencyCode::Brl,
            &dates,
            day(2024, 1, 5),
        );
        let days = trim_leading_empty_days(days);
        assert_eq!(days.first().map(|d| d.date), Some(day(2024, 1, 3)));
        assert_eq!(twr_index(&days)[0], 100.0);
        assert!(
            trim_leading_empty_days(value_matrix(
                &[],
                &MarketContext::default(),
                CurrencyCode::Brl,
                &dates,
                day(2024, 1, 5)
            ))
            .is_empty()
        );
    }

    #[test]
    fn approximate_mode_uses_todays_quantity_and_counts_no_flows() {
        let candles = [(day(2024, 1, 1), 10.0), (day(2024, 1, 2), 12.0)];
        let a = market(1, CurrencyCode::Brl, Vec::new(), "3", &candles, Vec::new());
        let ctx = MarketContext::default();
        let days = value_matrix(
            &[a],
            &ctx,
            CurrencyCode::Brl,
            &[day(2024, 1, 1), day(2024, 1, 2)],
            day(2024, 1, 2),
        );
        assert_eq!(days[0].total.c, 30.0);
        assert_eq!(days[1].total.c, 36.0);
        assert_eq!(days[1].flow, 0.0);
        let twr = twr_index(&days);
        assert!((twr[1] - 120.0).abs() < 1e-9);
    }

    #[test]
    fn weekly_history_and_benchmarks_are_indexed_to_100() {
        let start = day(2021, 1, 4);
        let end = day(2024, 1, 5);
        let dates = weekday_grid(start, end);
        let candles: Vec<(NaiveDate, f64)> = dates
            .iter()
            .enumerate()
            .map(|(i, dt)| (*dt, 10.0 + i as f64 * 0.01))
            .collect();
        let a = market(1, CurrencyCode::Brl, Vec::new(), "1", &candles, Vec::new());
        let ctx = MarketContext {
            fx_today: 5.0,
            // A move inside the first week: the weekly index must still start at 100.
            ibov: [
                (start, 100_000.0),
                (day(2021, 1, 6), 101_000.0),
                (end, 130_000.0),
            ]
            .into_iter()
            .collect(),
            sp500: [(start, 4000.0), (end, 4800.0)].into_iter().collect(),
            fx: [(start, 5.0), (end, 5.0)].into_iter().collect(),
            cdi: weekday_grid(start, end)
                .into_iter()
                .map(|dt| (dt, d("0.04")))
                .collect(),
            ipca: [(day(2021, 1, 1), d("0.5"))].into_iter().collect(),
        };
        let days = value_matrix(&[a], &ctx, CurrencyCode::Brl, &dates, end);
        let (interval, candles, invested, twr, bench) =
            build_history(&days, &ctx, CurrencyCode::Brl, end);
        assert_eq!(interval, "1wk");
        assert_eq!(candles.len(), twr.len());
        assert_eq!(invested.len(), twr.len());
        assert_eq!(bench.ibov.first().unwrap().v, 100.0);
        assert_eq!(bench.ibov[1].v, 101.0, "later weeks hold their last value");
        assert_eq!(twr.first().unwrap().v, 100.0);
        assert!(twr[1].v > 100.0);
        assert!((bench.ibov.last().unwrap().v - 130.0).abs() < 1e-6);
        assert!((bench.sp500.last().unwrap().v - 120.0).abs() < 1e-6);
        assert!(bench.cdi.last().unwrap().v > 100.0);
        // IPCA at 0.5 %/month for 36 months ≈ 1.005^36.
        let ipca_end = bench.ipca.last().unwrap().v;
        assert!(
            (ipca_end / 100.0 - 1.005f64.powf(36.0)).abs() < 0.01,
            "{ipca_end}"
        );
        // Daily for short ranges.
        let short = weekday_grid(day(2024, 1, 1), end);
        let days = value_matrix(&[], &ctx, CurrencyCode::Usd, &short, end);
        let (interval, ..) = build_history(&days, &ctx, CurrencyCode::Usd, end);
        assert_eq!(interval, "1d");
    }

    #[test]
    fn fixed_income_grows_with_cdi_ipca_or_a_fixed_rate() {
        let start = day(2024, 1, 1);
        let cdi: BTreeMap<NaiveDate, Decimal> = weekday_grid(start, day(2024, 12, 31))
            .into_iter()
            .map(|dt| (dt, d("0.04")))
            .collect();
        let ipca = IpcaIndex::new(
            &[(day(2024, 1, 1), d("0.4"))].into_iter().collect(),
            day(2024, 12, 31),
        );
        let g = FiGrowth::new(FixedIncomeIndex::Cdi, 110.0, None, &cdi, &ipca);
        let ten_days = g.factor(start, day(2024, 1, 15));
        // 10 business days (Jan 1-12) at 0.044 %.
        assert!((ten_days - 1.00044f64.powi(10)).abs() < 1e-12, "{ten_days}");
        let pre = FiGrowth::new(FixedIncomeIndex::Prefixed, 12.0, None, &cdi, &ipca);
        let bd = CdiCurve::new(&cdi, 0.0).business_days(start, day(2024, 12, 31)) as f64;
        assert!((pre.factor(start, day(2024, 12, 31)) - 1.12f64.powf(bd / 252.0)).abs() < 1e-12);
        let real = FiGrowth::new(
            FixedIncomeIndex::Ipca,
            6.0,
            Some(day(2024, 6, 1)),
            &cdi,
            &ipca,
        );
        let to_maturity = real.factor(start, day(2024, 6, 1));
        assert_eq!(
            real.factor(start, day(2024, 12, 1)),
            to_maturity,
            "growth stops at maturity"
        );
        assert!(to_maturity > 1.0);

        // Units: R$ 1000 on day 1, R$ 1000 more after some growth; half sold later.
        let fi = ValuationAsset {
            id: Uuid::from_u128(9),
            symbol: "CDB".into(),
            class: AssetClass::BrFixedIncome,
            currency: CurrencyCode::Brl,
            entries: vec![
                buy(start, "1", 100_000),
                buy(day(2024, 1, 15), "1", 100_000),
            ],
            fixed_quantity: Decimal::ZERO,
            approx_cost_per_unit: 0.0,
            pricing: Pricing::FixedIncome {
                growth: Box::new(g.clone()),
                start,
                principal_per_unit: 0.0,
                override_today: None,
            },
            expects_market_data: false,
        };
        let ctx = MarketContext {
            cdi: cdi.clone(),
            fx_today: 5.0,
            ..MarketContext::default()
        };
        let dates = vec![start, day(2024, 1, 15), day(2024, 2, 1)];
        let days = value_matrix(&[fi], &ctx, CurrencyCode::Brl, &dates, day(2024, 2, 1));
        assert_eq!(days[0].total.c, 100_000.0);
        assert!((days[1].total.c - (100_000.0 * ten_days + 100_000.0)).abs() < 1e-6);
        let expected = (100_000.0 + 100_000.0 / ten_days) * g.factor(start, day(2024, 2, 1));
        assert!((days[2].total.c - expected).abs() < 1e-6);
    }

    #[test]
    fn allocation_points_group_by_key_weekly() {
        let candles = [(day(2024, 1, 1), 10.0), (day(2024, 1, 8), 30.0)];
        let a = market(1, CurrencyCode::Brl, Vec::new(), "1", &candles, Vec::new());
        let b = market(
            2,
            CurrencyCode::Brl,
            Vec::new(),
            "1",
            &[(day(2024, 1, 1), 30.0)],
            Vec::new(),
        );
        let dates = weekday_grid(day(2024, 1, 1), day(2024, 1, 12));
        let days = value_matrix(
            &[a, b],
            &MarketContext::default(),
            CurrencyCode::Brl,
            &dates,
            day(2024, 1, 12),
        );
        let keys: HashMap<Uuid, String> = [
            (Uuid::from_u128(1), "x".to_string()),
            (Uuid::from_u128(2), "y".to_string()),
        ]
        .into_iter()
        .collect();
        let pts = allocation_points(&days, &keys);
        assert_eq!(pts.len(), 2);
        assert_eq!(pts[0].weights["x"], 25.0);
        assert_eq!(pts[1].weights["x"], 50.0);
        assert_eq!(pts[1].weights["y"], 50.0);
        let targets: BTreeSet<String> = ["us_equity", "br_equity_fii", "fixed_income", "crypto"]
            .map(String::from)
            .into();
        assert_eq!(
            target_key_for_class(AssetClass::BrFii, &targets),
            "br_equity_fii"
        );
        assert_eq!(
            target_key_for_class(AssetClass::GlobalEtf, &targets),
            "us_equity"
        );
        assert_eq!(
            target_key_for_class(AssetClass::Cash, &targets),
            "fixed_income"
        );
        assert_eq!(
            target_key_for_class(AssetClass::Cash, &BTreeSet::new()),
            "cash"
        );
    }

    #[test]
    fn ranges_and_week_grouping() {
        let today = day(2024, 7, 10);
        assert_eq!(
            range_start("1M", today).unwrap(),
            ("1M".to_string(), Some(day(2024, 6, 10)))
        );
        assert_eq!(range_start("ytd", today).unwrap().1, Some(day(2024, 1, 1)));
        assert_eq!(range_start("ALL", today).unwrap().1, None);
        assert!(range_start("10Y", today).is_err());
        let grid = weekday_grid(day(2024, 7, 5), day(2024, 7, 13));
        assert_eq!(grid.len(), 7, "Fri, Mon-Fri, and the (Saturday) end day");
        assert_eq!(weeks(&grid).len(), 2);
    }

    #[test]
    fn positions_use_trade_date_fx_and_mark_closed() {
        let now = Utc::now();
        let mk =
            |sym: &str, ccy: CurrencyCode, price: i64, in_portfolio: bool, qty: &str, avg: i64| {
                PortfolioAsset {
                    id: Uuid::now_v7(),
                    symbol: sym.into(),
                    name: sym.into(),
                    asset_class: AssetClass::UsEquity,
                    currency: ccy,
                    in_portfolio,
                    quantity: d(qty),
                    avg_cost_cents: avg,
                    current_price_cents: price,
                    previous_close_cents: Some(price - 100),
                    dividend_yield_pct: None,
                    target_weight_pct: Decimal::ZERO,
                    alert_low_cents: None,
                    alert_high_cents: None,
                    thesis_md: String::new(),
                    quote_source: "yahoo".into(),
                    last_quote_at: None,
                    provider_symbol: None,
                    fi_index: None,
                    fi_rate_pct: None,
                    fi_start_date: None,
                    fi_maturity_date: None,
                    created_at: now,
                    updated_at: now,
                }
            };
        let aapl = mk("AAPL", CurrencyCode::Usd, 20_000, true, "10", 10_000);
        let gone = mk("GONE", CurrencyCode::Brl, 1_000, false, "0", 0);
        let manual = mk("MAN", CurrencyCode::Brl, 2_000, true, "5", 1_000);
        let watch = mk("WATCH", CurrencyCode::Brl, 2_000, false, "0", 0);
        let tx = |asset: &PortfolioAsset,
                  kind: TransactionKind,
                  date: NaiveDate,
                  qty: &str,
                  price: i64| PortfolioTransaction {
            id: Uuid::now_v7(),
            asset_id: asset.id,
            symbol: asset.symbol.clone(),
            kind,
            trade_date: date,
            quantity: d(qty),
            split_ratio: None,
            price_cents: Some(price),
            fees_cents: 0,
            total_cents: None,
            currency: asset.currency,
            broker: None,
            source: hermes_domain::portfolio::TransactionSource::Manual,
            import_batch_id: None,
            external_ref: None,
            notes: String::new(),
            created_at: now,
            updated_at: now,
        };
        let mut txs = HashMap::new();
        txs.insert(
            aapl.id,
            vec![tx(
                &aapl,
                TransactionKind::Buy,
                day(2024, 1, 2),
                "10",
                10_000,
            )],
        );
        txs.insert(
            gone.id,
            vec![
                tx(&gone, TransactionKind::Buy, day(2024, 1, 2), "10", 1_000),
                tx(&gone, TransactionKind::Sell, day(2024, 2, 2), "10", 1_500),
            ],
        );
        let ctx = MarketContext {
            fx: [(day(2024, 1, 2), 5.0)].into_iter().collect(),
            fx_today: 6.0,
            ..MarketContext::default()
        };
        let assets = vec![aapl, gone, manual, watch];
        let prices = HashMap::new();
        let (positions, totals) = compute_positions(
            &PositionInputs {
                assets: &assets,
                txs: &txs,
                prices: &prices,
                ctx: &ctx,
            },
            CurrencyCode::Brl,
        );
        assert_eq!(
            positions.len(),
            3,
            "the watchlist-only asset is not a position"
        );
        let p = positions.iter().find(|p| p.symbol == "AAPL").unwrap();
        assert_eq!(p.cost_basis_cents, 100_000);
        assert_eq!(p.cost_basis_base_cents, 500_000, "bought at 5.0");
        assert_eq!(
            p.market_value_base_cents, 1_200_000,
            "valued at today's 6.0"
        );
        assert_eq!(p.unrealized_pnl_base_cents, 700_000);
        assert_eq!(p.unrealized_pnl_pct, 100.0);
        assert!(p.from_ledger);
        let closed = positions.last().unwrap();
        assert_eq!(closed.symbol, "GONE");
        assert!(closed.closed);
        assert_eq!(closed.realized_pnl_cents, 5_000);
        assert_eq!(closed.market_value_cents, 0);
        let man = positions.iter().find(|p| p.symbol == "MAN").unwrap();
        assert!(!man.from_ledger);
        assert_eq!(man.cost_basis_cents, 5_000);
        assert_eq!(man.unrealized_pnl_cents, 5_000);
        assert_eq!(totals.market_value_base_cents, 1_200_000 + 10_000);
        assert_eq!(totals.realized_pnl_base_cents, 5_000);
        let weights: f64 = positions.iter().map(|p| p.weight_pct).sum();
        assert!((weights - 100.0).abs() < 0.05);
    }
}
