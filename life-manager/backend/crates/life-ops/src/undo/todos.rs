//! Undo of the todos domain's MCP mutations (run by its owner: `/internal/undo` or in-process).

use hermes_domain::{
    error::ApiError,
    internal::{GoalInput, InternalEvent},
    todos::{Project, Task, TimeSession},
};
use serde_json::Value;
use uuid::Uuid;

use crate::{
    LifeOpsService,
    mcp_tools::{parse_opt_uuid_arg, parse_uuid_arg},
};

/// The undo kinds this domain applies.
pub const KINDS: &[&str] = &[
    "delete_created_task",
    "restore_task_snapshot",
    "restore_tasks_bulk",
    "discard_started_timer",
    "reopen_stopped_timer",
    "restore_deleted_project",
];

pub(crate) async fn apply(
    svc: &LifeOpsService,
    kind: &str,
    payload: &Value,
) -> Result<(), ApiError> {
    match kind {
        "delete_created_task" => {
            let task_id = parse_uuid_arg(payload, &["task_id"])?;
            svc.delete_task(task_id).await?;
        }
        "restore_task_snapshot" => {
            let prev: Task = serde_json::from_value(payload.clone())?;
            restore_single_task(svc, &prev).await?;
        }
        "restore_tasks_bulk" => {
            let prev_tasks: Vec<Task> = serde_json::from_value(payload.clone())?;
            for prev in &prev_tasks {
                restore_single_task(svc, prev).await?;
            }
        }
        "discard_started_timer" => {
            let mut courses: Vec<Uuid> = Vec::new();
            if let Some(started_id) = parse_opt_uuid_arg(payload, &["started_session_id"])? {
                let course: Option<Option<Uuid>> = sqlx::query_scalar(
                        "UPDATE time_sessions SET ended_at = NOW(), duration_seconds = 0, deleted_at = NOW(), updated_at = NOW() WHERE id = $1 RETURNING course_id",
                    )
                    .bind(started_id)
                    .fetch_optional(&svc.pool)
                    .await?;
                courses.extend(course.flatten());
            }
            if let Some(prev_val) = payload.get("prev_active_session")
                && !prev_val.is_null()
                && let Ok(prev_sess) = serde_json::from_value::<TimeSession>(prev_val.clone())
            {
                sqlx::query(
                    "UPDATE time_sessions SET ended_at = NULL, deleted_at = NULL, updated_at = NOW() WHERE id = $1",
                )
                .bind(prev_sess.id)
                .execute(&svc.pool)
                .await?;
                courses.extend(prev_sess.course_id);
            }
            svc.emit_internal(InternalEvent::study_time(courses));
        }
        "reopen_stopped_timer" => {
            let stopped: TimeSession = serde_json::from_value(payload.clone())?;
            if let Some(task_id) = stopped.task_id {
                sqlx::query(
                        "UPDATE tasks SET actual_seconds = GREATEST(0, actual_seconds - $2), updated_at = NOW() WHERE id = $1",
                    )
                    .bind(task_id)
                    .bind(stopped.duration_seconds)
                    .execute(&svc.pool)
                    .await?;
            }
            // Stop any other running timer before reopening this one to satisfy partial unique index
            sqlx::query(
                    "UPDATE time_sessions SET ended_at = NOW(), updated_at = NOW() WHERE ended_at IS NULL AND deleted_at IS NULL AND id != $1",
                )
                .bind(stopped.id)
                .execute(&svc.pool)
                .await?;
            sqlx::query(
                    "UPDATE time_sessions SET ended_at = NULL, duration_seconds = 0, deleted_at = NULL, updated_at = NOW() WHERE id = $1",
                )
                .bind(stopped.id)
                .execute(&svc.pool)
                .await?;
            svc.emit_internal(InternalEvent::study_time(stopped.course_id));
        }
        "restore_deleted_project" => {
            let proj: Project = serde_json::from_value(
                payload
                    .get("project")
                    .cloned()
                    .ok_or_else(|| ApiError::bad_request("Missing project in undo_payload"))?,
            )?;
            let task_ids: Vec<Uuid> = payload
                .get("task_ids")
                .and_then(|v| serde_json::from_value(v.clone()).ok())
                .unwrap_or_default();
            sqlx::query(
                    "UPDATE projects SET deleted_at = NULL, status = $2, updated_at = NOW() WHERE id = $1",
                )
                .bind(proj.id)
                .bind(proj.status)
                .execute(&svc.pool)
                .await?;
            if !task_ids.is_empty() {
                sqlx::query(
                    "UPDATE tasks SET project_id = $1, updated_at = NOW() WHERE id = ANY($2)",
                )
                .bind(proj.id)
                .bind(&task_ids)
                .execute(&svc.pool)
                .await?;
            }
            svc.emit_internal(InternalEvent::goal_inputs(
                std::iter::once(GoalInput::Project(proj.id))
                    .chain(proj.goal_id.map(GoalInput::Goal)),
            ));
        }
        other => {
            return Err(ApiError::internal(format!(
                "Unsupported undo_kind '{other}'"
            )));
        }
    }

    Ok(())
}

async fn restore_single_task(svc: &LifeOpsService, prev: &Task) -> Result<(), ApiError> {
    sqlx::query(
            "UPDATE tasks \
             SET title = $2, description_md = $3, status = $4, priority = $5, project_id = $6, goal_id = $7, course_id = $8, lesson_id = $9, parent_task_id = $10, blocked_by_task_ids = $11, vault_note_path = $12, scheduled_date = $13, due_date = $14, estimated_minutes = $15, actual_seconds = $16, energy_level = $17, tags = $18, recurrence_rule = $19, sort_order = $20, completed_at = $21, deleted_at = NULL, updated_at = NOW() \
             WHERE id = $1",
        )
        .bind(prev.id)
        .bind(&prev.title)
        .bind(&prev.description_md)
        .bind(prev.status)
        .bind(prev.priority)
        .bind(prev.project_id)
        .bind(prev.goal_id)
        .bind(prev.course_id)
        .bind(prev.lesson_id)
        .bind(prev.parent_task_id)
        .bind(&prev.blocked_by_task_ids)
        .bind(&prev.vault_note_path)
        .bind(prev.scheduled_date)
        .bind(prev.due_date)
        .bind(prev.estimated_minutes)
        .bind(prev.actual_seconds)
        .bind(prev.energy_level)
        .bind(&prev.tags)
        .bind(&prev.recurrence_rule)
        .bind(prev.sort_order)
        .bind(prev.completed_at)
        .execute(&svc.pool)
        .await?;
    svc.emit_internal(InternalEvent::goal_inputs(
        prev.goal_id
            .map(GoalInput::Goal)
            .into_iter()
            .chain(prev.project_id.map(GoalInput::Project)),
    ));
    Ok(())
}
