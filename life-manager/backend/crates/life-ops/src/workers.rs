//! Derived-data workers: values one domain keeps from other domains' changes.
//!
//! | worker | runs in | listens to | recomputes |
//! |---|---|---|---|
//! | goal rollups | goals | `GoalInputsChanged` | key-result progress, `goals.progress_pct` |
//! | study time | courses | `StudyTimeChanged` | `courses.logged_study_seconds` = sum of ended sessions |
//! | check-in notes | routines | `DailyCheckinChanged` | `Daily/<date>.md` (+ weekly review) in the vault |
//!
//! The emitting domain only says what changed (`InternalEvent`, at-most-once over Redis between
//! processes, in-process in the monolith). Each worker gathers what arrives within
//! [`BATCH_WINDOW`] and recomputes from the database, so duplicates are harmless; a missed event
//! (Redis or the worker down) is caught up by the full recompute every worker runs at startup, or
//! by a lagging subscriber recomputing everything. Goal and course reads also recompute on read,
//! so their GET routes are never stale.

use std::{collections::BTreeSet, time::Duration};

use chrono::{DateTime, NaiveDate, Utc};
use hermes_domain::{
    error::ApiError,
    internal::{GoalInput, InternalEvent},
};
use tokio::{
    sync::broadcast::{Receiver, error::RecvError},
    task::JoinHandle,
};
use uuid::Uuid;

use crate::LifeOpsService;

/// How long a worker keeps collecting events after the first one before recomputing.
pub const BATCH_WINDOW: Duration = Duration::from_millis(500);
/// Check-ins updated this recently get their vault note re-exported at startup when the note is
/// missing or older than the row (catches up an event lost while the routines service was down,
/// without re-creating notes the operator deleted long ago).
pub const CHECKIN_CATCH_UP_WINDOW: chrono::Duration = chrono::Duration::days(3);

/// Events received within one batch window.
struct Batch {
    events: Vec<InternalEvent>,
    /// The subscriber fell behind and skipped events: recompute everything.
    lagged: bool,
}

/// Waits for an event, then collects whatever else arrives within `window`. `None` once the bus
/// is gone.
async fn next_batch(rx: &mut Receiver<InternalEvent>, window: Duration) -> Option<Batch> {
    let mut batch = Batch {
        events: Vec::new(),
        lagged: false,
    };
    match rx.recv().await {
        Ok(ev) => batch.events.push(ev),
        Err(RecvError::Lagged(_)) => batch.lagged = true,
        Err(RecvError::Closed) => return None,
    }
    let deadline = tokio::time::Instant::now() + window;
    loop {
        match tokio::time::timeout_at(deadline, rx.recv()).await {
            Err(_) => break,
            Ok(Ok(ev)) => batch.events.push(ev),
            Ok(Err(RecvError::Lagged(_))) => batch.lagged = true,
            Ok(Err(RecvError::Closed)) => break,
        }
    }
    Some(batch)
}

impl LifeOpsService {
    /// The goals `inputs` feed (directly or through linked key results); `None` = every goal.
    pub async fn resolve_goal_inputs(
        &self,
        inputs: &[GoalInput],
    ) -> Result<Option<Vec<Uuid>>, ApiError> {
        let mut goals = Vec::new();
        let mut projects = Vec::new();
        let mut items = Vec::new();
        let mut courses = Vec::new();
        let mut finance = false;
        for input in inputs {
            match input {
                GoalInput::All => return Ok(None),
                GoalInput::Goal(id) => goals.push(*id),
                GoalInput::Project(id) => projects.push(*id),
                GoalInput::RoutineItem(id) => items.push(*id),
                GoalInput::Course(id) => courses.push(*id),
                GoalInput::Finance => finance = true,
            }
        }
        let ids: Vec<Uuid> = sqlx::query_scalar(
            "SELECT DISTINCT goal_id FROM ( \
                SELECT id AS goal_id FROM goals WHERE id = ANY($1) \
                UNION SELECT goal_id FROM projects WHERE id = ANY($2) AND goal_id IS NOT NULL \
                UNION SELECT goal_id FROM goal_key_results \
                      WHERE metric_type = 'linked_project' AND linked_entity_id = ANY($2) \
                UNION SELECT goal_id FROM routine_items WHERE id = ANY($3) AND goal_id IS NOT NULL \
                UNION SELECT goal_id FROM goal_key_results \
                      WHERE metric_type = 'linked_habit' AND linked_entity_id = ANY($3) \
                UNION SELECT goal_id FROM courses WHERE id = ANY($4) AND goal_id IS NOT NULL \
                UNION SELECT goal_id FROM goal_key_results \
                      WHERE metric_type = 'linked_course' AND linked_entity_id = ANY($4) \
                UNION SELECT goal_id FROM goal_key_results \
                      WHERE metric_type = 'linked_finance' AND $5 \
             ) t WHERE goal_id IS NOT NULL",
        )
        .bind(&goals)
        .bind(&projects)
        .bind(&items)
        .bind(&courses)
        .bind(finance)
        .fetch_all(&self.pool)
        .await?;
        Ok(Some(ids))
    }

    /// Recomputes the rollups of `goal_ids` (`None`: every goal); returns how many it recomputed.
    /// `emit_risk_events` keeps the `GoalPaceAtRisk` events a change used to raise (off for the
    /// startup pass, which would otherwise re-announce every at-risk goal on each restart).
    pub async fn recompute_goal_rollups(
        &self,
        goal_ids: Option<&[Uuid]>,
        emit_risk_events: bool,
    ) -> Result<usize, ApiError> {
        let ids: Vec<Uuid> = match goal_ids {
            Some(ids) => ids.to_vec(),
            None => {
                sqlx::query_scalar("SELECT id FROM goals ORDER BY created_at")
                    .fetch_all(&self.pool)
                    .await?
            }
        };
        let mut done = 0;
        for id in ids {
            match self
                .recalculate_goal_rollups_with(id, emit_risk_events)
                .await
            {
                Ok(_) => done += 1,
                // Deleted since the event was sent.
                Err(ApiError::NotFound(_)) => {}
                Err(e) => tracing::warn!("goal rollup of {id} failed: {e}"),
            }
        }
        Ok(done)
    }

    /// Re-exports the vault notes of the check-ins of `dates`; returns how many it wrote.
    pub async fn export_checkin_notes(&self, dates: &[NaiveDate]) -> usize {
        let mut written = 0;
        for date in dates {
            match self.export_daily_checkin_markdown_by_date(*date).await {
                Ok(()) => written += 1,
                Err(ApiError::NotFound(_)) => {}
                Err(e) => tracing::warn!("exporting the {date} check-in note failed: {e}"),
            }
        }
        written
    }

    /// Exports the notes of check-ins updated within `window` whose note is missing or older.
    pub async fn catch_up_checkin_notes(
        &self,
        window: chrono::Duration,
    ) -> Result<usize, ApiError> {
        let since = Utc::now() - window;
        let rows: Vec<(NaiveDate, DateTime<Utc>)> = sqlx::query_as(
            "SELECT log_date, updated_at FROM daily_checkins \
             WHERE deleted_at IS NULL AND updated_at >= $1 ORDER BY log_date",
        )
        .bind(since)
        .fetch_all(&self.pool)
        .await?;
        let stale: Vec<NaiveDate> = rows
            .into_iter()
            .filter(|(date, updated_at)| {
                let note = self
                    .config
                    .second_brain_dir
                    .join(format!("Daily/{date}.md"));
                match std::fs::metadata(&note).and_then(|m| m.modified()) {
                    Ok(modified) => DateTime::<Utc>::from(modified) < *updated_at,
                    Err(_) => true,
                }
            })
            .map(|(date, _)| date)
            .collect();
        Ok(self.export_checkin_notes(&stale).await)
    }
}

/// Starts the goal rollup worker (goals service / monolith).
pub fn spawn_goal_rollup_worker(svc: LifeOpsService) -> JoinHandle<()> {
    let mut rx = svc.internal.subscribe();
    tokio::spawn(async move {
        match svc.recompute_goal_rollups(None, false).await {
            Ok(n) => tracing::info!("goal rollups: startup pass recomputed {n} goal(s)"),
            Err(e) => tracing::warn!("goal rollups: startup pass failed: {e}"),
        }
        while let Some(batch) = next_batch(&mut rx, BATCH_WINDOW).await {
            let mut all = batch.lagged;
            let mut inputs = Vec::new();
            for ev in batch.events {
                if let InternalEvent::GoalInputsChanged { inputs: more } = ev {
                    inputs.extend(more);
                }
            }
            if inputs.contains(&GoalInput::All) {
                all = true;
            }
            if !all && inputs.is_empty() {
                continue;
            }
            let ids = if all {
                None
            } else {
                match svc.resolve_goal_inputs(&inputs).await {
                    Ok(ids) => ids,
                    Err(e) => {
                        tracing::warn!(
                            "goal rollups: cannot resolve inputs ({e}); recomputing all"
                        );
                        None
                    }
                }
            };
            if let Err(e) = svc.recompute_goal_rollups(ids.as_deref(), true).await {
                tracing::warn!("goal rollups failed: {e}");
            }
        }
    })
}

/// Starts the study-time worker (courses service / monolith).
pub fn spawn_study_time_worker(svc: LifeOpsService) -> JoinHandle<()> {
    let mut rx = svc.internal.subscribe();
    tokio::spawn(async move {
        match svc.recompute_study_time(None).await {
            Ok(n) => tracing::info!("study time: startup pass corrected {n} course(s)"),
            Err(e) => tracing::warn!("study time: startup pass failed: {e}"),
        }
        while let Some(batch) = next_batch(&mut rx, BATCH_WINDOW).await {
            let mut all = batch.lagged;
            let mut ids = BTreeSet::new();
            let mut any = false;
            for ev in batch.events {
                if let InternalEvent::StudyTimeChanged { course_ids } = ev {
                    any = true;
                    match course_ids {
                        Some(list) => ids.extend(list),
                        None => all = true,
                    }
                }
            }
            if !all && !any {
                continue;
            }
            let ids: Vec<Uuid> = ids.into_iter().collect();
            let scope = if all { None } else { Some(ids.as_slice()) };
            if let Err(e) = svc.recompute_study_time(scope).await {
                tracing::warn!("study time recompute failed: {e}");
            }
        }
    })
}

/// Starts the check-in note exporter (routines service / monolith).
pub fn spawn_checkin_export_worker(svc: LifeOpsService) -> JoinHandle<()> {
    let mut rx = svc.internal.subscribe();
    tokio::spawn(async move {
        match svc.catch_up_checkin_notes(CHECKIN_CATCH_UP_WINDOW).await {
            Ok(0) => {}
            Ok(n) => tracing::info!("check-in notes: startup pass exported {n} note(s)"),
            Err(e) => tracing::warn!("check-in notes: startup pass failed: {e}"),
        }
        while let Some(batch) = next_batch(&mut rx, BATCH_WINDOW).await {
            let mut dates = BTreeSet::new();
            for ev in batch.events {
                if let InternalEvent::DailyCheckinChanged { dates: more } = ev {
                    dates.extend(more);
                }
            }
            if !dates.is_empty() {
                let dates: Vec<NaiveDate> = dates.into_iter().collect();
                svc.export_checkin_notes(&dates).await;
            }
            if batch.lagged
                && let Err(e) = svc.catch_up_checkin_notes(CHECKIN_CATCH_UP_WINDOW).await
            {
                tracing::warn!("check-in notes catch-up failed: {e}");
            }
        }
    })
}
