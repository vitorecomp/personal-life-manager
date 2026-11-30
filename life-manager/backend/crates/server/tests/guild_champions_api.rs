//! The Guild's second phase over HTTP, with `REQUIRE_WEB_LOGIN=true` and a mock Hermes gateway:
//! MCP tokens pass the auth middleware on `/mcp` only (and only when the app issued them), the
//! guild policy routes, promote / demote, the council and recruit routes, and their ownership by
//! the intelligence service. Champion profiles go to a temporary folder.

use std::time::Duration;

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Method, Request, StatusCode, header},
};
use hermes_intelligence::{ChampionConfig, test_gateway::MockGateway};
use hermes_life_ops::test_support::TestDb;
use hermes_server::{AppState, Service, ServiceTopology, build_router};
use serde_json::{Value, json};
use tower::ServiceExt;

const SHARED: &str = "plm_mcp_httpshared0000000000000000000000000000000000000000000";

async fn send(
    app: &Router,
    method: Method,
    uri: &str,
    auth: Option<&str>,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut b = Request::builder().method(method).uri(uri);
    if let Some(a) = auth {
        b = b.header(header::AUTHORIZATION, format!("Bearer {a}"));
    }
    let req = match body {
        Some(v) => b
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(v.to_string()))
            .unwrap(),
        None => b.body(Body::empty()).unwrap(),
    };
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let bytes = tokio::time::timeout(
        Duration::from_secs(10),
        to_bytes(resp.into_body(), usize::MAX),
    )
    .await
    .expect("body within 10 s")
    .unwrap();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

fn tools_call(tool: &str, args: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": tool, "arguments": args } })
}

#[tokio::test]
async fn guild_routes_and_mcp_identities_over_http() {
    let test_db = TestDb::new().await;
    let gw = MockGateway::start().await;
    let main_config = test_db.temp_dir.join("main-config.yaml");
    std::fs::write(
        &main_config,
        "_config_version: 54\nmodel:\n  default: \"gemini-3.6-flash\"\n  provider: \"gemini\"\n",
    )
    .unwrap();
    let profiles = test_db.temp_dir.join("http-profiles");
    let mut state = AppState::from_test_db(&test_db)
        .with_gateway_url(gw.url.clone())
        .with_champion_config(ChampionConfig {
            profiles_dir: Some(profiles.clone()),
            main_config_path: Some(main_config),
            mcp_url: "http://127.0.0.1:8080/mcp".into(),
            shared_mcp_token: Some(SHARED.into()),
            ..ChampionConfig::default()
        });
    let mut cfg = (*state.config).clone();
    cfg.life_ops_config.require_web_login = true;
    state.config = std::sync::Arc::new(cfg);
    let app = build_router(state.clone());
    let pat = state
        .life_ops
        .create_pat(serde_json::from_value(json!({ "name": "operator" })).unwrap())
        .await
        .unwrap()
        .token;
    let pat = pat.as_str();

    // Guild policy.
    let (st, _) = send(&app, Method::GET, "/api/guild/policy", None, None).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    let (st, policy) = send(&app, Method::GET, "/api/guild/policy", Some(pat), None).await;
    assert_eq!(st, StatusCode::OK, "{policy}");
    assert_eq!(policy["todos"], "APPROVE");
    assert_eq!(policy.as_object().unwrap().len(), 7);
    let (st, policy) = send(
        &app,
        Method::PUT,
        "/api/guild/policy",
        Some(pat),
        Some(json!({ "todos": "AUTO" })),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{policy}");
    assert_eq!(policy["todos"], "AUTO");
    assert_eq!(policy["finance"], "APPROVE");
    let (st, _) = send(
        &app,
        Method::PUT,
        "/api/guild/policy",
        Some(pat),
        Some(json!({ "todos": "YOLO" })),
    )
    .await;
    assert!(st.is_client_error());

    // /mcp: the shared token passes the login requirement and runs under the guild policy.
    let (st, ans) = send(
        &app,
        Method::POST,
        "/mcp",
        Some(SHARED),
        Some(tools_call(
            "todos_create_task",
            json!({ "title": "via MCP" }),
        )),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{ans}");
    assert_eq!(
        ans["result"]["structuredContent"]["status"], "executed",
        "{ans}"
    );
    let (st, ans) = send(
        &app,
        Method::POST,
        "/mcp",
        Some(SHARED),
        Some(tools_call(
            "servers_delete",
            json!({ "server_id": uuid::Uuid::now_v7() }),
        )),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(
        ans["result"]["structuredContent"]["status"], "pending_approval",
        "{ans}"
    );
    let (st, _) = send(
        &app,
        Method::POST,
        "/mcp",
        Some("plm_mcp_forged00000000000000000000000000000000"),
        Some(tools_call("todos_list_tasks", json!({}))),
    )
    .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    let (st, _) = send(
        &app,
        Method::POST,
        "/mcp",
        None,
        Some(tools_call("todos_list_tasks", json!({}))),
    )
    .await;
    assert_eq!(
        st,
        StatusCode::UNAUTHORIZED,
        "no credential while login is required"
    );
    let (st, ans) = send(
        &app,
        Method::POST,
        "/mcp",
        Some(pat),
        Some(tools_call("todos_list_tasks", json!({}))),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "a person's PAT still works: {ans}");
    // An MCP token is no credential for the REST API.
    let (st, _) = send(&app, Method::GET, "/api/guild/state", Some(SHARED), None).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    // Promote / demote.
    let (st, res) = send(
        &app,
        Method::POST,
        "/api/agents/sir-chronos/promote",
        Some(pat),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{res}");
    assert_eq!(res["action"], "provisioned");
    assert_eq!(res["hermes_profile"], "knight-sir-chronos");
    assert_eq!(res["agent"]["is_champion"], true);
    assert!(profiles.join("knight-sir-chronos/.env").exists());
    let (st, guild) = send(&app, Method::GET, "/api/guild/state", Some(pat), None).await;
    assert_eq!(st, StatusCode::OK);
    let chronos = guild["knights"]
        .as_array()
        .unwrap()
        .iter()
        .find(|k| k["slug"] == "sir-chronos")
        .unwrap();
    assert_eq!(chronos["is_champion"], true);
    assert_eq!(chronos["hermes_profile"], "knight-sir-chronos");
    assert_eq!(guild["pending_approvals"]["shared"], 1);
    assert_eq!(guild["shrine"][0]["kind"], "mcp_approval");
    assert_eq!(guild["shrine"][0]["identity"], "shared");
    assert_eq!(guild["policy"]["todos"], "AUTO");
    let (st, res) = send(
        &app,
        Method::POST,
        "/api/agents/sir-chronos/promote",
        Some(pat),
        Some(json!({ "rotate_token": true })),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(res["action"], "rotated");
    assert_eq!(res["mcp_server_name"], "plm_v2");
    let (st, res) = send(
        &app,
        Method::POST,
        "/api/agents/sir-chronos/demote",
        Some(pat),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{res}");
    assert!(
        res["archived_as"]
            .as_str()
            .unwrap()
            .starts_with(".archived/knight-sir-chronos-")
    );
    let (st, _) = send(
        &app,
        Method::POST,
        "/api/agents/sir-chronos/demote",
        Some(pat),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::CONFLICT);
    let (st, created) = send(
        &app,
        Method::POST,
        "/api/agents",
        Some(pat),
        Some(json!({ "name": "Forge Champion", "archetype": "artificer", "system_prompt": "Build things.", "is_champion": true })),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED, "{created}");
    assert_eq!(created["is_champion"], true);
    assert_eq!(created["hermes_profile"], "knight-forge-champion");

    // Council.
    let lyra = guild["knights"]
        .as_array()
        .unwrap()
        .iter()
        .find(|k| k["slug"] == "lore-warden-lyra")
        .unwrap()["id"]
        .clone();
    let (st, council) = send(
        &app,
        Method::POST,
        "/api/guild/council",
        Some(pat),
        Some(json!({ "agent_ids": [chronos["id"], lyra], "topic": "Weekly focus", "rounds": 1 })),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED, "{council}");
    assert_eq!(council["status"], "deliberating");
    let id = council["id"].as_str().unwrap().to_string();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    loop {
        let (_, c) = send(
            &app,
            Method::GET,
            &format!("/api/guild/council/{id}"),
            Some(pat),
            None,
        )
        .await;
        if c["status"] == "open" && c["running"] == false {
            assert_eq!(c["turns"].as_array().unwrap().len(), 2);
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "council never opened: {c}"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    gw.push_completion(format!(
        "[{{\"agent_id\":{},\"title\":\"Focus list\",\"input\":\"Write the focus list.\"}}]",
        chronos["id"]
    ));
    let (st, c) = send(
        &app,
        Method::POST,
        &format!("/api/guild/council/{id}/conclude"),
        Some(pat),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{c}");
    assert_eq!(c["status"], "concluded");
    assert_eq!(c["deliverables"].as_array().unwrap().len(), 1);
    let (st, res) = send(
        &app,
        Method::POST,
        &format!("/api/guild/council/{id}/approve"),
        Some(pat),
        Some(json!({ "deliverables": c["deliverables"] })),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{res}");
    assert_eq!(res["quests"].as_array().unwrap().len(), 1);
    assert_eq!(res["quests"][0]["quest"]["source"], "council");
    let minutes = res["minutes_path"].as_str().unwrap();
    assert!(minutes.starts_with("Reviews/Council/"));
    assert!(test_db.second_brain_dir.join(minutes).is_file());
    let (st, list) = send(&app, Method::GET, "/api/guild/council", Some(pat), None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(list.as_array().unwrap().len(), 1);

    // Recruit.
    gw.add_session(json!({ "id": "visitor_9", "source": "cli", "title": "Reading list", "last_active": chrono::Utc::now().timestamp() }));
    gw.push_completion(r#"{"name":"Librarian Ivo","archetype":"lore_warden","gender":"male","instructions":"You curate the reading list."}"#);
    let (st, res) = send(
        &app,
        Method::POST,
        "/api/hermes/gateway/sessions/visitor_9/recruit",
        Some(pat),
        Some(json!({ "mode": "new_knight" })),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{res}");
    assert_eq!(res["draft"]["name"], "Librarian Ivo");
    assert_eq!(res["draft"]["archetype"], "lore_warden");
    let (st, _) = send(
        &app,
        Method::POST,
        "/api/hermes/gateway/sessions/visitor_9/recruit",
        Some(pat),
        Some(json!({ "mode": "hand_to" })),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    // Session chat runs (the run_id of /chat/stream) are controlled through the app.
    gw.add_run(
        "run_chat_http",
        "visitor_9",
        vec![(
            "approval.request",
            json!({ "command": "ls", "choices": ["once", "deny"] }),
        )],
        false,
    );
    let (st, ans) = send(
        &app,
        Method::POST,
        "/api/hermes/gateway/runs/run_chat_http/approval",
        Some(pat),
        Some(json!({ "choice": "once" })),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{ans}");
    assert_eq!(ans["choice"], "once");
    let (st, ans) = send(
        &app,
        Method::POST,
        "/api/hermes/gateway/runs/run_chat_http/clarify",
        Some(pat),
        Some(json!({ "answer": "yes, the docs folder" })),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{ans}");
    let (st, ans) = send(
        &app,
        Method::POST,
        "/api/hermes/gateway/runs/run_chat_http/stop",
        Some(pat),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{ans}");
    assert_eq!(ans["status"], "stopping");
    let (st, _) = send(
        &app,
        Method::POST,
        "/api/hermes/gateway/runs/run_chat_http/stop?profile=knight-ghost",
        Some(pat),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    assert!(
        gw.requests_to("POST", "/v1/runs/run_chat_http/stop")
            .iter()
            .all(|r| r.path == "/v1/runs/run_chat_http/stop")
    );

    // Let the approved quest's run end before the database goes away.
    let quest_id = res_quest_id(&app, pat, &id).await;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    loop {
        let (_, q) = send(
            &app,
            Method::GET,
            &format!("/api/quests/{quest_id}"),
            Some(pat),
            None,
        )
        .await;
        if let Some(run_id) = q["run_id"].as_str() {
            let (_, run) = send(
                &app,
                Method::GET,
                &format!("/api/agent-runs/{run_id}"),
                Some(pat),
                None,
            )
            .await;
            if ["completed", "failed", "cancelled", "interrupted"]
                .contains(&run["status"].as_str().unwrap_or(""))
            {
                break;
            }
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "approved quest never ran: {q}"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    test_db.teardown().await;
}

async fn res_quest_id(app: &Router, pat: &str, council_id: &str) -> String {
    let (_, c) = send(
        app,
        Method::GET,
        &format!("/api/guild/council/{council_id}"),
        Some(pat),
        None,
    )
    .await;
    c["quest_ids"][0].as_str().unwrap().to_string()
}

#[test]
fn the_intelligence_service_owns_the_new_guild_paths() {
    for path in [
        "/api/guild/policy",
        "/api/guild/council",
        "/api/guild/council/x/approve",
        "/api/agents/x/promote",
        "/api/agents/x/demote",
        "/api/hermes/gateway/sessions/x/recruit",
        "/api/hermes/gateway/runs/x/approval",
        "/api/hermes/gateway/runs/x/stop",
        "/mcp",
    ] {
        assert_eq!(
            hermes_server::topology::route_target(path),
            Service::Intelligence,
            "{path}"
        );
        assert!(Service::Intelligence.owns(path));
    }
}
