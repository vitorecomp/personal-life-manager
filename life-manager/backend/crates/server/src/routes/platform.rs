//! Platform: health (`/api/health`, `/api/health/services`), the OpenAPI document, operator auth and
//! PATs (`/api/auth/*`), and the SSE event stream every web client keeps open
//! (`/api/events/stream`). It also serves the web SPA and the JSON 404 for unknown `/api/*` (see
//! `build_service_router`).
//!
//! Routes owned by the `platform` service (`crate::topology::Service`); the handlers moved here
//! unchanged from the single `build_router`.

use super::prelude::*;

pub fn routes() -> Routes {
    Routes::new()
        // 1. Health & OpenAPI
        .route("/api/health", get(handle_health))
        .route("/api/health/services", get(handle_health_services))
        .route("/api/openapi.json", get(handle_openapi_json))
        // 2. Auth & PATs (F07)
        .route("/api/auth/verify", get(handle_auth_verify).post(handle_auth_verify))
        .route("/api/auth/login", post(handle_auth_login))
        .route("/api/auth/logout", post(handle_auth_logout))
        .route("/api/auth/me", get(handle_auth_me))
        .route("/api/auth/tokens", get(handle_list_pats).post(handle_create_pat))
        .route("/api/auth/pats", get(handle_list_pats).post(handle_create_pat))
        .route("/api/auth/tokens/{id}", delete(handle_revoke_pat))
        .route("/api/auth/tokens/{id}/revoke", post(handle_revoke_pat))
        .route("/api/auth/pats/{id}", delete(handle_revoke_pat))
        .route("/api/auth/pats/{id}/revoke", post(handle_revoke_pat))
        .route(
            "/api/auth/pairing-qr",
            post(handle_pairing_qr).get(handle_pairing_qr_get),
        )
        .route("/api/events/stream", get(handle_events_stream))
}

// =============================================================================
// 6. Domain 1 — Health, OpenAPI & Auth Handlers (F06, F07)
// =============================================================================

async fn handle_health(State(state): State<AppState>) -> Json<HealthStatusResponse> {
    let db_online = sqlx::query_scalar::<_, i32>("SELECT 1")
        .fetch_one(&state.life_ops.pool)
        .await
        .is_ok();

    let redis_online = match &state.life_ops.redis {
        Some(client) => match client.get_multiplexed_async_connection().await {
            Ok(mut conn) => redis::cmd("PING")
                .query_async::<String>(&mut conn)
                .await
                .is_ok(),
            Err(_) => false,
        },
        None => true,
    };

    let gw = state.intelligence.check_gateway_health().await;
    let hermes_gateway = if gw == "online" {
        GatewayHealthMode::Online
    } else {
        GatewayHealthMode::OfflineMock
    };

    Json(HealthStatusResponse {
        status: "ok".to_string(),
        db_online,
        redis_online,
        hermes_gateway,
        version: SYSTEM_VERSION.to_string(),
    })
}

/// Health of every service process: `GET <service>/healthz` for each in the split stack (the
/// platform answers for itself), or all `in_process` in the monolith. `status` is `degraded` when
/// any service is down.
async fn handle_health_services(State(state): State<AppState>) -> Json<Value> {
    use crate::{RunMode, topology::Service};

    let RunMode::Service(current) = state.mode else {
        let services: Vec<Value> = Service::ALL
            .iter()
            .map(|svc| json!({ "name": svc.name(), "status": "in_process" }))
            .collect();
        return Json(json!({ "status": "ok", "mode": "monolith", "services": services }));
    };

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(2))
        .build()
        .unwrap_or_else(|_| state.life_ops.http_client.clone());
    let probes = Service::ALL.iter().map(|svc| {
        let client = client.clone();
        let svc = *svc;
        async move {
            let url = svc.internal_url();
            if svc == current {
                return json!({ "name": svc.name(), "url": url, "status": "ok", "latency_ms": 0 });
            }
            let started = std::time::Instant::now();
            let result = client.get(format!("{url}{}", hermes_kit::health::HEALTHZ_PATH)).send().await;
            let latency_ms = started.elapsed().as_millis() as u64;
            match result {
                Ok(resp) if resp.status().is_success() => {
                    json!({ "name": svc.name(), "url": url, "status": "ok", "latency_ms": latency_ms })
                }
                Ok(resp) => json!({
                    "name": svc.name(), "url": url, "status": "down",
                    "latency_ms": latency_ms, "error": format!("HTTP {}", resp.status().as_u16()),
                }),
                Err(e) => json!({
                    "name": svc.name(), "url": url, "status": "down",
                    "latency_ms": latency_ms, "error": e.to_string(),
                }),
            }
        }
    });
    let services = futures::future::join_all(probes).await;
    let all_ok = services.iter().all(|s| s["status"] == "ok");
    Json(json!({
        "status": if all_ok { "ok" } else { "degraded" },
        "mode": "split",
        "services": services,
    }))
}

async fn handle_openapi_json() -> Response {
    let body = openapi::openapi_pretty_json();
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "application/json; charset=utf-8")],
        body,
    )
        .into_response()
}

async fn handle_auth_verify(
    State(state): State<AppState>,
    verified_by_middleware: Option<axum::Extension<AuthVerifyResponse>>,
    headers: HeaderMap,
    uri: Uri,
) -> ServerResult<Json<AuthVerifyResponse>> {
    // The auth middleware already verified the credential (PAT, session or service token).
    if let Some(axum::Extension(verified)) = verified_by_middleware {
        return Ok(Json(verified));
    }
    let (token, _) = extract_bearer_or_cookie_or_query_token(&headers, &uri);
    let verified = state
        .life_ops
        .verify_pat_or_session(token.as_deref())
        .await?;
    Ok(Json(verified))
}

async fn handle_auth_login(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<Response> {
    let req: LoginRequest = parse_json_bytes(&body)?;
    let resp = state
        .life_ops
        .login_password(&req.username, &req.password)
        .await?;
    let cookie = format!(
        "hermes_session={}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000",
        resp.session_token
    );
    let mut response = (StatusCode::OK, Json(resp)).into_response();
    if let Ok(hv) = HeaderValue::from_str(&cookie) {
        response.headers_mut().insert(header::SET_COOKIE, hv);
    }
    Ok(response)
}

async fn handle_auth_logout(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
) -> ServerResult<Response> {
    let (token, _) = extract_bearer_or_cookie_or_query_token(&headers, &uri);
    if let Some(tok) = token {
        let _ = state.life_ops.logout_session(&tok).await;
    }
    let clear_cookie = "hermes_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0";
    let mut response = (StatusCode::OK, Json(json!({ "ok": true }))).into_response();
    if let Ok(hv) = HeaderValue::from_str(clear_cookie) {
        response.headers_mut().insert(header::SET_COOKIE, hv);
    }
    Ok(response)
}

async fn handle_auth_me(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
) -> ServerResult<Json<User>> {
    let (token, _) = extract_bearer_or_cookie_or_query_token(&headers, &uri);
    let user = state.life_ops.get_me(token.as_deref()).await?;
    Ok(Json(user))
}

async fn handle_list_pats(
    State(state): State<AppState>,
) -> ServerResult<Json<Vec<ApiTokenSummary>>> {
    let tokens = state.life_ops.list_pats().await?;
    Ok(Json(tokens))
}

async fn handle_create_pat(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<CreatedPatResponse>)> {
    let req: CreatePatRequest = parse_json_bytes(&body)?;
    let created = state.life_ops.create_pat(req).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn handle_revoke_pat(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<Value>> {
    state.life_ops.revoke_pat(id).await?;
    Ok(Json(json!({ "id": id, "revoked": true })))
}

async fn handle_pairing_qr(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<Json<PairingQrResponse>> {
    let req: PairingQrRequest = parse_optional_json_bytes(&body)?;
    let qr = state.life_ops.build_pairing_qr(req).await?;
    Ok(Json(qr))
}

async fn handle_pairing_qr_get(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<PairingQrResponse>> {
    let req = PairingQrRequest {
        primary_url: params
            .get("primary_url")
            .or_else(|| params.get("server_url"))
            .or_else(|| params.get("base_url"))
            .cloned(),
        fallback_url: params.get("fallback_url").cloned(),
        token_name: params.get("token_name").cloned(),
    };
    let qr = state.life_ops.build_pairing_qr(req).await?;
    Ok(Json(qr))
}

async fn handle_events_stream(
    State(state): State<AppState>,
) -> Sse<impl futures::Stream<Item = Result<SseEvent, Infallible>>> {
    let rx = state.life_ops.subscribe_events();

    // Ends on shutdown, so graceful shutdown isn't held up by open streams and clients reconnect.
    let stream = async_stream_from_broadcast(rx).take_until(state.shutdown.wait());
    Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(15))
            .text("keep-alive"),
    )
}

fn async_stream_from_broadcast(
    rx: tokio::sync::broadcast::Receiver<SystemEvent>,
) -> impl futures::Stream<Item = Result<SseEvent, Infallible>> + Send + 'static {
    let initial_payload = json!({
        "type": "connected",
        "status": "ok",
        "timestamp": Utc::now(),
    });
    let initial_event = SseEvent::default()
        .event("connected")
        .data(initial_payload.to_string());

    let broadcast_stream = futures::stream::unfold(rx, |mut receiver| async move {
        loop {
            match receiver.recv().await {
                Ok(ev) => {
                    let event_type = serde_json::to_value(&ev)
                        .ok()
                        .and_then(|v| v.get("type").and_then(|t| t.as_str()).map(String::from))
                        .unwrap_or_else(|| "system_event".to_string());
                    let data = serde_json::to_string(&ev).unwrap_or_else(|_| "{}".to_string());
                    let sse = SseEvent::default().event(event_type).data(data);
                    return Some((Ok(sse), receiver));
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(tokio::sync::broadcast::error::RecvError::Closed) => return None,
            }
        }
    });

    futures::stream::once(async move { Ok(initial_event) }).chain(broadcast_stream)
}
