//! `GET /healthz`: liveness of one service process, for container health checks. A process only
//! listens once its migrations have run, so answering means it is ready. It is outside `/api` (no
//! auth), and the edge proxy answers 404 for it so it never leaks to the LAN.

use axum::{Json, Router, routing::get};
use serde_json::json;

pub const HEALTHZ_PATH: &str = "/healthz";

/// A router answering `GET /healthz` with `{"status":"ok","service":<name>,"version":<version>}`.
pub fn healthz_router(service: &'static str, version: &'static str) -> Router {
    Router::new().route(
        HEALTHZ_PATH,
        get(move || async move {
            Json(json!({
                "status": "ok",
                "service": service,
                "version": version,
            }))
        }),
    )
}
