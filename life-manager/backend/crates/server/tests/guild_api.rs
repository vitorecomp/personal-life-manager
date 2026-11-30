//! The Guild over HTTP against a mock Hermes gateway: `/api/guild/state`, quests (create, list,
//! reorder, cancel), `/dispatch` (200 run / 202 queued), run controls and the run event stream
//! proxy, webhook triggers, the gateway-backed `/api/hermes/gateway/sessions*`, and the routing
//! (the intelligence service owns every new path).

use std::time::Duration;

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{HeaderMap, Method, Request, StatusCode, header},
};
use chrono::Utc;
use hermes_intelligence::test_gateway::MockGateway;
use hermes_life_ops::test_support::TestDb;
use hermes_server::{AppState, RunMode, Service, ServiceTopology, build_router, build_service_router};
use serde_json::{Value, json};
use tower::ServiceExt;
use uuid::Uuid;

struct Reply {
    status: StatusCode,
    headers: HeaderMap,
    bytes: Vec<u8>,
}

impl Reply {
    fn json(&self) -> Value {
        serde_json::from_slice(&self.bytes)
            .unwrap_or_else(|_| json!({ "_raw": String::from_utf8_lossy(&self.bytes).to_string() }))
    }

    fn text(&self) -> String {
        String::from_utf8_lossy(&self.bytes).to_string()
    }
}

async fn send(
    app: &Router,
    method: Method,
    uri: &str,
    headers: &[(&str, &str)],
    body: Option<Value>,
) -> Reply {
    let mut builder = Request::builder().method(method).uri(uri);
    for (k, v) in headers {
        builder = builder.header(*k, *v);
    }
    let req = match body {
        Some(b) => builder
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(serde_json::to_vec(&b).unwrap()))
            .unwrap(),
        None => builder.body(Body::empty()).unwrap(),
    };
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let headers = resp.headers().clone();
    let bytes = tokio::time::timeout(Duration::from_secs(10), to_bytes(resp.into_body(), usize::MAX))
        .await
        .expect("body within 10 s")
        .unwrap()
        .to_vec();
    Reply {
        status,
        headers,
        bytes,
    }
}

async fn wait_status(app: &Router, run_id: &str, wanted: &str) -> Value {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    loop {
        let r = send(app, Method::GET, &format!("/api/agent-runs/{run_id}"), &[], None).await;
        assert_eq!(r.status, StatusCode::OK);
        let run = r.json();
        if run["status"] == wanted {
            return run;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "run {run_id} never reached {wanted}: {run}"
        );
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
}

#[tokio::test]
async fn guild_routes_quests_dispatch_controls_stream_and_webhooks() {
    let test_db = TestDb::new().await;
    let gw = MockGateway::start().await;
    let app = build_router(AppState::from_test_db(&test_db).with_gateway_url(gw.url.clone()));

    // Guild state.
    let state = send(&app, Method::GET, "/api/guild/state", &[], None).await;
    assert_eq!(state.status, StatusCode::OK, "{}", state.text());
    let state = state.json();
    assert_eq!(state["knights"].as_array().unwrap().len(), 4);
    let k = &state["knights"][0];
    for key in [
        "id", "slug", "name", "archetype", "gender", "is_champion", "hermes_profile", "crest_color",
        "state", "current_run", "current_quest_title", "elapsed_s", "budget_left_pct",
        "tokens_left_pct", "pending_approvals", "portrait_url", "sprite_url",
    ] {
        assert!(k.get(key).is_some(), "guild knight lacks `{key}`: {k}");
    }
    assert_eq!(k["state"], "idle");
    assert_eq!(state["capacity"]["active"], 0);
    assert_eq!(state["gateway_online"], true);
    assert!(state["visitors"].as_array().unwrap().is_empty());

    // A quest that starts at once, and completes through the follower.
    let created = send(
        &app,
        Method::POST,
        "/api/agents/sir-chronos/quests",
        &[],
        Some(json!({ "input": "Prepare the morning pulse" })),
    )
    .await;
    assert_eq!(created.status, StatusCode::CREATED, "{}", created.text());
    let body = created.json();
    assert_eq!(body["quest"]["status"], "dispatched");
    assert_eq!(body["quest"]["source"], "manual");
    let run_id = body["run"]["id"].as_str().unwrap().to_string();
    let done = wait_status(&app, &run_id, "completed").await;
    assert_eq!(done["output_text"], "Pulse ready.");
    assert_eq!(done["input_tokens"], 1200);

    let quests = send(&app, Method::GET, "/api/quests?status=dispatched", &[], None).await;
    assert_eq!(quests.json().as_array().unwrap().len(), 1);
    let mine = send(&app, Method::GET, "/api/agents/sir-chronos/quests?status=dispatched", &[], None).await;
    assert_eq!(mine.json().as_array().unwrap().len(), 1);

    // The run's event stream, from the start and resumed after seq 4.
    let stream = send(&app, Method::GET, &format!("/api/agent-runs/{run_id}/stream"), &[], None).await;
    assert_eq!(stream.status, StatusCode::OK);
    assert!(
        stream.headers[header::CONTENT_TYPE]
            .to_str()
            .unwrap()
            .starts_with("text/event-stream")
    );
    let text = stream.text();
    assert!(text.contains("id: 0\n"), "{text}");
    assert!(text.contains(r#""event":"tool.started""#));
    assert!(text.contains(r#""event":"run.completed""#));
    let resumed = send(
        &app,
        Method::GET,
        &format!("/api/agent-runs/{run_id}/stream"),
        &[("last-event-id", "4")],
        None,
    )
    .await
    .text();
    assert!(!resumed.contains("id: 4\n"), "{resumed}");
    assert!(resumed.contains("id: 5\n"), "{resumed}");
    let by_query = send(&app, Method::GET, &format!("/api/agent-runs/{run_id}/stream?last_seq=4"), &[], None)
        .await
        .text();
    assert!(by_query.contains("id: 5\n") && !by_query.contains("id: 3\n"));

    // A run the gateway no longer streams: one snapshot event.
    let chronos = state["knights"]
        .as_array()
        .unwrap()
        .iter()
        .find(|k| k["slug"] == "sir-chronos")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .parse::<Uuid>()
        .unwrap();
    let gone = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO agent_runs (id, agent_id, status, gateway_run_id, started_at, finished_at) \
         VALUES ($1, $2, 'completed', 'run_gone', NOW(), NOW())",
    )
    .bind(gone)
    .bind(chronos)
    .execute(&test_db.pool)
    .await
    .unwrap();
    let snapshot = send(&app, Method::GET, &format!("/api/agent-runs/{gone}/stream"), &[], None)
        .await
        .text();
    assert!(snapshot.starts_with("event: run.snapshot\ndata: "), "{snapshot}");
    assert!(snapshot.contains(&gone.to_string()));

    // Run controls on a held run.
    let held = send(
        &app,
        Method::POST,
        "/api/agents/lore-warden-lyra/quests",
        &[],
        Some(json!({ "input": "[hold] Research", "title": "Archive research" })),
    )
    .await
    .json();
    assert_eq!(held["quest"]["title"], "Archive research");
    let held_id = held["run"]["id"].as_str().unwrap().to_string();
    wait_status(&app, &held_id, "running").await;
    let steer = send(
        &app,
        Method::POST,
        &format!("/api/agent-runs/{held_id}/steer"),
        &[],
        Some(json!({ "message": "Only 2025" })),
    )
    .await;
    assert_eq!(steer.status, StatusCode::OK, "{}", steer.text());
    assert_eq!(steer.json()["gateway"]["accepted"], true);
    let bad = send(
        &app,
        Method::POST,
        &format!("/api/agent-runs/{held_id}/approval"),
        &[],
        Some(json!({ "choice": "perhaps" })),
    )
    .await;
    assert_eq!(bad.status, StatusCode::BAD_REQUEST);
    let not_waiting = send(
        &app,
        Method::POST,
        &format!("/api/agent-runs/{held_id}/approval"),
        &[],
        Some(json!({ "choice": "once" })),
    )
    .await;
    assert_eq!(not_waiting.status, StatusCode::CONFLICT, "{}", not_waiting.text());
    // While the knight is busy, a live dispatch is queued (202).
    let queued = send(
        &app,
        Method::POST,
        "/api/agents/lore-warden-lyra/dispatch",
        &[],
        Some(json!({ "dry_run": false, "input": "Next task" })),
    )
    .await;
    assert_eq!(queued.status, StatusCode::ACCEPTED, "{}", queued.text());
    assert_eq!(queued.json()["quest"]["status"], "queued");
    assert!(queued.json()["run"].is_null());
    let stop = send(&app, Method::POST, &format!("/api/agent-runs/{held_id}/stop"), &[], None).await;
    assert_eq!(stop.status, StatusCode::OK, "{}", stop.text());
    assert_eq!(stop.json()["run"]["status"], "stopping");
    wait_status(&app, &held_id, "cancelled").await;
    let again = send(&app, Method::POST, &format!("/api/agent-runs/{held_id}/stop"), &[], None).await;
    assert_eq!(again.status, StatusCode::CONFLICT);

    // Dry runs stay synchronous.
    let dry = send(
        &app,
        Method::POST,
        "/api/agents/sir-chronos/dispatch",
        &[],
        Some(json!({ "dry_run": true })),
    )
    .await;
    assert_eq!(dry.status, StatusCode::OK);
    assert_eq!(dry.json()["is_dry_run"], true);
    assert_eq!(dry.json()["status"], "completed");

    // Reorder and cancel queued quests (the gateway is full now).
    gw.state
        .capacity_full
        .store(true, std::sync::atomic::Ordering::SeqCst);
    let mut ids = Vec::new();
    for input in ["One", "Two", "Three"] {
        let r = send(
            &app,
            Method::POST,
            "/api/agents/vanguard-aurum/quests",
            &[],
            Some(json!({ "input": input })),
        )
        .await;
        assert_eq!(r.status, StatusCode::CREATED);
        assert!(r.json()["run"].is_null());
        ids.push(r.json()["quest"]["id"].as_str().unwrap().to_string());
    }
    let moved = send(
        &app,
        Method::PATCH,
        &format!("/api/quests/{}", ids[2]),
        &[],
        Some(json!({ "position": 0 })),
    )
    .await;
    assert_eq!(moved.status, StatusCode::OK, "{}", moved.text());
    let board = send(&app, Method::GET, "/api/quests", &[], None).await.json();
    let titles: Vec<&str> = board
        .as_array()
        .unwrap()
        .iter()
        .filter(|q| q["agent_slug"] == "vanguard-aurum")
        .map(|q| q["title"].as_str().unwrap())
        .collect();
    assert_eq!(titles, vec!["Three", "One", "Two"]);
    let cancel = send(
        &app,
        Method::PATCH,
        &format!("/api/quests/{}", ids[0]),
        &[],
        Some(json!({ "status": "cancelled" })),
    )
    .await;
    assert_eq!(cancel.json()["status"], "cancelled");
    let dispatched = body["quest"]["id"].as_str().unwrap();
    let refused = send(
        &app,
        Method::PATCH,
        &format!("/api/quests/{dispatched}"),
        &[],
        Some(json!({ "status": "cancelled" })),
    )
    .await;
    assert_eq!(refused.status, StatusCode::CONFLICT);
    let missing = send(&app, Method::GET, &format!("/api/quests/{}", Uuid::now_v7()), &[], None).await;
    assert_eq!(missing.status, StatusCode::NOT_FOUND);
    let empty = send(
        &app,
        Method::POST,
        "/api/agents/sir-chronos/quests",
        &[],
        Some(json!({ "input": "   " })),
    )
    .await;
    assert_eq!(empty.status, StatusCode::BAD_REQUEST);

    // Webhook trigger: created over HTTP, called with its secret header.
    let trig = send(
        &app,
        Method::POST,
        "/api/agents/inquisitor-vex/triggers",
        &[],
        Some(json!({ "type": "webhook", "config_json": { "label": "CI failed", "secret": "ci-shared-secret-0001" } })),
    )
    .await;
    assert_eq!(trig.status, StatusCode::CREATED, "{}", trig.text());
    let trig = trig.json();
    assert_eq!(trig["config_json"]["secret"], "ci-shared-secret-0001");
    let path = trig["config_json"]["webhook_path"].as_str().unwrap().to_string();
    let wrong = send(&app, Method::POST, &path, &[("x-webhook-secret", "nope-nope-nope-nope")], Some(json!({}))).await;
    assert_eq!(wrong.status, StatusCode::UNAUTHORIZED);
    let none = send(&app, Method::POST, &path, &[], Some(json!({}))).await;
    assert_eq!(none.status, StatusCode::UNAUTHORIZED);
    let fired = send(
        &app,
        Method::POST,
        &path,
        &[("x-webhook-secret", "ci-shared-secret-0001")],
        Some(json!({ "job": "build", "status": "failed" })),
    )
    .await;
    assert_eq!(fired.status, StatusCode::ACCEPTED, "{}", fired.text());
    assert_eq!(fired.json()["quest"]["source"], "webhook");
    assert!(fired.json()["quest"]["input"].as_str().unwrap().contains("\"job\""));

    test_db.teardown().await;
}

#[tokio::test]
async fn gateway_sessions_over_http() {
    let test_db = TestDb::new().await;
    let gw = MockGateway::start().await;
    let app = build_router(AppState::from_test_db(&test_db).with_gateway_url(gw.url.clone()));
    let now = Utc::now().timestamp() as f64;
    gw.add_session(json!({ "id": "tg_1", "source": "telegram", "title": "Groceries", "last_active": now - 60.0 }));
    gw.add_session(json!({ "id": "old_1", "source": "cli", "title": "Old", "last_active": now - 7200.0 }));

    let list = send(&app, Method::GET, "/api/hermes/gateway/sessions?active_minutes=15", &[], None).await;
    assert_eq!(list.status, StatusCode::OK, "{}", list.text());
    let list = list.json();
    assert_eq!(list["gateway_online"], true);
    let ids: Vec<&str> = list["data"].as_array().unwrap().iter().map(|s| s["id"].as_str().unwrap()).collect();
    assert_eq!(ids, vec!["tg_1"]);
    let by_source = send(&app, Method::GET, "/api/hermes/gateway/sessions?source=cli", &[], None).await.json();
    assert_eq!(by_source["data"][0]["id"], "old_1");

    let created = send(
        &app,
        Method::POST,
        "/api/hermes/gateway/sessions",
        &[],
        Some(json!({ "title": "New chat" })),
    )
    .await;
    assert_eq!(created.status, StatusCode::CREATED, "{}", created.text());
    let id = created.json()["id"].as_str().unwrap().to_string();
    assert_eq!(created.json()["origin"], "hermes_view");

    let patched = send(
        &app,
        Method::PATCH,
        &format!("/api/hermes/gateway/sessions/{id}"),
        &[],
        Some(json!({ "pinned": true, "folder": "Inbox", "title": "Renamed" })),
    )
    .await;
    assert_eq!(patched.status, StatusCode::OK, "{}", patched.text());
    assert_eq!(patched.json()["pinned"], true);
    assert_eq!(patched.json()["folder"], "Inbox");
    assert_eq!(patched.json()["title"], "Renamed");
    let got = send(&app, Method::GET, &format!("/api/hermes/gateway/sessions/{id}"), &[], None).await;
    assert_eq!(got.json()["folder"], "Inbox");

    let messages = send(&app, Method::GET, &format!("/api/hermes/gateway/sessions/{id}/messages?limit=20"), &[], None).await;
    assert_eq!(messages.status, StatusCode::OK);
    assert_eq!(messages.json()["data"].as_array().unwrap().len(), 2);

    let chat = send(
        &app,
        Method::POST,
        &format!("/api/hermes/gateway/sessions/{id}/chat/stream"),
        &[],
        Some(json!({ "message": "hello" })),
    )
    .await;
    assert_eq!(chat.status, StatusCode::OK);
    assert!(chat.headers[header::CONTENT_TYPE].to_str().unwrap().starts_with("text/event-stream"));
    let text = chat.text();
    assert!(text.contains("event: assistant.delta"), "{text}");
    assert!(text.contains("event: done"));

    let fork = send(
        &app,
        Method::POST,
        &format!("/api/hermes/gateway/sessions/{id}/fork"),
        &[],
        Some(json!({ "title": "Branch" })),
    )
    .await;
    assert_eq!(fork.status, StatusCode::CREATED, "{}", fork.text());
    assert_eq!(fork.json()["folder"], "Inbox");
    let fork_id = fork.json()["id"].as_str().unwrap().to_string();

    let deleted = send(&app, Method::DELETE, &format!("/api/hermes/gateway/sessions/{fork_id}"), &[], None).await;
    assert_eq!(deleted.status, StatusCode::OK);
    assert_eq!(deleted.json()["deleted"], true);
    let gone = send(&app, Method::GET, &format!("/api/hermes/gateway/sessions/{fork_id}"), &[], None).await;
    assert_eq!(gone.status, StatusCode::NOT_FOUND);

    // The legacy archive is still served.
    let legacy = send(&app, Method::GET, "/api/hermes/sessions", &[], None).await;
    assert_eq!(legacy.status, StatusCode::OK);

    // An unreachable gateway: an empty list that says so.
    let offline = build_router(AppState::from_test_db(&test_db));
    let off = send(&offline, Method::GET, "/api/hermes/gateway/sessions", &[], None).await;
    assert_eq!(off.status, StatusCode::OK);
    assert_eq!(off.json()["gateway_online"], false);
    let off_chat = send(
        &offline,
        Method::POST,
        "/api/hermes/gateway/sessions/x/chat/stream",
        &[],
        Some(json!({ "message": "hi" })),
    )
    .await;
    assert_eq!(off_chat.status, StatusCode::BAD_GATEWAY);

    test_db.teardown().await;
}

#[tokio::test]
async fn the_intelligence_service_owns_every_guild_path() {
    for path in [
        "/api/guild/state",
        "/api/quests",
        "/api/quests/0193",
        "/api/agents/x/quests",
        "/api/agents/triggers/x/webhook",
        "/api/agent-runs/x/stream",
        "/api/agent-runs/x/stop",
        "/api/hermes/gateway/sessions/x/chat/stream",
    ] {
        assert_eq!(hermes_server::topology::route_target(path), Service::Intelligence, "{path}");
        assert!(Service::Intelligence.owns(path));
    }
    let test_db = TestDb::new().await;
    let state = AppState::from_test_db(&test_db);
    let intel = build_service_router(
        Service::Intelligence,
        state.clone().with_mode(RunMode::Service(Service::Intelligence)),
    );
    let todos = build_service_router(Service::Todos, state.with_mode(RunMode::Service(Service::Todos)));
    assert_eq!(send(&intel, Method::GET, "/api/guild/state", &[], None).await.status, StatusCode::OK);
    assert_eq!(send(&todos, Method::GET, "/api/guild/state", &[], None).await.status, StatusCode::NOT_FOUND);
    assert_eq!(send(&intel, Method::GET, "/api/quests", &[], None).await.status, StatusCode::OK);
    test_db.teardown().await;
}

#[tokio::test]
async fn knight_run_activity_reaches_the_event_stream() {
    use futures::StreamExt;

    let test_db = TestDb::new().await;
    let gw = MockGateway::start().await;
    let state = AppState::from_test_db(&test_db).with_gateway_url(gw.url.clone());
    let app = build_router(state.clone());

    let req = Request::builder()
        .method(Method::GET)
        .uri("/api/events/stream")
        .body(Body::empty())
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let mut body = resp.into_body().into_data_stream();
    let first = tokio::time::timeout(Duration::from_secs(3), body.next())
        .await
        .expect("connected frame")
        .unwrap()
        .unwrap();
    assert!(String::from_utf8_lossy(&first).contains("connected"));

    // A real run: its follower publishes status changes and activity, the stream forwards them.
    let created = send(
        &app,
        Method::POST,
        "/api/agents/sir-chronos/quests",
        &[],
        Some(json!({ "input": "Morning pulse" })),
    )
    .await;
    assert_eq!(created.status, StatusCode::CREATED);

    let mut seen = String::new();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while !(seen.contains("event: knight_run_activity")
        && seen.contains("\"status\":\"completed\""))
    {
        let left = deadline.saturating_duration_since(tokio::time::Instant::now());
        assert!(!left.is_zero(), "events seen so far:\n{seen}");
        if let Ok(Some(Ok(chunk))) = tokio::time::timeout(left, body.next()).await {
            seen.push_str(&String::from_utf8_lossy(&chunk));
        }
    }
    assert!(seen.contains("event: knight_run_updated"));
    assert!(seen.contains("\"kind\":\"tool_started\""));
    assert!(seen.contains("\"verb\":\"Calling Todos…\""));

    test_db.teardown().await;
}
