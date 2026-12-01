//! Symbols and calendars: app symbol -> market-data (provider) symbol, asset-class guesses for
//! imported tickers, Tesouro Direto title names, Brazilian number/date parsing and the exchange
//! hours the market-data worker follows. Pure functions only.

use chrono::{DateTime, Datelike, Duration, NaiveDate, NaiveTime, TimeZone, Utc, Weekday};
use hermes_domain::finance::{AssetClass, CurrencyCode};
use rust_decimal::Decimal;

// =============================================================================
// Provider symbols
// =============================================================================

/// The USD/BRL rate on Yahoo (BRL per 1 USD).
pub const FX_USD_BRL_SYMBOL: &str = "BRL=X";
/// IBOVESPA.
pub const IBOV_SYMBOL: &str = "^BVSP";
/// S&P 500.
pub const SP500_SYMBOL: &str = "^GSPC";
/// Benchmarks and FX the worker always keeps (besides the assets).
pub const BENCHMARK_SYMBOLS: [&str; 3] = [IBOV_SYMBOL, SP500_SYMBOL, FX_USD_BRL_SYMBOL];

/// `market_series` keys of the non-Yahoo feeds (fetch bookkeeping only).
pub const SERIES_CDI: &str = "BCB:CDI";
pub const SERIES_IPCA: &str = "BCB:IPCA";
pub const SERIES_TESOURO: &str = "TESOURO";

/// Whether `s` looks like a B3 ticker: 4 letters, 1-2 digits, optional fractional `F`
/// (`PETR4`, `TAEE11`, `AAPL34`, `PETR4F`).
pub fn is_b3_ticker(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() < 5 || b.len() > 7 {
        return false;
    }
    if !b[..4].iter().all(u8::is_ascii_uppercase) {
        return false;
    }
    let rest = &b[4..];
    let rest = rest.strip_suffix(b"F").unwrap_or(rest);
    (1..=2).contains(&rest.len()) && rest.iter().all(u8::is_ascii_digit)
}

/// `PETR4F` -> `PETR4` (B3 fractional market tickers trade the same share).
pub fn strip_fractional(ticker: &str) -> String {
    let t = ticker.trim().to_ascii_uppercase();
    if is_b3_ticker(&t) && t.ends_with('F') {
        t[..t.len() - 1].to_string()
    } else {
        t
    }
}

/// The market-data symbol of an asset: the explicit `provider_symbol` when set, else derived:
/// B3 tickers (and every `br_equity` / `br_fii`) -> `<TICKER>.SA`, crypto -> `<X>-<currency>`,
/// US equities / global ETFs as they are; fixed income and cash have none.
pub fn provider_symbol_for(
    symbol: &str,
    class: AssetClass,
    currency: CurrencyCode,
    explicit: Option<&str>,
) -> Option<String> {
    if let Some(explicit) = explicit.map(str::trim).filter(|s| !s.is_empty()) {
        return Some(explicit.to_string());
    }
    let sym = symbol.trim().to_ascii_uppercase();
    if sym.is_empty() {
        return None;
    }
    match class {
        AssetClass::BrFixedIncome | AssetClass::Cash => None,
        AssetClass::Crypto => {
            if sym.contains('-') {
                Some(sym)
            } else {
                let quote = match currency {
                    CurrencyCode::Brl => "BRL",
                    CurrencyCode::Usd => "USD",
                };
                Some(format!("{sym}-{quote}"))
            }
        }
        AssetClass::BrEquity | AssetClass::BrFii => {
            if sym.ends_with(".SA") {
                Some(sym)
            } else {
                Some(format!("{}.SA", strip_fractional(&sym)))
            }
        }
        AssetClass::UsEquity | AssetClass::GlobalEtf => {
            if is_b3_ticker(&sym) {
                Some(format!("{}.SA", strip_fractional(&sym)))
            } else {
                Some(sym)
            }
        }
    }
}

/// Known B3 ETFs (they end in 11 like FIIs): broad Brazilian equity ETFs.
const B3_EQUITY_ETFS: &[&str] = &[
    "BOVA11", "BOVV11", "BOVB11", "BOVX11", "SMAL11", "SMAC11", "PIBB11", "DIVO11", "ECOO11",
    "BRAX11", "FIND11", "MATB11", "GOVE11", "ISUS11", "XBOV11", "BBSD11",
];
/// Known B3 ETFs of foreign assets (international equity, crypto, gold).
const B3_GLOBAL_ETFS: &[&str] = &[
    "IVVB11", "SPXI11", "HASH11", "XINA11", "NASD11", "EURP11", "ACWI11", "WRLD11", "QBTC11",
    "ETHE11", "BITH11", "GOLD11", "QETH11", "USTK11", "TECK11", "NSDQ11", "BIEU11",
];
/// Tickers the generic template treats as crypto.
const KNOWN_CRYPTO: &[&str] = &[
    "BTC", "ETH", "SOL", "ADA", "XRP", "USDT", "USDC", "BNB", "DOGE", "DOT", "MATIC", "POL",
    "AVAX", "LTC", "LINK", "TRX", "TON", "SHIB", "BCH", "XLM", "ATOM", "UNI", "NEAR", "DAI",
];

/// Asset class of a B3 ticker: `…3/4/5/6/7/8` shares, `…11` FII unless a known ETF (or unit),
/// `…34/35` BDRs as global ETFs.
pub fn guess_b3_class(ticker: &str) -> AssetClass {
    let t = strip_fractional(ticker);
    if B3_EQUITY_ETFS.contains(&t.as_str()) {
        return AssetClass::BrEquity;
    }
    if B3_GLOBAL_ETFS.contains(&t.as_str()) {
        return AssetClass::GlobalEtf;
    }
    let digits: String = t.chars().skip(4).collect();
    match digits.as_str() {
        "11" => AssetClass::BrFii,
        "31" | "32" | "33" | "34" | "35" | "39" => AssetClass::GlobalEtf,
        _ => AssetClass::BrEquity,
    }
}

/// Asset class of a ticker of the generic template: known crypto, B3 patterns, Tesouro titles,
/// else US equity.
pub fn guess_template_class(ticker: &str) -> AssetClass {
    let t = ticker.trim().to_ascii_uppercase();
    let base = t.split('-').next().unwrap_or(&t);
    if KNOWN_CRYPTO.contains(&base) {
        return AssetClass::Crypto;
    }
    if t.starts_with("TESOURO") {
        return AssetClass::BrFixedIncome;
    }
    if is_b3_ticker(&t) || t.ends_with(".SA") {
        return guess_b3_class(t.trim_end_matches(".SA"));
    }
    AssetClass::UsEquity
}

/// Default currency of a new asset: B3 tickers and Brazilian classes trade in BRL, the rest in USD.
pub fn guess_currency(ticker: &str, class: AssetClass) -> CurrencyCode {
    let t = ticker.trim().to_ascii_uppercase();
    if is_b3_ticker(&t) || t.ends_with(".SA") || t.starts_with("TESOURO") || t.ends_with("-BRL") {
        return CurrencyCode::Brl;
    }
    match class {
        AssetClass::BrEquity | AssetClass::BrFii | AssetClass::BrFixedIncome => CurrencyCode::Brl,
        _ => CurrencyCode::Usd,
    }
}

// =============================================================================
// Text helpers
// =============================================================================

/// Upper/lower-case Portuguese accented letters -> plain ASCII letters.
pub fn strip_accents(s: &str) -> String {
    s.chars()
        .map(|c| match c {
            'á' | 'à' | 'â' | 'ã' | 'ä' => 'a',
            'Á' | 'À' | 'Â' | 'Ã' | 'Ä' => 'A',
            'é' | 'è' | 'ê' | 'ë' => 'e',
            'É' | 'È' | 'Ê' | 'Ë' => 'E',
            'í' | 'ì' | 'î' | 'ï' => 'i',
            'Í' | 'Ì' | 'Î' | 'Ï' => 'I',
            'ó' | 'ò' | 'ô' | 'õ' | 'ö' => 'o',
            'Ó' | 'Ò' | 'Ô' | 'Õ' | 'Ö' => 'O',
            'ú' | 'ù' | 'û' | 'ü' => 'u',
            'Ú' | 'Ù' | 'Û' | 'Ü' => 'U',
            'ç' => 'c',
            'Ç' => 'C',
            'ñ' => 'n',
            'Ñ' => 'N',
            '\u{a0}' => ' ',
            other => other,
        })
        .collect()
}

/// Header / label comparison key: no accents, lower case, single spaces.
pub fn normalize_label(s: &str) -> String {
    strip_accents(s)
        .to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// How a bare `1.234` is read: B3 files group thousands with dots (`1.234` = 1234, `1.234,5`),
/// the template takes a lone dot as the decimal point (`30.50`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NumberStyle {
    Brazilian,
    Template,
}

/// Parses `1.234,56`, `R$ 30,50`, `US$ 1,234.56`, `30.5`, `-12`, `(12,00)`; `None` for empty,
/// `-` or text.
pub fn parse_decimal(raw: &str, style: NumberStyle) -> Option<Decimal> {
    let mut s: String = raw
        .trim()
        .replace(['\u{a0}', ' '], "")
        .replace("R$", "")
        .replace("US$", "")
        .replace('$', "");
    if s.is_empty() || s == "-" || s == "--" {
        return None;
    }
    let mut negative = false;
    if s.starts_with('(') && s.ends_with(')') {
        negative = true;
        s = s[1..s.len() - 1].to_string();
    }
    if let Some(rest) = s.strip_prefix('-') {
        negative = !negative;
        s = rest.to_string();
    } else if let Some(rest) = s.strip_prefix('+') {
        s = rest.to_string();
    }
    if s.is_empty()
        || !s
            .chars()
            .all(|c| c.is_ascii_digit() || c == '.' || c == ',')
    {
        return None;
    }
    let last_dot = s.rfind('.');
    let last_comma = s.rfind(',');
    let normalized = match (last_dot, last_comma) {
        (Some(d), Some(c)) if c > d => s.replace('.', "").replace(',', "."),
        (Some(_), Some(_)) => s.replace(',', ""),
        (None, Some(_)) => {
            if s.matches(',').count() > 1 {
                // `1,234,567` (thousands only).
                s.replace(',', "")
            } else {
                // A lone comma is the decimal separator (Brazilian files, and the template accepts it).
                s.replace(',', ".")
            }
        }
        (Some(_), None) => {
            let groups: Vec<&str> = s.split('.').collect();
            let thousands = style == NumberStyle::Brazilian
                && groups.len() > 1
                && !groups[0].is_empty()
                && groups[0] != "0"
                && groups[0].len() <= 3
                && groups[1..].iter().all(|g| g.len() == 3);
            if thousands || groups.len() > 2 {
                s.replace('.', "")
            } else {
                s
            }
        }
        (None, None) => s,
    };
    let value: Decimal = normalized.parse().ok()?;
    Some(if negative { -value } else { value })
}

/// `dd/MM/yyyy`, `dd/MM/yy`, `yyyy-MM-dd`, `dd-MM-yyyy`, `dd.MM.yyyy` (a time part is ignored).
pub fn parse_date(raw: &str) -> Option<NaiveDate> {
    let s = raw.trim();
    let s = s.split([' ', 'T']).next().unwrap_or(s);
    if s.is_empty() {
        return None;
    }
    for fmt in ["%Y-%m-%d", "%d/%m/%Y", "%d-%m-%Y", "%d.%m.%Y", "%Y/%m/%d"] {
        // `%Y` also takes `24`: two-digit years go to `%y` below.
        if let Ok(d) = NaiveDate::parse_from_str(s, fmt)
            && d.year() >= 1900
        {
            return Some(d);
        }
    }
    if let Ok(d) = NaiveDate::parse_from_str(s, "%d/%m/%y") {
        return Some(d);
    }
    None
}

/// Money in cents from a decimal amount (half away from zero).
pub fn to_cents(amount: Decimal) -> i64 {
    use rust_decimal::prelude::ToPrimitive;
    (amount * Decimal::from(100))
        .round_dp_with_strategy(0, rust_decimal::RoundingStrategy::MidpointAwayFromZero)
        .to_i64()
        .unwrap_or(0)
}

// =============================================================================
// Tesouro Direto titles
// =============================================================================

/// A Tesouro Direto title as named by the operator or a B3 product: normalized type
/// (`TESOURO IPCA+`, `TESOURO SELIC`, `TESOURO PREFIXADO`, `TESOURO IPCA+ COM JUROS SEMESTRAIS`, ...)
/// and maturity (year, or the exact date when given).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TesouroKey {
    pub title: String,
    pub maturity_year: i32,
    pub maturity_date: Option<NaiveDate>,
}

/// Normalized Tesouro title type: upper case, no accents, single spaces, `NTN-B` style aliases kept.
pub fn normalize_tesouro_title(s: &str) -> String {
    strip_accents(s)
        .to_uppercase()
        .replace("IPCA +", "IPCA+")
        .replace("IGPM +", "IGPM+")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// `TESOURO IPCA+ 2029`, `Tesouro Selic 2027`, `TESOURO PREFIXADO 2031-01-01`,
/// `Tesouro IPCA+ com Juros Semestrais 2035` -> key; `None` when the text isn't a Tesouro title
/// with a maturity.
pub fn parse_tesouro_name(text: &str) -> Option<TesouroKey> {
    let norm = normalize_tesouro_title(text);
    if !norm.starts_with("TESOURO") {
        return None;
    }
    let tokens: Vec<&str> = norm.split(' ').collect();
    // The maturity: the last token that is a date or a 4-digit year.
    let (idx, year, date) = tokens.iter().enumerate().rev().find_map(|(i, tok)| {
        if let Some(d) = parse_date(tok) {
            return Some((i, d.year(), Some(d)));
        }
        if tok.len() == 4
            && let Ok(y) = tok.parse::<i32>()
            && (2000..=2100).contains(&y)
        {
            return Some((i, y, None));
        }
        None
    })?;
    let title = tokens[..idx].join(" ").trim().to_string();
    if title.len() <= "TESOURO".len() {
        return None;
    }
    Some(TesouroKey {
        title,
        maturity_year: year,
        maturity_date: date,
    })
}

/// The `market_candles`-style provider symbol of a Tesouro title row.
pub fn tesouro_provider_symbol(title_type: &str, maturity: NaiveDate) -> String {
    format!(
        "TESOURO:{}:{}",
        normalize_tesouro_title(title_type),
        maturity
    )
}

// =============================================================================
// Exchange hours
// =============================================================================

/// Which calendar a provider symbol follows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Market {
    /// B3: 10:00-18:00 America/Sao_Paulo (UTC-3, no daylight saving since 2019), weekdays.
    B3,
    /// NYSE/Nasdaq: 09:30-16:00 America/New_York, weekdays.
    Us,
    /// Crypto: always open.
    Crypto,
    /// FX: weekdays, around the clock.
    Fx,
}

pub fn market_of(provider_symbol: &str) -> Market {
    let s = provider_symbol.to_ascii_uppercase();
    if s.ends_with(".SA") || s == IBOV_SYMBOL {
        Market::B3
    } else if s.ends_with("=X") {
        Market::Fx
    } else if s.ends_with("-USD")
        || s.ends_with("-BRL")
        || s.ends_with("-EUR")
        || s.ends_with("-USDT")
    {
        Market::Crypto
    } else {
        Market::Us
    }
}

/// UTC offset (hours) of America/New_York on `date`: EDT (-4) from the second Sunday of March to
/// the first Sunday of November, EST (-5) otherwise.
pub fn new_york_offset_hours(date: NaiveDate) -> i64 {
    let y = date.year();
    let nth_sunday = |month: u32, n: u32| -> NaiveDate {
        NaiveDate::from_weekday_of_month_opt(y, month, Weekday::Sun, n as u8)
            .unwrap_or_else(|| NaiveDate::from_ymd_opt(y, month, 1).unwrap_or(date))
    };
    let dst_start = nth_sunday(3, 2);
    let dst_end = nth_sunday(11, 1);
    if date >= dst_start && date < dst_end {
        -4
    } else {
        -5
    }
}

/// Session `(open, close)` in UTC on local date `date`, `None` on weekends.
fn session_utc(market: Market, date: NaiveDate) -> Option<(DateTime<Utc>, DateTime<Utc>)> {
    if matches!(date.weekday(), Weekday::Sat | Weekday::Sun) {
        return None;
    }
    let (offset_h, open, close) = match market {
        Market::B3 => (
            -3,
            NaiveTime::from_hms_opt(10, 0, 0)?,
            NaiveTime::from_hms_opt(18, 0, 0)?,
        ),
        Market::Us => (
            new_york_offset_hours(date),
            NaiveTime::from_hms_opt(9, 30, 0)?,
            NaiveTime::from_hms_opt(16, 0, 0)?,
        ),
        Market::Fx => (
            0,
            NaiveTime::from_hms_opt(0, 0, 0)?,
            NaiveTime::from_hms_opt(23, 59, 59)?,
        ),
        Market::Crypto => return None,
    };
    let to_utc =
        |t: NaiveTime| Utc.from_utc_datetime(&date.and_time(t)) - Duration::hours(offset_h);
    Some((to_utc(open), to_utc(close)))
}

/// The exchange-local date of `now` (crypto/FX: UTC).
pub fn local_date(market: Market, now: DateTime<Utc>) -> NaiveDate {
    let offset = match market {
        Market::B3 => -3,
        Market::Us => new_york_offset_hours(now.date_naive()),
        Market::Crypto | Market::Fx => 0,
    };
    (now + Duration::hours(offset)).date_naive()
}

pub fn is_market_open(market: Market, now: DateTime<Utc>) -> bool {
    if market == Market::Crypto {
        return true;
    }
    session_utc(market, local_date(market, now))
        .is_some_and(|(open, close)| now >= open && now <= close)
}

/// After the close, prices settle; the worker's daily post-close pass runs this long after it.
pub const POST_CLOSE_DELAY_MINUTES: i64 = 30;

/// The latest post-close moment (close + [`POST_CLOSE_DELAY_MINUTES`]) at or before `now`.
pub fn last_post_close(market: Market, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
    if market == Market::Crypto {
        return None;
    }
    let today = local_date(market, now);
    (0..8).find_map(|back| {
        let date = today - Duration::days(back);
        let (_, close) = session_utc(market, date)?;
        let pass = close + Duration::minutes(POST_CLOSE_DELAY_MINUTES);
        (pass <= now).then_some(pass)
    })
}

/// Whether the worker should fetch a symbol of `market` now: never fetched, market open, or the
/// post-close pass of the last session hasn't run yet.
pub fn should_refresh(
    market: Market,
    now: DateTime<Utc>,
    last_fetched_at: Option<DateTime<Utc>>,
) -> bool {
    let Some(last) = last_fetched_at else {
        return true;
    };
    if is_market_open(market, now) {
        return true;
    }
    match last_post_close(market, now) {
        Some(pass) => last < pass,
        None => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::str::FromStr;

    fn d(s: &str) -> Decimal {
        Decimal::from_str(s).unwrap()
    }

    #[test]
    fn provider_symbols_follow_class_and_currency() {
        use AssetClass::*;
        use CurrencyCode::*;
        assert_eq!(
            provider_symbol_for("PETR4", BrEquity, Brl, None).as_deref(),
            Some("PETR4.SA")
        );
        assert_eq!(
            provider_symbol_for("petr4f", BrEquity, Brl, None).as_deref(),
            Some("PETR4.SA")
        );
        assert_eq!(
            provider_symbol_for("HGLG11", BrFii, Brl, None).as_deref(),
            Some("HGLG11.SA")
        );
        assert_eq!(
            provider_symbol_for("IVVB11", GlobalEtf, Brl, None).as_deref(),
            Some("IVVB11.SA")
        );
        assert_eq!(
            provider_symbol_for("VOO", GlobalEtf, Usd, None).as_deref(),
            Some("VOO")
        );
        assert_eq!(
            provider_symbol_for("AAPL", UsEquity, Usd, None).as_deref(),
            Some("AAPL")
        );
        assert_eq!(
            provider_symbol_for("BTC", Crypto, Usd, None).as_deref(),
            Some("BTC-USD")
        );
        assert_eq!(
            provider_symbol_for("BTC", Crypto, Brl, None).as_deref(),
            Some("BTC-BRL")
        );
        assert_eq!(
            provider_symbol_for("ETH-USD", Crypto, Brl, None).as_deref(),
            Some("ETH-USD")
        );
        assert_eq!(provider_symbol_for("CDB X", BrFixedIncome, Brl, None), None);
        assert_eq!(provider_symbol_for("CASH", Cash, Usd, None), None);
        assert_eq!(
            provider_symbol_for("X", Cash, Usd, Some(" XYZ.L ")).as_deref(),
            Some("XYZ.L")
        );
    }

    #[test]
    fn b3_tickers_and_class_guesses() {
        assert!(is_b3_ticker("PETR4"));
        assert!(is_b3_ticker("TAEE11"));
        assert!(is_b3_ticker("PETR4F"));
        assert!(is_b3_ticker("AAPL34"));
        assert!(!is_b3_ticker("AAPL"));
        assert!(!is_b3_ticker("BTC-USD"));
        assert!(!is_b3_ticker("PETR444"));
        assert_eq!(strip_fractional("PETR4F"), "PETR4");
        assert_eq!(strip_fractional("BOVA11F"), "BOVA11");
        assert_eq!(strip_fractional("AAPL"), "AAPL");
        assert_eq!(guess_b3_class("PETR4"), AssetClass::BrEquity);
        assert_eq!(guess_b3_class("WEGE3F"), AssetClass::BrEquity);
        assert_eq!(guess_b3_class("HGLG11"), AssetClass::BrFii);
        assert_eq!(guess_b3_class("BOVA11"), AssetClass::BrEquity);
        assert_eq!(guess_b3_class("IVVB11"), AssetClass::GlobalEtf);
        assert_eq!(guess_b3_class("AAPL34"), AssetClass::GlobalEtf);
        assert_eq!(guess_template_class("BTC"), AssetClass::Crypto);
        assert_eq!(guess_template_class("sol"), AssetClass::Crypto);
        assert_eq!(guess_template_class("VALE3"), AssetClass::BrEquity);
        assert_eq!(guess_template_class("MXRF11"), AssetClass::BrFii);
        assert_eq!(
            guess_template_class("Tesouro Selic 2027"),
            AssetClass::BrFixedIncome
        );
        assert_eq!(guess_template_class("MSFT"), AssetClass::UsEquity);
        assert_eq!(
            guess_currency("IVVB11", AssetClass::GlobalEtf),
            CurrencyCode::Brl
        );
        assert_eq!(
            guess_currency("AAPL", AssetClass::UsEquity),
            CurrencyCode::Usd
        );
        assert_eq!(guess_currency("BTC", AssetClass::Crypto), CurrencyCode::Usd);
    }

    #[test]
    fn brazilian_and_template_numbers() {
        use NumberStyle::*;
        assert_eq!(parse_decimal("1.234,56", Brazilian), Some(d("1234.56")));
        assert_eq!(parse_decimal("R$ 30,50", Brazilian), Some(d("30.50")));
        assert_eq!(
            parse_decimal("R$\u{a0}1.000,00", Brazilian),
            Some(d("1000.00"))
        );
        assert_eq!(parse_decimal("1.000", Brazilian), Some(d("1000")));
        assert_eq!(parse_decimal("1.000.000", Brazilian), Some(d("1000000")));
        assert_eq!(parse_decimal("30.5", Brazilian), Some(d("30.5")));
        assert_eq!(parse_decimal("0.125", Brazilian), Some(d("0.125")));
        assert_eq!(parse_decimal("1.000", Template), Some(d("1.000")));
        assert_eq!(parse_decimal("30.50", Template), Some(d("30.50")));
        assert_eq!(parse_decimal("30,50", Template), Some(d("30.50")));
        assert_eq!(parse_decimal("US$ 1,234.56", Template), Some(d("1234.56")));
        assert_eq!(parse_decimal("-12,5", Brazilian), Some(d("-12.5")));
        assert_eq!(parse_decimal("(12,00)", Brazilian), Some(d("-12.00")));
        assert_eq!(parse_decimal("-", Brazilian), None);
        assert_eq!(parse_decimal("", Brazilian), None);
        assert_eq!(parse_decimal("abc", Brazilian), None);
        assert_eq!(to_cents(d("30.505")), 3051);
        assert_eq!(to_cents(d("-1.005")), -101);
    }

    #[test]
    fn dates_in_brazilian_and_iso_formats() {
        let jan2 = NaiveDate::from_ymd_opt(2024, 1, 2).unwrap();
        assert_eq!(parse_date("02/01/2024"), Some(jan2));
        assert_eq!(parse_date("2024-01-02"), Some(jan2));
        assert_eq!(parse_date("2024-01-02T10:00:00"), Some(jan2));
        assert_eq!(parse_date("02/01/24"), Some(jan2));
        assert_eq!(parse_date("02.01.2024"), Some(jan2));
        assert_eq!(parse_date("tomorrow"), None);
    }

    #[test]
    fn tesouro_titles_parse_type_and_maturity() {
        let k = parse_tesouro_name("TESOURO IPCA+ 2029").unwrap();
        assert_eq!(k.title, "TESOURO IPCA+");
        assert_eq!(k.maturity_year, 2029);
        assert_eq!(k.maturity_date, None);
        let k = parse_tesouro_name("Tesouro IPCA+ com Juros Semestrais 2035").unwrap();
        assert_eq!(k.title, "TESOURO IPCA+ COM JUROS SEMESTRAIS");
        let k = parse_tesouro_name("Tesouro Prefixado 2031-01-01").unwrap();
        assert_eq!(k.title, "TESOURO PREFIXADO");
        assert_eq!(k.maturity_date, NaiveDate::from_ymd_opt(2031, 1, 1));
        let k = parse_tesouro_name("Tesouro Selic 01/03/2027").unwrap();
        assert_eq!(k.title, "TESOURO SELIC");
        assert_eq!(k.maturity_year, 2027);
        assert!(parse_tesouro_name("PETR4").is_none());
        assert!(parse_tesouro_name("TESOURO 2029").is_none());
        assert!(parse_tesouro_name("Tesouro Selic").is_none());
    }

    #[test]
    fn exchange_hours_and_post_close_pass() {
        let at = |s: &str| DateTime::parse_from_rfc3339(s).unwrap().with_timezone(&Utc);
        // Wednesday 2024-07-10: B3 10:00-18:00 BRT = 13:00-21:00 UTC.
        assert!(is_market_open(Market::B3, at("2024-07-10T14:00:00Z")));
        assert!(!is_market_open(Market::B3, at("2024-07-10T22:00:00Z")));
        // US in summer (EDT): 09:30-16:00 = 13:30-20:00 UTC; in winter (EST) 14:30-21:00 UTC.
        assert!(is_market_open(Market::Us, at("2024-07-10T13:45:00Z")));
        assert!(!is_market_open(Market::Us, at("2024-01-10T13:45:00Z")));
        assert!(is_market_open(Market::Us, at("2024-01-10T20:30:00Z")));
        assert_eq!(
            new_york_offset_hours(NaiveDate::from_ymd_opt(2024, 3, 10).unwrap()),
            -4
        );
        assert_eq!(
            new_york_offset_hours(NaiveDate::from_ymd_opt(2024, 3, 9).unwrap()),
            -5
        );
        assert_eq!(
            new_york_offset_hours(NaiveDate::from_ymd_opt(2024, 11, 3).unwrap()),
            -5
        );
        // Weekend: closed; crypto always open.
        assert!(!is_market_open(Market::B3, at("2024-07-13T14:00:00Z")));
        assert!(is_market_open(Market::Crypto, at("2024-07-13T14:00:00Z")));
        assert!(!is_market_open(Market::Fx, at("2024-07-13T14:00:00Z")));

        // Post-close pass: once after 18:30 BRT, then nothing until the next session.
        let evening = at("2024-07-10T23:00:00Z");
        assert_eq!(
            last_post_close(Market::B3, evening),
            Some(at("2024-07-10T21:30:00Z"))
        );
        assert!(should_refresh(
            Market::B3,
            evening,
            Some(at("2024-07-10T20:59:00Z"))
        ));
        assert!(!should_refresh(
            Market::B3,
            evening,
            Some(at("2024-07-10T21:45:00Z"))
        ));
        // Saturday: Friday's pass already done -> skip.
        assert!(!should_refresh(
            Market::B3,
            at("2024-07-13T15:00:00Z"),
            Some(at("2024-07-12T22:00:00Z"))
        ));
        assert!(should_refresh(Market::B3, at("2024-07-13T15:00:00Z"), None));
        assert!(should_refresh(
            Market::Crypto,
            at("2024-07-13T15:00:00Z"),
            Some(at("2024-07-13T14:59:00Z"))
        ));
        assert_eq!(market_of("PETR4.SA"), Market::B3);
        assert_eq!(market_of("^BVSP"), Market::B3);
        assert_eq!(market_of("^GSPC"), Market::Us);
        assert_eq!(market_of("BRL=X"), Market::Fx);
        assert_eq!(market_of("BTC-BRL"), Market::Crypto);
    }
}
