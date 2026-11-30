//! Servers: the monitored server nodes and their probes (`/api/servers`, `/api/monitor/servers`).
//!
//! Routes owned by the `servers` service (`crate::topology::Service`); the handlers moved here
//! unchanged from the single `build_router`.

use super::prelude::*;

pub fn routes() -> Routes {
    Routes::new()
        .route(
            "/api/servers",
            get(handle_list_servers).post(handle_create_server),
        )
        .route(
            "/api/monitor/servers",
            get(handle_list_servers).post(handle_create_server),
        )
        .route("/api/servers/summary", get(handle_servers_summary))
        .route("/api/monitor/servers/summary", get(handle_servers_summary))
        .route("/api/servers/check-all", post(handle_check_all_servers))
        .route("/api/servers/probe-all", post(handle_check_all_servers))
        .route("/api/monitor/servers/check-all", post(handle_check_all_servers))
        .route("/api/monitor/servers/probe-all", post(handle_check_all_servers))
        .route(
            "/api/servers/{id}",
            get(handle_get_server)
                .put(handle_update_server)
                .patch(handle_update_server)
                .delete(handle_delete_server),
        )
        .route(
            "/api/monitor/servers/{id}",
            get(handle_get_server)
                .put(handle_update_server)
                .patch(handle_update_server)
                .delete(handle_delete_server),
        )
        .route("/api/servers/{id}/check", post(handle_check_server))
        .route("/api/servers/{id}/probe", post(handle_check_server))
        .route("/api/monitor/servers/{id}/check", post(handle_check_server))
        .route("/api/monitor/servers/{id}/probe", post(handle_check_server))
}

async fn handle_list_servers(
    State(state): State<AppState>,
) -> ServerResult<Json<Vec<ServerNode>>> {
    let nodes = state.life_ops.list_servers().await?;
    Ok(Json(nodes))
}

async fn handle_create_server(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<ServerNode>)> {
    let req: CreateServerRequest = parse_json_bytes(&body)?;
    let node = state.life_ops.create_server(req).await?;
    Ok((StatusCode::CREATED, Json(node)))
}

async fn handle_servers_summary(
    State(state): State<AppState>,
) -> ServerResult<Json<ServerSummaryResponse>> {
    let summary = state.life_ops.get_servers_summary().await?;
    Ok(Json(summary))
}

async fn handle_check_all_servers(
    State(state): State<AppState>,
) -> ServerResult<Json<Vec<ServerNode>>> {
    let results = state.life_ops.check_all_servers().await?;
    Ok(Json(results))
}

async fn handle_get_server(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<ServerNode>> {
    let node = state.life_ops.get_server(id).await?;
    Ok(Json(node))
}

async fn handle_update_server(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<Json<ServerNode>> {
    let req: UpdateServerRequest = parse_json_bytes(&body)?;
    let updated = state.life_ops.update_server(id, req).await?;
    Ok(Json(updated))
}

async fn handle_delete_server(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<Value>> {
    state.life_ops.delete_server(id).await?;
    Ok(Json(json!({ "id": id, "deleted": true })))
}

async fn handle_check_server(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<ServerNode>> {
    let checked = state.life_ops.check_server(id).await?;
    Ok(Json(checked))
}
