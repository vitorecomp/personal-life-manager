//! Regressions: caller-supplied MCP policies can't loosen the approval tiers, Knight `AUTO` keeps
//! shell/SQL widgets behind approval, and approve/reject/undo apply at most once.

use hermes_domain::{ApprovalStatus, McpAutonomyTier, ResolveMcpApprovalRequest};
use hermes_intelligence::{
    IntelligenceService, McpCallContext, McpToolExecutionOutcome, evaluate_effective_autonomy_tier,
    mcp_tool_catalog,
};
use hermes_life_ops::test_support::TestDb;
use serde_json::{Value, json};
use uuid::Uuid;

fn tier(tool: &str, args: Value, ctx: &McpCallContext) -> Result<McpAutonomyTier, u16> {
    let catalog = mcp_tool_catalog();
    let spec = catalog
        .iter()
        .find(|t| t.name == tool)
        .expect("tool in catalog");
    evaluate_effective_autonomy_tier(spec, &args, ctx).map_err(|e| e.status_code())
}

fn requested(policy: Value) -> McpCallContext {
    McpCallContext {
        requested_policy: Some(policy),
        ..McpCallContext::direct("sess_policy")
    }
}

fn knight(policy: Value) -> McpCallContext {
    McpCallContext {
        knight_policy: Some(policy),
        ..McpCallContext::direct("sess_knight")
    }
}

#[test]
fn requested_policy_only_tightens() {
    let direct = McpCallContext::direct("sess_policy");
    assert_eq!(
        tier("dashboards_delete", json!({}), &direct),
        Ok(McpAutonomyTier::RequireApproval)
    );

    // "AUTO" from a caller must not downgrade REQUIRE_APPROVAL tools (it used to, via
    // `/api/mcp/call` `tools_policy` and `/mcp` `tools/call` params).
    for policy in [
        json!("AUTO"),
        json!({ "*": "AUTO" }),
        json!({ "dashboards_delete": "AUTO" }),
    ] {
        assert_eq!(
            tier("dashboards_delete", json!({}), &requested(policy.clone())),
            Ok(McpAutonomyTier::RequireApproval),
            "{policy}"
        );
    }
    for policy in [json!("AUTO"), json!({ "servers.*": "AUTO" })] {
        assert_eq!(
            tier("servers_delete", json!({}), &requested(policy.clone())),
            Ok(McpAutonomyTier::RequireApproval),
            "{policy}"
        );
    }
    assert_eq!(
        tier("todos_create_task", json!({}), &requested(json!("AUTO"))),
        Ok(McpAutonomyTier::ImmediateUndo)
    );

    // Stricter requests are honoured.
    assert_eq!(
        tier("todos_create_task", json!({}), &requested(json!("APPROVE"))),
        Ok(McpAutonomyTier::RequireApproval)
    );
    assert_eq!(
        tier("todos_create_task", json!({}), &requested(json!("READ"))),
        Err(403)
    );
    assert_eq!(
        tier(
            "todos_create_task",
            json!({}),
            &requested(json!({ "goals.*": "AUTO" }))
        ),
        Err(403),
        "a policy that doesn't authorize the tool forbids it"
    );
    assert_eq!(
        tier("todos_list_tasks", json!({}), &requested(json!("READ"))),
        Ok(McpAutonomyTier::Read)
    );
}

#[test]
fn knight_auto_keeps_shell_and_sql_widgets_behind_approval() {
    let auto = knight(json!({ "*": "AUTO" }));
    assert_eq!(
        tier(
            "dashboards_add_widget",
            json!({ "source_kind": "builtin" }),
            &auto
        ),
        Ok(McpAutonomyTier::ImmediateUndo)
    );
    for source_kind in [json!("command"), json!("sql"), json!({ "command": null })] {
        let args = json!({ "dashboard_id": Uuid::nil(), "source_kind": source_kind });
        assert_eq!(
            tier("dashboards_add_widget", args.clone(), &auto),
            Ok(McpAutonomyTier::RequireApproval),
            "AUTO knight, source_kind {source_kind}"
        );
        assert_eq!(
            tier("dashboards_add_widget", args, &McpCallContext::direct("s")),
            Ok(McpAutonomyTier::RequireApproval),
            "direct call, source_kind {source_kind}"
        );
    }
    assert_eq!(
        tier("dashboards_configure_command_widget", json!({}), &auto),
        Ok(McpAutonomyTier::RequireApproval)
    );
    assert_eq!(
        tier("finance_upsert_asset", json!({}), &auto),
        Ok(McpAutonomyTier::RequireApproval)
    );
    // AUTO still turns other approval-tier tools into undoable ones (the Knight was configured so).
    assert_eq!(
        tier("dashboards_delete", json!({}), &auto),
        Ok(McpAutonomyTier::ImmediateUndo)
    );
}

async fn queue_task_creation(svc: &IntelligenceService, title: &str) -> Uuid {
    let outcome = svc
        .execute_mcp_tool_with_autonomy(
            "todos_create_task",
            json!({ "title": title }),
            requested(json!("APPROVE")),
        )
        .await
        .expect("queue approval");
    match outcome {
        McpToolExecutionOutcome::PendingApproval { approval, .. } => approval.id,
        other => panic!("expected PendingApproval, got {other:?}"),
    }
}

async fn count_tasks(test_db: &TestDb, title: &str) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM tasks WHERE title = $1 AND deleted_at IS NULL")
        .bind(title)
        .fetch_one(&test_db.pool)
        .await
        .unwrap()
}

#[tokio::test]
async fn approve_reject_and_undo_apply_at_most_once() {
    let test_db = TestDb::new().await;
    let svc = IntelligenceService::from_test_db(&test_db);
    let no_edit = || ResolveMcpApprovalRequest { payload_json: None };

    // Double approve (double click): exactly one runs the mutation.
    let id = queue_task_creation(&svc, "Approved once").await;
    let (first, second) = tokio::join!(
        svc.approve_mcp_action(id, no_edit()),
        svc.approve_mcp_action(id, no_edit())
    );
    let results = [first, second];
    assert_eq!(
        results.iter().filter(|r| r.is_ok()).count(),
        1,
        "{results:?}"
    );
    let err = results.iter().find_map(|r| r.as_ref().err()).unwrap();
    assert_eq!(err.status_code(), 409);
    assert_eq!(count_tasks(&test_db, "Approved once").await, 1);
    let approved = svc.get_pending_approval(id).await.unwrap();
    assert_eq!(approved.status, ApprovalStatus::Approved);
    assert!(approved.result_json.is_some());

    // Approve racing reject: one wins, and the action runs only if approve won.
    let id = queue_task_creation(&svc, "Approve vs reject").await;
    let (approve, reject) = tokio::join!(
        svc.approve_mcp_action(id, no_edit()),
        svc.reject_mcp_action(id)
    );
    assert!(approve.is_ok() ^ reject.is_ok(), "{approve:?} / {reject:?}");
    let final_status = svc.get_pending_approval(id).await.unwrap().status;
    let created = count_tasks(&test_db, "Approve vs reject").await;
    if approve.is_ok() {
        assert_eq!(final_status, ApprovalStatus::Approved);
        assert_eq!(created, 1);
    } else {
        assert_eq!(final_status, ApprovalStatus::Rejected);
        assert_eq!(created, 0);
    }
    // Resolved approvals stay resolved.
    assert_eq!(
        svc.reject_mcp_action(id).await.unwrap_err().status_code(),
        409
    );
    assert_eq!(
        svc.approve_mcp_action(id, no_edit())
            .await
            .unwrap_err()
            .status_code(),
        409
    );
    assert_eq!(
        svc.approve_mcp_action(Uuid::nil(), no_edit())
            .await
            .unwrap_err()
            .status_code(),
        404
    );

    // Double undo: exactly one restores.
    let outcome = svc
        .execute_mcp_tool_with_autonomy(
            "todos_create_task",
            json!({ "title": "Undone once" }),
            McpCallContext::direct("sess_undo"),
        )
        .await
        .unwrap();
    let undo_id = match outcome {
        McpToolExecutionOutcome::ExecutedWithUndo { undo_action, .. } => undo_action.id,
        other => panic!("expected ExecutedWithUndo, got {other:?}"),
    };
    let (u1, u2) = tokio::join!(svc.undo_mcp_action(undo_id), svc.undo_mcp_action(undo_id));
    let undos = [u1, u2];
    assert_eq!(undos.iter().filter(|r| r.is_ok()).count(), 1, "{undos:?}");
    assert_eq!(
        undos
            .iter()
            .find_map(|r| r.as_ref().err())
            .unwrap()
            .status_code(),
        409
    );
    assert_eq!(count_tasks(&test_db, "Undone once").await, 0);
    assert_eq!(
        svc.undo_mcp_action(Uuid::nil())
            .await
            .unwrap_err()
            .status_code(),
        404
    );

    test_db.teardown().await;
}
