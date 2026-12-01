//! Market-data adapters: the Yahoo Finance chart API (`MARKET_DATA_URL`), Banco Central's SGS
//! series (`BCB_SGS_URL`: CDI = 12, IPCA = 433) and Tesouro Transparente's Tesouro Direto price
//! file (`TESOURO_PRICES_URL`). Each base URL comes from the configuration only; unset means the
//! feed is off. Requests carry a generic `User-Agent` and nothing about the operator.
//!
//! Yahoo calls go through [`MarketThrottle`]: at most 2 at a time, at least 250 ms apart, 8 s
//! timeout, exponential backoff on 429 / 5xx.

use std::time::Duration;

use chrono::{Duration as ChronoDuration, NaiveDate};
use rust_decimal::Decimal;
use rust_decimal::prelude::FromPrimitive;
use serde_json::Value;
use tokio::sync::{Mutex, Semaphore, SemaphorePermit};
use tokio::time::Instant;

use super::symbols::{NumberStyle, normalize_label, parse_date, parse_decimal};

/// Sent with every market-data request (no user data).
pub const MARKET_USER_AGENT: &str = "Mozilla/5.0 (compatible; personal-life-manager)";
/// Per-request timeout of the Yahoo chart API.
pub const YAHOO_TIMEOUT: Duration = Duration::from_secs(8);
/// BCB answers slowly for long ranges.
pub const BCB_TIMEOUT: Duration = Duration::from_secs(30);
/// The Tesouro price file is ~15 MB.
pub const TESOURO_TIMEOUT: Duration = Duration::from_secs(180);
/// BCB SGS serves at most 10 years per query; stay a little under.
pub const BCB_MAX_SPAN_DAYS: i64 = 3_600;
/// CDI (% per business day).
pub const BCB_SERIES_CDI: u32 = 12;
/// IPCA (% per month).
pub const BCB_SERIES_IPCA: u32 = 433;

/// Limits concurrent Yahoo requests and spaces their starts.
#[derive(Debug)]
pub struct MarketThrottle {
    permits: Semaphore,
    next_start: Mutex<Instant>,
    min_gap: Duration,
    /// First retry delay; doubles on each retry.
    pub backoff_base: Duration,
    pub max_attempts: u32,
}

impl Default for MarketThrottle {
    fn default() -> Self {
        Self::new(2, Duration::from_millis(250), Duration::from_millis(500), 4)
    }
}

impl MarketThrottle {
    pub fn new(
        concurrency: usize,
        min_gap: Duration,
        backoff_base: Duration,
        max_attempts: u32,
    ) -> Self {
        Self {
            permits: Semaphore::new(concurrency.max(1)),
            next_start: Mutex::new(Instant::now()),
            min_gap,
            backoff_base,
            max_attempts: max_attempts.max(1),
        }
    }

    /// Waits for a free slot and for the minimum gap since the previous request started.
    async fn acquire(&self) -> SemaphorePermit<'_> {
        let permit = self
            .permits
            .acquire()
            .await
            .expect("throttle semaphore is never closed");
        let wait_until = {
            let mut next = self.next_start.lock().await;
            let now = Instant::now();
            let start = if *next > now { *next } else { now };
            *next = start + self.min_gap;
            start
        };
        tokio::time::sleep_until(wait_until).await;
        permit
    }
}

// =============================================================================
// Yahoo chart API
// =============================================================================

/// One bar as Yahoo returns it (`ts` = unix seconds).
#[derive(Debug, Clone, PartialEq)]
pub struct YahooBar {
    pub ts: i64,
    pub open: Decimal,
    pub high: Decimal,
    pub low: Decimal,
    pub close: Decimal,
    pub volume: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct YahooChart {
    pub symbol: Option<String>,
    pub currency: Option<String>,
    pub regular_market_price: Option<Decimal>,
    pub regular_market_time: Option<i64>,
    /// `meta.previousClose` (present for short ranges only).
    pub previous_close: Option<Decimal>,
    /// `meta.chartPreviousClose`: the close before the first bar of the requested range.
    pub chart_previous_close: Option<Decimal>,
    pub gmtoffset: i64,
    pub timezone: Option<String>,
    /// `meta.dataGranularity` (`1d`, `15m`, ... ; Yahoo may answer a long range more coarsely).
    pub granularity: Option<String>,
    pub bars: Vec<YahooBar>,
    /// `(ts, amount per share)`.
    pub dividends: Vec<(i64, Decimal)>,
    /// `(ts, numerator, denominator)`.
    pub splits: Vec<(i64, Decimal, Decimal)>,
}

fn dec(v: &Value) -> Option<Decimal> {
    match v {
        Value::Number(n) => n
            .as_f64()
            .filter(|f| f.is_finite())
            .and_then(Decimal::from_f64)
            .map(|d| d.round_dp(8)),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

/// Parses a chart API response. Bars with a null open/high/low/close are skipped; `chart.error`
/// becomes `Err("<code>: <description>")`.
pub fn parse_yahoo_chart(body: &Value) -> Result<YahooChart, String> {
    let chart = body.get("chart").ok_or("response has no `chart`")?;
    if let Some(err) = chart.get("error").filter(|e| !e.is_null()) {
        let code = err.get("code").and_then(Value::as_str).unwrap_or("error");
        let description = err.get("description").and_then(Value::as_str).unwrap_or("");
        return Err(format!("{code}: {description}")
            .trim_end_matches(": ")
            .to_string());
    }
    let result = chart
        .get("result")
        .and_then(Value::as_array)
        .and_then(|a| a.first())
        .ok_or("response has no `chart.result[0]`")?;
    let meta = result.get("meta").cloned().unwrap_or(Value::Null);
    let mut out = YahooChart {
        symbol: meta
            .get("symbol")
            .and_then(Value::as_str)
            .map(str::to_string),
        currency: meta
            .get("currency")
            .and_then(Value::as_str)
            .map(str::to_ascii_uppercase),
        regular_market_price: meta.get("regularMarketPrice").and_then(dec),
        regular_market_time: meta.get("regularMarketTime").and_then(Value::as_i64),
        previous_close: meta.get("previousClose").and_then(dec),
        chart_previous_close: meta.get("chartPreviousClose").and_then(dec),
        gmtoffset: meta.get("gmtoffset").and_then(Value::as_i64).unwrap_or(0),
        timezone: meta
            .get("exchangeTimezoneName")
            .and_then(Value::as_str)
            .map(str::to_string),
        granularity: meta
            .get("dataGranularity")
            .and_then(Value::as_str)
            .map(str::to_string),
        ..YahooChart::default()
    };

    let timestamps: Vec<Option<i64>> = result
        .get("timestamp")
        .and_then(Value::as_array)
        .map(|a| a.iter().map(Value::as_i64).collect())
        .unwrap_or_default();
    let quote = result
        .pointer("/indicators/quote/0")
        .cloned()
        .unwrap_or(Value::Null);
    let column = |name: &str| -> Vec<Value> {
        quote
            .get(name)
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
    };
    let (opens, highs, lows, closes, volumes) = (
        column("open"),
        column("high"),
        column("low"),
        column("close"),
        column("volume"),
    );
    for (i, ts) in timestamps.iter().enumerate() {
        let Some(ts) = ts else { continue };
        let get = |col: &Vec<Value>| col.get(i).and_then(dec);
        let (Some(open), Some(high), Some(low), Some(close)) =
            (get(&opens), get(&highs), get(&lows), get(&closes))
        else {
            continue;
        };
        if close <= Decimal::ZERO {
            continue;
        }
        let volume = volumes.get(i).and_then(|v| {
            v.as_i64()
                .or_else(|| v.as_f64().filter(|f| f.is_finite()).map(|f| f as i64))
        });
        out.bars.push(YahooBar {
            ts: *ts,
            open,
            high: high.max(open).max(close),
            low: low.min(open).min(close),
            close,
            volume,
        });
    }

    if let Some(divs) = result
        .pointer("/events/dividends")
        .and_then(Value::as_object)
    {
        for (key, ev) in divs {
            let ts = ev
                .get("date")
                .and_then(Value::as_i64)
                .or_else(|| key.parse().ok());
            if let (Some(ts), Some(amount)) = (ts, ev.get("amount").and_then(dec)) {
                out.dividends.push((ts, amount));
            }
        }
        out.dividends.sort_by_key(|(ts, _)| *ts);
    }
    if let Some(splits) = result.pointer("/events/splits").and_then(Value::as_object) {
        for (key, ev) in splits {
            let ts = ev
                .get("date")
                .and_then(Value::as_i64)
                .or_else(|| key.parse().ok());
            let num = ev.get("numerator").and_then(dec);
            let den = ev.get("denominator").and_then(dec);
            if let (Some(ts), Some(num), Some(den)) = (ts, num, den)
                && num > Decimal::ZERO
                && den > Decimal::ZERO
            {
                out.splits.push((ts, num, den));
            }
        }
        out.splits.sort_by_key(|(ts, _, _)| *ts);
    }
    Ok(out)
}

/// Percent-encodes a symbol for a URL path segment (`^BVSP` -> `%5EBVSP`, `BRL=X` -> `BRL%3DX`).
pub fn encode_path_segment(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// `GET {base}/v8/finance/chart/{symbol}?{params}` through the throttle, with retries.
pub async fn fetch_yahoo_chart(
    client: &reqwest::Client,
    throttle: &MarketThrottle,
    base: &str,
    symbol: &str,
    params: &[(&str, String)],
) -> Result<YahooChart, String> {
    let url = format!(
        "{}/v8/finance/chart/{}",
        base.trim_end_matches('/'),
        encode_path_segment(symbol)
    );
    let mut attempt = 0;
    loop {
        attempt += 1;
        let outcome = {
            let _permit = throttle.acquire().await;
            client
                .get(&url)
                .query(params)
                .header(reqwest::header::USER_AGENT, MARKET_USER_AGENT)
                .header(reqwest::header::ACCEPT, "application/json")
                .timeout(YAHOO_TIMEOUT)
                .send()
                .await
        };
        let retryable_error = match outcome {
            Ok(resp) => {
                let status = resp.status();
                if status.as_u16() == 429 || status.is_server_error() {
                    format!("HTTP {}", status.as_u16())
                } else {
                    let body: Result<Value, _> = resp.json().await;
                    return match body {
                        Ok(body) => parse_yahoo_chart(&body).map_err(|e| {
                            if status.is_success() {
                                e
                            } else {
                                format!("HTTP {}: {e}", status.as_u16())
                            }
                        }),
                        Err(_) if !status.is_success() => Err(format!("HTTP {}", status.as_u16())),
                        Err(e) => Err(format!("invalid JSON: {e}")),
                    };
                }
            }
            Err(e) if e.is_timeout() => "timed out".to_string(),
            Err(e) => format!("request failed: {e}"),
        };
        if attempt >= throttle.max_attempts {
            return Err(retryable_error);
        }
        let delay = throttle.backoff_base * 2u32.saturating_pow(attempt - 1);
        tracing::debug!("market data: {symbol}: {retryable_error}; retrying in {delay:?}");
        tokio::time::sleep(delay).await;
    }
}

// =============================================================================
// Banco Central SGS (CDI, IPCA)
// =============================================================================

/// Parses `[{"data":"02/01/2024","valor":"0.043739"}]`.
pub fn parse_bcb_series(body: &Value) -> Result<Vec<(NaiveDate, Decimal)>, String> {
    let Some(arr) = body.as_array() else {
        let msg = body
            .get("error")
            .or_else(|| body.get("erro"))
            .map(|v| v.to_string())
            .unwrap_or_else(|| "expected a JSON array".to_string());
        return Err(msg);
    };
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let date = item
            .get("data")
            .and_then(Value::as_str)
            .and_then(parse_date);
        let value = item.get("valor").and_then(|v| match v {
            Value::String(s) => s
                .trim()
                .parse::<Decimal>()
                .ok()
                .or_else(|| parse_decimal(s, NumberStyle::Brazilian)),
            other => dec(other),
        });
        if let (Some(date), Some(value)) = (date, value) {
            out.push((date, value));
        }
    }
    Ok(out)
}

/// `GET {base}/dados/serie/bcdata.sgs.{code}/dados?formato=json&dataInicial=..&dataFinal=..`, split
/// into windows BCB accepts. A window without data (BCB answers 404) is empty, not an error.
pub async fn fetch_bcb_series(
    client: &reqwest::Client,
    base: &str,
    code: u32,
    from: NaiveDate,
    to: NaiveDate,
) -> Result<Vec<(NaiveDate, Decimal)>, String> {
    let url = format!(
        "{}/dados/serie/bcdata.sgs.{code}/dados",
        base.trim_end_matches('/')
    );
    let mut out = Vec::new();
    let mut start = from;
    while start <= to {
        let end = (start + ChronoDuration::days(BCB_MAX_SPAN_DAYS)).min(to);
        let params = [
            ("formato", "json".to_string()),
            ("dataInicial", start.format("%d/%m/%Y").to_string()),
            ("dataFinal", end.format("%d/%m/%Y").to_string()),
        ];
        let mut attempt = 0;
        let chunk = loop {
            attempt += 1;
            let resp = client
                .get(&url)
                .query(&params)
                .header(reqwest::header::USER_AGENT, MARKET_USER_AGENT)
                .header(reqwest::header::ACCEPT, "application/json")
                .timeout(BCB_TIMEOUT)
                .send()
                .await;
            let err = match resp {
                Ok(r) if r.status().as_u16() == 404 => break Vec::new(),
                Ok(r) if r.status().is_success() => match r.json::<Value>().await {
                    Ok(body) => break parse_bcb_series(&body)?,
                    Err(e) => return Err(format!("invalid JSON: {e}")),
                },
                Ok(r) if r.status().as_u16() == 429 || r.status().is_server_error() => {
                    format!("HTTP {}", r.status().as_u16())
                }
                Ok(r) => return Err(format!("HTTP {}", r.status().as_u16())),
                Err(e) if e.is_timeout() => "timed out".to_string(),
                Err(e) => format!("request failed: {e}"),
            };
            if attempt >= 3 {
                return Err(err);
            }
            tokio::time::sleep(Duration::from_millis(500) * 2u32.pow(attempt - 1)).await;
        };
        out.extend(chunk);
        start = end + ChronoDuration::days(1);
    }
    out.sort_by_key(|(d, _)| *d);
    out.dedup_by_key(|(d, _)| *d);
    Ok(out)
}

// =============================================================================
// Tesouro Transparente (Tesouro Direto prices)
// =============================================================================

/// One row of `PrecoTaxaTesouroDireto.csv`.
#[derive(Debug, Clone, PartialEq)]
pub struct TesouroRow {
    pub title_type: String,
    pub maturity: NaiveDate,
    pub date: NaiveDate,
    pub pu_sell: Option<Decimal>,
    pub pu_buy: Option<Decimal>,
    pub rate_sell: Option<Decimal>,
}

#[derive(Debug, Clone, Copy)]
struct TesouroColumns {
    title: usize,
    maturity: usize,
    date: usize,
    rate_sell: Option<usize>,
    pu_buy: Option<usize>,
    pu_sell: usize,
}

/// Incremental parser of the `;`-separated price file: feed it the body chunk by chunk.
#[derive(Debug, Default)]
pub struct TesouroCsvParser {
    pending: Vec<u8>,
    columns: Option<TesouroColumns>,
    /// Lines that couldn't be read (bad date, missing columns).
    pub rejected: usize,
}

/// UTF-8, or Latin-1 when the bytes aren't valid UTF-8 (the file has used both).
pub fn decode_text(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        Err(_) => bytes.iter().map(|&b| b as char).collect(),
    }
}

impl TesouroCsvParser {
    /// Parses every complete line in `chunk` (plus what was pending), pushing rows into `out`.
    pub fn feed(&mut self, chunk: &[u8], out: &mut Vec<TesouroRow>) {
        self.pending.extend_from_slice(chunk);
        let mut start = 0;
        while let Some(pos) = self.pending[start..].iter().position(|&b| b == b'\n') {
            let end = start + pos;
            let line = self.pending[start..end].to_vec();
            self.line(&line, out);
            start = end + 1;
        }
        self.pending.drain(..start);
    }

    /// Parses the last line (no trailing newline).
    pub fn finish(&mut self, out: &mut Vec<TesouroRow>) {
        let rest = std::mem::take(&mut self.pending);
        if !rest.is_empty() {
            self.line(&rest, out);
        }
    }

    fn line(&mut self, raw: &[u8], out: &mut Vec<TesouroRow>) {
        let text = decode_text(raw);
        let text = text.trim_start_matches('\u{feff}').trim_end_matches('\r');
        if text.trim().is_empty() {
            return;
        }
        let cells: Vec<&str> = text
            .split(';')
            .map(|c| c.trim().trim_matches('"'))
            .collect();
        let Some(cols) = self.columns else {
            let labels: Vec<String> = cells.iter().map(|c| normalize_label(c)).collect();
            let find = |name: &str| labels.iter().position(|l| l == name);
            if let (Some(title), Some(maturity), Some(date), Some(pu_sell)) = (
                find("tipo titulo"),
                find("data vencimento"),
                find("data base"),
                find("pu venda manha"),
            ) {
                self.columns = Some(TesouroColumns {
                    title,
                    maturity,
                    date,
                    rate_sell: find("taxa venda manha"),
                    pu_buy: find("pu compra manha"),
                    pu_sell,
                });
            } else {
                self.rejected += 1;
            }
            return;
        };
        let cell = |i: usize| cells.get(i).copied().unwrap_or("");
        let num = |i: Option<usize>| {
            i.and_then(|i| parse_decimal(cell(i), NumberStyle::Brazilian))
                .filter(|d| *d > Decimal::ZERO)
        };
        let (Some(maturity), Some(date)) =
            (parse_date(cell(cols.maturity)), parse_date(cell(cols.date)))
        else {
            self.rejected += 1;
            return;
        };
        let title_type = cell(cols.title).to_string();
        if title_type.is_empty() {
            self.rejected += 1;
            return;
        }
        out.push(TesouroRow {
            title_type,
            maturity,
            date,
            pu_sell: num(Some(cols.pu_sell)),
            pu_buy: num(cols.pu_buy),
            rate_sell: cols
                .rate_sell
                .and_then(|i| parse_decimal(cell(i), NumberStyle::Brazilian)),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::str::FromStr;

    fn d(s: &str) -> Decimal {
        Decimal::from_str(s).unwrap()
    }

    #[test]
    fn yahoo_chart_parses_bars_events_and_skips_nulls() {
        let body = json!({ "chart": { "error": null, "result": [{
            "meta": { "currency": "BRL", "symbol": "PETR4.SA", "regularMarketPrice": 38.46,
                      "chartPreviousClose": 30.0, "previousClose": 38.1,
                      "exchangeTimezoneName": "America/Sao_Paulo", "gmtoffset": -10800,
                      "regularMarketTime": 1704387600 },
            "timestamp": [1704200400, 1704286800, 1704373200],
            "indicators": {
                "quote": [{ "open": [37.0, null, 38.0], "high": [38.0, null, 38.9],
                            "low": [36.5, null, 37.8], "close": [37.5, null, 38.46],
                            "volume": [1000, null, 2000] }],
                "adjclose": [{ "adjclose": [36.0, null, 37.0] }]
            },
            "events": {
                "dividends": { "1704286800": { "amount": 0.75, "date": 1704286800 } },
                "splits": { "1704373200": { "numerator": 2, "denominator": 1, "date": 1704373200,
                                            "splitRatio": "2:1" } }
            }
        }]}});
        let chart = parse_yahoo_chart(&body).unwrap();
        assert_eq!(chart.currency.as_deref(), Some("BRL"));
        assert_eq!(chart.regular_market_price, Some(d("38.46")));
        assert_eq!(chart.previous_close, Some(d("38.1")));
        assert_eq!(chart.gmtoffset, -10800);
        assert_eq!(chart.bars.len(), 2, "the null bar is skipped");
        assert_eq!(chart.bars[1].close, d("38.46"));
        assert_eq!(chart.bars[1].volume, Some(2000));
        assert_eq!(chart.dividends, vec![(1704286800, d("0.75"))]);
        assert_eq!(chart.splits, vec![(1704373200, d("2"), d("1"))]);
    }

    #[test]
    fn yahoo_chart_errors_surface_code_and_description() {
        let body = json!({ "chart": { "result": null, "error": {
            "code": "Not Found", "description": "No data found, symbol may be delisted" } } });
        assert_eq!(
            parse_yahoo_chart(&body).unwrap_err(),
            "Not Found: No data found, symbol may be delisted"
        );
        assert!(parse_yahoo_chart(&json!({})).is_err());
        assert!(parse_yahoo_chart(&json!({ "chart": { "result": [] } })).is_err());
    }

    #[test]
    fn symbols_are_path_encoded() {
        assert_eq!(encode_path_segment("^BVSP"), "%5EBVSP");
        assert_eq!(encode_path_segment("BRL=X"), "BRL%3DX");
        assert_eq!(encode_path_segment("PETR4.SA"), "PETR4.SA");
        assert_eq!(encode_path_segment("BTC-USD"), "BTC-USD");
    }

    #[test]
    fn bcb_series_parse() {
        let body = json!([
            { "data": "02/01/2024", "valor": "0.043739" },
            { "data": "03/01/2024", "valor": "0,043739" },
            { "data": "bad", "valor": "1" }
        ]);
        let rows = parse_bcb_series(&body).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(
            rows[0],
            (NaiveDate::from_ymd_opt(2024, 1, 2).unwrap(), d("0.043739"))
        );
        assert_eq!(rows[1].1, d("0.043739"));
        assert!(parse_bcb_series(&json!({ "error": "Value(s) not found" })).is_err());
    }

    #[test]
    fn tesouro_csv_streams_across_chunks_and_encodings() {
        let mut file = b"Tipo Titulo;Data Vencimento;Data Base;Taxa Compra Manha;Taxa Venda Manha;PU Compra Manha;PU Venda Manha;PU Base Manha\r\n".to_vec();
        file.extend_from_slice(
            b"Tesouro IPCA+;15/05/2029;02/01/2024;5,46;5,58;3.012,34;2.998,10;2.997,00\r\n",
        );
        file.extend_from_slice(
            b"Tesouro Selic;01/03/2027;02/01/2024;0,05;0,06;14.000,00;13.990,55;13.990,00\r\n",
        );
        // Latin-1 encoded title (0xE7 = c-cedilla) and a broken date line.
        file.extend_from_slice(
            b"Tesouro Educa\xe7;15/12/2030;02/01/2024;5,1;5,2;1.000,00;990,00;990,00\r\n",
        );
        file.extend_from_slice(b"Tesouro Selic;xx;02/01/2024;0;0;0;0;0\r\n");
        file.extend_from_slice(b"Tesouro Prefixado;01/01/2031;02/01/2024;10,1;10,2;;600,5;600,0");
        let mut parser = TesouroCsvParser::default();
        let mut rows = Vec::new();
        for chunk in file.chunks(17) {
            parser.feed(chunk, &mut rows);
        }
        parser.finish(&mut rows);
        assert_eq!(rows.len(), 4);
        assert_eq!(parser.rejected, 1);
        assert_eq!(rows[0].title_type, "Tesouro IPCA+");
        assert_eq!(
            rows[0].maturity,
            NaiveDate::from_ymd_opt(2029, 5, 15).unwrap()
        );
        assert_eq!(rows[0].pu_sell, Some(d("2998.10")));
        assert_eq!(rows[0].pu_buy, Some(d("3012.34")));
        assert_eq!(rows[0].rate_sell, Some(d("5.58")));
        assert_eq!(rows[2].title_type, "Tesouro Educaç");
        assert_eq!(rows[3].pu_buy, None);
        assert_eq!(rows[3].pu_sell, Some(d("600.5")));
    }
}
