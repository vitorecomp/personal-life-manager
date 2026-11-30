//! Undo of the routines domain's MCP mutations (run by its owner: `/internal/undo` or in-process).

use hermes_domain::{
    error::ApiError,
    internal::{GoalInput, InternalEvent},
    routines::{DailyCheckin, RoutineLog, RoutineStackWithItems},
};
use serde_json::Value;
use uuid::Uuid;

use crate::{
    LifeOpsService,
    mcp_tools::{parse_opt_date_arg, parse_uuid_arg},
};

/// The undo kinds this domain applies.
pub const KINDS: &[&str] = &[
    "restore_routine_log",
    "restore_daily_checkin",
    "restore_routine_template",
    "restore_deleted_routine",
];

pub(crate) async fn apply(
    svc: &LifeOpsService,
    kind: &str,
    payload: &Value,
) -> Result<(), ApiError> {
    match kind {
        "restore_routine_log" => {
            let log_id = parse_uuid_arg(payload, &["log_id"])?;
            if let Some(prev_val) = payload.get("previous_log").filter(|v| !v.is_null()) {
                let prev: RoutineLog = serde_json::from_value(prev_val.clone())?;
                sqlx::query(
                        "UPDATE routine_logs SET status = $2, numeric_value = $3, notes = $4, deleted_at = NULL, updated_at = NOW() WHERE id = $1",
                    )
                    .bind(prev.id)
                    .bind(prev.status)
                    .bind(prev.numeric_value)
                    .bind(&prev.notes)
                    .execute(&svc.pool)
                    .await?;
            } else {
                sqlx::query(
                    "UPDATE routine_logs SET deleted_at = NOW(), updated_at = NOW() WHERE id = $1",
                )
                .bind(log_id)
                .execute(&svc.pool)
                .await?;
            }
            let item: Option<Uuid> =
                sqlx::query_scalar("SELECT routine_item_id FROM routine_logs WHERE id = $1")
                    .bind(log_id)
                    .fetch_optional(&svc.pool)
                    .await?;
            svc.emit_internal(InternalEvent::goal_inputs(item.map(GoalInput::RoutineItem)));
        }
        "restore_daily_checkin" => {
            let log_date = parse_opt_date_arg(payload, "log_date")?
                .ok_or_else(|| ApiError::bad_request("Missing log_date in undo_payload"))?;
            if let Some(prev_val) = payload.get("previous").filter(|v| !v.is_null()) {
                let prev: DailyCheckin = serde_json::from_value(prev_val.clone())?;
                sqlx::query(
                        "UPDATE daily_checkins \
                         SET day_profile_used = $2, energy_score = $3, mood_score = $4, sleep_hours = $5, highlight = $6, reflection_md = $7, weekly_review_json = $8, deleted_at = NULL, updated_at = NOW() \
                         WHERE log_date = $1",
                    )
                    .bind(log_date)
                    .bind(prev.day_profile_used)
                    .bind(prev.energy_score)
                    .bind(prev.mood_score)
                    .bind(prev.sleep_hours)
                    .bind(&prev.highlight)
                    .bind(&prev.reflection_md)
                    .bind(&prev.weekly_review_json)
                    .execute(&svc.pool)
                    .await?;
            } else {
                sqlx::query(
                        "UPDATE daily_checkins SET deleted_at = NOW(), updated_at = NOW() WHERE log_date = $1",
                    )
                    .bind(log_date)
                    .execute(&svc.pool)
                    .await?;
            }
            svc.emit_internal(Some(InternalEvent::DailyCheckinChanged {
                dates: vec![log_date],
            }));
        }
        "restore_routine_template" => {
            let created = payload
                .get("created")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let routine_id = parse_uuid_arg(payload, &["routine_id"])?;
            if created {
                svc.delete_routine(routine_id).await?;
            } else if let Some(prev_val) = payload.get("previous").filter(|v| !v.is_null()) {
                let prev: RoutineStackWithItems = serde_json::from_value(prev_val.clone())?;
                svc.update_routine(
                    routine_id,
                    hermes_domain::routines::UpdateRoutineRequest {
                        name: Some(prev.routine.name),
                        time_slot: Some(prev.routine.time_slot),
                        day_profile: Some(prev.routine.day_profile),
                        target_start_time: prev.routine.target_start_time,
                        sort_order: Some(prev.routine.sort_order),
                        active: Some(prev.routine.active),
                    },
                )
                .await?;
            }
        }
        "restore_deleted_routine" => {
            let prev: RoutineStackWithItems = serde_json::from_value(payload.clone())?;
            sqlx::query(
                    "UPDATE routines SET deleted_at = NULL, active = $2, updated_at = NOW() WHERE id = $1",
                )
                .bind(prev.routine.id)
                .bind(prev.routine.active)
                .execute(&svc.pool)
                .await?;
            sqlx::query(
                    "UPDATE routine_items SET deleted_at = NULL, updated_at = NOW() WHERE routine_id = $1",
                )
                .bind(prev.routine.id)
                .execute(&svc.pool)
                .await?;
        }
        other => {
            return Err(ApiError::internal(format!(
                "Unsupported undo_kind '{other}'"
            )));
        }
    }

    Ok(())
}
