//! Regressions: mobile bootstrap paging, sync log commit order, and PATCH/sync-push semantics
//! for clearing nullable fields.

use std::collections::HashSet;
use std::time::Duration;

use chrono::{NaiveDate, TimeZone, Utc};
use hermes_domain::{
    id::new_uuid_v7,
    sync::{SyncMutationInput, SyncOp, SyncPushRequest},
    todos::{
        CreateProjectRequest, CreateTaskRequest, ProjectArea, ProjectStatus, TaskEnergyLevel,
        TaskStatus, UpdateProjectRequest, UpdateTaskRequest,
    },
};
use hermes_life_ops::{LifeOpsService, test_support::TestDb};
use serde_json::json;
use sqlx::{Connection, PgConnection, Row};

fn project_req(name: &str) -> CreateProjectRequest {
    CreateProjectRequest {
        name: name.to_string(),
        area: ProjectArea::Systems,
        goal_id: None,
        status: ProjectStatus::Active,
        color: "#F87C18".to_string(),
    }
}

fn mutation(
    table: &str,
    id: impl ToString,
    payload: serde_json::Value,
    ts_secs: i64,
) -> SyncMutationInput {
    SyncMutationInput {
        mutation_id: new_uuid_v7(),
        entity_table: table.to_string(),
        entity_id: id.to_string(),
        op: SyncOp::Upsert,
        payload,
        client_updated_at: Some(Utc.timestamp_opt(ts_secs, 0).unwrap()),
    }
}

async fn push(svc: &LifeOpsService, mutations: Vec<SyncMutationInput>) {
    let n = mutations.len();
    let res = svc
        .sync_push(SyncPushRequest {
            client_id: "regression-phone".to_string(),
            mutations,
        })
        .await
        .expect("sync_push");
    assert_eq!(res.applied_count, n, "every mutation must apply");
}

#[tokio::test]
async fn sync_bootstrap_larger_than_one_page_is_paged_without_losing_rows() {
    let test_db = TestDb::new().await;
    let svc = LifeOpsService::from_test_db(&test_db);

    let project = svc.create_project(project_req("Paging")).await.unwrap();
    let mut task_ids = Vec::new();
    for i in 0..5 {
        let task = svc
            .create_task(CreateTaskRequest {
                title: format!("Paged task {i}"),
                project_id: Some(project.id),
                status: TaskStatus::Todo,
                ..Default::default()
            })
            .await
            .unwrap();
        task_ids.push(task.id);
    }
    // Touch the project after its tasks, so its latest change is newer than theirs.
    svc.update_project(
        project.id,
        UpdateProjectRequest {
            name: Some("Paging (renamed)".to_string()),
            ..Default::default()
        },
    )
    .await
    .unwrap();

    let latest = svc.latest_server_seq().await.unwrap();

    // Fits in one page: the snapshot path, unchanged.
    let full = svc.sync_pull(0, 500).await.unwrap();
    assert!(!full.has_more);
    assert_eq!(full.next_seq, latest);
    let snapshot: HashSet<(String, String)> = full
        .changes
        .iter()
        .map(|c| (c.entity_table.clone(), c.entity_id.clone()))
        .collect();
    assert_eq!(
        snapshot.len(),
        8 + 1 + 5,
        "8 seeded phrases + project + 5 tasks"
    );

    // Doesn't fit (page size 4): every page must advance the cursor to its last row, and the
    // pages together must deliver everything the snapshot holds.
    let mut cursor = 0;
    let mut order: Vec<(String, String)> = Vec::new();
    for page_no in 0.. {
        assert!(page_no < 100, "pagination must terminate");
        let page = svc.sync_pull(cursor, 4).await.unwrap();
        assert!(page.changes.len() <= 4);
        order.extend(
            page.changes
                .iter()
                .map(|c| (c.entity_table.clone(), c.entity_id.clone())),
        );
        if !page.has_more {
            assert_eq!(page.latest_server_seq, latest);
            break;
        }
        let last_seq = page.changes.last().expect("non-empty page").server_seq;
        assert_eq!(page.next_seq, last_seq, "next_seq = last returned seq");
        assert!(page.next_seq > cursor, "cursor must advance");
        cursor = page.next_seq;
    }

    let delivered: HashSet<(String, String)> = order.iter().cloned().collect();
    for entity in &snapshot {
        assert!(delivered.contains(entity), "row lost by paging: {entity:?}");
    }

    // The phone enforces foreign keys: every task must arrive after its project.
    let project_pos = order
        .iter()
        .position(|(t, id)| t == "projects" && *id == project.id.to_string())
        .expect("project delivered");
    for task_id in &task_ids {
        let task_pos = order
            .iter()
            .position(|(t, id)| t == "tasks" && *id == task_id.to_string())
            .expect("task delivered");
        assert!(
            task_pos > project_pos,
            "task {task_id} delivered before its project"
        );
    }

    test_db.teardown().await;
}

#[tokio::test]
async fn sync_log_seq_follows_commit_order_under_concurrent_writers() {
    let test_db = TestDb::new().await;
    let svc = LifeOpsService::from_test_db(&test_db);
    let opts = test_db.pool.connect_options();
    let mut conn_a = PgConnection::connect_with(&opts).await.unwrap();
    let mut conn_b = PgConnection::connect_with(&opts).await.unwrap();

    let before = svc.latest_server_seq().await.unwrap();

    // Writer A logs a change (drawing a seq) but hasn't committed yet.
    let a_id = new_uuid_v7();
    let mut tx_a = conn_a.begin().await.unwrap();
    sqlx::query("INSERT INTO tasks (id, title) VALUES ($1, 'Writer A')")
        .bind(a_id)
        .execute(&mut *tx_a)
        .await
        .unwrap();

    // Writer B starts afterwards and would commit first.
    let b_id = new_uuid_v7();
    let writer_b = tokio::spawn(async move {
        sqlx::query("INSERT INTO tasks (id, title) VALUES ($1, 'Writer B')")
            .bind(b_id)
            .execute(&mut conn_b)
            .await
            .unwrap();
        conn_b
    });

    tokio::time::sleep(Duration::from_millis(500)).await;
    // B must wait for A. Otherwise B's higher seq would be visible while A's lower one isn't,
    // and a pull right now would move the phone's cursor past A's change for good.
    assert!(
        !writer_b.is_finished(),
        "writer B must wait for writer A's commit"
    );
    let mid = svc.sync_pull(before, 100).await.unwrap();
    assert!(mid.changes.is_empty(), "nothing is committed yet");

    tx_a.commit().await.unwrap();
    let _conn_b = tokio::time::timeout(Duration::from_secs(10), writer_b)
        .await
        .expect("writer B finishes once A commits")
        .unwrap();

    let after = svc.sync_pull(before, 100).await.unwrap();
    let seen: Vec<(i64, String)> = after
        .changes
        .iter()
        .map(|c| (c.server_seq, c.entity_id.clone()))
        .collect();
    assert_eq!(seen.len(), 2);
    assert_eq!(
        seen[0].1,
        a_id.to_string(),
        "A committed first, so it has the lower seq"
    );
    assert_eq!(seen[1].1, b_id.to_string());
    assert!(seen[0].0 < seen[1].0);

    test_db.teardown().await;
}

#[tokio::test]
async fn update_task_explicit_null_clears_and_absent_keeps() {
    let test_db = TestDb::new().await;
    let svc = LifeOpsService::from_test_db(&test_db);

    let project = svc.create_project(project_req("Clearing")).await.unwrap();
    let parent = svc
        .create_task(CreateTaskRequest {
            title: "Parent".to_string(),
            ..Default::default()
        })
        .await
        .unwrap();
    let due = Utc.with_ymd_and_hms(2026, 12, 1, 12, 0, 0).unwrap();
    let scheduled = NaiveDate::from_ymd_opt(2026, 11, 30).unwrap();
    let task = svc
        .create_task(CreateTaskRequest {
            title: "Child".to_string(),
            project_id: Some(project.id),
            parent_task_id: Some(parent.id),
            vault_note_path: Some("Projects/child.md".to_string()),
            scheduled_date: Some(scheduled),
            due_date: Some(due),
            estimated_minutes: Some(30),
            energy_level: Some(TaskEnergyLevel::Deep),
            recurrence_rule: Some("FREQ=WEEKLY".to_string()),
            ..Default::default()
        })
        .await
        .unwrap();

    // Absent keys leave every field alone.
    let rename: UpdateTaskRequest = serde_json::from_value(json!({ "title": "Child v2" })).unwrap();
    let kept = svc.update_task(task.id, rename).await.unwrap();
    assert_eq!(kept.title, "Child v2");
    assert_eq!(kept.project_id, Some(project.id));
    assert_eq!(kept.parent_task_id, Some(parent.id));
    assert_eq!(kept.vault_note_path.as_deref(), Some("Projects/child.md"));
    assert_eq!(kept.scheduled_date, Some(scheduled));
    assert_eq!(kept.due_date, Some(due));
    assert_eq!(kept.estimated_minutes, Some(30));
    assert_eq!(kept.energy_level, Some(TaskEnergyLevel::Deep));
    assert_eq!(kept.recurrence_rule.as_deref(), Some("FREQ=WEEKLY"));

    // Explicit nulls clear them, as the web task inspector sends; `null` on a non-nullable
    // column (title) still means "unchanged".
    let clear: UpdateTaskRequest = serde_json::from_value(json!({
        "title": null,
        "project_id": null,
        "parent_task_id": null,
        "vault_note_path": null,
        "scheduled_date": null,
        "due_date": null,
        "estimated_minutes": null,
        "energy_level": null,
        "recurrence_rule": null,
    }))
    .unwrap();
    let cleared = svc.update_task(task.id, clear).await.unwrap();
    assert_eq!(cleared.title, "Child v2");
    assert_eq!(cleared.project_id, None);
    assert_eq!(cleared.parent_task_id, None);
    assert_eq!(cleared.vault_note_path, None);
    assert_eq!(cleared.scheduled_date, None);
    assert_eq!(cleared.due_date, None);
    assert_eq!(cleared.estimated_minutes, None);
    assert_eq!(cleared.energy_level, None);
    assert_eq!(cleared.recurrence_rule, None);

    // And they can be set again.
    let reset: UpdateTaskRequest =
        serde_json::from_value(json!({ "project_id": project.id, "due_at": due })).unwrap();
    let reset = svc.update_task(task.id, reset).await.unwrap();
    assert_eq!(reset.project_id, Some(project.id));
    assert_eq!(reset.due_date, Some(due));

    test_db.teardown().await;
}

#[tokio::test]
async fn sync_push_explicit_null_clears_task_and_routine_log_fields() {
    let test_db = TestDb::new().await;
    let svc = LifeOpsService::from_test_db(&test_db);

    let project_id = new_uuid_v7();
    let task_id = new_uuid_v7();
    let routine_id = new_uuid_v7();
    let item_id = new_uuid_v7();
    let log_id = new_uuid_v7();
    let t0 = 1_790_000_000;

    // Phone creates everything, task completed with dates/estimate/energy set.
    push(
        &svc,
        vec![
            mutation(
                "projects",
                project_id,
                json!({ "name": "Phone project" }),
                t0,
            ),
            mutation(
                "tasks",
                task_id,
                json!({
                    "title": "Phone task",
                    "status": "done",
                    "completed_at": "2026-11-29T10:00:00Z",
                    "project_id": project_id,
                    "scheduled_date": "2026-11-29",
                    "due_date": "2026-11-30T12:00:00Z",
                    "estimated_minutes": 25,
                    "energy_level": "deep",
                    "vault_note_path": "Inbox/phone.md"
                }),
                t0,
            ),
            mutation(
                "routines",
                routine_id,
                json!({ "name": "Morning", "time_slot": "morning" }),
                t0,
            ),
            mutation(
                "routine_items",
                item_id,
                json!({ "routine_id": routine_id, "title": "Pushups", "tracking_type": "numeric" }),
                t0,
            ),
            mutation(
                "routine_logs",
                log_id,
                json!({
                    "routine_item_id": item_id,
                    "log_date": "2026-11-29",
                    "status": "completed",
                    "numeric_value": 20,
                    "completed_at": "2026-11-29T07:00:00Z"
                }),
                t0,
            ),
        ],
    )
    .await;

    let task = svc.get_task(task_id).await.unwrap();
    assert!(task.completed_at.is_some());
    assert_eq!(task.project_id, Some(project_id));

    // Phone reopens the task and clears its fields: the outbox sends the whole row with nulls.
    push(
        &svc,
        vec![
            mutation(
                "tasks",
                task_id,
                json!({
                    "title": "Phone task",
                    "status": "todo",
                    "completed_at": null,
                    "project_id": null,
                    "scheduled_date": null,
                    "due_date": null,
                    "estimated_minutes": null,
                    "energy_level": null,
                    // The phone doesn't refresh this column on re-pull, so its null may be stale:
                    // it must not wipe the server's value.
                    "vault_note_path": null
                }),
                t0 + 60,
            ),
            mutation(
                "routine_logs",
                log_id,
                json!({
                    "routine_item_id": item_id,
                    "log_date": "2026-11-29",
                    "status": "skipped",
                    "numeric_value": null,
                    "completed_at": null
                }),
                t0 + 60,
            ),
        ],
    )
    .await;

    let task = svc.get_task(task_id).await.unwrap();
    assert_eq!(task.status, TaskStatus::Todo);
    assert_eq!(task.completed_at, None);
    assert_eq!(task.project_id, None);
    assert_eq!(task.scheduled_date, None);
    assert_eq!(task.due_date, None);
    assert_eq!(task.estimated_minutes, None);
    assert_eq!(task.energy_level, None);
    assert_eq!(task.vault_note_path.as_deref(), Some("Inbox/phone.md"));

    let log =
        sqlx::query("SELECT status, numeric_value, completed_at FROM routine_logs WHERE id = $1")
            .bind(log_id)
            .fetch_one(&test_db.pool)
            .await
            .unwrap();
    assert_eq!(log.get::<String, _>("status"), "skipped");
    assert!(
        log.get::<Option<rust_decimal::Decimal>, _>("numeric_value")
            .is_none()
    );
    assert!(
        log.get::<Option<chrono::DateTime<Utc>>, _>("completed_at")
            .is_none()
    );

    // Keys absent from a partial payload leave the columns alone.
    push(
        &svc,
        vec![
            mutation(
                "tasks",
                task_id,
                json!({ "due_date": "2026-12-24T12:00:00Z", "project_id": project_id }),
                t0 + 120,
            ),
            mutation(
                "tasks",
                task_id,
                json!({ "title": "Phone task v2" }),
                t0 + 180,
            ),
        ],
    )
    .await;
    let task = svc.get_task(task_id).await.unwrap();
    assert_eq!(task.title, "Phone task v2");
    assert_eq!(task.project_id, Some(project_id));
    assert_eq!(
        task.due_date,
        Some(Utc.with_ymd_and_hms(2026, 12, 24, 12, 0, 0).unwrap())
    );

    test_db.teardown().await;
}
