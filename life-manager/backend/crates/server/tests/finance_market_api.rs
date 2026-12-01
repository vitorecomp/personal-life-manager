//! Finance market data, ledger, imports and portfolio views over HTTP, against local mock servers
//! for the Yahoo chart API, BCB SGS and Tesouro Transparente (never the real providers).

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use axum::{
    Router,
    body::{Body, to_bytes},
    extract::{Path, Query, State},
    http::{HeaderMap, Method, Request, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use base64::Engine;
use chrono::{Datelike, Duration, NaiveDate, TimeZone, Utc, Weekday};
use hermes_domain::events::SystemEvent;
use hermes_life_ops::finance::MarketRuntime;
use hermes_life_ops::test_support::TestDb;
use hermes_server::{AppState, build_router};
use serde_json::{Value, json};
use tower::ServiceExt;

// =============================================================================
// Mock providers
// =============================================================================

/// Daily bars served per symbol (weekdays ending today).
const DAYS: usize = 600;
/// PETR4.SA: a 2:1 split this many weekdays ago, a dividend at 50.
const SPLIT_AGO: usize = 100;

#[derive(Default)]
struct MockLog {
    /// `(symbol, query, user-agent)` of every chart request.
    yahoo: Vec<(String, HashMap<String, String>, String)>,
    bcb: Vec<HashMap<String, String>>,
    tesouro: usize,
    gspc_calls: usize,
}

type Log = Arc<Mutex<MockLog>>;

fn weekdays_until(today: NaiveDate, n: usize) -> Vec<NaiveDate> {
    let mut out = Vec::new();
    let mut d = today;
    while out.len() < n {
        if !matches!(d.weekday(), Weekday::Sat | Weekday::Sun) {
            out.push(d);
        }
        d -= Duration::days(1);
    }
    out.reverse();
    out
}

fn price_of(symbol: &str, i: usize) -> f64 {
    match symbol {
        "PETR4.SA" => 30.0 + i as f64 * 0.01,
        "AAPL" => 150.0 + i as f64 * 0.05,
        "BRL=X" => 5.0,
        "^BVSP" => 100_000.0 + i as f64 * 50.0,
        "^GSPC" => 4_000.0 + i as f64 * 2.0,
        _ => 100.0 + i as f64 * 0.1,
    }
}

fn chart_body(symbol: &str, q: &HashMap<String, String>) -> Value {
    let today = Utc::now().date_naive();
    let (open_hour, gmtoffset, currency) = if symbol.ends_with(".SA") || symbol == "^BVSP" {
        (13, -10_800, "BRL")
    } else if symbol.ends_with("=X") || symbol.contains('-') {
        (
            0,
            0,
            if symbol.ends_with("-BRL") {
                "BRL"
            } else {
                "USD"
            },
        )
    } else {
        (14, -18_000, "USD")
    };
    let interval = q.get("interval").map(String::as_str).unwrap_or("1d");
    let (mut ts, mut closes): (Vec<i64>, Vec<f64>) = (Vec::new(), Vec::new());
    if interval == "15m" {
        for (k, day) in weekdays_until(today, 2).into_iter().enumerate() {
            for slot in 0..32 {
                let t = Utc.from_utc_datetime(&day.and_hms_opt(13, 0, 0).unwrap())
                    + Duration::minutes(15 * slot);
                ts.push(t.timestamp());
                closes.push(price_of(symbol, DAYS - 2 + k) + slot as f64 * 0.001);
            }
        }
    } else {
        let days = weekdays_until(today, DAYS);
        let from = q.get("period1").and_then(|s| s.parse::<i64>().ok());
        for (i, day) in days.iter().enumerate() {
            let t = Utc
                .from_utc_datetime(&day.and_hms_opt(open_hour, 0, 0).unwrap())
                .timestamp();
            if from.is_some_and(|f| t < f) {
                continue;
            }
            ts.push(t);
            closes.push(price_of(symbol, i));
        }
    }
    let n = ts.len();
    let mut opens: Vec<Value> = closes.iter().map(|c| json!(c - 0.05)).collect();
    if n > 3 && interval == "1d" {
        // A null bar (Yahoo leaves holes): skipped by the parser.
        opens[n - 3] = Value::Null;
    }
    let last = closes.last().copied().unwrap_or(0.0);
    let regular = if symbol == "BRL=X" { 5.5 } else { last };
    let days = weekdays_until(today, DAYS);
    let event_ts = |ago: usize| {
        Utc.from_utc_datetime(&days[DAYS - 1 - ago].and_hms_opt(open_hour, 0, 0).unwrap())
            .timestamp()
    };
    let events = if symbol == "PETR4.SA" && interval == "1d" {
        json!({
            "dividends": { event_ts(50).to_string(): { "amount": 0.5, "date": event_ts(50) } },
            "splits": { event_ts(SPLIT_AGO).to_string(): { "numerator": 2, "denominator": 1, "date": event_ts(SPLIT_AGO), "splitRatio": "2:1" } }
        })
    } else {
        json!({})
    };
    json!({ "chart": { "error": null, "result": [{
        "meta": {
            "currency": currency, "symbol": symbol, "regularMarketPrice": regular,
            "regularMarketTime": ts.last().copied().unwrap_or(0), "chartPreviousClose": 1.0,
            "exchangeTimezoneName": "America/Sao_Paulo", "gmtoffset": gmtoffset,
            // Yahoo sometimes answers `range=max` with coarser bars: the client retries by period.
            "dataGranularity": if symbol == "AAPL" && q.contains_key("range") && interval == "1d" { "3mo" } else { interval }
        },
        "timestamp": ts,
        "indicators": {
            "quote": [{
                "open": opens,
                "high": closes.iter().map(|c| c + 0.1).collect::<Vec<_>>(),
                "low": closes.iter().map(|c| c - 0.1).collect::<Vec<_>>(),
                "close": closes,
                "volume": vec![1000; n]
            }],
            "adjclose": [{ "adjclose": vec![1.0; n] }]
        },
        "events": events
    }]}})
}

async fn yahoo(
    State(log): State<Log>,
    Path(symbol): Path<String>,
    Query(q): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    let ua = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let first_gspc = {
        let mut log = log.lock().unwrap();
        log.yahoo.push((symbol.clone(), q.clone(), ua));
        if symbol == "^GSPC" {
            log.gspc_calls += 1;
            log.gspc_calls == 1
        } else {
            false
        }
    };
    if first_gspc {
        return (StatusCode::TOO_MANY_REQUESTS, "slow down").into_response();
    }
    if symbol == "NOPE3.SA" {
        return (
            StatusCode::NOT_FOUND,
            axum::Json(json!({ "chart": { "result": null, "error": {
                "code": "Not Found", "description": "No data found, symbol may be delisted" } } })),
        )
            .into_response();
    }
    axum::Json(chart_body(&symbol, &q)).into_response()
}

async fn bcb(
    State(log): State<Log>,
    Path(series): Path<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    log.lock().unwrap().bcb.push(q.clone());
    let parse = |k: &str| {
        q.get(k)
            .and_then(|s| NaiveDate::parse_from_str(s, "%d/%m/%Y").ok())
    };
    let (Some(from), Some(to)) = (parse("dataInicial"), parse("dataFinal")) else {
        return (StatusCode::BAD_REQUEST, "bad dates").into_response();
    };
    let mut rows = Vec::new();
    let mut d = from;
    while d <= to {
        if series == "bcdata.sgs.12" && !matches!(d.weekday(), Weekday::Sat | Weekday::Sun) {
            rows.push(json!({ "data": d.format("%d/%m/%Y").to_string(), "valor": "0.040000" }));
        }
        if series == "bcdata.sgs.433" && d.day() == 1 {
            rows.push(json!({ "data": d.format("%d/%m/%Y").to_string(), "valor": "0.40" }));
        }
        d += Duration::days(1);
    }
    if rows.is_empty() {
        return (StatusCode::NOT_FOUND, "no data").into_response();
    }
    axum::Json(Value::Array(rows)).into_response()
}

async fn tesouro(State(log): State<Log>) -> Response {
    log.lock().unwrap().tesouro += 1;
    let today = Utc::now().date_naive();
    let mut csv = String::from(
        "Tipo Titulo;Data Vencimento;Data Base;Taxa Compra Manha;Taxa Venda Manha;PU Compra Manha;PU Venda Manha;PU Base Manha\n",
    );
    for (i, d) in weekdays_until(today, 10).into_iter().enumerate() {
        let pu = 3000.0 + i as f64;
        csv.push_str(&format!(
            "Tesouro IPCA+;15/05/2029;{};6,10;6,22;{},00;{},50;{},00\n",
            d.format("%d/%m/%Y"),
            pu + 10.0,
            pu,
            pu
        ));
        csv.push_str(&format!(
            "Tesouro Selic;01/03/2027;{};0,05;0,06;15.000,00;14.990,00;14.990,00\n",
            d.format("%d/%m/%Y")
        ));
    }
    ([(header::CONTENT_TYPE, "text/csv")], csv).into_response()
}

async fn start_mock(log: Log) -> String {
    let app = Router::new()
        .route("/v8/finance/chart/{symbol}", get(yahoo))
        .route("/dados/serie/{series}/dados", get(bcb))
        .route("/tesouro.csv", get(tesouro))
        .with_state(log);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    format!("http://{addr}")
}

// =============================================================================
// HTTP helpers
// =============================================================================

async fn call(
    app: &Router,
    method: Method,
    uri: &str,
    body: Option<Value>,
) -> (StatusCode, Value, String) {
    let mut builder = Request::builder().method(method).uri(uri);
    let body = match body {
        Some(v) => {
            builder = builder.header(header::CONTENT_TYPE, "application/json");
            Body::from(serde_json::to_vec(&v).unwrap())
        }
        None => Body::empty(),
    };
    let resp = app
        .clone()
        .oneshot(builder.body(body).unwrap())
        .await
        .unwrap();
    let status = resp.status();
    let content_type = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let bytes = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
    let value = serde_json::from_slice(&bytes)
        .unwrap_or_else(|_| json!({ "_raw": String::from_utf8_lossy(&bytes).to_string() }));
    (status, value, content_type)
}

async fn get_json(app: &Router, uri: &str) -> Value {
    let (status, body, _) = call(app, Method::GET, uri, None).await;
    assert_eq!(status, StatusCode::OK, "GET {uri}: {body}");
    body
}

async fn post_json(app: &Router, uri: &str, body: Value) -> (StatusCode, Value) {
    let (status, value, _) = call(app, Method::POST, uri, Some(body)).await;
    (status, value)
}

async fn create_asset(app: &Router, body: Value) -> String {
    let (status, value) = post_json(app, "/api/finance/assets", body).await;
    assert_eq!(status, StatusCode::CREATED, "{value}");
    value["id"].as_str().unwrap().to_string()
}

async fn asset(app: &Router, id: &str) -> Value {
    get_json(app, &format!("/api/finance/assets/{id}")).await
}

/// A decimal-string quantity as a number (NUMERIC columns render with 8 decimals).
fn qty(v: &Value) -> f64 {
    v.as_str()
        .unwrap_or_else(|| panic!("not a decimal string: {v}"))
        .parse()
        .unwrap()
}

fn fixture_b64(name: &str) -> String {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../life-ops/tests/fixtures/finance")
        .join(name);
    base64::engine::general_purpose::STANDARD.encode(std::fs::read(path).unwrap())
}

fn weekday_ago(n: usize) -> NaiveDate {
    let today = Utc::now().date_naive();
    weekdays_until(today, n + 1)[0]
}

fn position<'a>(positions: &'a Value, symbol: &str) -> &'a Value {
    positions["positions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["symbol"] == symbol)
        .unwrap_or_else(|| panic!("no position {symbol} in {positions}"))
}

// =============================================================================
// The test
// =============================================================================

#[tokio::test]
async fn market_data_ledger_imports_and_portfolio_views() {
    let test_db = TestDb::new().await;
    let log: Log = Arc::default();
    let mock = start_mock(log.clone()).await;

    // --- Market data disabled (no MARKET_DATA_URL): 503, legacy refresh, synthetic candles ---
    let disabled = build_router(AppState::from_test_db(&test_db));
    let (status, body, _) =
        call(&disabled, Method::POST, "/api/finance/market/refresh", None).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(body["error"], "market_data_disabled");
    let (status, body) = post_json(&disabled, "/api/finance/quotes/refresh", json!({})).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["refreshed_count"], 0);
    let none = get_json(
        &disabled,
        "/api/finance/market/candles?symbol=%5EBVSP&range=1M",
    )
    .await;
    assert_eq!(none["source"], "disabled");
    assert!(none["candles"].as_array().unwrap().is_empty());

    // --- Enabled against the mocks ---
    let mut state = AppState::from_test_db(&test_db);
    state.life_ops.config.market_data_url = Some(mock.clone());
    state.life_ops.config.bcb_sgs_url = Some(mock.clone());
    state.life_ops.config.tesouro_prices_url = Some(format!("{mock}/tesouro.csv"));
    state.life_ops = state
        .life_ops
        .clone()
        .with_market_runtime(MarketRuntime::for_tests());
    let mut events = state.life_ops.subscribe_events();
    let app = build_router(state.clone());

    let petr = create_asset(&app, json!({ "symbol": "PETR4", "name": "Petrobras PN", "asset_class": "br_equity", "currency": "BRL", "target_weight_pct": "40" })).await;
    let aapl = create_asset(&app, json!({ "symbol": "AAPL", "name": "Apple", "asset_class": "us_equity", "currency": "USD", "target_weight_pct": "30" })).await;
    let btc = create_asset(&app, json!({ "symbol": "BTC", "name": "Bitcoin", "asset_class": "crypto", "currency": "BRL", "quantity": "0.1", "avg_cost_cents": 20_000_000 })).await;
    let tesouro_id = create_asset(&app, json!({ "symbol": "TESOURO IPCA+ 2029", "name": "Tesouro IPCA+ 2029", "asset_class": "br_fixed_income", "currency": "BRL", "quantity": "2", "avg_cost_cents": 290_000, "current_price_cents": 290_000 })).await;
    let cdb_start = Utc::now().date_naive() - Duration::days(30);
    let cdb = create_asset(&app, json!({ "symbol": "CDB-XP-110", "name": "CDB XP 110% CDI", "asset_class": "br_fixed_income", "currency": "BRL", "fi_index": "cdi", "fi_rate_pct": "110", "fi_start_date": cdb_start })).await;
    let _nope = create_asset(&app, json!({ "symbol": "NOPE3", "name": "Delisted", "asset_class": "br_equity", "currency": "BRL", "in_portfolio": false })).await;

    // --- Ledger: derived holdings ---
    let buy_date = weekday_ago(300);
    let (status, tx) = post_json(&app, "/api/finance/transactions", json!({ "symbol": "petr4", "kind": "buy", "trade_date": buy_date, "quantity": "100", "price_cents": 3000, "fees_cents": 500 })).await;
    assert_eq!(status, StatusCode::CREATED, "{tx}");
    assert_eq!(tx["symbol"], "PETR4");
    assert_eq!(tx["source"], "manual");
    let a = asset(&app, &petr).await;
    assert_eq!(qty(&a["quantity"]), 100.0);
    assert_eq!(a["avg_cost_cents"], 3005);
    assert_eq!(a["in_portfolio"], true);
    // The split as Yahoo reports it, recorded in the ledger too.
    let (status, _) = post_json(&app, "/api/finance/transactions", json!({ "asset_id": petr, "kind": "split", "trade_date": weekday_ago(SPLIT_AGO), "split_ratio": "2" })).await;
    assert_eq!(status, StatusCode::CREATED);
    let (status, sell) = post_json(&app, "/api/finance/transactions", json!({ "asset_id": petr, "kind": "sell", "trade_date": weekday_ago(20), "quantity": "50", "price_cents": 3500 })).await;
    assert_eq!(status, StatusCode::CREATED);
    let a = asset(&app, &petr).await;
    assert_eq!(qty(&a["quantity"]), 150.0);
    // Validation: unknown asset, sell without a price, currency mismatch.
    let (status, _) = post_json(&app, "/api/finance/transactions", json!({ "symbol": "ZZZZ3", "kind": "buy", "trade_date": buy_date, "quantity": "1", "price_cents": 1 })).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = post_json(
        &app,
        "/api/finance/transactions",
        json!({ "asset_id": petr, "kind": "sell", "trade_date": buy_date, "quantity": "1" }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = post_json(&app, "/api/finance/transactions", json!({ "asset_id": petr, "kind": "buy", "trade_date": buy_date, "quantity": "1", "price_cents": 1, "currency": "USD" })).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    // Selling everything moves the asset to the watchlist; a buy brings it back.
    let (_, all_out) = post_json(&app, "/api/finance/transactions", json!({ "asset_id": petr, "kind": "sell", "trade_date": weekday_ago(10), "quantity": "150", "price_cents": 3600 })).await;
    let a = asset(&app, &petr).await;
    assert_eq!(qty(&a["quantity"]), 0.0);
    assert_eq!(a["in_portfolio"], false);
    let (status, _, _) = call(
        &app,
        Method::DELETE,
        &format!(
            "/api/finance/transactions/{}",
            all_out["id"].as_str().unwrap()
        ),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let a = asset(&app, &petr).await;
    assert_eq!(qty(&a["quantity"]), 150.0);
    assert_eq!(a["in_portfolio"], true);
    // PATCH: the sell becomes 60 shares.
    let (status, patched, _) = call(
        &app,
        Method::PATCH,
        &format!("/api/finance/transactions/{}", sell["id"].as_str().unwrap()),
        Some(json!({ "quantity": "60", "notes": "fixed" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{patched}");
    assert_eq!(qty(&asset(&app, &petr).await["quantity"]), 140.0);
    let listed = get_json(&app, &format!("/api/finance/transactions?asset_id={petr}")).await;
    assert_eq!(listed.as_array().unwrap().len(), 3);
    let (status, _) = post_json(&app, "/api/finance/transactions", json!({ "asset_id": aapl, "kind": "buy", "trade_date": weekday_ago(200), "quantity": "10", "price_cents": 15_000 })).await;
    assert_eq!(status, StatusCode::CREATED);
    let (status, _) = post_json(&app, "/api/finance/transactions", json!({ "asset_id": cdb, "kind": "buy", "trade_date": cdb_start, "quantity": "1", "price_cents": 100_000 })).await;
    assert_eq!(status, StatusCode::CREATED);
    while events.try_recv().is_ok() {}

    // --- Refresh: Yahoo daily (+ events) and 15m, FX, BCB, Tesouro, fixed income ---
    let (status, refreshed) = post_json(&app, "/api/finance/market/refresh", json!({})).await;
    assert_eq!(status, StatusCode::OK, "{refreshed}");
    let failed = refreshed["failed"].as_array().unwrap();
    assert_eq!(failed.len(), 1, "{refreshed}");
    assert_eq!(failed[0]["symbol"], "NOPE3.SA");
    assert!(failed[0]["error"].as_str().unwrap().contains("Not Found"));
    // PETR4.SA, AAPL, BTC-BRL, ^BVSP, ^GSPC, BRL=X.
    assert_eq!(refreshed["refreshed"], 6, "{refreshed}");
    {
        let log = log.lock().unwrap();
        let petr_daily = log
            .yahoo
            .iter()
            .find(|(s, q, _)| {
                s == "PETR4.SA" && q.get("interval").map(String::as_str) == Some("1d")
            })
            .unwrap();
        assert_eq!(petr_daily.1.get("range").map(String::as_str), Some("max"));
        assert_eq!(
            petr_daily.1.get("events").map(String::as_str),
            Some("div,split")
        );
        assert_eq!(
            petr_daily.1.get("includePrePost").map(String::as_str),
            Some("false")
        );
        assert_eq!(
            petr_daily.2,
            "Mozilla/5.0 (compatible; personal-life-manager)"
        );
        assert!(log.yahoo.iter().any(
            |(s, q, _)| s == "PETR4.SA" && q.get("interval").map(String::as_str) == Some("15m")
        ));
        assert!(
            log.yahoo.iter().any(|(s, _, _)| s == "BTC-BRL"),
            "crypto pair follows the asset currency"
        );
        assert!(
            log.yahoo
                .iter()
                .any(|(s, q, _)| s == "AAPL" && q.get("period1").map(String::as_str) == Some("0")),
            "a coarse range=max answer is retried by period"
        );
        assert!(
            !log.yahoo
                .iter()
                .any(|(s, q, _)| s == "^BVSP"
                    && q.get("interval").map(String::as_str) == Some("15m"))
        );
        assert!(log.gspc_calls >= 2, "429 is retried");
        assert!(!log.bcb.is_empty());
        assert_eq!(log.tesouro, 1);
    }
    let a = asset(&app, &petr).await;
    assert_eq!(a["quote_source"], "yahoo");
    assert_eq!(a["current_price_cents"], 3599, "regularMarketPrice 35.99");
    assert_eq!(a["previous_close_cents"], 3598);
    assert_eq!(asset(&app, &btc).await["quote_source"], "yahoo");
    let t = asset(&app, &tesouro_id).await;
    assert_eq!(t["quote_source"], "tesouro");
    assert_eq!(t["current_price_cents"], 300_950, "latest PU Venda 3009,50");
    let c = asset(&app, &cdb).await;
    assert_eq!(c["quote_source"], "fixed_income");
    assert!(c["current_price_cents"].as_i64().unwrap() > 100_000, "{c}");
    let fx: (rust_decimal::Decimal, String) =
        sqlx::query_as("SELECT rate, source FROM fx_rates_cache WHERE pair = 'USD_BRL'")
            .fetch_one(&test_db.pool)
            .await
            .unwrap();
    assert_eq!(fx.1, "yahoo");
    assert_eq!(fx.0.to_string(), "5.500000");
    let counts: (i64, i64, i64) = sqlx::query_as(
        "SELECT (SELECT COUNT(*) FROM benchmark_rates WHERE series = 'cdi'), \
                (SELECT COUNT(*) FROM benchmark_rates WHERE series = 'ipca'), \
                (SELECT COUNT(*) FROM tesouro_prices)",
    )
    .fetch_one(&test_db.pool)
    .await
    .unwrap();
    assert!(counts.0 > 2_000, "10 years of CDI: {counts:?}");
    assert!(counts.1 >= 119, "{counts:?}");
    assert_eq!(counts.2, 20);
    let mut saw_update = false;
    while let Ok(ev) = events.try_recv() {
        if let SystemEvent::PortfolioUpdated {
            reason, symbols, ..
        } = ev
            && reason == "market_refresh"
            && symbols.contains(&"PETR4".to_string())
        {
            // Earlier events may come from the instant backfill of other new assets.
            saw_update = true;
        }
    }
    assert!(saw_update, "the web is told to refetch");

    // A second refresh is incremental.
    log.lock().unwrap().yahoo.clear();
    let (status, _) = post_json(
        &app,
        "/api/finance/market/refresh",
        json!({ "symbols": ["PETR4"] }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    {
        let log = log.lock().unwrap();
        assert!(log.yahoo.iter().all(|(s, _, _)| s == "PETR4.SA"));
        let daily = log
            .yahoo
            .iter()
            .find(|(_, q, _)| q.get("interval").map(String::as_str) == Some("1d"))
            .unwrap();
        assert!(daily.1.contains_key("period1") && !daily.1.contains_key("range"));
    }
    // The legacy quote refresh runs the same refresh now.
    let (status, legacy) = post_json(&app, "/api/finance/quotes/refresh", json!({})).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(legacy["fx_source"], "yahoo");
    assert_eq!(legacy["refreshed_count"], 6);

    // --- Candles ---
    let m = get_json(&app, "/api/finance/market/candles?symbol=PETR4&range=1Y").await;
    assert_eq!(m["provider_symbol"], "PETR4.SA");
    assert_eq!(m["source"], "yahoo");
    assert_eq!(m["interval"], "1d");
    assert_eq!(m["currency"], "BRL");
    let candles = m["candles"].as_array().unwrap();
    assert!(
        candles.len() > 200 && candles.len() < 270,
        "{}",
        candles.len()
    );
    let kinds: Vec<&str> = m["events"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["kind"].as_str().unwrap())
        .collect();
    assert!(
        kinds.contains(&"split") && kinds.contains(&"dividend"),
        "{kinds:?}"
    );
    let split = m["events"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["kind"] == "split")
        .unwrap();
    assert_eq!(split["ratio"], 2.0);
    let intraday = get_json(&app, "/api/finance/market/candles?symbol=PETR4&range=1D").await;
    assert_eq!(intraday["interval"], "15m");
    assert_eq!(
        intraday["candles"].as_array().unwrap().len(),
        32,
        "the last session"
    );
    let week = get_json(&app, "/api/finance/market/candles?symbol=PETR4&range=7D").await;
    assert_eq!(week["candles"].as_array().unwrap().len(), 64);
    let all = get_json(&app, "/api/finance/market/candles?symbol=PETR4&range=ALL").await;
    assert_eq!(all["interval"], "1wk");
    assert!(all["candles"].as_array().unwrap().len() < 130);
    let ibov = get_json(
        &app,
        "/api/finance/market/candles?symbol=%5EBVSP&interval=1d&range=6M",
    )
    .await;
    assert_eq!(ibov["source"], "yahoo");
    let td = get_json(
        &app,
        "/api/finance/market/candles?symbol=TESOURO%20IPCA%2B%202029&range=1M",
    )
    .await;
    assert_eq!(td["source"], "tesouro");
    assert_eq!(td["candles"].as_array().unwrap().len(), 10);
    let (status, _, _) = call(
        &app,
        Method::GET,
        "/api/finance/market/candles?symbol=PETR4&range=9Y",
        None,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    // The legacy endpoint serves the stored candles; assets without data stay synthetic.
    let legacy_candles = get_json(
        &app,
        &format!("/api/finance/assets/{petr}/candles?range=1M"),
    )
    .await;
    assert_eq!(legacy_candles["quote_source"], "yahoo");
    assert!(
        legacy_candles["candles"][0]["close_cents"]
            .as_i64()
            .unwrap()
            > 3000
    );
    let legacy_1d = get_json(
        &app,
        &format!("/api/finance/assets/{petr}/candles?range=1D"),
    )
    .await;
    assert_eq!(legacy_1d["candles"].as_array().unwrap().len(), 32);
    let legacy_all = get_json(
        &app,
        &format!("/api/finance/assets/{petr}/candles?range=ALL"),
    )
    .await;
    assert!(
        legacy_all["candles"].as_array().unwrap().len() < 130,
        "weekly beyond two years"
    );
    let synthetic = get_json(&app, &format!("/api/finance/assets/{cdb}/candles?range=1M")).await;
    assert_eq!(synthetic["quote_source"], "synthetic_fallback");

    // --- Positions ---
    let pos = get_json(&app, "/api/finance/portfolio/positions?currency=BRL").await;
    assert_eq!(pos["currency"], "BRL");
    let ap = position(&pos, "AAPL");
    assert_eq!(ap["cost_basis_cents"], 150_000);
    assert_eq!(
        ap["cost_basis_base_cents"], 750_000,
        "trade-date BRL=X close 5.0"
    );
    assert_eq!(ap["price_cents"], 17_995);
    assert_eq!(ap["market_value_base_cents"], 989_725, "today's 5.5");
    assert_eq!(ap["unrealized_pnl_base_cents"], 989_725 - 750_000);
    assert_eq!(ap["from_ledger"], true);
    let pp = position(&pos, "PETR4");
    assert_eq!(qty(&pp["quantity"]), 140.0);
    assert!(pp["realized_pnl_cents"].as_i64().unwrap() > 0);
    assert_eq!(pp["closed"], false);
    let bp = position(&pos, "BTC");
    assert_eq!(bp["from_ledger"], false);
    assert_eq!(position(&pos, "CDB-XP-110")["price_source"], "fixed_income");
    assert!(
        pos["positions"]
            .as_array()
            .unwrap()
            .iter()
            .all(|p| p["symbol"] != "NOPE3")
    );
    let usd = get_json(&app, "/api/finance/portfolio/positions?currency=USD").await;
    assert_eq!(position(&usd, "AAPL")["market_value_base_cents"], 179_950);
    let (status, _, _) = call(
        &app,
        Method::GET,
        "/api/finance/portfolio/positions?currency=EUR",
        None,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // --- History ---
    let h = get_json(&app, "/api/finance/portfolio/history?range=1Y&currency=BRL").await;
    assert_eq!(h["interval"], "1d");
    let hc = h["candles"].as_array().unwrap();
    assert!(hc.len() > 250, "{}", hc.len());
    assert_eq!(h["twr"][0]["v"], 100.0);
    for key in ["ibov", "sp500", "cdi", "ipca"] {
        assert!(
            !h["benchmarks"][key].as_array().unwrap().is_empty(),
            "{key}"
        );
        assert_eq!(h["benchmarks"][key][0]["v"], 100.0, "{key}");
    }
    assert!(
        h["coverage"]["missing"].as_array().unwrap().is_empty(),
        "{}",
        h["coverage"]
    );
    assert_eq!(
        h["approximate"], true,
        "BTC and the Tesouro title have no ledger"
    );
    // The split doesn't break the value line (ledger split + split-adjusted closes).
    let split_day = Utc
        .from_utc_datetime(&weekday_ago(SPLIT_AGO).and_hms_opt(0, 0, 0).unwrap())
        .timestamp();
    let idx = hc.iter().position(|c| c["t"] == split_day).unwrap();
    let before = hc[idx - 1]["c"].as_f64().unwrap();
    let after = hc[idx]["c"].as_f64().unwrap();
    assert!(
        (after - before).abs() / before < 0.01,
        "{before} -> {after}"
    );
    let invested = h["invested"].as_array().unwrap();
    assert!(invested.last().unwrap()["v"].as_f64().unwrap() > 0.0);
    // Cents like the positions: the last close is about today's market value (the history
    // converts with the BRL=X close, the positions with the cached 5.5).
    let last_close = hc.last().unwrap()["c"].as_f64().unwrap();
    let market_value = pos["totals"]["market_value_base_cents"].as_f64().unwrap();
    assert!(
        (last_close / market_value - 1.0).abs() < 0.1,
        "{last_close} vs {market_value}"
    );
    let all_h = get_json(
        &app,
        "/api/finance/portfolio/history?range=ALL&currency=USD",
    )
    .await;
    assert_eq!(all_h["currency"], "USD");
    assert!(!all_h["candles"].as_array().unwrap().is_empty());
    let (status, _, _) = call(
        &app,
        Method::GET,
        "/api/finance/portfolio/history?range=nope",
        None,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // --- Allocation history ---
    let alloc = get_json(
        &app,
        "/api/finance/portfolio/allocation-history?range=6M&by=class",
    )
    .await;
    let points = alloc["points"].as_array().unwrap();
    assert!(points.len() >= 25);
    let last = points.last().unwrap()["weights"].as_object().unwrap();
    let sum: f64 = last.values().map(|v| v.as_f64().unwrap()).sum();
    assert!((sum - 100.0).abs() < 0.1, "{last:?}");
    // Default retirement targets are macro classes.
    assert!(
        alloc["targets"]
            .as_object()
            .unwrap()
            .contains_key("br_equity_fii"),
        "{}",
        alloc["targets"]
    );
    assert!(
        last.contains_key("br_equity_fii") && last.contains_key("us_equity"),
        "{last:?}"
    );
    let by_ccy = get_json(
        &app,
        "/api/finance/portfolio/allocation-history?range=1M&by=currency",
    )
    .await;
    let last = by_ccy["points"].as_array().unwrap().last().unwrap()["weights"].clone();
    assert!(
        last.get("BRL").is_some() && last.get("USD").is_some(),
        "{last}"
    );
    assert_eq!(by_ccy["targets"]["BRL"], 40.0);

    // --- Imports: B3 Negociação (CSV) dry run, commit, duplicates, undo ---
    let neg = json!({ "filename": "negociacao.csv", "content_base64": fixture_b64("b3_negociacao.csv"), "dry_run": true });
    let (status, dry) = post_json(&app, "/api/finance/transactions/import", neg.clone()).await;
    assert_eq!(status, StatusCode::OK, "{dry}");
    assert_eq!(dry["kind"], "b3_negociacao");
    assert_eq!(dry["batch_id"], Value::Null);
    assert_eq!(
        dry["totals"],
        json!({ "new": 5, "duplicate": 0, "skipped": 1, "error": 0 })
    );
    let new_assets: Vec<(String, String)> = dry["new_assets"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| {
            (
                a["ticker"].as_str().unwrap().to_string(),
                a["asset_class"].as_str().unwrap().to_string(),
            )
        })
        .collect();
    assert_eq!(
        new_assets,
        vec![
            ("HGLG11".into(), "br_fii".into()),
            ("IVVB11".into(), "global_etf".into())
        ]
    );
    assert_eq!(
        get_json(&app, "/api/finance/transactions/imports").await,
        json!([]),
        "a dry run stores nothing"
    );
    let mut commit = neg.clone();
    commit["dry_run"] = json!(false);
    commit["overrides"] = json!({ "ivvb11": { "asset_class": "us_equity" } });
    let (status, committed) =
        post_json(&app, "/api/finance/transactions/import", commit.clone()).await;
    assert_eq!(status, StatusCode::OK, "{committed}");
    let batch_id = committed["batch_id"].as_str().unwrap().to_string();
    let assets = get_json(&app, "/api/finance/assets").await;
    let ivvb = assets
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["symbol"] == "IVVB11")
        .unwrap();
    assert_eq!(ivvb["asset_class"], "us_equity", "override applied");
    assert_eq!(ivvb["currency"], "BRL");
    assert_eq!(qty(&ivvb["quantity"]), 10.0);
    let hglg = assets
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["symbol"] == "HGLG11")
        .unwrap();
    assert_eq!(qty(&hglg["quantity"]), 1000.0);
    assert_eq!(hglg["avg_cost_cents"], 16_012);
    // PETR4: the Jan 2024 trades (107 bought, 50 sold) come before the manual buy of 100 and the
    // 2:1 split: (57 + 100) × 2 − 60.
    assert_eq!(qty(&asset(&app, &petr).await["quantity"]), 254.0);
    let (_, again) = post_json(&app, "/api/finance/transactions/import", commit.clone()).await;
    assert_eq!(again["totals"]["duplicate"], 5);
    assert_eq!(again["totals"]["new"], 0);
    assert_eq!(again["batch_id"], Value::Null);
    let batches = get_json(&app, "/api/finance/transactions/imports").await;
    assert_eq!(batches.as_array().unwrap().len(), 1);
    assert_eq!(batches[0]["rows_imported"], 5);
    assert_eq!(batches[0]["transactions_count"], 5);
    assert_eq!(batches[0]["created_asset_ids"].as_array().unwrap().len(), 2);
    let (status, undone, _) = call(
        &app,
        Method::DELETE,
        &format!("/api/finance/transactions/imports/{batch_id}"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{undone}");
    assert_eq!(undone["deleted"], 5);
    assert_eq!(undone["deleted_assets"], 2);
    assert_eq!(qty(&asset(&app, &petr).await["quantity"]), 140.0);
    let assets = get_json(&app, "/api/finance/assets").await;
    assert!(
        assets
            .as_array()
            .unwrap()
            .iter()
            .all(|a| a["symbol"] != "HGLG11")
    );
    let (status, _, _) = call(
        &app,
        Method::DELETE,
        &format!("/api/finance/transactions/imports/{batch_id}"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // --- XLSX imports: Negociação again, then Movimentação (dividends, split, bonus, Tesouro) ---
    let (status, xlsx) = post_json(&app, "/api/finance/transactions/import", json!({ "filename": "negociacao.xlsx", "content_base64": fixture_b64("b3_negociacao.xlsx"), "dry_run": false })).await;
    assert_eq!(status, StatusCode::OK, "{xlsx}");
    assert_eq!(xlsx["totals"]["new"], 5);
    let (status, mov) = post_json(&app, "/api/finance/transactions/import", json!({ "filename": "movimentacao.xlsx", "content_base64": fixture_b64("b3_movimentacao.xlsx"), "dry_run": false })).await;
    assert_eq!(status, StatusCode::OK, "{mov}");
    assert_eq!(mov["kind"], "b3_movimentacao");
    assert_eq!(
        mov["totals"],
        json!({ "new": 6, "duplicate": 0, "skipped": 2, "error": 0 }),
        "{mov}"
    );
    let mov_new: Vec<&str> = mov["new_assets"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["ticker"].as_str().unwrap())
        .collect();
    // The Tesouro title maps onto the existing asset; ITUB4 is new.
    assert_eq!(mov_new, vec!["ITUB4"]);
    // PETR4: the Desdobro of April 2024 adds 100 shares before the buy and the split:
    // (57 + 100 + 100) × 2 − 60.
    assert_eq!(qty(&asset(&app, &petr).await["quantity"]), 454.0);
    assert_eq!(
        qty(&asset(&app, &tesouro_id).await["quantity"]),
        0.5,
        "the ledger now drives the Tesouro holding"
    );
    let pos = get_json(&app, "/api/finance/portfolio/positions").await;
    assert_eq!(position(&pos, "PETR4")["dividends_cents"], 7_550);
    assert_eq!(position(&pos, "ITUB4")["dividends_cents"], 1_234);
    assert_eq!(qty(&position(&pos, "ITUB4")["quantity"]), 5.0);

    // --- Template import: currency rules, overrides, unknown kinds ---
    let (status, tpl) = post_json(&app, "/api/finance/transactions/import", json!({ "filename": "template.csv", "content_base64": fixture_b64("template.csv"), "dry_run": true })).await;
    assert_eq!(status, StatusCode::OK, "{tpl}");
    assert_eq!(tpl["kind"], "template");
    let statuses: Vec<&str> = tpl["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["status"].as_str().unwrap())
        .collect();
    assert_eq!(
        statuses,
        vec!["new", "error", "new", "new", "new", "error", "error"],
        "{tpl}"
    );
    assert!(
        tpl["rows"][1]["reason"].as_str().unwrap().contains("BTC"),
        "BTC is a BRL asset here"
    );
    let eth = &tpl["new_assets"][0];
    assert_eq!(eth["ticker"], "ETH");
    assert_eq!(eth["asset_class"], "crypto");
    assert_eq!(eth["currency"], "BRL");
    let (status, template, content_type) = call(
        &app,
        Method::GET,
        "/api/finance/transactions/template.csv",
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(content_type.starts_with("text/csv"));
    assert!(
        template["_raw"]
            .as_str()
            .unwrap()
            .starts_with("date,kind,symbol,quantity,price,fees,currency,broker,notes\n")
    );
    let (status, bad) = post_json(
        &app,
        "/api/finance/transactions/import",
        json!({ "filename": "x.csv", "content_base64": "bm9wZQ==", "dry_run": true }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{bad}");

    // --- MCP read tools ---
    let (status, mcp) = post_json(
        &app,
        "/api/mcp/call",
        json!({ "name": "finance_get_positions", "arguments": { "currency": "USD" } }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{mcp}");
    assert_eq!(mcp["status"], "executed", "{mcp}");
    assert_eq!(mcp["result"]["currency"], "USD", "{mcp}");
    let (_, mcp) = post_json(&app, "/api/mcp/call", json!({ "name": "finance_get_market_candles", "arguments": { "symbol": "PETR4", "interval": "1d", "range": "ALL" } })).await;
    assert_eq!(mcp["status"], "executed", "{mcp}");
    assert_eq!(
        mcp["result"]["candles"].as_array().unwrap().len(),
        400,
        "capped"
    );

    drop(app);
    drop(state);
    test_db.teardown().await;
}

/// An asset added by hand (no import, no refresh call) gets its history fetched at once.
#[tokio::test]
async fn new_asset_fetches_its_history_at_once() {
    let test_db = TestDb::new().await;
    let log: Log = Arc::default();
    let mock = start_mock(log.clone()).await;
    // An asset added while market data was off has never been fetched.
    let disabled = build_router(AppState::from_test_db(&test_db));
    let _itub = create_asset(&disabled, json!({ "symbol": "ITUB4", "name": "Itaú", "asset_class": "br_equity", "currency": "BRL" })).await;
    let mut state = AppState::from_test_db(&test_db);
    state.life_ops.config.market_data_url = Some(mock.clone());
    state.life_ops = state
        .life_ops
        .clone()
        .with_market_runtime(MarketRuntime::for_tests());
    let app = build_router(state);
    let other = get_json(&app, "/api/finance/market/candles?symbol=NOTANASSET3&interval=1d&range=1M").await;
    assert_eq!(other["source"], "none", "symbols that aren't assets are never fetched: {other}");

    // Before any fetch the series reports `pending`, so the web can show "fetching".
    let pending = get_json(&app, "/api/finance/market/candles?symbol=ITUB4&interval=1d&range=1M").await;
    assert_eq!(pending["source"], "pending", "{pending}");
    let _vale = create_asset(&app, json!({ "symbol": "VALE3", "name": "Vale", "asset_class": "br_equity", "currency": "BRL" })).await;
    let mut candles = Value::Null;
    for _ in 0..50 {
        candles = get_json(&app, "/api/finance/market/candles?symbol=VALE3&interval=1d&range=1M").await;
        if candles["source"] == "yahoo" {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    assert_eq!(candles["source"], "yahoo", "{candles}");
    assert!(!candles["candles"].as_array().unwrap().is_empty());
    let fetched: Vec<String> = log.lock().unwrap().yahoo.iter().map(|(s, _, _)| s.clone()).collect();
    assert!(fetched.iter().any(|s| s == "VALE3.SA"), "{fetched:?}");

    // A fixed-income asset has no market data: nothing is fetched for it.
    let _cdb = create_asset(&app, json!({ "symbol": "CDB-TEST", "name": "CDB", "asset_class": "br_fixed_income", "currency": "BRL" })).await;
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    let fetched: Vec<String> = log.lock().unwrap().yahoo.iter().map(|(s, _, _)| s.clone()).collect();
    assert!(!fetched.iter().any(|s| s.contains("CDB")), "{fetched:?}");
}
