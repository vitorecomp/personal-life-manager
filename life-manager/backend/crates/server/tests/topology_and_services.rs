//! The split-service topology stays consistent with the routes: every route has exactly one owner
//! and lives in that owner's module, each service process serves its own paths and answers JSON
//! 404 for everybody else's, and the committed edge Caddyfile is what `server caddy-routes` prints.

use std::path::PathBuf;

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Method, Request, StatusCode, header},
};
use hermes_life_ops::test_support::TestDb;
use hermes_server::{
    AppState, RunMode, Service, build_router, build_service_router, routes,
    topology::{self, owners_of},
};
use serde_json::{Value, json};
use tower::ServiceExt;

async fn get(app: &Router, uri: &str, headers: &[(&str, &str)]) -> (StatusCode, String, Value) {
    let mut builder = Request::builder().method(Method::GET).uri(uri);
    for (k, v) in headers {
        builder = builder.header(*k, *v);
    }
    let resp = app
        .clone()
        .oneshot(builder.body(Body::empty()).unwrap())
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
    let body = serde_json::from_slice(&bytes)
        .unwrap_or_else(|_| json!({ "_raw": String::from_utf8_lossy(&bytes).to_string() }));
    (status, content_type, body)
}

/// One cheap GET per service that its process must answer (not 404).
fn sample_path(service: Service) -> &'static str {
    match service {
        Service::Platform => "/api/health",
        Service::Sync => "/api/sync/pull?since=0",
        Service::Todos => "/api/tasks",
        Service::Routines => "/api/routines",
        Service::Goals => "/api/goals",
        Service::Courses => "/api/courses",
        Service::Finance => "/api/finance/assets",
        Service::Dashboards => "/api/dashboards",
        Service::Servers => "/api/servers",
        Service::Intelligence => "/api/agents",
    }
}

#[test]
fn every_route_has_exactly_one_owner_and_lives_in_its_module() {
    let mut seen = std::collections::HashSet::new();
    for service in Service::ALL {
        let routes = routes::for_service(service);
        assert!(!routes.paths().is_empty(), "{service} has no routes");
        for path in routes.paths() {
            assert_eq!(
                owners_of(path),
                vec![service],
                "route {path} is registered by {service} but owned by {:?}",
                owners_of(path)
            );
            assert!(seen.insert(*path), "route {path} is registered twice");
        }
        assert!(
            routes
                .paths()
                .iter()
                .any(|p| sample_path(service).starts_with(p)),
            "sample path of {service} is not one of its routes"
        );
    }
    // `/mcp` is mounted separately (rmcp) in the intelligence service.
    assert_eq!(owners_of("/mcp"), vec![Service::Intelligence]);
    // The monolith registers exactly the union.
    assert_eq!(routes::all().paths().len(), seen.len());
    assert!(
        seen.len() >= 212,
        "expected the full route table, got {}",
        seen.len()
    );
}

#[test]
fn committed_caddyfile_matches_topology() {
    let generated = topology::caddyfile();
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../infra-deploy/Caddyfile");
    if std::env::var("WRITE_CADDYFILE").ok().as_deref() == Some("1") {
        std::fs::write(&path, &generated).expect("write infra-deploy/Caddyfile");
    }
    let committed = std::fs::read_to_string(&path).unwrap_or_default();
    assert!(
        committed == generated,
        "life-manager/infra-deploy/Caddyfile is stale: regenerate it with \
         `WRITE_CADDYFILE=1 cargo test -p hermes-server committed_caddyfile` \
         (or `cargo run --bin server -- caddy-routes > ../infra-deploy/Caddyfile`)"
    );
    // Every service is routed, streaming upstreams are unbuffered, internals are blocked.
    for service in Service::ALL {
        assert!(generated.contains(&format!("{{$UP_{}}}", service.env_name())));
    }
    assert_eq!(generated.matches("flush_interval -1").count(), 2);
    assert!(generated.contains("@blocked path /internal /internal/* /healthz /healthz/*"));
    assert!(generated.contains("admin off") && generated.contains("auto_https off"));
}

#[tokio::test]
async fn each_service_serves_its_own_paths_and_json_404s_foreign_ones() {
    let test_db = TestDb::new().await;
    let base = AppState::from_test_db(&test_db);

    for (i, service) in Service::ALL.into_iter().enumerate() {
        let app = build_service_router(service, base.clone().with_mode(RunMode::Service(service)));

        let (status, _, _) = get(&app, sample_path(service), &[]).await;
        assert_ne!(
            status,
            StatusCode::NOT_FOUND,
            "{service} must serve {}",
            sample_path(service)
        );

        // (`/api/sync/*` without a PAT is refused by the auth layer before routing, so it isn't
        // used as the foreign sample.)
        let mut foreign = Service::ALL[(i + 1) % Service::ALL.len()];
        if foreign == Service::Sync {
            foreign = Service::ALL[(i + 2) % Service::ALL.len()];
        }
        let (status, content_type, body) = get(&app, sample_path(foreign), &[]).await;
        assert_eq!(
            status,
            StatusCode::NOT_FOUND,
            "{service} must 404 {foreign}'s path"
        );
        assert!(
            content_type.starts_with("application/json"),
            "{service}: {content_type}"
        );
        assert_eq!(body["error"], "not_found");

        let (status, _, body) = get(&app, "/healthz", &[]).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["service"], service.name());

        let (status, content_type, _) = get(&app, "/dashboard", &[]).await;
        if service == Service::Platform {
            assert_eq!(status, StatusCode::OK, "the platform serves the SPA");
            assert!(content_type.starts_with("text/html"));
        } else {
            assert_eq!(
                status,
                StatusCode::NOT_FOUND,
                "{service} must not serve the SPA"
            );
            assert!(content_type.starts_with("application/json"));
        }

        let (status, _, _) = get(&app, "/mcp", &[]).await;
        if service == Service::Intelligence {
            assert_ne!(status, StatusCode::NOT_FOUND);
        } else {
            assert_eq!(
                status,
                StatusCode::NOT_FOUND,
                "{service} must not serve /mcp"
            );
        }

        // The request guard runs in every process.
        let (status, _, _) = get(&app, sample_path(service), &[("host", "evil.com")]).await;
        assert_eq!(
            status,
            StatusCode::FORBIDDEN,
            "{service} must apply the Host allowlist"
        );
    }

    // The monolith keeps serving everything, without `/healthz` (unchanged behaviour).
    let monolith = build_router(base.clone());
    for service in Service::ALL {
        let (status, _, _) = get(&monolith, sample_path(service), &[]).await;
        assert_ne!(
            status,
            StatusCode::NOT_FOUND,
            "monolith must serve {service}"
        );
    }
    let (_, _, body) = get(&monolith, "/api/health/services", &[]).await;
    assert_eq!(body["mode"], "monolith");
    assert_eq!(body["services"].as_array().map(Vec::len), Some(10));

    // In a service process the platform probes the others (nothing else listens here).
    let platform = build_service_router(
        Service::Platform,
        base.clone().with_mode(RunMode::Service(Service::Platform)),
    );
    let (status, _, body) = get(&platform, "/api/health/services", &[]).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["mode"], "split");
    let services = body["services"].as_array().cloned().unwrap_or_default();
    assert_eq!(services.len(), 10);
    assert_eq!(services[0]["name"], "platform");
    assert_eq!(services[0]["status"], "ok");

    drop(base);
    test_db.teardown().await;
}
