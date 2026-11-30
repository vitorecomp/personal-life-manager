//! `/internal/*`: what one service asks another. Only the service token gets in
//! (`hermes_kit::internal::internal_auth_middleware`, checked here even though the edge answers
//! `/internal/*` with 404: a service port is reachable from the host), and a split service only
//! accepts work for the domain it owns.
//!
//! - `POST /internal/mcp/tools` `{tool_name, args, mode}`: run one MCP tool of this domain (the
//!   intelligence service already applied the autonomy gate).
//! - `POST /internal/undo` `{undo_kind, undo_payload}`: revert one MCP mutation of this domain.
//!
//! These routes are not part of `Routes` (the edge never routes them), so the route-parity tests
//! don't see them.

use axum::{
    Json, Router,
    body::Bytes,
    extract::State,
    middleware,
    routing::{any, post},
};
use hermes_domain::{
    error::ApiError,
    internal::{McpDomainToolRequest, McpDomainToolResponse, UndoRequest},
};
use hermes_kit::{
    error::{ServerResult, api_not_found},
    internal::internal_auth_middleware,
};
use hermes_life_ops::{mcp_tools::owner_of_tool, undo::undo_owner};
use serde_json::{Value, json};

use crate::{AppState, RunMode, Service};

/// The `/internal/*` router of a process (every process mounts it; each handler checks ownership).
pub fn router(state: AppState) -> Router {
    Router::new()
        .route("/internal/mcp/tools", post(handle_mcp_tool))
        .route("/internal/undo", post(handle_undo))
        .route("/internal/{*rest}", any(api_not_found))
        .layer(middleware::from_fn_with_state(
            state.service_token.clone(),
            internal_auth_middleware,
        ))
        .with_state(state)
}

/// This process must run `owner`'s domain (the monolith runs all of them).
fn ensure_owner(state: &AppState, owner: Option<Service>, what: &str) -> Result<(), ApiError> {
    match (state.mode, owner) {
        (_, None) => Err(ApiError::not_found(format!("{what} has no owning domain"))),
        (RunMode::Monolith, Some(_)) => Ok(()),
        (RunMode::Service(me), Some(owner)) if me == owner => Ok(()),
        (RunMode::Service(me), Some(owner)) => Err(ApiError::not_found(format!(
            "{what} belongs to the {owner} service, not {me}"
        ))),
    }
}

// The bodies are parsed as-is: the request-body alias normalization of the public routes would
// rename keys inside the tool arguments (`args` is itself one of its aliases).
async fn handle_mcp_tool(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<Json<McpDomainToolResponse>> {
    let req: McpDomainToolRequest = serde_json::from_slice(&body).map_err(ApiError::from)?;
    ensure_owner(
        &state,
        owner_of_tool(&req.tool_name),
        &format!("MCP tool '{}'", req.tool_name),
    )?;
    Ok(Json(state.life_ops.run_mcp_domain_tool(req).await?))
}

async fn handle_undo(State(state): State<AppState>, body: Bytes) -> ServerResult<Json<Value>> {
    let req: UndoRequest = serde_json::from_slice(&body).map_err(ApiError::from)?;
    ensure_owner(
        &state,
        undo_owner(&req.undo_kind),
        &format!("undo kind '{}'", req.undo_kind),
    )?;
    state
        .life_ops
        .apply_undo(&req.undo_kind, &req.undo_payload)
        .await?;
    Ok(Json(json!({ "undone": true, "undo_kind": req.undo_kind })))
}
