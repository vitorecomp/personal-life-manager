//! Finance: portfolio, quotes, monthly plans and the FIRE simulator; market data, the
//! transactions ledger (manual entries, B3 / template imports) and the portfolio views.
//!
//! Routes owned by the `finance` service (`crate::topology::Service`).

use axum::extract::DefaultBodyLimit;

use super::prelude::*;

/// Largest import request (the file travels base64-encoded in JSON).
const IMPORT_BODY_MAX_BYTES: usize = 12 * 1024 * 1024;

pub fn routes() -> Routes {
    Routes::new()
        // 12. Multi-Market Finance, Allocation & FIRE Simulator (F17)
        .route(
            "/api/finance/assets",
            get(handle_list_assets).post(handle_create_asset),
        )
        .route(
            "/api/finance/assets/{id}",
            get(handle_get_asset)
                .put(handle_update_asset)
                .patch(handle_update_asset)
                .delete(handle_delete_asset),
        )
        .route(
            "/api/finance/assets/{id}/candles",
            get(handle_get_asset_candles),
        )
        .route("/api/finance/quotes/refresh", post(handle_refresh_quotes))
        .route("/api/finance/refresh-quotes", post(handle_refresh_quotes))
        .route("/api/finance/allocation", get(handle_get_allocation))
        .route("/api/finance/rebalance", get(handle_get_allocation))
        .route("/api/finance/monthly-plans", get(handle_list_monthly_plans))
        .route("/api/finance/sheets", get(handle_list_monthly_plans))
        .route(
            "/api/finance/monthly-plans/{month}",
            get(handle_get_monthly_plan)
                .put(handle_upsert_monthly_plan)
                .post(handle_upsert_monthly_plan),
        )
        .route(
            "/api/finance/monthly-plan/{month}",
            get(handle_get_monthly_plan)
                .put(handle_upsert_monthly_plan)
                .post(handle_upsert_monthly_plan),
        )
        .route(
            "/api/finance/sheets/{month}",
            get(handle_get_monthly_plan)
                .put(handle_upsert_monthly_plan)
                .post(handle_upsert_monthly_plan),
        )
        .route(
            "/api/finance/retirement",
            get(handle_get_retirement_projection)
                .put(handle_update_retirement_config)
                .post(handle_update_retirement_config)
                .patch(handle_update_retirement_config),
        )
        .route(
            "/api/finance/retirement/config",
            get(handle_get_retirement_config)
                .put(handle_update_retirement_config)
                .post(handle_update_retirement_config)
                .patch(handle_update_retirement_config),
        )
        .route(
            "/api/finance/retirement/projection",
            get(handle_get_retirement_projection),
        )
        .route(
            "/api/finance/retirement/simulate",
            post(handle_simulate_retirement),
        )
        .route(
            "/api/finance/fire/simulate",
            post(handle_simulate_retirement),
        )
        .route(
            "/api/finance/snapshots",
            get(handle_list_snapshots).post(handle_create_snapshot),
        )
        // Market data
        .route("/api/finance/market/candles", get(handle_market_candles))
        .route("/api/finance/market/refresh", post(handle_market_refresh))
        // Transactions ledger and imports
        .route(
            "/api/finance/transactions",
            get(handle_list_transactions).post(handle_create_transaction),
        )
        .route(
            "/api/finance/transactions/template.csv",
            get(handle_transactions_template),
        )
        .route(
            "/api/finance/transactions/import",
            post(handle_import_transactions).layer(DefaultBodyLimit::max(IMPORT_BODY_MAX_BYTES)),
        )
        .route(
            "/api/finance/transactions/imports",
            get(handle_list_import_batches),
        )
        .route(
            "/api/finance/transactions/imports/{batch_id}",
            delete(handle_delete_import_batch),
        )
        .route(
            "/api/finance/transactions/{id}",
            get(handle_get_transaction)
                .patch(handle_update_transaction)
                .put(handle_update_transaction)
                .delete(handle_delete_transaction),
        )
        // Portfolio views
        .route(
            "/api/finance/portfolio/positions",
            get(handle_portfolio_positions),
        )
        .route(
            "/api/finance/portfolio/history",
            get(handle_portfolio_history),
        )
        .route(
            "/api/finance/portfolio/allocation-history",
            get(handle_allocation_history),
        )
}

fn currency_param(params: &HashMap<String, String>) -> ServerResult<Option<CurrencyCode>> {
    match params
        .get("currency")
        .or_else(|| params.get("base_currency"))
        .map(|s| s.trim().to_ascii_uppercase())
        .filter(|s| !s.is_empty())
    {
        None => Ok(None),
        Some(raw) => serde_json::from_value::<CurrencyCode>(Value::String(raw.clone()))
            .map(Some)
            .map_err(|_| {
                ServerError(ApiError::bad_request(format!(
                    "currency must be BRL or USD (got '{raw}')"
                )))
            }),
    }
}

/// 503 `market_data_disabled` (MARKET_DATA_URL unset).
fn market_data_disabled() -> Response {
    (
        StatusCode::SERVICE_UNAVAILABLE,
        Json(json!({
            "error": "market_data_disabled",
            "message": "Market data is disabled: set MARKET_DATA_URL (e.g. https://query1.finance.yahoo.com) and restart the finance service"
        })),
    )
        .into_response()
}

async fn handle_market_candles(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<MarketCandlesResponse>> {
    let symbol = params
        .get("symbol")
        .or_else(|| params.get("ticker"))
        .map(String::as_str)
        .unwrap_or("");
    let range = params.get("range").map(String::as_str).unwrap_or("1M");
    let interval = params.get("interval").map(String::as_str);
    let res = state
        .life_ops
        .get_market_candles(symbol, interval, range)
        .await?;
    Ok(Json(res))
}

async fn handle_market_refresh(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<Response> {
    if !state.life_ops.market_data_enabled() {
        return Ok(market_data_disabled());
    }
    let req: MarketRefreshRequest = parse_optional_json_bytes(&body)?;
    let res = state.life_ops.refresh_market_data(req.symbols).await?;
    Ok(Json(res).into_response())
}

async fn handle_list_transactions(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<Vec<PortfolioTransaction>>> {
    let parse_date = |key: &str| -> ServerResult<Option<NaiveDate>> {
        match params.get(key).map(|s| s.trim()).filter(|s| !s.is_empty()) {
            None => Ok(None),
            Some(raw) => NaiveDate::parse_from_str(raw, "%Y-%m-%d")
                .map(Some)
                .map_err(|_| {
                    ServerError(ApiError::bad_request(format!("{key} must be YYYY-MM-DD")))
                }),
        }
    };
    let asset_id = match params
        .get("asset_id")
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
    {
        None => None,
        Some(raw) => Some(
            Uuid::parse_str(raw)
                .map_err(|_| ServerError(ApiError::bad_request("asset_id must be a UUID")))?,
        ),
    };
    let query = TransactionListQuery {
        asset_id,
        from: parse_date("from")?,
        to: parse_date("to")?,
    };
    Ok(Json(state.life_ops.list_transactions(query).await?))
}

async fn handle_create_transaction(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<PortfolioTransaction>)> {
    let req: CreateTransactionRequest = parse_json_bytes(&body)?;
    let created = state.life_ops.create_transaction(req).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn handle_get_transaction(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<PortfolioTransaction>> {
    Ok(Json(state.life_ops.get_transaction(id).await?))
}

async fn handle_update_transaction(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<Json<PortfolioTransaction>> {
    let req: UpdateTransactionRequest = parse_json_bytes(&body)?;
    Ok(Json(state.life_ops.update_transaction(id, req).await?))
}

async fn handle_delete_transaction(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<Value>> {
    state.life_ops.delete_transaction(id).await?;
    Ok(Json(json!({ "id": id, "deleted": true })))
}

async fn handle_transactions_template() -> Response {
    (
        [
            (header::CONTENT_TYPE, "text/csv; charset=utf-8"),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=\"transactions-template.csv\"",
            ),
        ],
        hermes_life_ops::finance::import::TEMPLATE_CSV,
    )
        .into_response()
}

async fn handle_import_transactions(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<Json<ImportTransactionsResponse>> {
    let req: ImportTransactionsRequest = parse_json_bytes(&body)?;
    Ok(Json(state.life_ops.import_transactions(req).await?))
}

async fn handle_list_import_batches(
    State(state): State<AppState>,
) -> ServerResult<Json<Vec<ImportBatch>>> {
    Ok(Json(state.life_ops.list_import_batches().await?))
}

async fn handle_delete_import_batch(
    State(state): State<AppState>,
    AxumPath(batch_id): AxumPath<Uuid>,
) -> ServerResult<Json<DeleteImportBatchResponse>> {
    Ok(Json(state.life_ops.delete_import_batch(batch_id).await?))
}

async fn handle_portfolio_positions(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<PositionsResponse>> {
    let currency = currency_param(&params)?;
    Ok(Json(
        state.life_ops.get_portfolio_positions(currency).await?,
    ))
}

async fn handle_portfolio_history(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<PortfolioHistoryResponse>> {
    let currency = currency_param(&params)?;
    let range = params.get("range").map(String::as_str).unwrap_or("1Y");
    Ok(Json(
        state
            .life_ops
            .get_portfolio_history(range, currency)
            .await?,
    ))
}

async fn handle_allocation_history(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<AllocationHistoryResponse>> {
    let currency = currency_param(&params)?;
    let range = params.get("range").map(String::as_str).unwrap_or("1Y");
    let by = params.get("by").map(String::as_str).unwrap_or("class");
    Ok(Json(
        state
            .life_ops
            .get_allocation_history(range, currency, by)
            .await?,
    ))
}

// =============================================================================
// 16. Domain 11 — Multi-Market Finance, Allocation & FIRE Simulator (F17)
// =============================================================================

async fn handle_list_assets(
    State(state): State<AppState>,
    Query(filter): Query<AssetListFilter>,
) -> ServerResult<Json<Vec<PortfolioAsset>>> {
    let assets = state.life_ops.list_assets(filter).await?;
    Ok(Json(assets))
}

async fn handle_create_asset(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<PortfolioAsset>)> {
    let req: CreatePortfolioAssetRequest = parse_json_bytes(&body)?;
    let created = state.life_ops.create_asset(req).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn handle_get_asset(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<PortfolioAsset>> {
    let asset = state.life_ops.get_asset(id).await?;
    Ok(Json(asset))
}

async fn handle_update_asset(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<Json<PortfolioAsset>> {
    let req: UpdatePortfolioAssetRequest = parse_json_bytes(&body)?;
    let updated = state.life_ops.update_asset(id, req).await?;
    Ok(Json(updated))
}

async fn handle_delete_asset(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<Value>> {
    state.life_ops.delete_asset(id).await?;
    Ok(Json(json!({ "id": id, "deleted": true })))
}

async fn handle_get_asset_candles(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<AssetCandlesResponse>> {
    let range = params
        .get("range")
        .or_else(|| params.get("timeframe"))
        .map(String::as_str)
        .unwrap_or("1M");
    let candles = state.life_ops.get_asset_candles(id, range).await?;
    Ok(Json(candles))
}

async fn handle_refresh_quotes(
    State(state): State<AppState>,
) -> ServerResult<Json<QuoteRefreshResponse>> {
    let refreshed = state.life_ops.refresh_quotes_and_fx().await?;
    Ok(Json(refreshed))
}

async fn handle_get_allocation(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<AllocationResponse>> {
    let base_currency = params
        .get("base_currency")
        .or_else(|| params.get("currency"))
        .and_then(|s| serde_json::from_value::<CurrencyCode>(Value::String(s.clone())).ok());
    let new_contribution_cents = params
        .get("new_contribution_cents")
        .or_else(|| params.get("contribution_cents"))
        .or_else(|| params.get("investable_surplus_cents"))
        .or_else(|| params.get("surplus_cents"))
        .and_then(|s| s.parse::<i64>().ok());
    let alloc = state
        .life_ops
        .get_portfolio_allocation(base_currency, new_contribution_cents)
        .await?;
    Ok(Json(alloc))
}

async fn handle_list_monthly_plans(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<Vec<MonthlyInvestmentPlan>>> {
    let limit = params.get("limit").and_then(|s| s.parse::<i64>().ok());
    let plans = state.life_ops.list_monthly_plans(limit).await?;
    Ok(Json(plans))
}

async fn handle_get_monthly_plan(
    State(state): State<AppState>,
    AxumPath(month): AxumPath<String>,
) -> ServerResult<Json<MonthlyInvestmentPlan>> {
    let plan = state.life_ops.get_monthly_plan(&month).await?;
    Ok(Json(plan))
}

async fn handle_upsert_monthly_plan(
    State(state): State<AppState>,
    AxumPath(month): AxumPath<String>,
    body: Bytes,
) -> ServerResult<Json<MonthlyInvestmentPlan>> {
    let req: UpsertMonthlyInvestmentPlanRequest = parse_json_bytes(&body)?;
    let plan = state.life_ops.upsert_monthly_plan(&month, req).await?;
    Ok(Json(plan))
}

async fn handle_get_retirement_config(
    State(state): State<AppState>,
) -> ServerResult<Json<RetirementConfig>> {
    let cfg = state.life_ops.get_retirement_config().await?;
    Ok(Json(cfg))
}

async fn handle_update_retirement_config(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<Json<RetirementConfig>> {
    let req: UpdateRetirementConfigRequest = parse_json_bytes(&body)?;
    let cfg = state.life_ops.update_retirement_config(req).await?;
    Ok(Json(cfg))
}

async fn handle_get_retirement_projection(
    State(state): State<AppState>,
) -> ServerResult<Json<FireProjectionResponse>> {
    let proj = state.life_ops.get_retirement_projection().await?;
    Ok(Json(proj))
}

async fn handle_simulate_retirement(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<Json<FireProjectionResponse>> {
    let req: FireSimulationRequest = parse_optional_json_bytes(&body)?;
    let proj = state.life_ops.simulate_retirement(req).await?;
    Ok(Json(proj))
}

async fn handle_list_snapshots(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<Vec<PortfolioSnapshot>>> {
    let limit = params.get("limit").and_then(|s| s.parse::<i64>().ok());
    let snaps = state.life_ops.list_portfolio_snapshots(limit).await?;
    Ok(Json(snaps))
}

async fn handle_create_snapshot(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<PortfolioSnapshot>)> {
    let req: CreatePortfolioSnapshotRequest = parse_optional_json_bytes(&body)?;
    let created = state.life_ops.create_portfolio_snapshot(req).await?;
    Ok((StatusCode::CREATED, Json(created)))
}
