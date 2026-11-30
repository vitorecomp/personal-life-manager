//! The split stack in one test process: todos, courses, goals and intelligence each listen on their
//! own port, run on their own database role (`SET ROLE svc_<name>`) and reach each other only
//! through ports over HTTP with the service token, exactly as `server serve <service>` does:
//! - an MCP tool of one domain that mutates another (courses' "spawn lab todo" creates a todos
//!   task) and its undo, routed to the owner of the undo kind;
//! - a course quiz (courses) creating its Hermes session (intelligence);
//! - knight prompt context read through the goals/todos ports;
//! - with Redis: study time and goal rollups recomputed by the owners' workers after a time
//!   session / task is written in the todos service.

use std::{collections::HashMap, time::Duration};

use hermes_domain::hermes::McpAutonomyTier;
use hermes_intelligence::{
    IntelligenceService,
    mcp::{McpCallContext, McpToolExecutionOutcome},
};
use hermes_kit::{
    InternalBus, Service, ServiceClient, ServiceToken, internal::default_http_client,
};
use hermes_life_ops::{LifeOpsService, ports::Remotes, test_support::TestDb};
use hermes_server::{AppState, Role, RunMode, ServerConfig, ServiceTopology, build_service_router};
use serde_json::{Value, json};
use uuid::Uuid;

const SERVICES: [Service; 4] = [
    Service::Todos,
    Service::Courses,
    Service::Goals,
    Service::Intelligence,
];

async fn redis_client() -> Option<redis::Client> {
    let url = hermes_kit::config::env_trimmed("REDIS_URL")?;
    let client = redis::Client::open(url.as_str()).ok()?;
    match tokio::time::timeout(
        Duration::from_secs(2),
        client.get_multiplexed_async_connection(),
    )
    .await
    {
        Ok(Ok(_)) => Some(client),
        _ => None,
    }
}

async fn wait_for<F, Fut>(what: &str, mut check: F)
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = bool>,
{
    for _ in 0..150 {
        if check().await {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("timed out waiting for {what}");
}

#[tokio::test]
async fn split_services_reach_each_other_over_http_under_their_roles() {
    let test_db = TestDb::new().await;
    let db_url = test_db.database_url();
    let token = ServiceToken::from_database(test_db.pool.clone());
    let http = default_http_client();
    let redis = redis_client().await;
    let internal_channel = format!("hermes:internal:split_test_{}", Uuid::now_v7().simple());

    let mut listeners = HashMap::new();
    let mut urls = HashMap::new();
    for svc in SERVICES {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        urls.insert(svc, format!("http://{}", listener.local_addr().unwrap()));
        listeners.insert(svc, listener);
    }

    let mut states = HashMap::new();
    let mut servers = Vec::new();
    for svc in SERVICES {
        let role = svc.db_role();
        let pool = hermes_kit::config::connect_pool_as(&db_url, 4, Some(&role))
            .await
            .unwrap();
        let config = ServerConfig::from_test_db(&test_db, None);
        let roles: Vec<Role> = svc
            .roles()
            .iter()
            .copied()
            .filter(|r| r.needs_internal_events())
            .collect();
        let internal = match &redis {
            Some(client) => {
                InternalBus::redis(client.clone(), internal_channel.clone(), !roles.is_empty())
            }
            None => InternalBus::local(),
        };
        let remotes = Remotes::from_clients(
            SERVICES
                .into_iter()
                .filter(|s| *s != svc)
                .map(|s| ServiceClient::new(s, urls[&s].clone(), token.clone(), http.clone())),
        );
        let life_ops = LifeOpsService::new(pool, None, config.life_ops_config.clone())
            .with_internal_bus(internal)
            .with_remotes(remotes);
        let intelligence = IntelligenceService::new(
            life_ops.clone(),
            Some(config.hermes_gateway_url.clone()),
            None,
        );
        let mut state = AppState::new(config, life_ops, intelligence)
            .with_mode(RunMode::Service(svc))
            .with_service_token(token.clone());
        state.db_role = Some(role);
        if redis.is_some() {
            state.start_background(&roles).await.unwrap();
        }
        let app = build_service_router(svc, state.clone());
        let listener = listeners.remove(&svc).unwrap();
        servers.push(tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        }));
        states.insert(svc, state);
    }
    let intel = states[&Service::Intelligence].intelligence.clone();
    let client =
        |svc: Service| ServiceClient::new(svc, urls[&svc].clone(), token.clone(), http.clone());

    // Each process really runs as its role.
    for svc in SERVICES {
        let me: String = sqlx::query_scalar("SELECT current_user::text")
            .fetch_one(&states[&svc].life_ops.pool)
            .await
            .unwrap();
        assert_eq!(me, svc.db_role());
    }

    // Fixtures (as the migrator / an operator would have them).
    let course_id = Uuid::now_v7();
    sqlx::query("INSERT INTO courses (id, title, status) VALUES ($1, 'Raft in Rust', 'active')")
        .bind(course_id)
        .execute(&test_db.pool)
        .await
        .unwrap();
    let goal_id = Uuid::now_v7();
    let project_id = Uuid::now_v7();
    sqlx::query("INSERT INTO goals (id, year, pillar, title, status) VALUES ($1, 2026, 'career', 'Ship Raft', 'in_progress')")
        .bind(goal_id)
        .execute(&test_db.pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO projects (id, name) VALUES ($1, 'Raft')")
        .bind(project_id)
        .execute(&test_db.pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO goal_key_results (id, goal_id, title, metric_type, linked_entity_id) \
         VALUES ($1, $2, 'Raft project done', 'linked_project', $3)",
    )
    .bind(Uuid::now_v7())
    .bind(goal_id)
    .bind(project_id)
    .execute(&test_db.pool)
    .await
    .unwrap();

    // 1. MCP: a courses tool that creates a todos task (intelligence -> courses -> todos).
    let outcome = intel
        .execute_mcp_tool_with_autonomy(
            "courses_spawn_lab_todo",
            json!({ "course_id": course_id, "title": "Implement leader election" }),
            McpCallContext::direct("split-test"),
        )
        .await
        .expect("cross-domain MCP tool");
    let McpToolExecutionOutcome::ExecutedWithUndo {
        undo_action,
        result,
        autonomy_tier,
        ..
    } = outcome
    else {
        panic!("expected an undoable mutation");
    };
    assert_eq!(autonomy_tier, McpAutonomyTier::ImmediateUndo);
    assert_eq!(undo_action.undo_kind, "delete_created_task");
    let task_id: Uuid = serde_json::from_value(result["id"].clone()).unwrap();
    let (task_course, deleted): (Option<Uuid>, Option<chrono::DateTime<chrono::Utc>>) =
        sqlx::query_as("SELECT course_id, deleted_at FROM tasks WHERE id = $1")
            .bind(task_id)
            .fetch_one(&test_db.pool)
            .await
            .unwrap();
    assert_eq!(task_course, Some(course_id));
    assert!(deleted.is_none());

    // ...and its undo, applied by the owner of the undo kind (todos), not by courses.
    intel
        .undo_mcp_action(undo_action.id)
        .await
        .expect("cross-domain undo");
    let deleted: Option<chrono::DateTime<chrono::Utc>> =
        sqlx::query_scalar("SELECT deleted_at FROM tasks WHERE id = $1")
            .bind(task_id)
            .fetch_one(&test_db.pool)
            .await
            .unwrap();
    assert!(
        deleted.is_some(),
        "undo deleted the task in the todos service"
    );

    // A READ tool runs in its owner too (goal reads recompute rollups: only goals may write them).
    let outcome = intel
        .execute_mcp_tool_with_autonomy(
            "goals_list",
            json!({}),
            McpCallContext::direct("split-test"),
        )
        .await
        .expect("goals_list over HTTP");
    let McpToolExecutionOutcome::ExecutedRead { result, .. } = outcome else {
        panic!("expected a read");
    };
    assert!(
        result
            .as_array()
            .unwrap()
            .iter()
            .any(|g| g["title"] == "Ship Raft"),
        "{result}"
    );
    // Domain errors cross the boundary unchanged.
    let err = intel
        .execute_mcp_tool_with_autonomy(
            "todos_get_task",
            json!({ "task_id": Uuid::now_v7() }),
            McpCallContext::direct("split-test"),
        )
        .await
        .expect_err("unknown task");
    assert_eq!(err.status_code(), 404, "{err}");

    // 2. A course quiz (courses) opens a Hermes session (intelligence).
    let quiz: Value = client(Service::Courses)
        .post(&format!("/api/courses/{course_id}/quiz"), &json!({}))
        .await
        .expect("course quiz");
    let session_key = quiz["session_key"].as_str().unwrap().to_string();
    let origin: String =
        sqlx::query_scalar("SELECT origin FROM hermes_sessions_index WHERE session_key = $1")
            .bind(&session_key)
            .fetch_one(&test_db.pool)
            .await
            .unwrap();
    assert_eq!(origin, "hermes_view");

    // 3. Knight prompt context through the goals/todos ports.
    let prompt = intel.render_soul_prompt("{{active_goals}}").await.unwrap();
    assert!(prompt.contains("Ship Raft"), "{prompt}");

    if redis.is_some() {
        // 4. Study time: a session written in todos, recomputed by the courses worker.
        let _: Value = client(Service::Todos)
            .post(
                "/api/time/sessions",
                &json!({ "course_id": course_id, "category": "learning", "duration_seconds": 900 }),
            )
            .await
            .expect("time session");
        let pool = test_db.pool.clone();
        wait_for(
            "courses.logged_study_seconds from the courses worker",
            || {
                let pool = pool.clone();
                async move {
                    sqlx::query_scalar::<_, i64>(
                        "SELECT logged_study_seconds FROM courses WHERE id = $1",
                    )
                    .bind(course_id)
                    .fetch_one(&pool)
                    .await
                    .unwrap()
                        == 900
                }
            },
        )
        .await;

        // 5. Goal rollup: a done task in todos, recomputed by the goals worker.
        let _: Value = client(Service::Todos)
            .post(
                "/api/tasks",
                &json!({ "title": "Raft done", "project_id": project_id, "status": "done" }),
            )
            .await
            .expect("task");
        wait_for("goals.progress_pct from the goals worker", || {
            let pool = pool.clone();
            async move {
                sqlx::query_scalar::<_, rust_decimal::Decimal>(
                    "SELECT progress_pct FROM goals WHERE id = $1",
                )
                .bind(goal_id)
                .fetch_one(&pool)
                .await
                .unwrap()
                .to_string()
                    == "100.00"
            }
        })
        .await;
    } else {
        eprintln!("REDIS_URL unset or unreachable: skipping the cross-process worker checks");
    }

    for server in servers {
        server.abort();
    }
    for (_, state) in states {
        state.life_ops.pool.close().await;
    }
    test_db.teardown().await;
}
