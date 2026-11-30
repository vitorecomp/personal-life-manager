//! Undo of the courses domain's MCP mutations (run by its owner: `/internal/undo` or in-process).

use hermes_domain::{
    courses::{CourseLesson, CourseSyllabusResponse},
    error::ApiError,
    internal::{GoalInput, InternalEvent},
};
use serde_json::Value;

use crate::{LifeOpsService, mcp_tools::parse_uuid_arg};

/// The undo kinds this domain applies.
pub const KINDS: &[&str] = &[
    "restore_lesson_snapshot",
    "delete_created_course",
    "restore_deleted_course",
];

pub(crate) async fn apply(
    svc: &LifeOpsService,
    kind: &str,
    payload: &Value,
) -> Result<(), ApiError> {
    match kind {
        "restore_lesson_snapshot" => {
            let prev: CourseLesson = serde_json::from_value(payload.clone())?;
            sqlx::query(
                    "UPDATE course_lessons \
                     SET status = $2, key_summary_md = $3, completed_at = $4, review_stage = $5, next_review_date = $6, last_reviewed_at = $7, updated_at = NOW() \
                     WHERE id = $1",
                )
                .bind(prev.id)
                .bind(prev.status)
                .bind(&prev.key_summary_md)
                .bind(prev.completed_at)
                .bind(prev.review_stage)
                .bind(prev.next_review_date)
                .bind(prev.last_reviewed_at)
                .execute(&svc.pool)
                .await?;
            let _ = svc.recalculate_course_rollups(prev.course_id).await;
        }
        "delete_created_course" => {
            let existed = payload
                .get("existed_before")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if !existed {
                let course_id = parse_uuid_arg(payload, &["course_id"])?;
                svc.delete_course(course_id).await?;
            }
        }
        "restore_deleted_course" => {
            let prev: CourseSyllabusResponse = serde_json::from_value(payload.clone())?;
            let c = prev.course;
            let restored_course_id = c.id;
            sqlx::query(
                    "INSERT INTO courses (id, title, provider, instructor, source_url, status, priority, goal_id, youtube_playlist_id, vault_folder_path, certificate_url, practice_scores_json, total_items, completed_items, progress_pct, estimated_total_minutes, logged_study_seconds, target_completion_date, started_at, completed_at, rating, takeaways_md, created_at, updated_at) \
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, NOW()) \
                     ON CONFLICT (id) DO NOTHING",
                )
                .bind(c.id)
                .bind(&c.title)
                .bind(c.provider)
                .bind(&c.instructor)
                .bind(&c.source_url)
                .bind(c.status)
                .bind(c.priority)
                .bind(c.goal_id)
                .bind(&c.youtube_playlist_id)
                .bind(&c.vault_folder_path)
                .bind(&c.certificate_url)
                .bind(&c.practice_scores_json)
                .bind(c.total_items)
                .bind(c.completed_items)
                .bind(c.progress_pct)
                .bind(c.estimated_total_minutes)
                .bind(c.logged_study_seconds)
                .bind(c.target_completion_date)
                .bind(c.started_at)
                .bind(c.completed_at)
                .bind(c.rating)
                .bind(&c.takeaways_md)
                .bind(c.created_at)
                .execute(&svc.pool)
                .await?;

            for m in prev.modules {
                sqlx::query(
                        "INSERT INTO course_modules (id, course_id, title, sort_order, created_at, updated_at) \
                         VALUES ($1, $2, $3, $4, $5, NOW()) ON CONFLICT (id) DO NOTHING",
                    )
                    .bind(m.module.id)
                    .bind(m.module.course_id)
                    .bind(&m.module.title)
                    .bind(m.module.sort_order)
                    .bind(m.module.created_at)
                    .execute(&svc.pool)
                    .await?;

                for l in m.lessons {
                    sqlx::query(
                            "INSERT INTO course_lessons (id, course_id, module_id, title, duration_minutes, status, external_url, youtube_video_id, vault_note_path, key_summary_md, completed_at, review_stage, next_review_date, last_reviewed_at, sort_order, created_at, updated_at) \
                             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, NOW()) ON CONFLICT (id) DO NOTHING",
                        )
                        .bind(l.id)
                        .bind(l.course_id)
                        .bind(l.module_id)
                        .bind(&l.title)
                        .bind(l.duration_minutes)
                        .bind(l.status)
                        .bind(&l.external_url)
                        .bind(&l.youtube_video_id)
                        .bind(&l.vault_note_path)
                        .bind(&l.key_summary_md)
                        .bind(l.completed_at)
                        .bind(l.review_stage)
                        .bind(l.next_review_date)
                        .bind(l.last_reviewed_at)
                        .bind(l.sort_order)
                        .bind(l.created_at)
                        .execute(&svc.pool)
                        .await?;
                }
            }
            svc.emit_internal(InternalEvent::goal_inputs([GoalInput::Course(
                restored_course_id,
            )]));
        }
        other => {
            return Err(ApiError::internal(format!(
                "Unsupported undo_kind '{other}'"
            )));
        }
    }

    Ok(())
}
