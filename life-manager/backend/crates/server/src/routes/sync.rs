//! Sync: the mobile companion's scoped delta sync (`/api/sync/*`).
//!
//! Routes owned by the `sync` service (`crate::topology::Service`); the handlers moved here
//! unchanged from the single `build_router`.

use super::prelude::*;

pub fn routes() -> Routes {
    Routes::new()
        // 3. Scoped Mobile Delta Sync (F08)
        .route("/api/sync/push", post(handle_sync_push))
        .route("/api/sync/pull", get(handle_sync_pull).post(handle_sync_pull_post))
}

// =============================================================================
// 7. Domain 2 — Scoped Mobile Delta Sync Handlers (F08)
// =============================================================================

async fn handle_sync_push(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<Json<SyncPushResponse>> {
    let req: SyncPushRequest = parse_json_bytes(&body)?;
    let resp = state.life_ops.sync_push(req).await?;
    Ok(Json(resp))
}

async fn handle_sync_pull(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<SyncPullResponse>> {
    let since = params
        .get("since")
        .or_else(|| params.get("since_seq"))
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(0);
    let limit = params
        .get("limit")
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(5000)
        .max(1);
    let resp = state.life_ops.sync_pull(since, limit).await?;
    Ok(Json(resp))
}

async fn handle_sync_pull_post(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
    body: Bytes,
) -> ServerResult<Json<SyncPullResponse>> {
    let body_val: Value = if body.is_empty() {
        json!({})
    } else {
        serde_json::from_slice(&body).unwrap_or_else(|_| json!({}))
    };
    let since = params
        .get("since")
        .or_else(|| params.get("since_seq"))
        .and_then(|s| s.parse::<i64>().ok())
        .or_else(|| body_val.get("since").and_then(|v| v.as_i64()))
        .or_else(|| body_val.get("since_seq").and_then(|v| v.as_i64()))
        .unwrap_or(0);
    let limit = params
        .get("limit")
        .and_then(|s| s.parse::<usize>().ok())
        .or_else(|| {
            body_val
                .get("limit")
                .and_then(|v| v.as_u64())
                .map(|n| n as usize)
        })
        .unwrap_or(5000)
        .max(1);
    let resp = state.life_ops.sync_pull(since, limit).await?;
    Ok(Json(resp))
}
