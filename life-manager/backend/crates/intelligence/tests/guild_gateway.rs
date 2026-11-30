//! The Guild against a mock Hermes gateway (`hermes_intelligence::test_gateway`): quest dispatch,
//! the run follower (statuses, usage, cost, events, resume), the 429 backoff, run controls,
//! cron / webhook triggers, gateway sessions and the guild state with its visitors. Never talks
//! to a real gateway.

use std::time::Duration;

use chrono::Utc;
use hermes_domain::{
    AgentRun, AgentRunStatus, AgentTriggerType, CreateAgentTriggerRequest,
    CreateGatewaySessionRequest, CreateQuestRequest, ForkGatewaySessionRequest,
    GatewaySessionsQuery, GuildKnightState, KnightActivityKind, QuestListQuery, QuestSource,
    QuestStatus, RunApprovalRequest, RunClarifyRequest, SteerRunRequest, SystemEvent,
    UpdateAgentTriggerRequest, UpdateGatewaySessionRequest, UpdateQuestRequest, VisitorLook,
    new_uuid_v7,
};
use hermes_intelligence::{
    GuildTuning, IntelligenceService, QuestStart,
    guild::visitor_identity,
    quest_idempotency_key,
    test_gateway::MockGateway,
};
use hermes_life_ops::test_support::TestDb;
use rust_decimal::Decimal;
use serde_json::{Value, json};
use tokio::sync::broadcast;
use uuid::Uuid;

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

fn svc_with(test_db: &TestDb, gw: &MockGateway) -> IntelligenceService {
    IntelligenceService::from_test_db(test_db)
        .with_gateway_url(gw.url.clone())
        .with_guild_tuning(fast())
}

async fn wait_run(
    svc: &IntelligenceService,
    run_id: Uuid,
    what: &str,
    pred: impl Fn(&AgentRun) -> bool,
) -> AgentRun {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    loop {
        let run = svc.get_agent_run(run_id).await.expect("run");
        if pred(&run) {
            return run;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting for: {what} (run is {:?}, error {:?})",
            run.status,
            run.error_message
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

async fn wait_for<F, Fut>(what: &str, mut check: F)
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = bool>,
{
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while !check().await {
        assert!(tokio::time::Instant::now() < deadline, "timed out waiting for: {what}");
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

fn drain(rx: &mut broadcast::Receiver<SystemEvent>) -> Vec<SystemEvent> {
    let mut out = Vec::new();
    while let Ok(ev) = rx.try_recv() {
        out.push(ev);
    }
    out
}

fn quest(input: &str) -> CreateQuestRequest {
    CreateQuestRequest {
        input: input.to_string(),
        ..Default::default()
    }
}

async fn agent_id(svc: &IntelligenceService, slug: &str) -> Uuid {
    svc.get_agent(slug).await.unwrap().agent.id
}

#[tokio::test]
async fn quest_dispatch_and_follower_record_status_usage_cost_and_publish_events() {
    let test_db = TestDb::new().await;
    let gw = MockGateway::start().await;
    let svc = svc_with(&test_db, &gw);
    let mut rx = svc.subscribe_events();
    let chronos = agent_id(&svc, "sir-chronos").await;

    let res = svc
        .create_quest_and_try_start(
            "sir-chronos",
            quest("Prepare the morning pulse\nwith details"),
            QuestSource::Manual,
            None,
        )
        .await
        .expect("quest");
    let run = res.run.clone().expect("started at once");
    assert_eq!(res.quest.status, QuestStatus::Dispatched);
    assert_eq!(res.quest.run_id, Some(run.id));
    assert_eq!(res.quest.title, "Prepare the morning pulse");
    assert_eq!(res.quest.agent_slug, "sir-chronos");
    assert!(res.quest.dispatched_at.is_some());
    assert_eq!(run.status, AgentRunStatus::Queued);
    assert_eq!(run.quest_id, Some(res.quest.id));
    assert_eq!(run.hermes_session_key.as_deref(), Some("knight-sir-chronos"));
    assert!(run.gateway_profile.is_none());
    let gateway_run_id = run.gateway_run_id.clone().expect("gateway run id");

    // The admission request: SOUL as instructions, memory scope, idempotency, auth.
    let posts = gw.requests_to("POST", "/v1/runs");
    assert_eq!(posts.len(), 1);
    let req = &posts[0];
    assert_eq!(req.header("x-hermes-session-key"), Some("knight-sir-chronos"));
    assert_eq!(
        req.header("idempotency-key"),
        Some(quest_idempotency_key(res.quest.id).as_str())
    );
    assert_eq!(req.header("authorization"), Some("Bearer test-gateway-key"));
    assert_eq!(req.body["input"], "Prepare the morning pulse\nwith details");
    let instructions = req.body["instructions"].as_str().unwrap();
    assert!(instructions.contains("You are Sir Chronos"), "{instructions}");
    assert!(!instructions.contains("{{today}}"));
    assert!(req.body.get("model").is_none(), "the seeded placeholder model is gone");
    assert!(req.body.get("session_id").is_none());

    let done = wait_run(&svc, run.id, "run completes", |r| r.status.is_final()).await;
    assert_eq!(done.status, AgentRunStatus::Completed, "{:?}", done.error_message);
    assert_eq!(done.input_tokens, 1200);
    assert_eq!(done.output_tokens, 300);
    assert_eq!(done.output_text.as_deref(), Some("Pulse ready."));
    // The session cost 0.10 before the run and 0.15 after.
    assert_eq!(done.estimated_cost_usd, Decimal::new(5, 2));
    assert!(done.finished_at.is_some());
    assert!(done.pending_approval.is_none());
    assert!(done.error_message.is_none());
    assert_eq!(done.last_event_seq, Some(5));
    let session_id = done.gateway_session_id.clone().expect("session id");
    let trace = done.steps_trace.as_array().unwrap();
    assert!(trace.iter().any(|e| e["kind"] == "dispatched"));
    assert!(
        trace
            .iter()
            .any(|e| e["kind"] == "tool_started" && e["verb"] == "Calling Todos…")
    );
    assert!(trace.iter().any(|e| e["kind"] == "tool_completed"));
    assert!(trace.iter().any(|e| e["kind"] == "run_completed"));
    assert_eq!(gw.run_status(&gateway_run_id).as_deref(), Some("completed"));

    // The transcript belongs to the knight.
    let (owner, origin): (Option<Uuid>, String) = sqlx::query_as(
        "SELECT owner_agent_id, origin FROM session_meta WHERE gateway_session_id = $1",
    )
    .bind(&session_id)
    .fetch_one(&test_db.pool)
    .await
    .unwrap();
    assert_eq!(owner, Some(chronos));
    assert_eq!(origin, "knight_run");

    // Events: every status change, plus activity with verbs.
    let events = drain(&mut rx);
    let statuses: Vec<String> = events
        .iter()
        .filter_map(|e| match e {
            SystemEvent::KnightRunUpdated { run_id, status, .. } if *run_id == run.id => {
                Some(status.clone())
            }
            _ => None,
        })
        .collect();
    assert_eq!(statuses, vec!["queued", "running", "completed"]);
    type Activity = (KnightActivityKind, Option<String>, Option<String>, Option<String>);
    let activity: Vec<Activity> =
        events
            .iter()
            .filter_map(|e| match e {
                SystemEvent::KnightRunActivity {
                    run_id,
                    agent_id,
                    kind,
                    tool,
                    verb,
                    preview,
                    ..
                } if *run_id == run.id => {
                    assert_eq!(*agent_id, chronos);
                    Some((*kind, tool.clone(), verb.clone(), preview.clone()))
                }
                _ => None,
            })
            .collect();
    assert!(activity.iter().any(|(k, t, v, p)| *k == KnightActivityKind::ToolStarted
        && t.as_deref() == Some("mcp__plm__todos_list_tasks")
        && v.as_deref() == Some("Calling Todos…")
        && p.as_deref() == Some("todos_list_tasks {}")));
    assert!(
        activity
            .iter()
            .any(|(k, _, _, p)| *k == KnightActivityKind::ToolCompleted
                && p.as_deref() == Some("3 open tasks"))
    );
    assert!(
        activity
            .iter()
            .any(|(k, _, _, p)| *k == KnightActivityKind::Message
                && p.as_deref() == Some("Checked the todo list."))
    );
    // The wire form of the new event.
    let wire = serde_json::to_value(
        events
            .iter()
            .find(|e| matches!(e, SystemEvent::KnightRunActivity { .. }))
            .unwrap(),
    )
    .unwrap();
    assert_eq!(wire["type"], "knight_run_activity");

    // The spend counts against the knight's budget and tokens.
    let t = svc.get_agent("sir-chronos").await.unwrap();
    assert_eq!(t.spent_month_cents, 5);
    assert_eq!(t.ep_used_tokens, 1500);

    test_db.teardown().await;
}

#[tokio::test]
async fn a_full_gateway_keeps_the_quest_queued_with_backoff_then_it_starts() {
    let test_db = TestDb::new().await;
    let gw = MockGateway::start().await;
    let svc = svc_with(&test_db, &gw);
    gw.state
        .capacity_full
        .store(true, std::sync::atomic::Ordering::SeqCst);

    let res = svc
        .create_quest_and_try_start("vanguard-aurum", quest("Check the portfolio drift"), QuestSource::Manual, None)
        .await
        .unwrap();
    assert!(res.run.is_none());
    let q = res.quest;
    assert_eq!(q.status, QuestStatus::Queued);
    assert_eq!(q.attempts, 1);
    assert!(q.next_attempt_at.is_some());
    assert!(q.last_error.as_deref().unwrap().contains("capacity"), "{q:?}");
    assert!(svc.gateway_busy_until().is_some());
    let runs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_runs")
        .fetch_one(&test_db.pool)
        .await
        .unwrap();
    assert_eq!(runs, 0, "a refused admission leaves no run");

    // While the gateway said it is full, the dispatcher doesn't even ask.
    assert_eq!(svc.dispatch_queued_quests().await.unwrap(), 0);
    assert_eq!(gw.requests_to("POST", "/v1/runs").len(), 1);
    let state = svc.guild_state().await.unwrap();
    let vanguard = state.knights.iter().find(|k| k.slug == "vanguard-aurum").unwrap();
    assert_eq!(vanguard.state, GuildKnightState::Queued);
    assert_eq!(vanguard.queued_quests, 1);
    assert_eq!(state.queue.len(), 1);
    assert!(state.capacity.busy_until.is_some());

    // Room again (Retry-After: 1).
    gw.state
        .capacity_full
        .store(false, std::sync::atomic::Ordering::SeqCst);
    tokio::time::sleep(Duration::from_millis(1100)).await;
    assert_eq!(svc.dispatch_queued_quests().await.unwrap(), 1);
    let q = svc.get_quest(q.id).await.unwrap();
    assert_eq!(q.status, QuestStatus::Dispatched);
    assert!(q.last_error.is_none());
    let posts = gw.requests_to("POST", "/v1/runs");
    assert_eq!(posts.len(), 2);
    assert_eq!(
        posts[0].header("idempotency-key"),
        posts[1].header("idempotency-key"),
        "a retry reuses the quest's idempotency key"
    );
    let run = wait_run(&svc, q.run_id.unwrap(), "run completes", |r| r.status.is_final()).await;
    assert_eq!(run.status, AgentRunStatus::Completed);

    test_db.teardown().await;
}

#[tokio::test]
async fn one_run_per_knight_stop_and_steer_then_the_dispatcher_starts_the_next_quest() {
    let test_db = TestDb::new().await;
    let gw = MockGateway::start().await;
    let svc = svc_with(&test_db, &gw);
    svc.spawn_quest_dispatcher();
    let mut rx = svc.subscribe_events();

    let first = svc
        .create_quest_and_try_start("lore-warden-lyra", quest("[hold] Research the archive"), QuestSource::Manual, None)
        .await
        .unwrap();
    let run_a = first.run.expect("first quest starts");
    wait_run(&svc, run_a.id, "first run running", |r| {
        r.status == AgentRunStatus::Running
    })
    .await;

    // The knight is busy: the second quest waits on the board.
    let second = svc
        .create_quest_and_try_start("lore-warden-lyra", quest("Summarize the findings"), QuestSource::Manual, None)
        .await
        .unwrap();
    assert!(second.run.is_none());
    assert_eq!(second.quest.status, QuestStatus::Queued);
    assert!(second.quest.last_error.is_none());
    match svc.try_start_quest(second.quest.id).await.unwrap() {
        QuestStart::Deferred { reason, .. } => {
            assert_eq!(reason, hermes_intelligence::DeferReason::KnightBusy)
        }
        other => panic!("expected deferral, got {other:?}"),
    }

    let state = svc.guild_state().await.unwrap();
    let lyra = state.knights.iter().find(|k| k.slug == "lore-warden-lyra").unwrap();
    assert_eq!(lyra.state, GuildKnightState::Working);
    assert_eq!(lyra.current_quest_title.as_deref(), Some("[hold] Research the archive"));
    assert!(lyra.elapsed_s.is_some());
    assert_eq!(lyra.current_run.as_ref().unwrap().id, run_a.id);
    assert_eq!(lyra.queued_quests, 1);
    assert_eq!(state.capacity.active, 1);

    // Steer goes to the gateway; its run.steered comes back as activity.
    let steered = svc
        .steer_agent_run(run_a.id, SteerRunRequest { message: "Focus on 2025".into() })
        .await
        .expect("steer");
    assert_eq!(steered.gateway["accepted"], true);
    let steer_reqs = gw.requests_to("POST", "/steer");
    assert_eq!(steer_reqs.len(), 1);
    assert_eq!(steer_reqs[0].body["message"], "Focus on 2025");
    assert!(
        svc.steer_agent_run(run_a.id, SteerRunRequest { message: "  ".into() })
            .await
            .is_err()
    );

    // Stop: `stopping` right away, `cancelled` when the gateway says so.
    let stopped = svc.stop_agent_run(run_a.id).await.expect("stop");
    assert_eq!(stopped.run.status, AgentRunStatus::Stopping);
    assert_eq!(gw.requests_to("POST", "/stop").len(), 1);
    let cancelled = wait_run(&svc, run_a.id, "first run cancelled", |r| r.status.is_final()).await;
    assert_eq!(cancelled.status, AgentRunStatus::Cancelled);
    assert_eq!(cancelled.error_message.as_deref(), Some("Run cancelled"));

    // The dispatcher (woken by the follower) hands the second quest over.
    let svc2 = svc.clone();
    let quest_id = second.quest.id;
    wait_for("second quest dispatched", || {
        let svc2 = svc2.clone();
        async move { svc2.get_quest(quest_id).await.unwrap().status == QuestStatus::Dispatched }
    })
    .await;
    let run_b = svc.get_quest(quest_id).await.unwrap().run_id.unwrap();
    let done = wait_run(&svc, run_b, "second run completes", |r| r.status.is_final()).await;
    assert_eq!(done.status, AgentRunStatus::Completed);

    let events = drain(&mut rx);
    assert!(events.iter().any(|e| matches!(
        e,
        SystemEvent::KnightRunActivity { run_id, kind: KnightActivityKind::Steered, .. } if *run_id == run_a.id
    )));
    assert!(events.iter().any(|e| matches!(
        e,
        SystemEvent::KnightRunUpdated { run_id, status, .. } if *run_id == run_a.id && status == "stopping"
    )));
    assert!(events.iter().any(|e| matches!(
        e,
        SystemEvent::KnightRunUpdated { run_id, status, .. } if *run_id == run_a.id && status == "cancelled"
    )));

    test_db.teardown().await;
}

#[tokio::test]
async fn approvals_and_clarify_are_proxied_and_the_knight_waits_meanwhile() {
    let test_db = TestDb::new().await;
    let gw = MockGateway::start().await;
    let svc = svc_with(&test_db, &gw);
    let mut rx = svc.subscribe_events();

    let res = svc
        .create_quest_and_try_start("inquisitor-vex", quest("[approval] Clean the build folder"), QuestSource::Manual, None)
        .await
        .unwrap();
    let run = res.run.unwrap();
    let waiting = wait_run(&svc, run.id, "waiting for approval", |r| {
        r.status == AgentRunStatus::WaitingForApproval
    })
    .await;
    let pending = waiting.pending_approval.clone().expect("pending approval");
    assert_eq!(pending["kind"], "approval");
    assert_eq!(pending["event"]["choices"], json!(["once", "session", "always", "deny"]));

    let state = svc.guild_state().await.unwrap();
    let vex = state.knights.iter().find(|k| k.slug == "inquisitor-vex").unwrap();
    assert_eq!(vex.state, GuildKnightState::Waiting);
    assert_eq!(vex.pending_approvals, 1);
    assert!(vex.current_run.as_ref().unwrap().pending_approval.is_some());

    // The gateway refuses a steer while the run waits on approval (409 passes through).
    let err = svc
        .steer_agent_run(run.id, SteerRunRequest { message: "hurry".into() })
        .await
        .expect_err("steer while waiting");
    assert_eq!(err.status_code(), 409);

    // Clarify is proxied as is.
    let clar = svc
        .clarify_agent_run(
            run.id,
            RunClarifyRequest {
                answer: "Only the staging folder".into(),
                request_id: Some("req_1".into()),
            },
        )
        .await
        .expect("clarify");
    assert_eq!(clar.gateway["answered"], true);
    let clar_reqs = gw.requests_to("POST", "/clarify");
    assert_eq!(clar_reqs[0].body["answer"], "Only the staging folder");
    assert_eq!(clar_reqs[0].body["request_id"], "req_1");

    // Unknown choices are refused before reaching the gateway; "approve" means "once".
    let bad = svc
        .approve_agent_run(run.id, RunApprovalRequest { choice: "maybe".into(), ..Default::default() })
        .await
        .expect_err("bad choice");
    assert_eq!(bad.status_code(), 400);
    let approved = svc
        .approve_agent_run(run.id, RunApprovalRequest { choice: "approve".into(), ..Default::default() })
        .await
        .expect("approve");
    assert_eq!(approved.run.status, AgentRunStatus::Running);
    assert!(approved.run.pending_approval.is_none());
    assert_eq!(gw.requests_to("POST", "/approval")[0].body["choice"], "once");

    let done = wait_run(&svc, run.id, "run completes", |r| r.status.is_final()).await;
    assert_eq!(done.status, AgentRunStatus::Completed);
    assert_eq!(done.output_text.as_deref(), Some("Cleaned."));
    assert_eq!((done.input_tokens, done.output_tokens), (500, 100));

    // Controls on a finished run are refused.
    assert_eq!(svc.stop_agent_run(run.id).await.unwrap_err().status_code(), 409);
    assert_eq!(
        svc.approve_agent_run(run.id, RunApprovalRequest { choice: "once".into(), ..Default::default() })
            .await
            .unwrap_err()
            .status_code(),
        409
    );

    let events = drain(&mut rx);
    assert!(events.iter().any(|e| matches!(
        e,
        SystemEvent::KnightRunActivity { kind: KnightActivityKind::ApprovalRequested, preview: Some(p), .. }
            if p.contains("Dangerous command")
    )));
    let statuses: Vec<String> = events
        .iter()
        .filter_map(|e| match e {
            SystemEvent::KnightRunUpdated { run_id, status, .. } if *run_id == run.id => Some(status.clone()),
            _ => None,
        })
        .collect();
    assert!(statuses.contains(&"waiting_for_approval".to_string()), "{statuses:?}");
    assert_eq!(statuses.last().map(String::as_str), Some("completed"));

    test_db.teardown().await;
}

#[tokio::test]
async fn followers_resume_after_a_dropped_stream_and_after_a_restart() {
    let test_db = TestDb::new().await;
    let gw = MockGateway::start().await;
    let svc = svc_with(&test_db, &gw);
    let chronos = agent_id(&svc, "sir-chronos").await;

    // 1. The first event stream drops after two events: the follower resumes after seq 1.
    *gw.state.drop_first_stream_after.lock().unwrap() = Some(2);
    let res = svc
        .create_quest_and_try_start("sir-chronos", quest("Morning pulse"), QuestSource::Manual, None)
        .await
        .unwrap();
    let run = res.run.unwrap();
    let gw_run = run.gateway_run_id.clone().unwrap();
    let done = wait_run(&svc, run.id, "run completes", |r| r.status.is_final()).await;
    assert_eq!(done.status, AgentRunStatus::Completed);
    let points = gw.event_stream_resume_points(&gw_run);
    assert_eq!(points[0], None, "{points:?}");
    assert!(points.contains(&Some("1".to_string())), "{points:?}");
    let tool_starts = done
        .steps_trace
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["kind"] == "tool_started")
        .count();
    assert_eq!(tool_starts, 1, "no event applied twice");
    *gw.state.drop_first_stream_after.lock().unwrap() = None;

    // 2. After a restart: a run still active on the gateway, with events 0..1 already applied.
    gw.add_session(json!({ "id": "sess_restart", "source": "api_server", "estimated_cost_usd": 0.20,
                           "last_active": Utc::now().timestamp() as f64 }));
    gw.add_run(
        "run_restart",
        "sess_restart",
        vec![
            ("message.delta", json!({ "delta": "Back " })),
            ("tool.started", json!({ "tool": "read_file", "preview": "/vault/Daily/2026-11-30.md" })),
        ],
        false,
    );
    let restart_id = new_uuid_v7();
    sqlx::query(
        "INSERT INTO agent_runs (id, agent_id, is_dry_run, status, gateway_run_id, gateway_session_id, \
         last_event_seq, cost_baseline_usd, started_at) \
         VALUES ($1, $2, FALSE, 'running', 'run_restart', 'sess_restart', 1, 0.20, NOW())",
    )
    .bind(restart_id)
    .bind(chronos)
    .execute(&test_db.pool)
    .await
    .unwrap();
    // 3. And a run the gateway forgot (it restarted).
    let lost_id = new_uuid_v7();
    sqlx::query(
        "INSERT INTO agent_runs (id, agent_id, is_dry_run, status, gateway_run_id, started_at) \
         VALUES ($1, $2, FALSE, 'running', 'run_forgotten', NOW())",
    )
    .bind(lost_id)
    .bind(agent_id(&svc, "vanguard-aurum").await)
    .execute(&test_db.pool)
    .await
    .unwrap();

    let restarted = svc_with(&test_db, &gw);
    assert_eq!(restarted.reattach_run_followers().await.unwrap(), 2);
    assert!(restarted.is_following(restart_id));
    // Re-attaching twice doesn't start a second follower.
    assert_eq!(restarted.reattach_run_followers().await.unwrap(), 0);

    let lost = wait_run(&restarted, lost_id, "forgotten run ends", |r| r.status.is_final()).await;
    assert_eq!(lost.status, AgentRunStatus::Interrupted);
    assert!(lost.error_message.unwrap().contains("no longer knows"));

    wait_for("follower resumed after seq 1", || async {
        gw.event_stream_resume_points("run_restart")
            .contains(&Some("1".to_string()))
    })
    .await;
    gw.push_event(
        "run_restart",
        "tool.completed",
        json!({ "tool": "read_file", "duration": 0.01, "error": false, "preview": "# Daily" }),
    );
    gw.push_event(
        "run_restart",
        "run.completed",
        json!({ "completed": true, "output": "Back online.",
                "usage": { "input_tokens": 40, "output_tokens": 8, "total_tokens": 48 } }),
    );
    let resumed = wait_run(&restarted, restart_id, "resumed run completes", |r| r.status.is_final()).await;
    assert_eq!(resumed.status, AgentRunStatus::Completed);
    assert_eq!(resumed.output_text.as_deref(), Some("Back online."));
    assert_eq!(resumed.last_event_seq, Some(3));
    assert_eq!(resumed.estimated_cost_usd, Decimal::new(5, 2), "0.20 -> 0.25");
    let kinds: Vec<String> = resumed
        .steps_trace
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["kind"].as_str().unwrap_or("").to_string())
        .collect();
    assert!(!kinds.contains(&"tool_started".to_string()), "seq 0..1 not re-applied: {kinds:?}");
    assert!(kinds.contains(&"tool_completed".to_string()));

    test_db.teardown().await;
}

#[tokio::test]
async fn cron_triggers_compute_next_run_and_enqueue_quests() {
    let test_db = TestDb::new().await;
    let gw = MockGateway::start().await;
    let svc = svc_with(&test_db, &gw);

    let trig = svc
        .create_agent_trigger(
            "sir-chronos",
            CreateAgentTriggerRequest {
                trigger_type: AgentTriggerType::Cron,
                config_json: json!({ "cron": "*/5 * * * *", "label": "Five-minute check",
                                     "input": "Check the dashboards" }),
                enabled: true,
                next_run_at: None,
            },
        )
        .await
        .unwrap();
    let next = trig.next_run_at.unwrap();
    assert!(next > Utc::now() && next <= Utc::now() + chrono::Duration::minutes(5));
    assert_eq!(chrono::Timelike::minute(&next) % 5, 0);
    assert_eq!(chrono::Timelike::second(&next), 0);

    let res = svc.fire_cron_trigger(trig.id).await.unwrap().expect("queued");
    assert_eq!(res.quest.source, QuestSource::Cron);
    assert_eq!(res.quest.trigger_id, Some(trig.id));
    assert_eq!(res.quest.input, "Check the dashboards");
    assert_eq!(res.quest.title, "Five-minute check");
    let run = res.run.expect("started");
    assert_eq!(run.trigger_id, Some(trig.id));
    let reloaded = svc
        .list_agent_triggers("sir-chronos")
        .await
        .unwrap()
        .into_iter()
        .find(|t| t.id == trig.id)
        .unwrap();
    assert!(reloaded.last_run_at.is_some());
    assert!(reloaded.next_run_at.unwrap() > Utc::now());
    wait_run(&svc, run.id, "cron run completes", |r| r.status.is_final()).await;

    // Editing the expression recomputes next_run_at; a bad one is a 400.
    let edited = svc
        .update_agent_trigger(
            trig.id,
            UpdateAgentTriggerRequest {
                config_json: Some(json!({ "cron": "0 3 * * *" })),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(edited.next_run_at.unwrap().format("%H:%M").to_string(), "03:00");
    let bad = svc
        .update_agent_trigger(
            trig.id,
            UpdateAgentTriggerRequest {
                config_json: Some(json!({ "cron": "61 * * * *" })),
                ..Default::default()
            },
        )
        .await
        .unwrap_err();
    assert_eq!(bad.status_code(), 400);

    // A disabled trigger queues nothing.
    svc.update_agent_trigger(
        trig.id,
        UpdateAgentTriggerRequest {
            enabled: Some(false),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert!(svc.fire_cron_trigger(trig.id).await.unwrap().is_none());

    test_db.teardown().await;
}

#[tokio::test]
async fn webhook_triggers_need_their_secret() {
    let test_db = TestDb::new().await;
    let gw = MockGateway::start().await;
    let svc = svc_with(&test_db, &gw);
    gw.state
        .capacity_full
        .store(true, std::sync::atomic::Ordering::SeqCst);

    let trig = svc
        .create_agent_trigger(
            "vanguard-aurum",
            CreateAgentTriggerRequest {
                trigger_type: AgentTriggerType::Webhook,
                config_json: json!({ "label": "Broker alert", "input": "A broker alert arrived." }),
                enabled: true,
                next_run_at: None,
            },
        )
        .await
        .unwrap();
    let secret = trig.config_json["secret"].as_str().expect("secret shown once").to_string();
    assert!(secret.starts_with("plm_whk_"));
    assert_eq!(
        trig.config_json["webhook_path"],
        format!("/api/agents/triggers/{}/webhook", trig.id)
    );
    let stored: Value = sqlx::query_scalar("SELECT config_json FROM agent_triggers WHERE id = $1")
        .bind(trig.id)
        .fetch_one(&test_db.pool)
        .await
        .unwrap();
    assert!(stored.get("secret").is_none());
    assert!(stored.get("webhook_path").is_none());
    assert_eq!(stored["secret_sha256"].as_str().unwrap().len(), 64);
    let listed = svc.list_agent_triggers("vanguard-aurum").await.unwrap();
    assert!(listed.iter().all(|t| t.config_json.get("secret").is_none()));

    assert_eq!(
        svc.fire_webhook_trigger(trig.id, None, b"{}").await.unwrap_err().status_code(),
        401
    );
    assert_eq!(
        svc.fire_webhook_trigger(trig.id, Some("wrong-secret-value-123"), b"{}")
            .await
            .unwrap_err()
            .status_code(),
        401
    );
    let res = svc
        .fire_webhook_trigger(trig.id, Some(&secret), br#"{"symbol":"PETR4","move":"+7%"}"#)
        .await
        .expect("webhook");
    assert_eq!(res.quest.source, QuestSource::Webhook);
    assert_eq!(res.quest.title, "Broker alert");
    assert!(res.quest.input.starts_with("A broker alert arrived."));
    assert!(res.quest.input.contains("PETR4"));

    // Editing other fields keeps the secret; a new secret replaces it.
    let kept = svc
        .update_agent_trigger(
            trig.id,
            UpdateAgentTriggerRequest {
                config_json: Some(json!({ "label": "Broker alert v2" })),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert!(kept.config_json.get("secret").is_none());
    assert!(svc.fire_webhook_trigger(trig.id, Some(&secret), b"").await.is_ok());
    let short = svc
        .update_agent_trigger(
            trig.id,
            UpdateAgentTriggerRequest {
                config_json: Some(json!({ "secret": "short" })),
                ..Default::default()
            },
        )
        .await
        .unwrap_err();
    assert_eq!(short.status_code(), 400);
    let rotated = svc
        .update_agent_trigger(
            trig.id,
            UpdateAgentTriggerRequest {
                config_json: Some(json!({ "label": "Broker", "secret": "a-new-shared-secret-123" })),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(rotated.config_json["secret"], "a-new-shared-secret-123");
    assert_eq!(
        svc.fire_webhook_trigger(trig.id, Some(&secret), b"").await.unwrap_err().status_code(),
        401
    );
    assert!(
        svc.fire_webhook_trigger(trig.id, Some("a-new-shared-secret-123"), b"")
            .await
            .is_ok()
    );

    // Not a webhook trigger -> 404.
    let cron = svc
        .create_agent_trigger(
            "vanguard-aurum",
            CreateAgentTriggerRequest {
                trigger_type: AgentTriggerType::Cron,
                config_json: json!({ "cron": "0 9 * * *" }),
                enabled: true,
                next_run_at: None,
            },
        )
        .await
        .unwrap();
    assert_eq!(
        svc.fire_webhook_trigger(cron.id, Some(&secret), b"").await.unwrap_err().status_code(),
        404
    );

    // The quests waited on the board (gateway full); reorder and cancel them.
    let board = svc.list_quests(QuestListQuery::default()).await.unwrap();
    assert_eq!(board.len(), 3);
    let last = board[2].id;
    let moved = svc
        .update_quest(last, UpdateQuestRequest { position: Some(0), ..Default::default() })
        .await
        .unwrap();
    assert_eq!(moved.position, 0);
    let board2 = svc.list_quests(QuestListQuery::default()).await.unwrap();
    assert_eq!(board2[0].id, last);
    assert_eq!(board2[1].id, board[0].id);
    let cancelled = svc
        .update_quest(
            last,
            UpdateQuestRequest { status: Some(QuestStatus::Cancelled), ..Default::default() },
        )
        .await
        .unwrap();
    assert_eq!(cancelled.status, QuestStatus::Cancelled);
    assert_eq!(svc.list_quests(QuestListQuery::default()).await.unwrap().len(), 2);
    assert_eq!(
        svc.update_quest(last, UpdateQuestRequest { position: Some(1), ..Default::default() })
            .await
            .unwrap_err()
            .status_code(),
        409
    );

    test_db.teardown().await;
}

#[tokio::test]
async fn guild_state_derives_knight_states_and_visitors() {
    let test_db = TestDb::new().await;
    let gw = MockGateway::start().await;
    let svc = svc_with(&test_db, &gw);
    let now = Utc::now().timestamp() as f64;
    for row in [
        json!({ "id": "tg_1", "source": "telegram", "title": "Groceries", "last_active": now - 60.0 }),
        json!({ "id": "cli_1", "source": "cli", "title": "Refactor", "last_active": now - 300.0 }),
        json!({ "id": "web_1", "source": "api_server", "title": "Hermes page chat", "last_active": now - 30.0 }),
        json!({ "id": "dc_1", "source": "discord", "last_active": now - 30.0 }),
        json!({ "id": "old_1", "source": "api_server", "title": "Old", "last_active": now - 7200.0 }),
        json!({ "id": "owned_meta", "source": "api_server", "last_active": now }),
        json!({ "id": "owned_run", "source": "api_server", "last_active": now }),
        json!({ "id": "ended_1", "source": "cli", "last_active": now, "ended_at": now - 5.0 }),
    ] {
        gw.add_session(row);
    }
    let chronos = agent_id(&svc, "sir-chronos").await;
    let lyra = agent_id(&svc, "lore-warden-lyra").await;
    let vex = agent_id(&svc, "inquisitor-vex").await;
    sqlx::query(
        "INSERT INTO session_meta (gateway_session_id, owner_agent_id, origin) VALUES ('owned_meta', $1, 'knight_run')",
    )
    .bind(chronos)
    .execute(&test_db.pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO agent_runs (id, agent_id, status, gateway_session_id, started_at, finished_at) \
         VALUES ($1, $2, 'completed', 'owned_run', NOW(), NOW())",
    )
    .bind(new_uuid_v7())
    .bind(lyra)
    .execute(&test_db.pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO agent_runs (id, agent_id, status, error_message, started_at, finished_at) \
         VALUES ($1, $2, 'failed', 'boom', NOW(), NOW())",
    )
    .bind(new_uuid_v7())
    .bind(vex)
    .execute(&test_db.pool)
    .await
    .unwrap();
    gw.state
        .capacity_full
        .store(true, std::sync::atomic::Ordering::SeqCst);
    svc.create_quest_and_try_start("vanguard-aurum", quest("Rebalance"), QuestSource::Manual, None)
        .await
        .unwrap();

    let state = svc.guild_state().await.unwrap();
    assert!(state.gateway_online);
    let mut ids: Vec<&str> = state.visitors.iter().map(|v| v.session_id.as_str()).collect();
    ids.sort();
    assert_eq!(ids, vec!["cli_1", "dc_1", "tg_1", "web_1"]);
    let look = |id: &str| state.visitors.iter().find(|v| v.session_id == id).unwrap();
    assert_eq!(look("tg_1").look, VisitorLook::Courier);
    assert_eq!(look("cli_1").look, VisitorLook::Scribe);
    assert_eq!(look("web_1").look, VisitorLook::Traveler);
    assert_eq!(look("dc_1").look, VisitorLook::Pilgrim);
    let (gender, seed) = visitor_identity("tg_1");
    assert_eq!((look("tg_1").gender, look("tg_1").seed), (gender, seed));
    assert_eq!(look("tg_1").title.as_deref(), Some("Groceries"));

    let knight = |slug: &str| state.knights.iter().find(|k| k.slug == slug).unwrap();
    assert_eq!(state.knights.len(), 4);
    assert_eq!(knight("inquisitor-vex").state, GuildKnightState::Failed);
    assert_eq!(knight("inquisitor-vex").last_error.as_deref(), Some("boom"));
    assert_eq!(knight("vanguard-aurum").state, GuildKnightState::Queued);
    assert_eq!(knight("sir-chronos").state, GuildKnightState::Idle);
    assert_eq!(knight("lore-warden-lyra").state, GuildKnightState::Idle);
    assert_eq!(knight("sir-chronos").budget_left_pct, 100.0);
    assert!(!knight("sir-chronos").is_champion);
    assert!(knight("sir-chronos").hermes_profile.is_none());
    assert_eq!(knight("lore-warden-lyra").gender, hermes_domain::KnightGender::Female);
    assert_eq!(state.queue.len(), 1);
    assert_eq!(state.capacity.active, 0);
    assert_eq!(state.policy, hermes_domain::GuildPolicy::default());
    assert_eq!(state.policy.finance, hermes_domain::SkillPolicyMode::Approve);
    assert_eq!(state.pending_approvals.total, 0);
    assert!(state.shrine.is_empty());

    // The sessions list: filters, metadata, ownership.
    let telegram = svc
        .list_gateway_sessions(GatewaySessionsQuery { source: Some("telegram".into()), ..Default::default() })
        .await
        .unwrap();
    assert_eq!(telegram.data.len(), 1);
    assert_eq!(telegram.data[0].id, "tg_1");
    let all = svc.list_gateway_sessions(GatewaySessionsQuery::default()).await.unwrap();
    assert!(all.data.iter().any(|s| s.id == "old_1"));
    let owned = all.data.iter().find(|s| s.id == "owned_run").unwrap();
    assert_eq!(owned.owner_agent_slug.as_deref(), Some("lore-warden-lyra"));
    let recent = svc
        .list_gateway_sessions(GatewaySessionsQuery { active_minutes: Some(15), ..Default::default() })
        .await
        .unwrap();
    assert!(!recent.data.iter().any(|s| s.id == "old_1"));

    // Offline gateway: knights still listed, no visitors.
    let offline = IntelligenceService::from_test_db(&test_db);
    let off_state = offline.guild_state().await.unwrap();
    assert!(!off_state.gateway_online);
    assert!(off_state.visitors.is_empty());
    assert_eq!(off_state.knights.len(), 4);
    let off_list = offline
        .list_gateway_sessions(GatewaySessionsQuery::default())
        .await
        .unwrap();
    assert!(!off_list.gateway_online);
    assert!(off_list.error.is_some());

    test_db.teardown().await;
}

#[tokio::test]
async fn gateway_sessions_metadata_messages_fork_delete_and_chat_stream() {
    let test_db = TestDb::new().await;
    let gw = MockGateway::start().await;
    let svc = svc_with(&test_db, &gw);
    let now = Utc::now().timestamp() as f64;
    gw.add_session(json!({ "id": "web_1", "source": "api_server", "title": "Chat", "last_active": now }));

    let updated = svc
        .update_gateway_session(
            "web_1",
            UpdateGatewaySessionRequest {
                title: Some("Renamed".into()),
                pinned: Some(true),
                folder: Some("Chats".into()),
                archived: None,
            },
        )
        .await
        .unwrap();
    assert_eq!(updated.title.as_deref(), Some("Renamed"));
    assert!(updated.pinned);
    assert_eq!(updated.folder.as_deref(), Some("Chats"));
    assert_eq!(gw.requests_to("PATCH", "/api/sessions/web_1")[0].body, json!({ "title": "Renamed" }));

    // Archived sessions leave the default list.
    svc.update_gateway_session(
        "web_1",
        UpdateGatewaySessionRequest { archived: Some(true), ..Default::default() },
    )
    .await
    .unwrap();
    let list = svc.list_gateway_sessions(GatewaySessionsQuery::default()).await.unwrap();
    assert!(list.data.iter().all(|s| s.id != "web_1"));
    let with_archived = svc
        .list_gateway_sessions(GatewaySessionsQuery { include_archived: Some(true), ..Default::default() })
        .await
        .unwrap();
    let web = with_archived.data.iter().find(|s| s.id == "web_1").unwrap();
    assert!(web.archived && web.pinned);
    svc.update_gateway_session(
        "web_1",
        UpdateGatewaySessionRequest { archived: Some(false), folder: Some(String::new()), ..Default::default() },
    )
    .await
    .unwrap();

    let messages = svc.gateway_session_messages("web_1", Some(50), None, Some("latest")).await.unwrap();
    assert_eq!(messages["data"].as_array().unwrap().len(), 2);
    assert!(gw.requests_to("GET", "/api/sessions/web_1/messages")[0].query.contains("limit=50"));
    let missing = svc.gateway_session_messages("nope", None, None, None).await.unwrap_err();
    assert_eq!(missing.status_code(), 404);

    svc.update_gateway_session("web_1", UpdateGatewaySessionRequest { folder: Some("Ideas".into()), ..Default::default() })
        .await
        .unwrap();
    let fork = svc
        .fork_gateway_session("web_1", ForkGatewaySessionRequest { title: Some("Branch".into()), id: None })
        .await
        .unwrap();
    assert_eq!(fork.id, "web_1_fork");
    assert_eq!(fork.parent_session_id.as_deref(), Some("web_1"));
    assert_eq!(fork.folder.as_deref(), Some("Ideas"));
    assert_eq!(fork.origin.as_deref(), Some("hermes_view"));

    let deleted = svc.delete_gateway_session("web_1_fork").await.unwrap();
    assert_eq!(deleted["deleted"], true);
    let meta: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM session_meta WHERE gateway_session_id = 'web_1_fork'")
        .fetch_one(&test_db.pool)
        .await
        .unwrap();
    assert_eq!(meta, 0);

    let created = svc
        .create_gateway_session(CreateGatewaySessionRequest {
            title: Some("New chat".into()),
            folder: Some("Chats".into()),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(created.title.as_deref(), Some("New chat"));
    assert_eq!(created.origin.as_deref(), Some("hermes_view"));
    assert_eq!(created.folder.as_deref(), Some("Chats"));

    let resp = svc
        .gateway_session_chat_stream(&created.id, axum::body::Bytes::from(r#"{"message":"hi"}"#), Some("web-ui"))
        .await
        .unwrap();
    let text = resp.text().await.unwrap();
    assert!(text.contains("event: assistant.delta"));
    assert!(text.contains("Hello from the gateway."));
    assert!(text.contains("event: done"));
    let chat_req = &gw.requests_to("POST", "/chat/stream")[0];
    assert_eq!(chat_req.body["message"], "hi");
    assert_eq!(chat_req.header("x-hermes-session-key"), Some("web-ui"));

    test_db.teardown().await;
}
