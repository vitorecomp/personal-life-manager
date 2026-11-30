//! Regressions: Host allowlist (DNS rebinding), CORS allowlist, cross-site request blocking,
//! untrusted MCP `tools_policy`, and dashboard rotation surviving a restart.

use std::sync::Arc;

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Method, Request, StatusCode, header},
};
use hermes_life_ops::test_support::TestDb;
use hermes_server::{AppState, build_router};
use serde_json::{Value, json};
use tower::ServiceExt;

const SEEDED_DASHBOARD_ID: &str = "01932a00-0000-7000-8000-000000000101";

async fn send(
    app: &Router,
    method: Method,
    uri: &str,
    headers: &[(&str, &str)],
    body: Option<String>,
) -> (StatusCode, axum::http::HeaderMap, Value) {
    let mut builder = Request::builder().method(method).uri(uri);
    for (k, v) in headers {
        builder = builder.header(*k, *v);
    }
    let req = builder
        .body(body.map(Body::from).unwrap_or_else(Body::empty))
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let resp_headers = resp.headers().clone();
    let bytes = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
    let val = serde_json::from_slice(&bytes)
        .unwrap_or_else(|_| json!({ "_raw": String::from_utf8_lossy(&bytes).to_string() }));
    (status, resp_headers, val)
}

fn app_with(test_db: &TestDb, allowed_hosts: &[&str], cors_origins: &[&str]) -> Router {
    let mut state = AppState::from_test_db(test_db);
    let mut cfg = (*state.config).clone();
    cfg.allowed_hosts = allowed_hosts.iter().map(|s| s.to_string()).collect();
    cfg.cors_allowed_origins = cors_origins.iter().map(|s| s.to_string()).collect();
    state.config = Arc::new(cfg);
    build_router(state)
}

#[tokio::test]
async fn host_allowlist_blocks_rebound_domains_on_every_route() {
    let test_db = TestDb::new().await;
    let app = app_with(&test_db, &["hermes.example.com"], &[]);

    for host in [
        None,
        Some("127.0.0.1:8080"),
        Some("localhost:18080"),
        Some("192.168.1.20:8080"),
        Some("[::1]:8080"),
        Some("desktop"),
        Some("desktop.local:8080"),
        Some("hermes.example.com"),
    ] {
        let headers: Vec<(&str, &str)> = host.map(|h| vec![("host", h)]).unwrap_or_default();
        let (status, _, _) = send(&app, Method::GET, "/api/health", &headers, None).await;
        assert_eq!(status, StatusCode::OK, "host {host:?}");
    }

    for uri in ["/api/health", "/api/tasks", "/mcp", "/", "/dashboard"] {
        let (status, _, body) = send(
            &app,
            Method::GET,
            uri,
            &[("host", "evil.example.net:8080")],
            None,
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{uri}");
        assert!(
            body["message"]
                .as_str()
                .unwrap_or_default()
                .contains("ALLOWED_HOSTS"),
            "{body}"
        );
    }

    test_db.teardown().await;
}

#[tokio::test]
async fn cors_allows_only_companion_and_configured_origins() {
    let test_db = TestDb::new().await;
    let app = app_with(&test_db, &[], &["http://192.168.1.50:5174"]);

    let preflight = |origin: &'static str| {
        let app = app.clone();
        async move {
            let (status, headers, _) = send(
                &app,
                Method::OPTIONS,
                "/api/sync/pull",
                &[
                    ("origin", origin),
                    ("access-control-request-method", "GET"),
                    ("access-control-request-headers", "authorization"),
                ],
                None,
            )
            .await;
            assert!(status.is_success(), "preflight from {origin}: {status}");
            headers
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .map(|v| v.to_str().unwrap().to_string())
        }
    };

    for origin in [
        "capacitor://localhost",
        "http://localhost",
        "https://localhost",
        "http://127.0.0.1:4174",
        "http://192.168.1.50:5174",
    ] {
        assert_eq!(preflight(origin).await.as_deref(), Some(origin));
    }
    for origin in ["https://evil.example.net", "http://127.0.0.1:3010", "null"] {
        assert_eq!(
            preflight(origin).await,
            None,
            "{origin} must not be allowed"
        );
    }

    // A simple GET from the companion gets the CORS header; one from another site doesn't.
    let (status, headers, _) = send(
        &app,
        Method::GET,
        "/api/health",
        &[
            ("origin", "capacitor://localhost"),
            ("sec-fetch-site", "cross-site"),
        ],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        headers.get(header::ACCESS_CONTROL_ALLOW_ORIGIN).unwrap(),
        "capacitor://localhost"
    );

    test_db.teardown().await;
}

#[tokio::test]
async fn cross_site_writes_are_rejected_but_lan_clients_are_not() {
    let test_db = TestDb::new().await;
    let app = app_with(&test_db, &[], &[]);
    let body = json!({ "title": "CSRF probe" }).to_string();

    // A malicious page's CORS-"simple" text/plain POST (no preflight) must not run.
    let (status, _, _) = send(
        &app,
        Method::POST,
        "/api/tasks",
        &[
            ("host", "127.0.0.1:8080"),
            ("content-type", "text/plain"),
            ("origin", "https://evil.example.net"),
            ("sec-fetch-site", "cross-site"),
            ("sec-fetch-mode", "no-cors"),
        ],
        Some(body.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    // Same without Fetch Metadata (older browser): Origin doesn't match Host.
    let (status, _, _) = send(
        &app,
        Method::POST,
        "/api/tasks",
        &[
            ("host", "127.0.0.1:8080"),
            ("origin", "https://evil.example.net"),
        ],
        Some(body.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM tasks WHERE title = 'CSRF probe'")
        .fetch_one(&test_db.pool)
        .await
        .unwrap();
    assert_eq!(count, 0);

    // Same-origin SPA, LAN clients without a browser (phone native HTTP, curl), and the
    // companion origin all still work, without logging in.
    for headers in [
        vec![
            ("host", "192.168.1.20:8080"),
            ("content-type", "application/json"),
            ("origin", "http://192.168.1.20:8080"),
            ("sec-fetch-site", "same-origin"),
        ],
        vec![
            ("host", "192.168.1.20:8080"),
            ("content-type", "application/json"),
        ],
        vec![
            ("host", "192.168.1.20:8080"),
            ("content-type", "application/json"),
            ("origin", "http://localhost"),
            ("sec-fetch-site", "cross-site"),
        ],
    ] {
        let (status, _, resp) = send(
            &app,
            Method::POST,
            "/api/tasks",
            &headers,
            Some(body.clone()),
        )
        .await;
        assert!(status.is_success(), "{headers:?}: {status} {resp}");
    }

    test_db.teardown().await;
}

#[tokio::test]
async fn untrusted_tools_policy_cannot_skip_mcp_approval() {
    let test_db = TestDb::new().await;
    let app = app_with(&test_db, &[], &[]);
    let delete_args = json!({ "dashboard_id": SEEDED_DASHBOARD_ID });

    // REST: `tools_policy: "AUTO"` in the body used to downgrade REQUIRE_APPROVAL tools.
    let (status, _, rest) = send(
        &app,
        Method::POST,
        "/api/mcp/call",
        &[("content-type", "application/json")],
        Some(
            json!({ "name": "dashboards_delete", "arguments": delete_args, "tools_policy": "AUTO" })
                .to_string(),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{rest}");
    assert_eq!(rest["status"], "pending_approval", "{rest}");

    // Stateless `/mcp` JSON-RPC: same via `params.tools_policy` / `params._meta.tools_policy`.
    for params in [
        json!({ "name": "dashboards_delete", "arguments": delete_args, "tools_policy": { "*": "AUTO" } }),
        json!({ "name": "dashboards_delete", "arguments": delete_args, "_meta": { "tools_policy": "AUTO" } }),
    ] {
        let (status, _, rpc) = send(
            &app,
            Method::POST,
            "/mcp",
            &[
                ("content-type", "application/json"),
                ("accept", "application/json, text/event-stream"),
            ],
            Some(
                json!({ "jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": params })
                    .to_string(),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{rpc}");
        assert!(rpc.to_string().contains("pending_approval"), "{rpc}");
    }

    let still_there: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM dashboards WHERE id = $1::uuid")
            .bind(SEEDED_DASHBOARD_ID)
            .fetch_one(&test_db.pool)
            .await
            .unwrap();
    assert_eq!(
        still_there, 1,
        "the dashboard must not be deleted without approval"
    );

    // A stricter request (READ) is still honoured.
    let (status, _, _) = send(
        &app,
        Method::POST,
        "/api/mcp/call",
        &[("content-type", "application/json")],
        Some(
            json!({ "name": "todos_create_task", "arguments": { "title": "x" }, "tools_policy": "READ" })
                .to_string(),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    test_db.teardown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn startup_keeps_the_operators_rotation_choice() {
    let test_db = TestDb::new().await;
    sqlx::query("UPDATE dashboards SET in_rotation = FALSE WHERE slug = 'wealth-fire'")
        .execute(&test_db.pool)
        .await
        .unwrap();

    let state = AppState::from_test_db(&test_db);
    state
        .initialize_database_and_background_tasks()
        .await
        .expect("startup initialization");

    let in_rotation: bool =
        sqlx::query_scalar("SELECT in_rotation FROM dashboards WHERE slug = 'wealth-fire'")
            .fetch_one(&test_db.pool)
            .await
            .unwrap();
    assert!(
        !in_rotation,
        "startup must not put the deck back into rotation"
    );

    if let Some(mut sched) = state.knight_scheduler.lock().await.take() {
        let _ = sched.shutdown().await;
    }
    drop(state);
    test_db.teardown().await;
}
