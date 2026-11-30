//! Dashboards: Room Monitor decks, widgets and the life score.
//!
//! Routes owned by the `dashboards` service (`crate::topology::Service`); the handlers moved here
//! unchanged from the single `build_router`.

use super::prelude::*;

pub fn routes() -> Routes {
    Routes::new()
        // 4. Dashboards, Widgets, Life Score, Servers & SSE (F11)
        .route(
            "/api/dashboards",
            get(handle_list_dashboards).post(handle_create_dashboard),
        )
        .route(
            "/api/dashboards/reorder",
            post(handle_reorder_dashboards).put(handle_reorder_dashboards),
        )
        .route(
            "/api/dashboards/life-score",
            get(handle_get_life_score),
        )
        .route(
            "/api/dashboards/{id}",
            get(handle_get_dashboard)
                .put(handle_update_dashboard)
                .patch(handle_update_dashboard)
                .delete(handle_delete_dashboard),
        )
        .route("/api/dashboards/{id}/clone", post(handle_clone_dashboard))
        .route("/api/dashboards/{id}/widgets", post(handle_create_widget))
        .route(
            "/api/dashboards/{id}/widgets/{widget_id}",
            put(handle_update_widget)
                .patch(handle_update_widget)
                .delete(handle_delete_widget),
        )
        .route(
            "/api/dashboards/{id}/widgets/{widget_id}/refresh",
            post(handle_refresh_dashboard_widget),
        )
        .route(
            "/api/widgets/{widget_id}",
            put(handle_update_widget_flat)
                .patch(handle_update_widget_flat)
                .delete(handle_delete_widget_flat),
        )
        .route(
            "/api/widgets/{widget_id}/refresh",
            post(handle_refresh_widget_flat),
        )
        .route("/api/telemetry/life-score", get(handle_get_life_score))
        .route("/api/life-score", get(handle_get_life_score))
}

// =============================================================================
// 8. Domain 3 — Dashboards, Widgets, Life Score, Servers & SSE (F11)
// =============================================================================

async fn handle_list_dashboards(
    State(state): State<AppState>,
) -> ServerResult<Json<Vec<DashboardWithWidgets>>> {
    let decks = state.life_ops.list_dashboards().await?;
    Ok(Json(decks))
}

async fn handle_create_dashboard(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<DashboardWithWidgets>)> {
    let mut req: CreateDashboardRequest = parse_json_bytes(&body)?;
    // Clamp positive sub-5s cycle_seconds (1..=4) to 5s to satisfy DB CHECK >= 5 while rejecting <= 0
    if (1..5).contains(&req.cycle_seconds) {
        req.cycle_seconds = 5;
    }
    let created = state.life_ops.create_dashboard(req).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn handle_get_dashboard(
    State(state): State<AppState>,
    AxumPath(id_or_slug): AxumPath<String>,
) -> ServerResult<Json<DashboardWithWidgets>> {
    let deck = state.life_ops.get_dashboard(&id_or_slug).await?;
    Ok(Json(deck))
}

async fn handle_update_dashboard(
    State(state): State<AppState>,
    AxumPath(id_or_slug): AxumPath<String>,
    body: Bytes,
) -> ServerResult<Json<DashboardWithWidgets>> {
    let existing = state.life_ops.get_dashboard(&id_or_slug).await?;
    let mut req: UpdateDashboardRequest = parse_json_bytes(&body)?;
    if let Some(cs) = req.cycle_seconds {
        if (1..5).contains(&cs) {
            req.cycle_seconds = Some(5);
        }
    }
    let updated = state
        .life_ops
        .update_dashboard(existing.dashboard.id, req)
        .await?;
    Ok(Json(updated))
}

async fn handle_delete_dashboard(
    State(state): State<AppState>,
    AxumPath(id_or_slug): AxumPath<String>,
) -> ServerResult<Json<Value>> {
    let existing = state.life_ops.get_dashboard(&id_or_slug).await?;
    state.life_ops.delete_dashboard(existing.dashboard.id).await?;
    Ok(Json(json!({ "id": existing.dashboard.id, "deleted": true })))
}

async fn handle_clone_dashboard(
    State(state): State<AppState>,
    AxumPath(id_or_slug): AxumPath<String>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<DashboardWithWidgets>)> {
    let existing = state.life_ops.get_dashboard(&id_or_slug).await?;
    let req: CloneDashboardRequest = parse_optional_json_bytes(&body)?;
    let cloned = state
        .life_ops
        .clone_dashboard(existing.dashboard.id, req)
        .await?;
    Ok((StatusCode::CREATED, Json(cloned)))
}

async fn handle_reorder_dashboards(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<Json<Vec<Dashboard>>> {
    let req: ReorderDashboardsRequest = parse_json_bytes(&body)?;
    let ordered = state.life_ops.reorder_dashboards(req).await?;
    Ok(Json(ordered))
}

async fn handle_create_widget(
    State(state): State<AppState>,
    AxumPath(id_or_slug): AxumPath<String>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<DashboardWidget>)> {
    let deck = state.life_ops.get_dashboard(&id_or_slug).await?;
    let mut req: CreateWidgetRequest = parse_json_bytes(&body)?;
    if (1..5).contains(&req.refresh_interval_seconds) {
        req.refresh_interval_seconds = 5;
    }
    let created = state.life_ops.create_widget(deck.dashboard.id, req).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn handle_update_widget(
    State(state): State<AppState>,
    AxumPath((id_or_slug, widget_id)): AxumPath<(String, Uuid)>,
    body: Bytes,
) -> ServerResult<Json<DashboardWidget>> {
    let deck = state.life_ops.get_dashboard(&id_or_slug).await?;
    let mut req: UpdateWidgetRequest = parse_json_bytes(&body)?;
    if let Some(ri) = req.refresh_interval_seconds {
        if (1..5).contains(&ri) {
            req.refresh_interval_seconds = Some(5);
        }
    }
    let updated = state
        .life_ops
        .update_widget(deck.dashboard.id, widget_id, req)
        .await?;
    Ok(Json(updated))
}

async fn handle_delete_widget(
    State(state): State<AppState>,
    AxumPath((id_or_slug, widget_id)): AxumPath<(String, Uuid)>,
) -> ServerResult<Json<Value>> {
    let deck = state.life_ops.get_dashboard(&id_or_slug).await?;
    state
        .life_ops
        .delete_widget(deck.dashboard.id, widget_id)
        .await?;
    Ok(Json(json!({ "id": widget_id, "deleted": true })))
}

async fn handle_update_widget_flat(
    State(state): State<AppState>,
    AxumPath(widget_id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<Json<DashboardWidget>> {
    let dashboard_id = state.life_ops.find_widget_dashboard_id(widget_id).await?;
    let mut req: UpdateWidgetRequest = parse_json_bytes(&body)?;
    if let Some(ri) = req.refresh_interval_seconds {
        if (1..5).contains(&ri) {
            req.refresh_interval_seconds = Some(5);
        }
    }
    let updated = state
        .life_ops
        .update_widget(dashboard_id, widget_id, req)
        .await?;
    Ok(Json(updated))
}

async fn handle_delete_widget_flat(
    State(state): State<AppState>,
    AxumPath(widget_id): AxumPath<Uuid>,
) -> ServerResult<Json<Value>> {
    let dashboard_id = state.life_ops.find_widget_dashboard_id(widget_id).await?;
    state.life_ops.delete_widget(dashboard_id, widget_id).await?;
    Ok(Json(json!({ "id": widget_id, "deleted": true })))
}

async fn handle_refresh_dashboard_widget(
    State(state): State<AppState>,
    AxumPath((_id_or_slug, widget_id)): AxumPath<(String, Uuid)>,
) -> ServerResult<Json<DashboardWidget>> {
    let refreshed = state.life_ops.refresh_widget(widget_id).await?;
    Ok(Json(refreshed))
}

async fn handle_refresh_widget_flat(
    State(state): State<AppState>,
    AxumPath(widget_id): AxumPath<Uuid>,
) -> ServerResult<Json<DashboardWidget>> {
    let refreshed = state.life_ops.refresh_widget(widget_id).await?;
    Ok(Json(refreshed))
}

async fn handle_get_life_score(
    State(state): State<AppState>,
) -> ServerResult<Json<LifeScoreResponse>> {
    let score = state.life_ops.compute_life_score().await?;
    Ok(Json(score))
}
