//! One shared database, ownership enforced: the ownership map (`hermes_kit::ownership`), the
//! per-service Postgres roles of migration 0005 and the code's write statements agree; a
//! role-restricted pool can write only its own tables; `/internal/*` accepts only the service
//! token; the derived-data workers recompute what other domains used to write directly.

use std::{collections::BTreeSet, path::Path, time::Duration};

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Method, Request, StatusCode, header},
};
use hermes_domain::{
    internal::{GoalInput, InternalEvent},
    todos::{CreateTaskRequest, CreateTimeSessionRequest},
};
use hermes_kit::{
    Service,
    ownership::{
        AUTH_TOUCH_COLUMNS, SYNC_REPLICATED_TABLES, TABLE_OWNERS, UNOWNED_TABLES, may_write,
        owner_of,
    },
};
use hermes_life_ops::{LifeOpsService, test_support::TestDb, workers};
use hermes_server::{AppState, RunMode, build_router, build_service_router};
use serde_json::{Value, json};
use tower::ServiceExt;
use uuid::Uuid;

async fn send(
    app: &Router,
    method: Method,
    uri: &str,
    headers: &[(&str, &str)],
    body: Option<Value>,
) -> (StatusCode, Value) {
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
    let bytes = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
    let body = serde_json::from_slice(&bytes)
        .unwrap_or_else(|_| json!({ "_raw": String::from_utf8_lossy(&bytes).to_string() }));
    (status, body)
}

fn sqlstate(err: &sqlx::Error) -> String {
    err.as_database_error()
        .and_then(|e| e.code())
        .map(|c| c.into_owned())
        .unwrap_or_default()
}

async fn public_tables(test_db: &TestDb) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT tablename::text FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename",
    )
    .fetch_all(&test_db.pool)
    .await
    .unwrap()
}

/// Every table has exactly one owner in the map (a new table without an entry fails here), and
/// the roles' grants are exactly what the map says: SELECT everywhere, INSERT/UPDATE/DELETE on owned
/// tables (+ sync's replicated tables), the auth middleware's "last used" columns for everybody.
#[tokio::test]
async fn every_table_has_one_owner_and_role_grants_match_the_map() {
    let test_db = TestDb::new().await;
    let tables = public_tables(&test_db).await;

    for table in &tables {
        if UNOWNED_TABLES.contains(&table.as_str()) {
            continue;
        }
        assert!(
            owner_of(table).is_some(),
            "table `{table}` has no owner: add it to hermes_kit::ownership::TABLE_OWNERS and grant \
             INSERT/UPDATE/DELETE on it to the owner's role in its migration"
        );
    }
    for (table, _) in TABLE_OWNERS {
        assert!(
            tables.iter().any(|t| t == table),
            "ownership map lists `{table}`, which doesn't exist"
        );
    }

    for svc in Service::ALL {
        let role = svc.db_role();
        let exists: bool =
            sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = $1)")
                .bind(&role)
                .fetch_one(&test_db.pool)
                .await
                .unwrap();
        assert!(exists, "migration 0005 must create role {role}");
        let can_login: bool =
            sqlx::query_scalar("SELECT rolcanlogin FROM pg_roles WHERE rolname = $1")
                .bind(&role)
                .fetch_one(&test_db.pool)
                .await
                .unwrap();
        assert!(!can_login, "{role} must be NOLOGIN");

        for table in tables
            .iter()
            .filter(|t| !UNOWNED_TABLES.contains(&t.as_str()))
        {
            let qualified = format!("public.{table}");
            let select: bool = sqlx::query_scalar("SELECT has_table_privilege($1, $2, 'SELECT')")
                .bind(&role)
                .bind(&qualified)
                .fetch_one(&test_db.pool)
                .await
                .unwrap();
            assert!(select, "{role} must read {table}");
            for privilege in ["INSERT", "UPDATE", "DELETE"] {
                let granted: bool = sqlx::query_scalar("SELECT has_table_privilege($1, $2, $3)")
                    .bind(&role)
                    .bind(&qualified)
                    .bind(privilege)
                    .fetch_one(&test_db.pool)
                    .await
                    .unwrap();
                assert_eq!(
                    granted,
                    may_write(svc, table),
                    "{role} {privilege} on {table}: grant and ownership map disagree"
                );
            }
        }

        for (table, columns) in AUTH_TOUCH_COLUMNS {
            for column in *columns {
                let granted: bool =
                    sqlx::query_scalar("SELECT has_column_privilege($1, $2, $3, 'UPDATE')")
                        .bind(&role)
                        .bind(format!("public.{table}"))
                        .bind(*column)
                        .fetch_one(&test_db.pool)
                        .await
                        .unwrap();
                assert!(granted, "{role} must stamp {table}.{column}");
            }
            if svc != Service::Platform {
                let revoke: bool = sqlx::query_scalar(
                    "SELECT has_column_privilege($1, $2, 'revoked_at', 'UPDATE')",
                )
                .bind(&role)
                .bind(format!("public.{table}"))
                .fetch_one(&test_db.pool)
                .await
                .unwrap();
                assert!(!revoke, "{role} must not revoke credentials ({table})");
            }
        }
    }

    // Serial sequences follow their table's owner (sync reads `currval` of server_seq).
    for svc in Service::ALL {
        let usage: bool = sqlx::query_scalar(
            "SELECT has_sequence_privilege($1, pg_get_serial_sequence('sync_change_log', 'server_seq'), 'USAGE')",
        )
        .bind(svc.db_role())
        .fetch_one(&test_db.pool)
        .await
        .unwrap();
        assert_eq!(
            usage,
            svc == Service::Sync,
            "{svc}: sync_change_log sequence"
        );
    }

    // The connecting user can switch to every role.
    for svc in Service::ALL {
        let member: bool = sqlx::query_scalar("SELECT pg_has_role(current_user, $1, 'MEMBER')")
            .bind(svc.db_role())
            .fetch_one(&test_db.pool)
            .await
            .unwrap();
        assert!(member);
    }
    test_db.teardown().await;
}

/// Through a role-restricted pool (what each split service runs on), owned writes succeed (and
/// still land in the mobile change log through the SECURITY DEFINER trigger), cross-domain writes
/// fail with `permission denied`, reads work everywhere.
#[tokio::test]
async fn a_role_restricted_pool_writes_only_owned_tables() {
    let test_db = TestDb::new().await;
    let goal_id: Uuid = sqlx::query_scalar(
        "INSERT INTO goals (id, year, pillar, title) VALUES ($1, 2026, 'career', 'Ship v2') RETURNING id",
    )
    .bind(Uuid::now_v7())
    .fetch_one(&test_db.pool)
    .await
    .unwrap();
    let log_before: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sync_change_log")
        .fetch_one(&test_db.pool)
        .await
        .unwrap();

    let todos = test_db.pool_as("svc_todos").await;
    let me: String = sqlx::query_scalar("SELECT current_user::text")
        .fetch_one(&todos)
        .await
        .unwrap();
    assert_eq!(me, "svc_todos");

    // Owned write (and the trigger's append to sync_change_log, a table todos can't write).
    sqlx::query("INSERT INTO tasks (id, title, goal_id) VALUES ($1, 'owned write', $2)")
        .bind(Uuid::now_v7())
        .bind(goal_id)
        .execute(&todos)
        .await
        .expect("todos writes its own table");
    let log_after: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sync_change_log")
        .fetch_one(&test_db.pool)
        .await
        .unwrap();
    assert_eq!(
        log_after,
        log_before + 1,
        "the sync trigger still records the change"
    );

    // Cross-domain writes are refused by Postgres.
    let err = sqlx::query("UPDATE goals SET progress_pct = 99 WHERE id = $1")
        .bind(goal_id)
        .execute(&todos)
        .await
        .expect_err("todos must not write goals");
    assert_eq!(sqlstate(&err), "42501", "{err}");
    assert!(err.to_string().contains("permission denied"), "{err}");
    let err = sqlx::query(
        "INSERT INTO sync_change_log (entity_table, entity_id, op) VALUES ('tasks', 'x', 'delete')",
    )
    .execute(&todos)
    .await
    .expect_err("todos must not write the sync log directly");
    assert_eq!(sqlstate(&err), "42501");
    // Reads work everywhere.
    let goals: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM goals")
        .fetch_one(&todos)
        .await
        .unwrap();
    assert_eq!(goals, 1);
    // The auth middleware's stamp, but nothing else on credentials.
    sqlx::query("UPDATE api_tokens SET last_used_at = NOW(), updated_at = NOW() WHERE id = $1")
        .bind(Uuid::now_v7())
        .execute(&todos)
        .await
        .expect("every service may stamp last_used_at");
    let err = sqlx::query("UPDATE api_tokens SET revoked_at = NOW() WHERE id = $1")
        .bind(Uuid::now_v7())
        .execute(&todos)
        .await
        .expect_err("only the platform revokes tokens");
    assert_eq!(sqlstate(&err), "42501");

    // sync: the replicated tables and its own log (server_seq still assigned by the trigger).
    let sync = test_db.pool_as("svc_sync").await;
    sqlx::query(
        "INSERT INTO sync_change_log (entity_table, entity_id, op) VALUES ('tasks', 'gone', 'delete')",
    )
    .execute(&sync)
    .await
    .expect("sync writes its log");
    sqlx::query("INSERT INTO daily_checkins (log_date) VALUES ('2026-01-02')")
        .execute(&sync)
        .await
        .expect("sync writes replicated tables");
    let err = sqlx::query("DELETE FROM goals")
        .execute(&sync)
        .await
        .expect_err("sync must not write goals");
    assert_eq!(sqlstate(&err), "42501");

    // A real mobile push through the sync service's code on its role (replicated tables, the log's
    // currval, tombstones), followed by the derived-data events for the owners.
    let sync_svc = LifeOpsService::new(
        sync.clone(),
        None,
        hermes_life_ops::LifeOpsConfig::from_test_db(&test_db),
    );
    let mut internal_rx = sync_svc.internal.subscribe();
    let task_id = Uuid::now_v7();
    let push: hermes_domain::sync::SyncPushRequest = serde_json::from_value(json!({
        "client_id": "role-test-phone",
        "mutations": [
            {
                "entity_table": "tasks",
                "entity_id": task_id.to_string(),
                "op": "upsert",
                "payload": { "id": task_id, "title": "from the phone", "status": "todo" },
                "client_updated_at": "2026-11-29T10:00:00Z"
            },
            {
                "entity_table": "time_sessions",
                "entity_id": Uuid::now_v7().to_string(),
                "op": "upsert",
                "payload": { "task_id": task_id, "category": "deep_work", "timer_mode": "stopwatch",
                             "started_at": "2026-11-29T09:00:00Z", "ended_at": "2026-11-29T09:30:00Z",
                             "duration_seconds": 1800 },
                "client_updated_at": "2026-11-29T10:00:00Z"
            },
            {
                "entity_table": "daily_checkins",
                "entity_id": "2026-11-29",
                "op": "upsert",
                "payload": { "log_date": "2026-11-29", "highlight": "synced" },
                "client_updated_at": "2026-11-29T10:00:00Z"
            }
        ]
    }))
    .unwrap();
    let res = sync_svc
        .sync_push(push)
        .await
        .expect("sync push on svc_sync");
    assert_eq!(res.applied_count, 3);
    let mut kinds = BTreeSet::new();
    while let Ok(ev) = internal_rx.try_recv() {
        kinds.insert(match ev {
            InternalEvent::GoalInputsChanged { .. } => "goals",
            InternalEvent::StudyTimeChanged { .. } => "study_time",
            InternalEvent::DailyCheckinChanged { .. } => "checkin_notes",
        });
    }
    assert_eq!(
        kinds,
        BTreeSet::from(["checkin_notes", "goals", "study_time"]),
        "sync tells the owners what to recompute"
    );

    // The domain code itself: a courses process calling the todos code in-process (instead of
    // through the port) is stopped by the database.
    let courses_pool = test_db.pool_as("svc_courses").await;
    let courses = LifeOpsService::new(
        courses_pool.clone(),
        None,
        hermes_life_ops::LifeOpsConfig::from_test_db(&test_db),
    );
    let req: CreateTaskRequest = serde_json::from_value(json!({ "title": "smuggled" })).unwrap();
    let err = courses
        .create_task(req)
        .await
        .expect_err("a courses process can't write tasks");
    assert!(err.to_string().contains("permission denied"), "{err}");

    // Intelligence can't touch tasks either; the service token table is readable by all.
    let intel = test_db.pool_as("svc_intelligence").await;
    let err = sqlx::query("UPDATE tasks SET title = 'x'")
        .execute(&intel)
        .await
        .expect_err("intelligence must not write tasks");
    assert_eq!(sqlstate(&err), "42501");
    let token: String =
        sqlx::query_scalar("SELECT token FROM internal_service_secret WHERE id = 1")
            .fetch_one(&intel)
            .await
            .unwrap();
    assert!(token.starts_with("plm_svc_") && token.len() >= 72);

    for pool in [todos, sync, courses_pool, intel] {
        pool.close().await;
    }
    test_db.teardown().await;
}

/// The SQL write statements of each module target only tables its service may write. Modules map
/// to services by path; `kit/src/auth.rs` runs in every service and may only stamp the "last used"
/// columns; `sync.rs` has the replicated-tables exception (`may_write`). Test modules are skipped.
#[test]
fn write_statements_match_the_ownership_map() {
    let crates = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let mut owners: Vec<(String, Option<Service>)> = vec![
        ("life-ops/src/auth.rs".into(), Some(Service::Platform)),
        ("life-ops/src/sync.rs".into(), Some(Service::Sync)),
        ("life-ops/src/todos.rs".into(), Some(Service::Todos)),
        ("life-ops/src/routines.rs".into(), Some(Service::Routines)),
        ("life-ops/src/goals.rs".into(), Some(Service::Goals)),
        ("life-ops/src/courses.rs".into(), Some(Service::Courses)),
        ("life-ops/src/finance.rs".into(), Some(Service::Finance)),
        ("life-ops/src/finance/import.rs".into(), Some(Service::Finance)),
        ("life-ops/src/finance/ledger.rs".into(), Some(Service::Finance)),
        ("life-ops/src/finance/portfolio.rs".into(), Some(Service::Finance)),
        ("life-ops/src/finance/refresh.rs".into(), Some(Service::Finance)),
        // Pure finance helpers: no write statements.
        ("life-ops/src/finance/market.rs".into(), None),
        ("life-ops/src/finance/symbols.rs".into(), None),
        (
            "life-ops/src/dashboards.rs".into(),
            Some(Service::Dashboards),
        ),
        ("life-ops/src/servers.rs".into(), Some(Service::Servers)),
        ("life-ops/src/undo/todos.rs".into(), Some(Service::Todos)),
        (
            "life-ops/src/undo/routines.rs".into(),
            Some(Service::Routines),
        ),
        ("life-ops/src/undo/goals.rs".into(), Some(Service::Goals)),
        (
            "life-ops/src/undo/courses.rs".into(),
            Some(Service::Courses),
        ),
        (
            "life-ops/src/undo/finance.rs".into(),
            Some(Service::Finance),
        ),
        (
            "life-ops/src/undo/dashboards.rs".into(),
            Some(Service::Dashboards),
        ),
        (
            "life-ops/src/undo/servers.rs".into(),
            Some(Service::Servers),
        ),
        // Shared code: no write statements at all.
        ("life-ops/src/mcp_tools.rs".into(), None),
        ("life-ops/src/ports.rs".into(), None),
        ("life-ops/src/workers.rs".into(), None),
        ("life-ops/src/service.rs".into(), None),
        ("life-ops/src/undo/mod.rs".into(), None),
    ];
    for entry in std::fs::read_dir(crates.join("intelligence/src")).unwrap() {
        let path = entry.unwrap().path();
        let name = path.file_name().unwrap().to_string_lossy().to_string();
        owners.push((
            format!("intelligence/src/{name}"),
            Some(Service::Intelligence),
        ));
    }
    for dir in ["server/src", "server/src/routes"] {
        for entry in std::fs::read_dir(crates.join(dir)).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().is_some_and(|e| e == "rs") {
                let name = path.file_name().unwrap().to_string_lossy().to_string();
                owners.push((format!("{dir}/{name}"), None));
            }
        }
    }
    // Every finance submodule is classified too.
    for entry in std::fs::read_dir(crates.join("life-ops/src/finance")).unwrap() {
        let path = entry.unwrap().path();
        let name = path.file_name().unwrap().to_string_lossy().to_string();
        let rel = format!("life-ops/src/finance/{name}");
        assert!(
            owners.iter().any(|(p, _)| *p == rel),
            "classify {rel} in write_statements_match_the_ownership_map"
        );
    }
    // Every life-ops module is classified (a new one must be added above).
    for entry in std::fs::read_dir(crates.join("life-ops/src")).unwrap() {
        let path = entry.unwrap().path();
        if path.extension().is_some_and(|e| e == "rs") {
            let name = path.file_name().unwrap().to_string_lossy().to_string();
            let rel = format!("life-ops/src/{name}");
            let known = owners.iter().any(|(p, _)| *p == rel)
                || ["lib.rs", "config.rs", "test_support.rs"].contains(&name.as_str());
            assert!(
                known,
                "classify {rel} in write_statements_match_the_ownership_map"
            );
        }
    }

    let mut checked = 0;
    let mut violations = Vec::new();
    for (rel, owner) in &owners {
        let src = std::fs::read_to_string(crates.join(rel)).unwrap();
        for (table, statement) in write_targets(&src) {
            checked += 1;
            let ok = match owner {
                Some(svc) => may_write(*svc, &table),
                None => false,
            };
            if !ok {
                violations.push(format!(
                    "{rel}: {statement} (owner: {:?})",
                    owner_of(&table)
                ));
            }
        }
    }
    let auth_src = std::fs::read_to_string(crates.join("kit/src/auth.rs")).unwrap();
    for (table, statement) in write_targets(&auth_src) {
        checked += 1;
        let touch = AUTH_TOUCH_COLUMNS.iter().find(|(t, _)| *t == table);
        let only_touch_columns = statement.starts_with("UPDATE")
            && touch.is_some_and(|(_, cols)| {
                set_columns(&statement)
                    .iter()
                    .all(|c| cols.contains(&c.as_str()))
            });
        if !only_touch_columns {
            violations.push(format!("kit/src/auth.rs: {statement}"));
        }
    }
    assert!(checked > 100, "scanned only {checked} write statements");
    assert!(
        violations.is_empty(),
        "cross-domain writes (route them through the owner):\n{}",
        violations.join("\n")
    );
    assert!(
        SYNC_REPLICATED_TABLES
            .iter()
            .all(|t| may_write(Service::Sync, t))
    );
}

/// `(table, statement head)` of every `INSERT INTO t`, `UPDATE t`, `DELETE FROM t` in a source
/// file, ignoring comments and the `#[cfg(test)]` module. Dynamic table names are flagged.
fn write_targets(src: &str) -> Vec<(String, String)> {
    let code: String = src
        .split("#[cfg(test)]")
        .next()
        .unwrap_or_default()
        .lines()
        .filter(|l| !l.trim_start().starts_with("//"))
        .collect::<Vec<_>>()
        .join("\n");
    let mut out = Vec::new();
    for (keyword, skip) in [("INSERT INTO", 11), ("UPDATE", 6), ("DELETE FROM", 11)] {
        let mut from = 0;
        while let Some(pos) = code[from..].find(keyword) {
            let start = from + pos;
            from = start + skip;
            let before = code[..start].chars().last().unwrap_or(' ');
            if before.is_ascii_alphanumeric() || before == '_' {
                continue;
            }
            let rest = &code[start + skip..];
            let trimmed = rest.trim_start_matches([' ', '\t', '\n', '\\']);
            let table: String = trimmed
                .chars()
                .take_while(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == '_')
                .collect();
            if trimmed.starts_with('{') {
                out.push(("<dynamic>".to_string(), format!("{keyword} {{...}}")));
                continue;
            }
            // `DO UPDATE SET`, prose: no lower-case table name right after the keyword.
            if table.is_empty() {
                continue;
            }
            let statement: String = code[start..]
                .chars()
                .take(160)
                .collect::<String>()
                .replace(['\n', '\\'], " ");
            out.push((
                table,
                statement.split_whitespace().collect::<Vec<_>>().join(" "),
            ));
        }
    }
    out
}

/// Column names of an `UPDATE t SET a = ..., b = ... WHERE` statement head.
fn set_columns(statement: &str) -> Vec<String> {
    let Some(set) = statement.split(" SET ").nth(1) else {
        return Vec::new();
    };
    let set = set.split(" WHERE ").next().unwrap_or(set);
    set.split(',')
        .filter_map(|part| part.split('=').next())
        .map(|c| c.trim().to_string())
        .filter(|c| !c.is_empty())
        .collect()
}

/// `/internal/*` takes only `Authorization: Bearer <service token>`: nothing -> 401, a user
/// credential -> 403, a wrong service token -> 401. With the token, undo works; a service refuses
/// another domain's undo kind; `/api/*` accepts the token as a "service" identity.
#[tokio::test]
async fn internal_endpoints_accept_only_the_service_token() {
    let test_db = TestDb::new().await;
    let mut state = AppState::from_test_db(&test_db);
    let mut cfg = (*state.config).clone();
    cfg.life_ops_config.require_web_login = true;
    state.config = std::sync::Arc::new(cfg);
    let app = build_router(state.clone());

    let token: String =
        sqlx::query_scalar("SELECT token FROM internal_service_secret WHERE id = 1")
            .fetch_one(&test_db.pool)
            .await
            .unwrap();
    let bearer = format!("Bearer {token}");
    let pat = state
        .life_ops
        .create_pat(serde_json::from_value(json!({ "name": "phone" })).unwrap())
        .await
        .unwrap()
        .token;
    let pat_bearer = format!("Bearer {pat}");

    let task_req: CreateTaskRequest =
        serde_json::from_value(json!({ "title": "undo me" })).unwrap();
    let task = state.life_ops.create_task(task_req).await.unwrap();
    let undo =
        json!({ "undo_kind": "delete_created_task", "undo_payload": { "task_id": task.id } });

    let (status, body) = send(
        &app,
        Method::POST,
        "/internal/undo",
        &[],
        Some(undo.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "{body}");
    let (status, _) = send(
        &app,
        Method::POST,
        "/internal/undo",
        &[("authorization", pat_bearer.as_str())],
        Some(undo.clone()),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::FORBIDDEN,
        "a PAT is not a service token"
    );
    let (status, _) = send(
        &app,
        Method::POST,
        "/internal/undo",
        &[("cookie", "hermes_session=hermes_sess_abc")],
        Some(undo.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let wrong = format!("Bearer plm_svc_{}", "0".repeat(64));
    let (status, _) = send(
        &app,
        Method::POST,
        "/internal/undo",
        &[("authorization", wrong.as_str())],
        Some(undo.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    // A query-string token doesn't count on /internal/*.
    let (status, _) = send(
        &app,
        Method::POST,
        &format!("/internal/undo?token={token}"),
        &[],
        Some(undo.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    let (status, body) = send(
        &app,
        Method::POST,
        "/internal/undo",
        &[("authorization", bearer.as_str())],
        Some(undo.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let deleted: Option<chrono::DateTime<chrono::Utc>> =
        sqlx::query_scalar("SELECT deleted_at FROM tasks WHERE id = $1")
            .bind(task.id)
            .fetch_one(&test_db.pool)
            .await
            .unwrap();
    assert!(deleted.is_some(), "the undo deleted the created task");

    let (status, body) = send(
        &app,
        Method::POST,
        "/internal/nope",
        &[("authorization", bearer.as_str())],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["error"], "not_found");
    let (status, _) = send(&app, Method::GET, "/internal/nope", &[], None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "auth runs before routing");

    // A split service only applies its own domain's undo kinds / tools.
    let todos_app = build_service_router(
        Service::Todos,
        state.clone().with_mode(RunMode::Service(Service::Todos)),
    );
    let (status, body) = send(
        &todos_app,
        Method::POST,
        "/internal/undo",
        &[("authorization", bearer.as_str())],
        Some(json!({ "undo_kind": "delete_created_goal", "undo_payload": { "goal_id": Uuid::nil() } })),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{body}");
    assert!(body["message"].as_str().unwrap().contains("goals service"));
    let (status, body) = send(
        &todos_app,
        Method::POST,
        "/internal/mcp/tools",
        &[("authorization", bearer.as_str())],
        Some(json!({ "tool_name": "todos_list_tasks", "args": {}, "mode": "read" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(body["result"].is_array());
    assert!(body["mutation"].is_null());

    // `/api/*` with the service token: authenticated as a service (REQUIRE_WEB_LOGIN is on).
    let (status, _) = send(&app, Method::GET, "/api/tasks", &[], None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _) = send(
        &app,
        Method::GET,
        "/api/tasks",
        &[("authorization", bearer.as_str())],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, body) = send(
        &app,
        Method::GET,
        "/api/auth/verify",
        &[("authorization", bearer.as_str())],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["auth_type"], "service");
    let (status, _) = send(
        &app,
        Method::GET,
        "/api/tasks",
        &[("authorization", wrong.as_str())],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    drop(state);
    test_db.teardown().await;
}

async fn wait_for<F, Fut>(what: &str, mut check: F)
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = bool>,
{
    for _ in 0..100 {
        if check().await {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("timed out waiting for {what}");
}

/// The workers recompute what the domains used to write into each other's tables: study time from
/// time sessions (also sessions that arrived through sync, which the old increments never
/// counted), goal rollups from task changes, check-in notes from check-ins written elsewhere.
#[tokio::test]
async fn derived_data_workers_recompute_from_the_database() {
    let test_db = TestDb::new().await;
    let svc = LifeOpsService::from_test_db(&test_db);

    // --- study time ---
    let course_id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO courses (id, title, status) VALUES ($1, 'Distributed Systems', 'active')",
    )
    .bind(course_id)
    .execute(&test_db.pool)
    .await
    .unwrap();
    // A session written by mobile sync (no study-time increment ever happened for these).
    sqlx::query(
        "INSERT INTO time_sessions (id, course_id, category, started_at, ended_at, duration_seconds) \
         VALUES ($1, $2, 'learning', NOW() - INTERVAL '1 hour', NOW() - INTERVAL '30 minutes', 1800)",
    )
    .bind(Uuid::now_v7())
    .bind(course_id)
    .execute(&test_db.pool)
    .await
    .unwrap();
    let stored = |pool: sqlx::PgPool| async move {
        sqlx::query_scalar::<_, i64>("SELECT logged_study_seconds FROM courses WHERE id = $1")
            .bind(course_id)
            .fetch_one(&pool)
            .await
            .unwrap()
    };
    assert_eq!(stored(test_db.pool.clone()).await, 0);

    workers::spawn_study_time_worker(svc.clone());
    let pool = test_db.pool.clone();
    wait_for("the startup pass to count the synced session", || {
        let pool = pool.clone();
        async move { stored(pool).await == 1800 }
    })
    .await;

    // A session logged through the todos code: an event, then the worker.
    let session: CreateTimeSessionRequest = serde_json::from_value(json!({
        "course_id": course_id,
        "category": "learning",
        "timer_mode": "stopwatch",
        "duration_seconds": 600,
    }))
    .unwrap();
    let created = svc.create_time_session(session).await.unwrap();
    wait_for("StudyTimeChanged to add the new session", || {
        let pool = pool.clone();
        async move { stored(pool).await == 2400 }
    })
    .await;
    svc.delete_time_session(created.id).await.unwrap();
    wait_for("StudyTimeChanged to drop the deleted session", || {
        let pool = pool.clone();
        async move { stored(pool).await == 1800 }
    })
    .await;

    // --- goal rollups ---
    let goal_id = Uuid::now_v7();
    let project_id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO goals (id, year, pillar, title) VALUES ($1, 2026, 'career', 'Launch')",
    )
    .bind(goal_id)
    .execute(&test_db.pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO projects (id, name) VALUES ($1, 'Launch project')")
        .bind(project_id)
        .execute(&test_db.pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO goal_key_results (id, goal_id, title, metric_type, linked_entity_id) \
         VALUES ($1, $2, 'Ship the project', 'linked_project', $3)",
    )
    .bind(Uuid::now_v7())
    .bind(goal_id)
    .bind(project_id)
    .execute(&test_db.pool)
    .await
    .unwrap();
    workers::spawn_goal_rollup_worker(svc.clone());
    let progress = |pool: sqlx::PgPool| async move {
        sqlx::query_scalar::<_, rust_decimal::Decimal>(
            "SELECT progress_pct FROM goals WHERE id = $1",
        )
        .bind(goal_id)
        .fetch_one(&pool)
        .await
        .unwrap()
        .to_string()
    };
    for (title, status) in [("half", "done"), ("other half", "todo")] {
        let req: CreateTaskRequest = serde_json::from_value(
            json!({ "title": title, "project_id": project_id, "status": status }),
        )
        .unwrap();
        svc.create_task(req).await.unwrap();
    }
    wait_for(
        "GoalInputsChanged to recompute the goal (1 of 2 tasks done)",
        || {
            let pool = pool.clone();
            async move { progress(pool).await == "50.00" }
        },
    )
    .await;

    // Other emitters: `All` and explicit inputs go through the same worker.
    sqlx::query("UPDATE tasks SET status = 'done' WHERE project_id = $1")
        .bind(project_id)
        .execute(&test_db.pool)
        .await
        .unwrap();
    svc.emit_internal(InternalEvent::goal_inputs([GoalInput::All]));
    wait_for("GoalInputsChanged(All) to recompute every goal", || {
        let pool = pool.clone();
        async move { progress(pool).await == "100.00" }
    })
    .await;

    // --- check-in notes (a check-in written by sync, exported by the routines worker) ---
    workers::spawn_checkin_export_worker(svc.clone());
    sqlx::query("INSERT INTO daily_checkins (log_date, highlight) VALUES ('2026-03-04', 'synced from the phone')")
        .execute(&test_db.pool)
        .await
        .unwrap();
    svc.emit_internal(Some(InternalEvent::DailyCheckinChanged {
        dates: vec![chrono::NaiveDate::from_ymd_opt(2026, 3, 4).unwrap()],
    }));
    let note = test_db.second_brain_dir.join("Daily/2026-03-04.md");
    wait_for("the check-in note export", || {
        let note = note.clone();
        async move { note.exists() }
    })
    .await;
    assert!(
        std::fs::read_to_string(&note)
            .unwrap()
            .contains("synced from the phone")
    );

    drop(svc);
    test_db.teardown().await;
}

/// `write_targets` finds statements across Rust line continuations and ignores upserts' `DO UPDATE`.
#[test]
fn write_scanner_parses_statements() {
    let src = "let q = \"UPDATE tasks \\\n SET a = 1 WHERE id = $1\";\n// UPDATE goals SET x\n\
               \"INSERT INTO time_sessions (id) VALUES ($1) ON CONFLICT (id) DO UPDATE SET id = 1\"\n\
               \"DELETE FROM goals\" format!(\"UPDATE {table} SET\")";
    let found: BTreeSet<String> = write_targets(src).into_iter().map(|(t, _)| t).collect();
    assert_eq!(
        found,
        ["<dynamic>", "goals", "tasks", "time_sessions"]
            .into_iter()
            .map(String::from)
            .collect()
    );
    assert_eq!(
        set_columns("UPDATE api_tokens SET last_used_at = NOW(), updated_at = NOW() WHERE id = $1"),
        vec!["last_used_at", "updated_at"]
    );
}
