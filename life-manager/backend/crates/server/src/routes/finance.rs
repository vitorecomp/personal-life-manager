//! Finance: portfolio, quotes, monthly plans and the FIRE simulator.
//!
//! Routes owned by the `finance` service (`crate::topology::Service`); the handlers moved here
//! unchanged from the single `build_router`.

use super::prelude::*;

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
