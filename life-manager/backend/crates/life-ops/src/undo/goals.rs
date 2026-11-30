//! Undo of the goals domain's MCP mutations (run by its owner: `/internal/undo` or in-process).

use hermes_domain::{
    error::ApiError,
    goals::{GoalKeyResult, GoalWithDetails, UpdateGoalRequest, UpdateKeyResultRequest},
};
use serde_json::Value;

use crate::{LifeOpsService, mcp_tools::parse_uuid_arg};

/// The undo kinds this domain applies.
pub const KINDS: &[&str] = &[
    "undo_goal_checkin",
    "restore_kr_snapshot",
    "delete_created_goal",
    "restore_goal_snapshot",
    "restore_deleted_goal",
];

pub(crate) async fn apply(
    svc: &LifeOpsService,
    kind: &str,
    payload: &Value,
) -> Result<(), ApiError> {
    match kind {
        "undo_goal_checkin" => {
            let checkin_id = parse_uuid_arg(payload, &["checkin_id"])?;
            sqlx::query("DELETE FROM goal_checkins WHERE id = $1")
                .bind(checkin_id)
                .execute(&svc.pool)
                .await?;
            if let Some(prev_val) = payload.get("previous_goal").filter(|v| !v.is_null()) {
                let prev: GoalWithDetails = serde_json::from_value(prev_val.clone())?;
                sqlx::query(
                        "UPDATE goals SET progress_pct = $2, confidence_score = $3, updated_at = NOW() WHERE id = $1",
                    )
                    .bind(prev.goal.id)
                    .bind(prev.goal.progress_pct)
                    .bind(prev.goal.confidence_score)
                    .execute(&svc.pool)
                    .await?;
            }
        }
        "restore_kr_snapshot" => {
            let prev_kr: GoalKeyResult = serde_json::from_value(payload.clone())?;
            svc.update_key_result(
                prev_kr.id,
                UpdateKeyResultRequest {
                    quarter: Some(prev_kr.quarter),
                    code: Some(prev_kr.code),
                    title: Some(prev_kr.title),
                    metric_type: Some(prev_kr.metric_type),
                    start_value: Some(prev_kr.start_value),
                    current_value: Some(prev_kr.current_value),
                    target_value: Some(prev_kr.target_value),
                    unit: Some(prev_kr.unit),
                    milestones_json: Some(prev_kr.milestones_json),
                    linked_entity_id: prev_kr.linked_entity_id,
                    weight: Some(prev_kr.weight),
                    blueprint_pos: prev_kr.blueprint_pos,
                },
            )
            .await?;
        }
        "delete_created_goal" => {
            let goal_id = parse_uuid_arg(payload, &["goal_id"])?;
            svc.delete_goal(goal_id).await?;
        }
        "restore_goal_snapshot" => {
            let prev: GoalWithDetails = serde_json::from_value(payload.clone())?;
            svc.update_goal(
                prev.goal.id,
                UpdateGoalRequest {
                    pillar: Some(prev.goal.pillar),
                    code: Some(prev.goal.code),
                    title: Some(prev.goal.title),
                    why_motivation_md: Some(prev.goal.why_motivation_md),
                    status: Some(prev.goal.status),
                    priority_rank: Some(prev.goal.priority_rank),
                    target_date: prev.goal.target_date,
                    progress_pct: Some(prev.goal.progress_pct),
                    confidence_score: Some(prev.goal.confidence_score),
                    blueprint_pos: prev.goal.blueprint_pos,
                },
            )
            .await?;
        }
        "restore_deleted_goal" => {
            let prev: GoalWithDetails = serde_json::from_value(payload.clone())?;
            let g = prev.goal;
            sqlx::query(
                    "INSERT INTO goals (id, year, pillar, code, title, why_motivation_md, status, priority_rank, target_date, progress_pct, confidence_score, blueprint_pos, created_at, updated_at) \
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW()) \
                     ON CONFLICT (id) DO NOTHING",
                )
                .bind(g.id)
                .bind(g.year)
                .bind(g.pillar)
                .bind(&g.code)
                .bind(&g.title)
                .bind(&g.why_motivation_md)
                .bind(g.status)
                .bind(g.priority_rank)
                .bind(g.target_date)
                .bind(g.progress_pct)
                .bind(g.confidence_score)
                .bind(g.blueprint_pos.map(|p| serde_json::to_value(p).unwrap_or(Value::Null)))
                .bind(g.created_at)
                .execute(&svc.pool)
                .await?;

            for kr in prev.key_results {
                sqlx::query(
                        "INSERT INTO goal_key_results (id, goal_id, quarter, code, title, metric_type, start_value, current_value, target_value, unit, milestones_json, linked_entity_id, weight, blueprint_pos, created_at, updated_at) \
                         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, NOW()) \
                         ON CONFLICT (id) DO NOTHING",
                    )
                    .bind(kr.id)
                    .bind(kr.goal_id)
                    .bind(kr.quarter)
                    .bind(&kr.code)
                    .bind(&kr.title)
                    .bind(kr.metric_type)
                    .bind(kr.start_value)
                    .bind(kr.current_value)
                    .bind(kr.target_value)
                    .bind(&kr.unit)
                    .bind(&kr.milestones_json)
                    .bind(kr.linked_entity_id)
                    .bind(kr.weight)
                    .bind(kr.blueprint_pos.map(|p| serde_json::to_value(p).unwrap_or(Value::Null)))
                    .bind(kr.created_at)
                    .execute(&svc.pool)
                    .await?;
            }
            let _ = svc.recalculate_goal_rollups(g.id).await;
        }
        other => {
            return Err(ApiError::internal(format!(
                "Unsupported undo_kind '{other}'"
            )));
        }
    }

    Ok(())
}
