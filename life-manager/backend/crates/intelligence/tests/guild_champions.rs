//! The Guild, second phase, against a mock Hermes gateway and temporary folders (never the real
//! `data/` or a real gateway): champion provisioning (atomic profile, refresh, token rotation,
//! archive on demote / delete), champion run routing (`/p/knight-<slug>/` with the profile's key),
//! MCP attribution (shared identity under the guild policy, champions under their tools_policy,
//! approvals recorded, the shrine), the guild policy, the council and recruit.

use std::{path::Path, sync::Arc, time::Duration};

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode, header},
};
use hermes_domain::{
    AgentRun, AgentRunStatus, ApproveCouncilRequest, ArenaZone, CouncilDeliverable, CouncilStatus,
    CouncilTurnStatus, CreateAgentRequest, CreateCouncilRequest, CreateQuestRequest,
    GatewaySessionsQuery, GuildKnightState, KnightArchetype, KnightGridPos, McpIdentityKind,
    PromoteAgentRequest, QuestSource, RecruitMode, RecruitRequest, ShrineItemKind, SkillPolicyMode,
    UpdateAgentRequest, UpdateGuildPolicyRequest,
};
use hermes_intelligence::{
    ChampionConfig, GuildTuning, IntelligenceService,
    champions::{mcp_token_sha256, parse_env_file},
    mcp::mcp_router,
    test_gateway::MockGateway,
};
use hermes_life_ops::test_support::TestDb;
use serde_json::{Value, json};
use tower::ServiceExt;
use uuid::Uuid;

const SHARED: &str = "plm_mcp_shared000000000000000000000000000000000000000000000000";

const MAIN_CONFIG: &str = "# Hermes Agent CLI Configuration\n_config_version: 54\n\nmodel:\n  # Default model\n  default: \"gemini-3.6-flash\"\n  provider: \"gemini\"\n\nkanban:\n  enabled: true\n";

fn fast() -> GuildTuning {
    GuildTuning {
        dispatch_tick: Duration::from_millis(100),
        quest_backoff_base: Duration::from_millis(200),
        quest_backoff_max: Duration::from_secs(1),
        follower_retry_base: Duration::from_millis(50),
        follower_retry_max: Duration::from_millis(300),
        claim_ttl: Duration::from_secs(5),
    }
}

fn champion_config(test_db: &TestDb, name: &str) -> ChampionConfig {
    let main = test_db.temp_dir.join(format!("{name}-main-config.yaml"));
    std::fs::write(&main, MAIN_CONFIG).unwrap();
    ChampionConfig {
        profiles_dir: Some(test_db.temp_dir.join(format!("{name}-profiles"))),
        main_config_path: Some(main),
        mcp_url: "http://127.0.0.1:18080/mcp".to_string(),
        shared_mcp_token: Some(SHARED.to_string()),
        gemini_api_key: Some("AIza-test-literal-key".to_string()),
        ..ChampionConfig::default()
    }
}

fn svc_with(test_db: &TestDb, gw: &MockGateway, cfg: ChampionConfig) -> IntelligenceService {
    IntelligenceService::from_test_db(test_db)
        .with_gateway_url(gw.url.clone())
        .with_guild_tuning(fast())
        .with_champion_config(cfg)
}

async fn wait_run(
    svc: &IntelligenceService,
    run_id: Uuid,
    what: &str,
    pred: impl Fn(&AgentRun) -> bool,
) -> AgentRun {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    loop {
        let run = svc.get_agent_run(run_id).await.expect("run");
        if pred(&run) {
            return run;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting for: {what} ({:?})",
            run.status
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

fn quest(input: &str) -> CreateQuestRequest {
    CreateQuestRequest {
        input: input.to_string(),
        ..Default::default()
    }
}

fn read(path: &Path) -> String {
    std::fs::read_to_string(path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()))
}

#[cfg(unix)]
fn mode_of(path: &Path) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path).unwrap().permissions().mode() & 0o777
}

fn entries(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .map(|rd| {
            rd.filter_map(|e| e.ok())
                .map(|e| e.file_name().to_string_lossy().to_string())
                .collect()
        })
        .unwrap_or_default();
    names.sort();
    names
}

async fn mcp_call(
    router: &Router,
    token: Option<&str>,
    tool: &str,
    args: Value,
) -> (StatusCode, Value) {
    let mut b = Request::builder()
        .method("POST")
        .uri("/mcp")
        .header(header::CONTENT_TYPE, "application/json");
    if let Some(t) = token {
        b = b.header(header::AUTHORIZATION, format!("Bearer {t}"));
    }
    let body = json!({ "jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": { "name": tool, "arguments": args } });
    let resp = router
        .clone()
        .oneshot(b.body(Body::from(body.to_string())).unwrap())
        .await
        .unwrap();
    let status = resp.status();
    let bytes = to_bytes(resp.into_body(), 1 << 20).await.unwrap();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

/// The tool outcome of a JSON-RPC answer (`result.structuredContent`), or the error.
fn outcome(answer: &Value) -> Value {
    answer["result"]
        .get("structuredContent")
        .cloned()
        .unwrap_or_else(|| answer["error"].clone())
}

#[tokio::test]
async fn champions_are_provisioned_routed_rotated_and_archived() {
    let test_db = TestDb::new().await;
    let gw = MockGateway::start().await;
    let cfg = champion_config(&test_db, "a");
    let profiles = cfg.profiles_dir.clone().unwrap();
    let svc = svc_with(&test_db, &gw, cfg);

    // 1. Promote: the profile is written atomically with the right files.
    let res = svc
        .promote_agent("sir-chronos", PromoteAgentRequest::default())
        .await
        .expect("promote");
    assert_eq!(res.action, "provisioned");
    assert_eq!(res.hermes_profile.as_deref(), Some("knight-sir-chronos"));
    assert_eq!(res.mcp_server_name.as_deref(), Some("plm"));
    assert!(res.agent.agent.is_champion);
    assert_eq!(
        res.agent.agent.hermes_profile.as_deref(),
        Some("knight-sir-chronos")
    );
    assert_eq!(
        entries(&profiles),
        vec!["knight-sir-chronos".to_string()],
        "no staging leftovers"
    );

    let dir = profiles.join("knight-sir-chronos");
    assert_eq!(
        entries(&dir),
        vec![".env", "SOUL.md", "config.yaml", "skills"]
    );
    assert!(entries(&dir.join("skills")).is_empty());
    let config = read(&dir.join("config.yaml"));
    assert!(
        config.contains("model:\n  default: \"gemini-3.6-flash\"\n  provider: \"gemini\"\n"),
        "{config}"
    );
    assert!(
        !config.contains("# Default model"),
        "comments of the main block are dropped"
    );
    assert!(config.contains("\n_config_version: 54\n"));
    assert!(config.contains(
        "mcp_servers:\n  plm:\n    url: \"http://127.0.0.1:18080/mcp\"\n    headers:\n      Authorization: \"Bearer ${PLM_MCP_TOKEN}\"\n"
    ));
    let env = parse_env_file(&read(&dir.join(".env")));
    let api_key = env["API_SERVER_KEY"].clone();
    let token = env["PLM_MCP_TOKEN"].clone();
    assert_eq!(api_key.len(), 40);
    assert!(token.starts_with("plm_mcp_"));
    assert_eq!(env["GEMINI_API_KEY"], "AIza-test-literal-key");
    #[cfg(unix)]
    {
        assert_eq!(mode_of(&dir.join(".env")), 0o600);
        assert_eq!(mode_of(&dir), 0o700);
    }
    let soul = read(&dir.join("SOUL.md"));
    assert!(soul.contains("You are Sir Chronos"), "{soul}");
    let sha: Option<String> =
        sqlx::query_scalar("SELECT mcp_token_sha256 FROM agents WHERE slug = 'sir-chronos'")
            .fetch_one(&test_db.pool)
            .await
            .unwrap();
    assert_eq!(sha.as_deref(), Some(mcp_token_sha256(&token).as_str()));

    // 2. Its runs go to its own profile with its own key (the mock refuses any other key).
    gw.require_profile_key("knight-sir-chronos", &api_key);
    let started = svc
        .create_quest_and_try_start(
            "sir-chronos",
            quest("Champion pulse"),
            QuestSource::Manual,
            None,
        )
        .await
        .expect("quest");
    let run = started.run.expect("started");
    assert_eq!(run.gateway_profile.as_deref(), Some("knight-sir-chronos"));
    let post = gw.requests_to("POST", "/v1/runs").pop().unwrap();
    assert_eq!(post.path, "/p/knight-sir-chronos/v1/runs");
    assert_eq!(
        post.header("authorization"),
        Some(format!("Bearer {api_key}").as_str())
    );
    assert_eq!(
        post.header("x-hermes-session-key"),
        Some("knight-sir-chronos")
    );
    let done = wait_run(&svc, run.id, "champion run completes", |r| {
        r.status == AgentRunStatus::Completed
    })
    .await;
    assert_eq!(done.output_text.as_deref(), Some("Pulse ready."));
    let gid = run.gateway_run_id.clone().unwrap();
    let streams = gw.requests_to("GET", &format!("/v1/runs/{gid}/events"));
    assert!(!streams.is_empty());
    assert!(
        streams
            .iter()
            .all(|r| r.path.starts_with("/p/knight-sir-chronos/"))
    );
    // A default knight still goes to the main profile with the main key.
    let other = svc
        .create_quest_and_try_start(
            "lore-warden-lyra",
            quest("Default pulse"),
            QuestSource::Manual,
            None,
        )
        .await
        .unwrap()
        .run
        .unwrap();
    assert!(other.gateway_profile.is_none());
    let post = gw.requests_to("POST", "/v1/runs").pop().unwrap();
    assert_eq!(post.path, "/v1/runs");
    assert_eq!(
        post.header("authorization"),
        Some("Bearer test-gateway-key")
    );
    wait_run(&svc, other.id, "default run completes", |r| {
        r.status.is_final()
    })
    .await;
    // The sessions list reads the champion's own store too.
    svc.list_gateway_sessions(GatewaySessionsQuery::default())
        .await
        .unwrap();
    let champion_list = gw.requests_to("GET", "/p/knight-sir-chronos/api/sessions");
    assert!(!champion_list.is_empty());
    assert_eq!(
        champion_list[0].header("authorization"),
        Some(format!("Bearer {api_key}").as_str())
    );

    // 3. Promote again: the files are rewritten in place (Hermes' own state stays), the token
    //    kept; with rotate_token a new token under a new server name.
    std::fs::write(dir.join("state.db"), b"hermes state").unwrap();
    svc.update_agent(
        "sir-chronos",
        UpdateAgentRequest {
            briefing: Some("Report in three bullets.".into()),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert!(read(&dir.join("SOUL.md")).ends_with("## Briefing\nReport in three bullets.\n"));
    let refreshed = svc
        .promote_agent("sir-chronos", PromoteAgentRequest::default())
        .await
        .unwrap();
    assert_eq!(refreshed.action, "refreshed");
    assert_eq!(
        parse_env_file(&read(&dir.join(".env")))["PLM_MCP_TOKEN"],
        token
    );
    let rotated = svc
        .promote_agent(
            "sir-chronos",
            PromoteAgentRequest {
                rotate_token: Some(true),
            },
        )
        .await
        .unwrap();
    assert_eq!(rotated.action, "rotated");
    assert_eq!(rotated.mcp_server_name.as_deref(), Some("plm_v2"));
    let env2 = parse_env_file(&read(&dir.join(".env")));
    assert_ne!(env2["PLM_MCP_TOKEN"], token);
    assert_eq!(
        env2["API_SERVER_KEY"], api_key,
        "the gateway key survives a rotation"
    );
    assert!(read(&dir.join("config.yaml")).contains("\n  plm_v2:\n"));
    assert_eq!(read(&dir.join("state.db")), "hermes state");
    assert!(entries(&dir).iter().all(|n| !n.contains(".tmp-")));
    let sha: Option<String> =
        sqlx::query_scalar("SELECT mcp_token_sha256 FROM agents WHERE slug = 'sir-chronos'")
            .fetch_one(&test_db.pool)
            .await
            .unwrap();
    assert_eq!(
        sha.as_deref(),
        Some(mcp_token_sha256(&env2["PLM_MCP_TOKEN"]).as_str())
    );

    // 4. Demote: refused during a run, then the folder moves to .archived/ (never deleted).
    let hold = svc
        .create_quest_and_try_start(
            "sir-chronos",
            quest("[hold] watch the gate"),
            QuestSource::Manual,
            None,
        )
        .await
        .unwrap()
        .run
        .unwrap();
    wait_run(&svc, hold.id, "hold run is running", |r| {
        r.status == AgentRunStatus::Running
    })
    .await;
    let busy = svc
        .demote_agent("sir-chronos")
        .await
        .expect_err("busy champion");
    assert_eq!(busy.status_code(), 409);
    svc.stop_agent_run(hold.id).await.unwrap();
    wait_run(&svc, hold.id, "hold run cancelled", |r| r.status.is_final()).await;
    let demoted = svc.demote_agent("sir-chronos").await.expect("demote");
    assert_eq!(demoted.action, "demoted");
    assert!(!demoted.agent.agent.is_champion);
    assert!(demoted.agent.agent.hermes_profile.is_none());
    let archived = demoted.archived_as.expect("archived");
    assert!(
        archived.starts_with(".archived/knight-sir-chronos-"),
        "{archived}"
    );
    assert!(!dir.exists());
    let archive = profiles.join(&archived);
    assert_eq!(read(&archive.join("state.db")), "hermes state");
    assert!(archive.join(".env").exists());
    let sha: Option<String> =
        sqlx::query_scalar("SELECT mcp_token_sha256 FROM agents WHERE slug = 'sir-chronos'")
            .fetch_one(&test_db.pool)
            .await
            .unwrap();
    assert!(sha.is_none());
    assert_eq!(
        svc.demote_agent("sir-chronos")
            .await
            .unwrap_err()
            .status_code(),
        409
    );
    // Back on the main profile.
    let back = svc
        .create_quest_and_try_start(
            "sir-chronos",
            quest("Default again"),
            QuestSource::Manual,
            None,
        )
        .await
        .unwrap()
        .run
        .unwrap();
    assert!(back.gateway_profile.is_none());
    wait_run(&svc, back.id, "run completes", |r| r.status.is_final()).await;

    test_db.teardown().await;
}

#[tokio::test]
async fn the_forge_creates_champions_and_deleting_one_archives_its_profile() {
    let test_db = TestDb::new().await;
    let gw = MockGateway::start().await;
    let mut cfg = champion_config(&test_db, "b");
    // No readable main config: the env fallback model is used.
    cfg.main_config_path = Some(test_db.temp_dir.join("missing.yaml"));
    cfg.fallback_model = Some("gemini-flash-fallback".into());
    let profiles = cfg.profiles_dir.clone().unwrap();
    let svc = svc_with(&test_db, &gw, cfg);

    let new_knight = |slug: &str, champion: Option<bool>| CreateAgentRequest {
        slug: Some(slug.to_string()),
        name: "Warden Ash".to_string(),
        knight_archetype: KnightArchetype::Inquisitor,
        crest_color: "#44AA88".to_string(),
        sprite_sheet_id: None,
        grid_pos: KnightGridPos {
            x: 1,
            y: 1,
            zone: ArenaZone::CronWatchtower,
        },
        hermes_profile: Some("ignored-profile".to_string()),
        system_prompt: "Guard the inbox.".to_string(),
        model_config: json!({}),
        tools_policy: json!({}),
        monthly_budget_cents: 300,
        is_mastermind_member: false,
        enabled: true,
        gender: None,
        briefing: None,
        portrait_asset_id: None,
        sprite_asset_id: None,
        is_champion: champion,
    };

    let plain = svc
        .create_agent(new_knight("plain-ash", None))
        .await
        .unwrap();
    assert!(!plain.agent.is_champion);
    assert!(
        plain.agent.hermes_profile.is_none(),
        "a default knight has no profile"
    );

    let champ = svc
        .create_agent(new_knight("warden-ash", Some(true)))
        .await
        .expect("champion from the forge");
    assert!(champ.agent.is_champion);
    assert_eq!(
        champ.agent.hermes_profile.as_deref(),
        Some("knight-warden-ash")
    );
    let config = read(&profiles.join("knight-warden-ash/config.yaml"));
    assert!(
        config.contains("model:\n  default: \"gemini-flash-fallback\"\n"),
        "{config}"
    );
    assert!(!config.contains("_config_version"));

    svc.delete_agent("warden-ash").await.expect("delete");
    assert!(!profiles.join("knight-warden-ash").exists());
    let archived = entries(&profiles.join(".archived"));
    assert_eq!(archived.len(), 1);
    assert!(archived[0].starts_with("knight-warden-ash-"));

    // Without a profiles folder: no champion, and the forge creates no knight.
    let bare = IntelligenceService::from_test_db(&test_db)
        .with_gateway_url(gw.url.clone())
        .with_champion_config(ChampionConfig::default());
    assert_eq!(
        bare.promote_agent("sir-chronos", PromoteAgentRequest::default())
            .await
            .unwrap_err()
            .status_code(),
        409
    );
    let err = bare
        .create_agent(new_knight("lost-ash", Some(true)))
        .await
        .unwrap_err();
    assert_eq!(err.status_code(), 409);
    assert_eq!(
        bare.fetch_raw_agent("lost-ash")
            .await
            .unwrap_err()
            .status_code(),
        404
    );

    test_db.teardown().await;
}

#[tokio::test]
async fn mcp_tokens_are_attributed_and_policies_enforced() {
    let test_db = TestDb::new().await;
    let gw = MockGateway::start().await;
    let cfg = champion_config(&test_db, "c");
    let profiles = cfg.profiles_dir.clone().unwrap();
    let svc = svc_with(&test_db, &gw, cfg);
    let router = mcp_router(Arc::new(svc.clone()));

    // Guild policy: APPROVE everywhere until set; PUT changes only the given domains.
    let policy = svc.guild_policy().await.unwrap();
    assert!(
        hermes_domain::GuildPolicy::DOMAINS
            .iter()
            .all(|d| policy.get(d) == Some(SkillPolicyMode::Approve))
    );
    let policy = svc
        .update_guild_policy(UpdateGuildPolicyRequest {
            todos: Some(SkillPolicyMode::Auto),
            goals: Some(SkillPolicyMode::Read),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(policy.todos, SkillPolicyMode::Auto);
    assert_eq!(policy.goals, SkillPolicyMode::Read);
    assert_eq!(policy.servers, SkillPolicyMode::Approve);
    let policy = svc
        .update_guild_policy(UpdateGuildPolicyRequest {
            goals: Some(SkillPolicyMode::Read),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(
        policy.todos,
        SkillPolicyMode::Auto,
        "untouched domains keep their mode"
    );
    assert_eq!(svc.guild_policy().await.unwrap(), policy);

    // The shared identity: AUTO runs (with undo), READ forbids writes, APPROVE queues.
    let (st, ans) = mcp_call(
        &router,
        Some(SHARED),
        "todos_create_task",
        json!({ "title": "From the shared identity" }),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{ans}");
    assert_eq!(outcome(&ans)["status"], "executed", "{ans}");
    assert!(outcome(&ans)["undo_id"].is_string());
    let (_, ans) = mcp_call(
        &router,
        Some(SHARED),
        "goals_create_or_update",
        json!({ "title": "x" }),
    )
    .await;
    assert_eq!(ans["error"]["code"], -32003, "{ans}");
    let (_, ans) = mcp_call(&router, Some(SHARED), "goals_list", json!({})).await;
    assert_eq!(
        outcome(&ans)["status"],
        "executed",
        "reads always run: {ans}"
    );
    let (_, ans) = mcp_call(
        &router,
        Some(SHARED),
        "servers_delete",
        json!({ "server_id": Uuid::now_v7() }),
    )
    .await;
    assert_eq!(outcome(&ans)["status"], "pending_approval", "{ans}");
    let shared_approval = Uuid::parse_str(outcome(&ans)["approval_id"].as_str().unwrap()).unwrap();
    let row = svc.get_pending_approval(shared_approval).await.unwrap();
    assert_eq!(row.mcp_identity.as_deref(), Some("shared"));
    assert!(row.agent_id.is_none());

    // A champion: its own token, its own tools_policy (APPROVE todos, nothing else authorized).
    svc.update_agent(
        "vanguard-aurum",
        UpdateAgentRequest {
            tools_policy: Some(json!({ "todos.*": "APPROVE" })),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let promoted = svc
        .promote_agent("vanguard-aurum", PromoteAgentRequest::default())
        .await
        .unwrap();
    let aurum_id = promoted.agent.agent.id;
    let aurum_token =
        parse_env_file(&read(&profiles.join("knight-vanguard-aurum/.env")))["PLM_MCP_TOKEN"]
            .clone();
    let (_, ans) = mcp_call(
        &router,
        Some(&aurum_token),
        "todos_create_task",
        json!({ "title": "Champion asks" }),
    )
    .await;
    assert_eq!(outcome(&ans)["status"], "pending_approval", "{ans}");
    let champion_approval =
        Uuid::parse_str(outcome(&ans)["approval_id"].as_str().unwrap()).unwrap();
    let row = svc.get_pending_approval(champion_approval).await.unwrap();
    assert_eq!(row.mcp_identity.as_deref(), Some("champion"));
    assert_eq!(row.agent_id, Some(aurum_id));
    assert_eq!(row.session_key, "knight-vanguard-aurum");
    let (_, ans) = mcp_call(&router, Some(&aurum_token), "goals_list", json!({})).await;
    assert_eq!(
        ans["error"]["code"], -32003,
        "its policy doesn't cover goals: {ans}"
    );

    // A champion without a policy of its own follows the guild policy (todos AUTO).
    svc.update_agent(
        "lore-warden-lyra",
        UpdateAgentRequest {
            tools_policy: Some(json!({})),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    svc.promote_agent("lore-warden-lyra", PromoteAgentRequest::default())
        .await
        .unwrap();
    let lyra_token =
        parse_env_file(&read(&profiles.join("knight-lore-warden-lyra/.env")))["PLM_MCP_TOKEN"]
            .clone();
    let (_, ans) = mcp_call(
        &router,
        Some(&lyra_token),
        "todos_create_task",
        json!({ "title": "Lyra writes" }),
    )
    .await;
    assert_eq!(outcome(&ans)["status"], "executed", "{ans}");

    // An MCP token the app never issued (or a demoted champion's) is refused.
    let (st, _) = mcp_call(
        &router,
        Some("plm_mcp_unknown000000000000000000000000000000"),
        "todos_list_tasks",
        json!({}),
    )
    .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    svc.demote_agent("lore-warden-lyra").await.unwrap();
    let (st, _) = mcp_call(&router, Some(&lyra_token), "todos_list_tasks", json!({})).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    // A person (no MCP token) keeps the intrinsic tiers.
    let (_, ans) = mcp_call(
        &router,
        None,
        "todos_create_task",
        json!({ "title": "By hand" }),
    )
    .await;
    assert_eq!(outcome(&ans)["status"], "executed", "{ans}");

    // The shrine: both approvals, attributed; plus a knight run's gateway approval request.
    let waiting = svc
        .create_quest_and_try_start(
            "sir-chronos",
            quest("[approval] clean the build"),
            QuestSource::Manual,
            None,
        )
        .await
        .unwrap()
        .run
        .unwrap();
    wait_run(&svc, waiting.id, "run waits for approval", |r| {
        r.pending_approval.is_some()
    })
    .await;
    let state = svc.guild_state().await.unwrap();
    assert_eq!(state.policy.todos, SkillPolicyMode::Auto);
    assert_eq!(state.pending_approvals.mcp, 2);
    assert_eq!(state.pending_approvals.shared, 1);
    assert_eq!(state.pending_approvals.champion, 1);
    assert_eq!(state.pending_approvals.gateway, 1);
    assert_eq!(state.pending_approvals.total, 3);
    let item = |kind: ShrineItemKind| {
        state
            .shrine
            .iter()
            .find(|i| i.kind == kind)
            .cloned()
            .unwrap()
    };
    let gate = item(ShrineItemKind::GatewayApproval);
    assert_eq!(gate.run_id, Some(waiting.id));
    assert_eq!(gate.agent_slug.as_deref(), Some("sir-chronos"));
    assert_eq!(gate.summary, "Dangerous command: recursive delete");
    assert_eq!(gate.choices, vec!["once", "session", "always", "deny"]);
    let champion_item = state
        .shrine
        .iter()
        .find(|i| i.approval_id == Some(champion_approval))
        .unwrap();
    assert_eq!(champion_item.identity, Some(McpIdentityKind::Champion));
    assert_eq!(champion_item.agent_slug.as_deref(), Some("vanguard-aurum"));
    let shared_item = state
        .shrine
        .iter()
        .find(|i| i.approval_id == Some(shared_approval))
        .unwrap();
    assert_eq!(shared_item.identity, Some(McpIdentityKind::Shared));
    assert!(shared_item.agent_id.is_none());
    let knight = |slug: &str| {
        state
            .knights
            .iter()
            .find(|k| k.slug == slug)
            .unwrap()
            .clone()
    };
    assert_eq!(knight("vanguard-aurum").pending_approvals, 1);
    assert!(knight("vanguard-aurum").is_champion);
    assert_eq!(knight("sir-chronos").state, GuildKnightState::Waiting);
    assert_eq!(knight("sir-chronos").pending_approvals, 1);

    // Answering clears them.
    svc.reject_mcp_action(champion_approval).await.unwrap();
    svc.approve_agent_run(
        waiting.id,
        hermes_domain::RunApprovalRequest {
            choice: "deny".into(),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    wait_run(&svc, waiting.id, "denied run ends", |r| r.status.is_final()).await;
    let state = svc.guild_state().await.unwrap();
    assert_eq!(state.pending_approvals.total, 1);
    assert_eq!(state.pending_approvals.shared, 1);

    test_db.teardown().await;
}

#[tokio::test]
async fn a_council_deliberates_concludes_and_its_approval_queues_quests_and_writes_minutes() {
    let test_db = TestDb::new().await;
    let gw = MockGateway::start().await;
    let svc = svc_with(&test_db, &gw, champion_config(&test_db, "d"));
    let _dispatcher = svc.spawn_quest_dispatcher();
    let chronos = svc.get_agent("sir-chronos").await.unwrap().agent.id;
    let lyra = svc.get_agent("lore-warden-lyra").await.unwrap().agent.id;

    // Validation.
    let bad = svc
        .create_council(CreateCouncilRequest {
            agent_ids: vec![chronos],
            topic: "Solo".into(),
            rounds: None,
        })
        .await
        .unwrap_err();
    assert_eq!(bad.status_code(), 400);
    let bad = svc
        .create_council(CreateCouncilRequest {
            agent_ids: vec![chronos, lyra],
            topic: "  ".into(),
            rounds: None,
        })
        .await
        .unwrap_err();
    assert_eq!(bad.status_code(), 400);

    let created = svc
        .create_council(CreateCouncilRequest {
            agent_ids: vec![chronos, lyra],
            topic: "Plan the December release".into(),
            rounds: Some(1),
        })
        .await
        .expect("council");
    assert_eq!(created.council.status, CouncilStatus::Deliberating);
    assert_eq!(created.members.len(), 2);
    let id = created.council.id;

    let wait_open = |want_rounds: i32| {
        let svc = svc.clone();
        async move {
            let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
            loop {
                let c = svc.get_council(id).await.unwrap();
                if c.council.status == CouncilStatus::Open
                    && c.council.rounds_done == want_rounds
                    && !c.running
                {
                    return c;
                }
                assert!(
                    tokio::time::Instant::now() < deadline,
                    "council never opened: {c:?}"
                );
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        }
    };
    let c = wait_open(1).await;
    assert_eq!(c.turns.len(), 2);
    assert!(
        c.turns
            .iter()
            .all(|t| t.status == CouncilTurnStatus::Completed
                && t.content.as_deref() == Some("Pulse ready."))
    );
    assert_eq!(c.turns[0].agent_slug, "sir-chronos");
    assert_eq!(c.turns[1].agent_slug, "lore-warden-lyra");
    // Each turn was a knight run carrying the transcript so far.
    let posts = gw.requests_to("POST", "/v1/runs");
    assert_eq!(posts.len(), 2);
    let first = posts[0].body["input"].as_str().unwrap();
    assert!(
        first.contains("You are Sir Chronos")
            && first.contains("You speak first.")
            && first.contains("Topic: Plan the December release")
    );
    let second = posts[1].body["input"].as_str().unwrap();
    assert!(
        second.contains("The council so far:\n\n[Round 1] Sir Chronos: Pulse ready."),
        "{second}"
    );
    assert_eq!(
        posts[1].header("x-hermes-session-key"),
        Some("knight-lore-warden-lyra")
    );
    let quest = svc.get_quest(c.turns[0].quest_id.unwrap()).await.unwrap();
    assert_eq!(quest.source, QuestSource::Council);

    // One more round.
    let more = svc.council_next_round(id).await.unwrap();
    assert_eq!(more.council.rounds_planned, 2);
    let c = wait_open(2).await;
    assert_eq!(c.turns.len(), 4);
    assert!(
        gw.requests_to("POST", "/v1/runs")[2].body["input"]
            .as_str()
            .unwrap()
            .contains("Round 2 of 2.")
    );

    // Conclude: an unusable answer leaves the council open; a good one stores validated deliverables.
    gw.push_completion("I think everyone agreed, well done!");
    let err = svc.conclude_council(id).await.unwrap_err();
    assert_eq!(err.status_code(), 502);
    let c = svc.get_council(id).await.unwrap();
    assert_eq!(c.council.status, CouncilStatus::Open);
    assert!(c.council.last_error.is_some());
    gw.push_completion(format!(
        "```json\n[{{\"agent_id\":\"{chronos}\",\"title\":\"Freeze the scope\",\"input\":\"List what ships in December.\"}},\
         {{\"agent_id\":\"{}\",\"title\":\"Outsider\",\"input\":\"Not a member\"}}]\n```",
        Uuid::now_v7()
    ));
    let concluded = svc.conclude_council(id).await.expect("conclude");
    assert_eq!(concluded.council.status, CouncilStatus::Concluded);
    let deliverables: Vec<CouncilDeliverable> =
        serde_json::from_value(concluded.council.deliverables.clone().unwrap()).unwrap();
    assert_eq!(deliverables.len(), 1);
    assert_eq!(deliverables[0].agent_id, chronos);
    let scribe = gw
        .requests_to("POST", "/v1/chat/completions")
        .pop()
        .unwrap();
    assert_eq!(scribe.path, "/v1/chat/completions");
    let user = scribe.body["messages"][1]["content"].as_str().unwrap();
    assert!(user.contains(&chronos.to_string()), "{user}");
    assert!(
        user.contains("[Round 2] Lore-Warden Lyra: Pulse ready."),
        "{user}"
    );

    // Approve (edited: one more deliverable for Lyra): quests queued, minutes in the vault.
    let mut approved = deliverables.clone();
    approved.push(CouncilDeliverable {
        agent_id: lyra,
        title: "Write the release notes".into(),
        input: "Draft the notes from the vault.".into(),
    });
    let res = svc
        .approve_council(
            id,
            ApproveCouncilRequest {
                deliverables: approved,
            },
        )
        .await
        .expect("approve");
    assert!(res.errors.is_empty(), "{:?}", res.errors);
    assert_eq!(res.quests.len(), 2);
    assert!(
        res.quests
            .iter()
            .all(|q| q.quest.source == QuestSource::Council)
    );
    assert_eq!(res.quests[1].quest.title, "Write the release notes");
    assert_eq!(res.council.council.status, CouncilStatus::Approved);
    assert_eq!(res.council.council.quest_ids.len(), 2);
    let path = res.minutes_path.clone().expect("minutes");
    let date = chrono::Utc::now().format("%Y-%m-%d").to_string();
    assert_eq!(
        path,
        format!("Reviews/Council/{date}-plan-the-december-release.md")
    );
    let minutes = read(&test_db.second_brain_dir.join(&path));
    assert!(minutes.contains("# Council: Plan the December release"));
    assert!(minutes.contains("## Round 1") && minutes.contains("## Round 2"));
    assert!(minutes.contains("### Sir Chronos\n\nPulse ready."));
    assert!(minutes.contains("**Freeze the scope** → Sir Chronos (quest `"));
    assert!(minutes.contains("**Write the release notes** → Lore-Warden Lyra"));
    assert_eq!(
        svc.approve_council(id, ApproveCouncilRequest::default())
            .await
            .unwrap_err()
            .status_code(),
        409
    );
    assert_eq!(
        svc.council_next_round(id).await.unwrap_err().status_code(),
        409
    );
    assert_eq!(svc.list_councils(None).await.unwrap().len(), 1);

    // Let the approved quests finish before the database goes away.
    for q in &res.quests {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
        loop {
            let quest = svc.get_quest(q.quest.id).await.unwrap();
            if let Some(run_id) = quest.run_id
                && svc.get_agent_run(run_id).await.unwrap().status.is_final()
            {
                break;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "approved quest never ran"
            );
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    test_db.teardown().await;
}

#[tokio::test]
async fn recruit_drafts_a_knight_or_hands_the_session_to_one() {
    let test_db = TestDb::new().await;
    let gw = MockGateway::start().await;
    let svc = svc_with(&test_db, &gw, champion_config(&test_db, "e"));
    let now = chrono::Utc::now().timestamp() as f64;
    for (id, title) in [("visitor_1", "Groceries"), ("visitor_2", "Taxes")] {
        gw.add_session(json!({ "id": id, "source": "telegram", "title": title, "last_active": now, "ended_at": null }));
    }

    // new_knight: one chat completion over the transcript; nothing saved.
    gw.push_completion(
        r#"{"name":"Quartermaster Bram","archetype":"artificer","gender":"female","instructions":"You keep the pantry stocked."}"#,
    );
    let res = svc
        .recruit_from_session(
            "visitor_1",
            RecruitRequest {
                mode: RecruitMode::NewKnight,
                agent_id: None,
                input: None,
            },
        )
        .await
        .expect("draft");
    let draft = res.draft.expect("draft");
    assert_eq!(draft.name, "Quartermaster Bram");
    assert_eq!(draft.archetype, KnightArchetype::Artificer);
    assert_eq!(draft.gender, hermes_domain::KnightGender::Female);
    assert_eq!(draft.instructions, "You keep the pantry stocked.");
    assert_eq!(draft.source_session_id, "visitor_1");
    assert!(res.quest.is_none());
    let asked = gw
        .requests_to("POST", "/v1/chat/completions")
        .pop()
        .unwrap();
    let transcript = asked.body["messages"][1]["content"].as_str().unwrap();
    assert!(
        transcript.contains("User: Hello there") && transcript.contains("Hermes: General Kenobi."),
        "{transcript}"
    );
    assert_eq!(svc.list_agents().await.unwrap().len(), 4);
    gw.push_completion("no idea");
    let err = svc
        .recruit_from_session(
            "visitor_1",
            RecruitRequest {
                mode: RecruitMode::NewKnight,
                agent_id: None,
                input: None,
            },
        )
        .await
        .unwrap_err();
    assert_eq!(err.status_code(), 502);

    // hand_to without a knight.
    let err = svc
        .recruit_from_session(
            "visitor_1",
            RecruitRequest {
                mode: RecruitMode::HandTo,
                agent_id: None,
                input: None,
            },
        )
        .await
        .unwrap_err();
    assert_eq!(err.status_code(), 400);

    // hand_to a default knight: it owns the session and a quest continues it.
    let visitors = svc.guild_visitors().await.unwrap().0;
    assert!(visitors.iter().any(|v| v.session_id == "visitor_1"));
    let res = svc
        .recruit_from_session(
            "visitor_1",
            RecruitRequest {
                mode: RecruitMode::HandTo,
                agent_id: Some("lore-warden-lyra".into()),
                input: None,
            },
        )
        .await
        .expect("hand over");
    assert!(!res.transcript_copied);
    let q = res.quest.expect("quest");
    assert_eq!(q.quest.source, QuestSource::Recruit);
    assert_eq!(q.quest.session_id.as_deref(), Some("visitor_1"));
    assert_eq!(q.quest.title, "Take over: Groceries");
    let run = q.run.expect("started");
    let post = gw.requests_to("POST", "/v1/runs").pop().unwrap();
    assert_eq!(post.body["session_id"], "visitor_1");
    assert_eq!(post.path, "/v1/runs");
    let owner: Option<Uuid> = sqlx::query_scalar(
        "SELECT owner_agent_id FROM session_meta WHERE gateway_session_id = 'visitor_1'",
    )
    .fetch_one(&test_db.pool)
    .await
    .unwrap();
    assert_eq!(
        owner,
        Some(svc.get_agent("lore-warden-lyra").await.unwrap().agent.id)
    );
    let visitors = svc.guild_visitors().await.unwrap().0;
    assert!(
        !visitors.iter().any(|v| v.session_id == "visitor_1"),
        "no longer a visitor"
    );
    wait_run(&svc, run.id, "hand-over run ends", |r| r.status.is_final()).await;

    // hand_to a champion: its store lacks the session, so the quest carries the transcript.
    svc.promote_agent("sir-chronos", PromoteAgentRequest::default())
        .await
        .unwrap();
    let res = svc
        .recruit_from_session(
            "visitor_2",
            RecruitRequest {
                mode: RecruitMode::HandTo,
                agent_id: Some("sir-chronos".into()),
                input: Some("Finish the tax checklist.".into()),
            },
        )
        .await
        .expect("hand to champion");
    assert!(res.transcript_copied);
    let q = res.quest.unwrap();
    assert!(q.quest.session_id.is_none());
    assert!(q.quest.input.starts_with("Finish the tax checklist."));
    assert!(q.quest.input.contains("Hermes: General Kenobi."));
    let owner: Option<Option<Uuid>> = sqlx::query_scalar(
        "SELECT owner_agent_id FROM session_meta WHERE gateway_session_id = 'visitor_2'",
    )
    .fetch_optional(&test_db.pool)
    .await
    .unwrap();
    assert!(owner.flatten().is_none(), "the session stays a visitor");
    if let Some(run) = q.run {
        wait_run(&svc, run.id, "champion hand-over run ends", |r| {
            r.status.is_final()
        })
        .await;
    }

    test_db.teardown().await;
}

#[tokio::test]
async fn session_chat_runs_are_controlled_on_the_main_profile_or_a_champions() {
    let test_db = TestDb::new().await;
    let gw = MockGateway::start().await;
    let cfg = champion_config(&test_db, "f");
    let profiles = cfg.profiles_dir.clone().unwrap();
    let svc = svc_with(&test_db, &gw, cfg);
    let approval = json!({ "command": "rm -rf build", "description": "Dangerous command", "choices": ["once", "session", "always", "deny"] });

    // Main profile (a /hermes chat): approval, clarify, stop.
    gw.add_run(
        "run_chat_main",
        "api_chat_1",
        vec![("approval.request", approval.clone())],
        false,
    );
    let answer = svc
        .approve_gateway_run(
            "run_chat_main",
            hermes_domain::RunApprovalRequest {
                choice: "approve".into(),
                ..Default::default()
            },
            None,
        )
        .await
        .expect("approval");
    assert_eq!(answer["choice"], "once");
    let sent = gw
        .requests_to("POST", "/v1/runs/run_chat_main/approval")
        .pop()
        .unwrap();
    assert_eq!(sent.path, "/v1/runs/run_chat_main/approval");
    assert_eq!(sent.body["choice"], "once");
    assert_eq!(
        sent.header("authorization"),
        Some("Bearer test-gateway-key")
    );
    // Nothing waits any more: the gateway's 409 comes through.
    let err = svc
        .approve_gateway_run(
            "run_chat_main",
            hermes_domain::RunApprovalRequest {
                choice: "deny".into(),
                ..Default::default()
            },
            None,
        )
        .await
        .unwrap_err();
    assert_eq!(err.status_code(), 409);
    let err = svc
        .approve_gateway_run(
            "run_chat_main",
            hermes_domain::RunApprovalRequest {
                choice: "maybe".into(),
                ..Default::default()
            },
            None,
        )
        .await
        .unwrap_err();
    assert_eq!(err.status_code(), 400);
    let answer = svc
        .clarify_gateway_run(
            "run_chat_main",
            hermes_domain::RunClarifyRequest {
                answer: "Use the staging bucket".into(),
                request_id: None,
            },
            None,
        )
        .await
        .unwrap();
    assert_eq!(answer["answered"], true);
    assert_eq!(
        svc.clarify_gateway_run(
            "run_chat_main",
            hermes_domain::RunClarifyRequest {
                answer: " ".into(),
                request_id: None
            },
            None
        )
        .await
        .unwrap_err()
        .status_code(),
        400
    );
    let answer = svc.stop_gateway_run("run_chat_main", None).await.unwrap();
    assert_eq!(answer["status"], "stopping");
    assert_eq!(
        svc.stop_gateway_run("run_nope", None)
            .await
            .unwrap_err()
            .status_code(),
        404
    );

    // A champion's chat run: its profile, its key.
    svc.promote_agent("sir-chronos", PromoteAgentRequest::default())
        .await
        .unwrap();
    let key =
        parse_env_file(&read(&profiles.join("knight-sir-chronos/.env")))["API_SERVER_KEY"].clone();
    gw.require_profile_key("knight-sir-chronos", &key);
    gw.add_run(
        "run_chat_champion",
        "api_chat_2",
        vec![("approval.request", approval)],
        false,
    );
    svc.approve_gateway_run(
        "run_chat_champion",
        hermes_domain::RunApprovalRequest {
            choice: "session".into(),
            ..Default::default()
        },
        Some("knight-sir-chronos"),
    )
    .await
    .expect("champion approval");
    let sent = gw
        .requests_to("POST", "/v1/runs/run_chat_champion/approval")
        .pop()
        .unwrap();
    assert_eq!(
        sent.path,
        "/p/knight-sir-chronos/v1/runs/run_chat_champion/approval"
    );
    assert_eq!(
        sent.header("authorization"),
        Some(format!("Bearer {key}").as_str())
    );
    svc.stop_gateway_run("run_chat_champion", Some("knight-sir-chronos"))
        .await
        .unwrap();
    assert_eq!(
        gw.requests_to("POST", "/v1/runs/run_chat_champion/stop")
            .pop()
            .unwrap()
            .path,
        "/p/knight-sir-chronos/v1/runs/run_chat_champion/stop"
    );
    assert_eq!(
        svc.stop_gateway_run("run_chat_champion", Some("knight-nobody"))
            .await
            .unwrap_err()
            .status_code(),
        404
    );
    assert_eq!(
        svc.stop_gateway_run("run_chat_champion", Some("../etc"))
            .await
            .unwrap_err()
            .status_code(),
        400
    );

    test_db.teardown().await;
}
