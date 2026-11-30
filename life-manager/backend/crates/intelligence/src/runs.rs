//! Knight runs on the gateway: the follower that mirrors a run's event stream into `agent_runs`,
//! the run controls (stop / steer / approval / clarify) and the event stream proxy.
//!
//! One follower task per active run reads `GET /v1/runs/{id}/events`, resuming after the last
//! sequence number it applied (`agent_runs.last_event_seq`). It updates status, output, usage,
//! cost and errors, and publishes `KnightRunUpdated` on every status change and
//! `KnightRunActivity` for tool / message / approval / clarify / steer events (with a short verb
//! from [`tool_verb`]). When the stream drops it asks `GET /v1/runs/{id}` and reconnects; a run the
//! gateway no longer knows ends `interrupted`. The process holding the knight scheduler role
//! re-attaches to every run still active at startup ([`IntelligenceService::reattach_run_followers`]).

use std::time::{Duration, Instant};

use chrono::Utc;
use futures::StreamExt;
use hermes_domain::{
    AgentRun, AgentRunStatus, ApiError, KnightActivityKind, RunApprovalRequest,
    RunClarifyRequest, RunControlResponse, SteerRunRequest, SystemEvent,
};
use rust_decimal::Decimal;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::gateway_client::{GatewayError, GatewayTarget, RunEvent, parse_run_events};
use crate::quests::{run_cost_usd, truncate_chars};
use crate::service::IntelligenceService;

/// Most entries kept in a run's `steps_trace` (oldest dropped first).
pub const RUN_TRACE_MAX_ENTRIES: usize = 400;
/// Longest preview carried by a `KnightRunActivity` / trace entry.
pub const ACTIVITY_PREVIEW_MAX_CHARS: usize = 160;
/// How often streamed text (`message.delta`) is persisted / announced at most.
const DELTA_FLUSH_EVERY: Duration = Duration::from_secs(3);

/// A short human phrase for what a tool call does ("Searching vault…"), from the gateway's tool
/// name (MCP tools arrive as `mcp__<server>__<tool>`) and its preview.
pub fn tool_verb(tool: &str, preview: Option<&str>) -> String {
    let tool = tool.trim();
    let preview_lc = preview.unwrap_or("").to_ascii_lowercase();
    let mentions_vault = preview_lc.contains("vault") || preview_lc.contains(".md");

    if let Some(rest) = tool.strip_prefix("mcp__") {
        let (server, name) = rest.split_once("__").unwrap_or((rest, ""));
        if server.eq_ignore_ascii_case("plm") || server.eq_ignore_ascii_case("hermes") {
            let domain = name.split('_').next().unwrap_or("");
            let label = match domain {
                "todos" => "Todos",
                "routines" => "Routines",
                "goals" => "Goals",
                "courses" => "Courses",
                "finance" => "Finance",
                "dashboards" => "Dashboards",
                "servers" => "Servers",
                "vault" => return "Searching vault…".to_string(),
                _ => "the Life Manager",
            };
            return format!("Calling {label}…");
        }
        return format!("Calling {}…", humanize(server));
    }
    if let Some(rest) = tool.strip_prefix("mcp_") {
        // Older single-underscore naming (`mcp_<server>_<tool>`).
        let server = rest.split('_').next().unwrap_or(rest);
        if server.eq_ignore_ascii_case("plm") {
            let name = rest[server.len()..].trim_start_matches('_');
            return tool_verb(&format!("mcp__plm__{name}"), preview);
        }
        return format!("Calling {}…", humanize(server));
    }

    match tool {
        "read_file" if mentions_vault => "Reading notes…".to_string(),
        "read_file" => "Reading files…".to_string(),
        "search_files" if mentions_vault => "Searching vault…".to_string(),
        "search_files" => "Searching files…".to_string(),
        "write_file" | "patch" if mentions_vault => "Writing notes…".to_string(),
        "write_file" | "patch" => "Writing files…".to_string(),
        "terminal" | "read_terminal" | "process_manage" | "close_terminal" => {
            "Running commands…".to_string()
        }
        "execute_code" => "Running code…".to_string(),
        "web_search" | "x_search" => "Searching the web…".to_string(),
        "web_extract" => "Reading the web…".to_string(),
        t if t.starts_with("browser") => "Browsing…".to_string(),
        "memory" => "Consulting memory…".to_string(),
        "session_search" => "Recalling past sessions…".to_string(),
        "delegate_task" => "Delegating…".to_string(),
        "todo_list" | "todo" => "Planning…".to_string(),
        "skill_view" | "skills_list" | "skill_manage" => "Studying skills…".to_string(),
        "tool_search" | "tool_describe" => "Looking up tools…".to_string(),
        "vision_analyze" | "video_analyze" => "Inspecting images…".to_string(),
        "image_generate" | "video_generate" => "Painting…".to_string(),
        "text_to_speech" => "Speaking…".to_string(),
        "clarify" => "Asking a question…".to_string(),
        "cronjob_manage" | "cronjob" => "Scheduling…".to_string(),
        "send_message" | "react_to_message" => "Sending a message…".to_string(),
        "" => "Working…".to_string(),
        other => format!("Using {}…", humanize(other)),
    }
}

fn humanize(raw: &str) -> String {
    let words = raw.replace(['_', '-'], " ");
    let trimmed = words.trim();
    if trimmed.is_empty() {
        "a tool".to_string()
    } else {
        trimmed.to_string()
    }
}

fn str_field<'a>(data: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter()
        .find_map(|k| data.get(*k).and_then(Value::as_str))
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn preview_of(data: &Value) -> Option<String> {
    str_field(
        data,
        &["preview", "text", "description", "command", "question", "message", "summary"],
    )
    .map(|p| truncate_chars(p, ACTIVITY_PREVIEW_MAX_CHARS))
}

fn i32_tokens(v: Option<&Value>) -> Option<i32> {
    v.and_then(Value::as_i64)
        .map(|n| n.clamp(0, i32::MAX as i64) as i32)
}

/// The cost a gateway session row reports (`actual_cost_usd`, else `estimated_cost_usd`).
pub fn session_cost_usd(session: &Value) -> Option<f64> {
    let num = |k: &str| {
        session
            .get(k)
            .and_then(|v| v.as_f64().or_else(|| v.as_str()?.parse().ok()))
    };
    num("actual_cost_usd")
        .filter(|c| *c > 0.0)
        .or_else(|| num("estimated_cost_usd"))
}

/// What a follower keeps in memory between events.
struct FollowState {
    run: AgentRun,
    agent_slug: String,
    target: GatewayTarget,
    trace: Vec<Value>,
    output_acc: String,
    last_seq: Option<i64>,
    persisted_seq: Option<i64>,
    published_status: AgentRunStatus,
    last_delta_flush: Instant,
    baseline_checked: bool,
}

impl FollowState {
    fn push_trace(&mut self, entry: Value) {
        self.trace.push(entry);
        if self.trace.len() > RUN_TRACE_MAX_ENTRIES {
            let drop = self.trace.len() - RUN_TRACE_MAX_ENTRIES;
            self.trace.drain(..drop);
        }
    }
}

/// Fields of one follower write (`None`: leave as is).
#[derive(Default)]
struct RunPatch {
    status: Option<AgentRunStatus>,
    pending_approval: Option<Option<Value>>,
    output_text: Option<String>,
    error_message: Option<String>,
    input_tokens: Option<i32>,
    output_tokens: Option<i32>,
    cost: Option<Decimal>,
    finished: bool,
}

/// A gateway approval choice (`once` | `session` | `always` | `deny`; `approve` / `allow` / `yes`
/// mean `once`, `reject` / `no` mean `deny`).
pub fn normalize_approval_choice(raw: &str) -> Result<String, ApiError> {
    let choice = raw.trim().to_ascii_lowercase();
    match choice.as_str() {
        "approve" | "allow" | "yes" => Ok("once".to_string()),
        "reject" | "no" => Ok("deny".to_string()),
        c @ ("once" | "session" | "always" | "deny") => Ok(c.to_string()),
        other => Err(ApiError::bad_request(format!(
            "Unknown approval choice '{other}' (once, session, always, deny)"
        ))),
    }
}

impl IntelligenceService {
    /// Starts following `run_id` unless this process already does. Returns whether it started.
    pub fn spawn_run_follower(&self, run_id: Uuid) -> bool {
        {
            let Ok(mut set) = self.run_followers.lock() else {
                return false;
            };
            if !set.insert(run_id) {
                return false;
            }
        }
        let svc = self.clone();
        tokio::spawn(async move {
            if let Err(e) = svc.follow_run(run_id).await {
                tracing::warn!(%run_id, error = %e, "knight run follower stopped");
            }
            if let Ok(mut set) = svc.run_followers.lock() {
                set.remove(&run_id);
            }
            svc.wake_dispatcher();
        });
        true
    }

    /// Whether this process follows `run_id` now.
    pub fn is_following(&self, run_id: Uuid) -> bool {
        self.run_followers
            .lock()
            .map(|s| s.contains(&run_id))
            .unwrap_or(false)
    }

    /// Re-attaches a follower to every run still active on the gateway (startup).
    pub async fn reattach_run_followers(&self) -> Result<usize, ApiError> {
        let ids: Vec<Uuid> = sqlx::query_scalar(
            "SELECT id FROM agent_runs WHERE gateway_run_id IS NOT NULL \
             AND status IN ('queued', 'running', 'waiting_for_approval', 'stopping') \
             ORDER BY started_at ASC",
        )
        .fetch_all(&self.pool)
        .await?;
        Ok(ids
            .into_iter()
            .filter(|id| self.spawn_run_follower(*id))
            .count())
    }

    async fn follow_state(&self, run: AgentRun) -> Result<FollowState, ApiError> {
        let agent_slug: String = sqlx::query_scalar("SELECT slug FROM agents WHERE id = $1")
            .bind(run.agent_id)
            .fetch_optional(&self.pool)
            .await?
            .unwrap_or_default();
        let target = self.run_gateway_target(&run).await;
        let trace = run.steps_trace.as_array().cloned().unwrap_or_default();
        Ok(FollowState {
            last_seq: run.last_event_seq,
            persisted_seq: run.last_event_seq,
            published_status: run.status,
            output_acc: run.output_text.clone().unwrap_or_default(),
            agent_slug,
            target,
            trace,
            last_delta_flush: Instant::now(),
            baseline_checked: false,
            run,
        })
    }

    /// The follower loop of one run (see the module docs). Returns when the run is final.
    pub async fn follow_run(&self, run_id: Uuid) -> Result<(), ApiError> {
        let run = self.get_agent_run(run_id).await?;
        if run.status.is_final() {
            return Ok(());
        }
        let Some(gateway_run_id) = run.gateway_run_id.clone() else {
            return Ok(());
        };
        let mut st = self.follow_state(run).await?;
        let tuning = self.guild_tuning;
        let mut delay = tuning.follower_retry_base;

        loop {
            // 1. Where does the run stand? (session id, cost baseline, a terminal status missed
            //    while no stream was open.)
            match self.gateway.get_run(&st.target, &gateway_run_id).await {
                Ok(status) => {
                    if self.apply_run_status(&mut st, &status).await? {
                        return Ok(());
                    }
                }
                Err(e) if e.is_not_found() => {
                    self.finish_followed(
                        &mut st,
                        AgentRunStatus::Interrupted,
                        &json!({ "error": "The Hermes gateway no longer knows this run (restarted or expired)." }),
                    )
                    .await?;
                    return Ok(());
                }
                Err(e) => {
                    tracing::debug!(%run_id, error = %e, "run status unavailable; retrying");
                    tokio::time::sleep(delay).await;
                    delay = (delay * 2).min(tuning.follower_retry_max);
                    continue;
                }
            }

            // 2. Follow the event stream from where we left off.
            let mut got_events = false;
            match self
                .gateway
                .run_events(&st.target, &gateway_run_id, st.last_seq)
                .await
            {
                Ok(resp) => {
                    let mut events = Box::pin(parse_run_events(resp));
                    while let Some(item) = events.next().await {
                        match item {
                            Ok(ev) => {
                                got_events = true;
                                if self.apply_run_event(&mut st, ev).await? {
                                    return Ok(());
                                }
                            }
                            Err(e) => {
                                tracing::debug!(%run_id, error = %e, "run event stream dropped");
                                break;
                            }
                        }
                    }
                    self.flush_seq(&mut st).await?;
                }
                // Stream expired or not there (yet): the status poll above decides.
                Err(e) if e.is_not_found() => {}
                Err(e) => tracing::debug!(%run_id, error = %e, "run event stream unavailable"),
            }

            if got_events {
                delay = tuning.follower_retry_base;
            } else {
                tokio::time::sleep(delay).await;
                delay = (delay * 2).min(tuning.follower_retry_max);
            }
        }
    }

    /// Applies a `GET /v1/runs/{id}` answer. Returns true when the run is final.
    async fn apply_run_status(&self, st: &mut FollowState, status: &Value) -> Result<bool, ApiError> {
        if let Some(session_id) = str_field(status, &["session_id"])
            && st.run.gateway_session_id.as_deref() != Some(session_id)
        {
            self.set_run_session(st, session_id).await?;
        }
        if !st.baseline_checked {
            st.baseline_checked = self.capture_cost_baseline(st).await;
        }
        let Some(gw_status) = status
            .get("status")
            .and_then(Value::as_str)
            .and_then(AgentRunStatus::from_gateway)
        else {
            return Ok(false);
        };
        if gw_status.is_final() {
            self.finish_followed(st, gw_status, status).await?;
            return Ok(true);
        }
        let mut patch = RunPatch::default();
        if gw_status != st.run.status && st.run.status != AgentRunStatus::Stopping {
            patch.status = Some(gw_status);
        }
        if gw_status == AgentRunStatus::WaitingForApproval
            && let Some(approval) = status.get("approval").filter(|a| a.is_object())
        {
            patch.pending_approval = Some(Some(json!({ "kind": "approval", "event": approval })));
        }
        if patch.status.is_some() || patch.pending_approval.is_some() {
            self.persist(st, patch).await?;
        }
        Ok(false)
    }

    async fn set_run_session(&self, st: &mut FollowState, session_id: &str) -> Result<(), ApiError> {
        sqlx::query(
            "UPDATE agent_runs SET gateway_session_id = $2, updated_at = NOW() WHERE id = $1",
        )
        .bind(st.run.id)
        .bind(session_id)
        .execute(&self.pool)
        .await?;
        st.run.gateway_session_id = Some(session_id.to_string());
        // The transcript belongs to the knight: it is not a visitor.
        sqlx::query(
            "INSERT INTO session_meta (gateway_session_id, owner_agent_id, origin, created_at, updated_at) \
             VALUES ($1, $2, 'knight_run', NOW(), NOW()) \
             ON CONFLICT (gateway_session_id) DO UPDATE \
             SET owner_agent_id = COALESCE(session_meta.owner_agent_id, EXCLUDED.owner_agent_id), \
                 updated_at = NOW()",
        )
        .bind(session_id)
        .bind(st.run.agent_id)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Remembers the session's cost before this run, to charge the run its growth. Returns
    /// whether the baseline is settled (stored now or before); false asks to try again later
    /// (no session id yet, gateway unreachable). Without a baseline the run is never charged the
    /// session's whole history (see `run_cost_usd`).
    async fn capture_cost_baseline(&self, st: &mut FollowState) -> bool {
        let Some(session_id) = st.run.gateway_session_id.clone() else {
            return false;
        };
        let already: Option<Option<Decimal>> =
            sqlx::query_scalar("SELECT cost_baseline_usd FROM agent_runs WHERE id = $1")
                .bind(st.run.id)
                .fetch_optional(&self.pool)
                .await
                .ok();
        if matches!(already, Some(Some(_))) {
            return true;
        }
        let baseline = match self.gateway.get_session(&st.target, &session_id).await {
            Ok(session) => session_cost_usd(&session).unwrap_or(0.0),
            // A run that starts a new transcript: nothing spent on it yet.
            Err(e) if e.is_not_found() => 0.0,
            Err(_) => return false,
        };
        sqlx::query(
            "UPDATE agent_runs SET cost_baseline_usd = $2 WHERE id = $1 AND cost_baseline_usd IS NULL",
        )
        .bind(st.run.id)
        .bind(Decimal::from_f64_retain(baseline).unwrap_or_default().round_dp(6))
        .execute(&self.pool)
        .await
        .is_ok()
    }

    /// Writes a follower update and publishes `KnightRunUpdated` when the status changed. A final
    /// status in the database is never overwritten.
    async fn persist(&self, st: &mut FollowState, patch: RunPatch) -> Result<(), ApiError> {
        let (approval_set, approval_val) = match patch.pending_approval {
            Some(v) => (true, v),
            None => (false, None),
        };
        let updated: Option<AgentRun> = sqlx::query_as(
            r#"
            UPDATE agent_runs
            SET status = CASE
                    WHEN status IN ('completed', 'failed', 'cancelled', 'interrupted') THEN status
                    ELSE COALESCE($2, status)
                END,
                last_event_seq = COALESCE($3, last_event_seq),
                steps_trace = $4,
                pending_approval = CASE WHEN $5 THEN $6 ELSE pending_approval END,
                output_text = COALESCE($7, output_text),
                error_message = COALESCE($8, error_message),
                input_tokens = COALESCE($9, input_tokens),
                output_tokens = COALESCE($10, output_tokens),
                estimated_cost_usd = COALESCE($11, estimated_cost_usd),
                finished_at = CASE WHEN $12 THEN COALESCE(finished_at, NOW()) ELSE finished_at END,
                updated_at = NOW()
            WHERE id = $1
            RETURNING *
            "#,
        )
        .bind(st.run.id)
        .bind(patch.status)
        .bind(st.last_seq)
        .bind(Value::Array(st.trace.clone()))
        .bind(approval_set)
        .bind(approval_val)
        .bind(patch.output_text)
        .bind(patch.error_message)
        .bind(patch.input_tokens)
        .bind(patch.output_tokens)
        .bind(patch.cost)
        .bind(patch.finished)
        .fetch_optional(&self.pool)
        .await?;
        let Some(run) = updated else {
            return Err(ApiError::not_found(format!(
                "Agent run '{}' disappeared",
                st.run.id
            )));
        };
        st.persisted_seq = st.last_seq;
        st.run = run;
        if st.run.status != st.published_status {
            st.published_status = st.run.status;
            self.emit_event(SystemEvent::KnightRunUpdated {
                run_id: st.run.id,
                agent_id: st.run.agent_id,
                agent_slug: st.agent_slug.clone(),
                status: st.run.status.as_str().to_string(),
                timestamp: Utc::now(),
            });
        }
        Ok(())
    }

    async fn flush_seq(&self, st: &mut FollowState) -> Result<(), ApiError> {
        if st.last_seq != st.persisted_seq {
            self.persist(st, RunPatch::default()).await?;
        }
        Ok(())
    }

    fn emit_activity(
        &self,
        st: &FollowState,
        kind: KnightActivityKind,
        tool: Option<String>,
        verb: Option<String>,
        preview: Option<String>,
    ) {
        self.emit_event(SystemEvent::KnightRunActivity {
            run_id: st.run.id,
            agent_id: st.run.agent_id,
            kind,
            tool,
            verb,
            preview,
            timestamp: Utc::now(),
        });
    }

    /// Applies one gateway event. Returns true when it ended the run.
    async fn apply_run_event(&self, st: &mut FollowState, ev: RunEvent) -> Result<bool, ApiError> {
        if let Some(seq) = ev.seq {
            if st.last_seq.is_some_and(|last| seq <= last) {
                return Ok(false); // replayed
            }
            st.last_seq = Some(seq);
        }
        let data = &ev.data;
        let at = Utc::now();
        let mut patch = RunPatch::default();
        let leave_queued = |st: &FollowState| {
            matches!(st.run.status, AgentRunStatus::Queued).then_some(AgentRunStatus::Running)
        };

        match ev.name.as_str() {
            "message.delta" => {
                if let Some(delta) = data.get("delta").and_then(Value::as_str) {
                    st.output_acc.push_str(delta);
                }
                if let Some(s) = leave_queued(st) {
                    patch.status = Some(s);
                } else if st.last_delta_flush.elapsed() < DELTA_FLUSH_EVERY {
                    return Ok(false);
                }
                st.last_delta_flush = Instant::now();
                let tail: String = {
                    let chars: Vec<char> = st.output_acc.chars().collect();
                    let start = chars.len().saturating_sub(ACTIVITY_PREVIEW_MAX_CHARS);
                    chars[start..].iter().collect()
                };
                self.emit_activity(
                    st,
                    KnightActivityKind::Message,
                    None,
                    Some("Writing…".to_string()),
                    Some(tail.trim().to_string()).filter(|t| !t.is_empty()),
                );
            }
            "message.interim" => {
                let preview = preview_of(data);
                st.push_trace(json!({ "kind": "message", "at": at, "text": preview }));
                patch.status = leave_queued(st);
                self.emit_activity(
                    st,
                    KnightActivityKind::Message,
                    None,
                    Some("Thinking aloud…".to_string()),
                    preview,
                );
            }
            "tool.started" => {
                let tool = str_field(data, &["tool", "tool_name", "name"]).unwrap_or("tool");
                let preview = preview_of(data);
                let verb = tool_verb(tool, preview.as_deref());
                st.push_trace(json!({
                    "kind": "tool_started", "at": at, "tool": tool, "verb": verb,
                    "preview": preview, "tool_call_id": data.get("tool_call_id"),
                }));
                patch.status = leave_queued(st);
                self.emit_activity(
                    st,
                    KnightActivityKind::ToolStarted,
                    Some(tool.to_string()),
                    Some(verb),
                    preview,
                );
            }
            "tool.completed" | "tool.failed" => {
                let tool = str_field(data, &["tool", "tool_name", "name"]).unwrap_or("tool");
                let preview = preview_of(data);
                let failed = ev.name == "tool.failed"
                    || data.get("error").and_then(Value::as_bool).unwrap_or(false);
                let verb = tool_verb(tool, preview.as_deref());
                st.push_trace(json!({
                    "kind": "tool_completed", "at": at, "tool": tool, "verb": verb,
                    "preview": preview, "error": failed, "duration": data.get("duration"),
                    "tool_call_id": data.get("tool_call_id"),
                }));
                self.emit_activity(
                    st,
                    KnightActivityKind::ToolCompleted,
                    Some(tool.to_string()),
                    Some(verb),
                    preview,
                );
            }
            "approval.request" => {
                let preview = preview_of(data);
                st.push_trace(json!({
                    "kind": "approval_requested", "at": at, "preview": preview,
                    "choices": data.get("choices"),
                }));
                patch.status = Some(AgentRunStatus::WaitingForApproval);
                patch.pending_approval = Some(Some(json!({ "kind": "approval", "event": data })));
                self.emit_activity(
                    st,
                    KnightActivityKind::ApprovalRequested,
                    None,
                    Some("Awaiting your approval…".to_string()),
                    preview,
                );
            }
            name if name.starts_with("clarify.") && name.ends_with("request") => {
                let preview = preview_of(data);
                st.push_trace(json!({ "kind": "clarify_requested", "at": at, "preview": preview }));
                patch.pending_approval = Some(Some(json!({ "kind": "clarify", "event": data })));
                self.emit_activity(
                    st,
                    KnightActivityKind::ClarifyRequested,
                    None,
                    Some("Has a question for you…".to_string()),
                    preview,
                );
            }
            "approval.responded" | "clarify.responded" => {
                st.push_trace(json!({
                    "kind": ev.name.replace('.', "_"), "at": at, "choice": data.get("choice"),
                }));
                if st.run.status == AgentRunStatus::WaitingForApproval {
                    patch.status = Some(AgentRunStatus::Running);
                }
                patch.pending_approval = Some(None);
            }
            "run.steered" => {
                st.push_trace(json!({ "kind": "steered", "at": at }));
                self.emit_activity(
                    st,
                    KnightActivityKind::Steered,
                    None,
                    Some("Changing course…".to_string()),
                    None,
                );
            }
            "run.queued" => {
                if !matches!(st.run.status, AgentRunStatus::Stopping) {
                    patch.status = Some(AgentRunStatus::Queued);
                }
            }
            "run.started" => patch.status = leave_queued(st),
            "subagent.start" | "subagent.complete" => {
                st.push_trace(json!({
                    "kind": ev.name.replace('.', "_"), "at": at,
                    "goal": data.get("goal"), "summary": data.get("summary"),
                }));
            }
            "replay.truncated" => {
                st.push_trace(json!({
                    "kind": "replay_truncated", "at": at,
                    "oldest_retained_seq": data.get("oldest_retained_seq"),
                }));
            }
            name if name.starts_with("run.") => {
                if let Some(status) = AgentRunStatus::from_gateway(&name[4..])
                    && status.is_final()
                {
                    self.finish_followed(st, status, data).await?;
                    return Ok(true);
                }
                return Ok(false);
            }
            // reasoning.available and unknown events: only the resume point moves.
            _ => {
                if st.last_delta_flush.elapsed() < DELTA_FLUSH_EVERY {
                    return Ok(false);
                }
                st.last_delta_flush = Instant::now();
            }
        }
        self.persist(st, patch).await?;
        Ok(false)
    }

    /// Ends a followed run from its terminal event or status payload.
    async fn finish_followed(
        &self,
        st: &mut FollowState,
        status: AgentRunStatus,
        payload: &Value,
    ) -> Result<(), ApiError> {
        let usage = payload.get("usage").filter(|u| u.is_object());
        let input_tokens = i32_tokens(
            usage
                .and_then(|u| u.get("input_tokens").or_else(|| u.get("prompt_tokens")))
                .or_else(|| payload.get("input_tokens")),
        );
        let output_tokens = i32_tokens(
            usage
                .and_then(|u| u.get("output_tokens").or_else(|| u.get("completion_tokens")))
                .or_else(|| payload.get("output_tokens")),
        );
        let output = payload
            .get("output")
            .or_else(|| payload.get("output_text"))
            .and_then(Value::as_str)
            .map(str::to_string)
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                let acc = st.output_acc.trim();
                (!acc.is_empty()).then(|| acc.to_string())
            });
        let error = match status {
            AgentRunStatus::Completed => None,
            _ => str_field(payload, &["error", "message", "turn_exit_reason"])
                .map(str::to_string)
                .or_else(|| match status {
                    AgentRunStatus::Cancelled => Some("Run cancelled".to_string()),
                    AgentRunStatus::Interrupted => Some("Run interrupted".to_string()),
                    _ => Some("Run failed".to_string()),
                }),
        };

        // Cost: reported, else the session's growth, else model_config prices.
        let session_cost_now = match st.run.gateway_session_id.clone() {
            Some(sid) => self
                .gateway
                .get_session(&st.target, &sid)
                .await
                .ok()
                .and_then(|s| session_cost_usd(&s)),
            None => None,
        };
        let baseline: Option<Decimal> =
            sqlx::query_scalar("SELECT cost_baseline_usd FROM agent_runs WHERE id = $1")
                .bind(st.run.id)
                .fetch_optional(&self.pool)
                .await?
                .flatten();
        let model_config: Value =
            sqlx::query_scalar("SELECT model_config FROM agents WHERE id = $1")
                .bind(st.run.agent_id)
                .fetch_optional(&self.pool)
                .await?
                .unwrap_or_else(|| json!({}));
        let cost = run_cost_usd(
            usage,
            session_cost_now,
            baseline,
            &model_config,
            input_tokens.unwrap_or(0) as i64,
            output_tokens.unwrap_or(0) as i64,
        );

        st.push_trace(json!({
            "kind": format!("run_{}", status.as_str()),
            "at": Utc::now(),
            "usage": usage,
            "runtime": payload.get("runtime"),
            "error": error,
        }));
        self.persist(
            st,
            RunPatch {
                status: Some(status),
                pending_approval: Some(None),
                output_text: output,
                error_message: error,
                input_tokens,
                output_tokens,
                cost: Some(cost),
                finished: true,
            },
        )
        .await?;
        // A run that spent the last of the budget sends the knight to the barracks.
        if let Ok(agent) = self.fetch_raw_agent(st.run.agent_id).await {
            let _ = self.compute_agent_telemetry(agent).await;
        }
        self.wake_dispatcher();
        Ok(())
    }

    /// Finishes a run straight from a payload (an admission that came back already final).
    pub async fn finish_run_from_payload(
        &self,
        run_id: Uuid,
        status: AgentRunStatus,
        payload: &Value,
    ) -> Result<AgentRun, ApiError> {
        let run = self.get_agent_run(run_id).await?;
        let mut st = self.follow_state(run).await?;
        if let Some(session_id) = str_field(payload, &["session_id"]) {
            self.set_run_session(&mut st, session_id).await?;
        }
        self.finish_followed(&mut st, status, payload).await?;
        Ok(st.run)
    }

    // ------------------------------------------------------------ run controls

    async fn controllable_run(&self, run_id: Uuid) -> Result<(AgentRun, String), ApiError> {
        let run = self.get_agent_run(run_id).await?;
        let Some(gw) = run.gateway_run_id.clone() else {
            return Err(ApiError::conflict(format!(
                "Run '{run_id}' never reached the gateway (dry run or refused)"
            )));
        };
        if run.status.is_final() {
            return Err(ApiError::conflict(format!(
                "Run '{run_id}' has already ended ({})",
                run.status
            )));
        }
        Ok((run, gw))
    }

    async fn publish_status_change(
        &self,
        before: AgentRunStatus,
        run_id: Uuid,
        status: AgentRunStatus,
    ) -> Result<AgentRun, ApiError> {
        let updated: Option<AgentRun> = sqlx::query_as(
            "UPDATE agent_runs SET status = $2, updated_at = NOW() \
             WHERE id = $1 AND status NOT IN ('completed', 'failed', 'cancelled', 'interrupted') \
             RETURNING *",
        )
        .bind(run_id)
        .bind(status)
        .fetch_optional(&self.pool)
        .await?;
        // Ended meanwhile (the follower got there first): nothing to change.
        let Some(run) = updated else {
            return self.get_agent_run(run_id).await;
        };
        if run.status != before {
            let slug: String = sqlx::query_scalar("SELECT slug FROM agents WHERE id = $1")
                .bind(run.agent_id)
                .fetch_optional(&self.pool)
                .await?
                .unwrap_or_default();
            self.emit_event(SystemEvent::KnightRunUpdated {
                run_id,
                agent_id: run.agent_id,
                agent_slug: slug,
                status: run.status.as_str().to_string(),
                timestamp: Utc::now(),
            });
        }
        Ok(run)
    }

    /// `POST /api/agent-runs/{id}/stop`.
    pub async fn stop_agent_run(&self, run_id: Uuid) -> Result<RunControlResponse, ApiError> {
        let (run, gw) = self.controllable_run(run_id).await?;
        let target = self.run_gateway_target(&run).await;
        let answer = self
            .gateway
            .stop_run(&target, &gw)
            .await
            .map_err(|e| e.to_api_error())?;
        let reported = answer
            .get("status")
            .and_then(Value::as_str)
            .and_then(AgentRunStatus::from_gateway)
            .unwrap_or(AgentRunStatus::Stopping);
        let run = if reported.is_final() {
            self.finish_run_from_payload(run_id, reported, &answer).await?
        } else {
            self.publish_status_change(run.status, run_id, AgentRunStatus::Stopping)
                .await?
        };
        self.spawn_run_follower(run_id);
        Ok(RunControlResponse {
            run,
            gateway: answer,
        })
    }

    /// `POST /api/agent-runs/{id}/steer`.
    pub async fn steer_agent_run(
        &self,
        run_id: Uuid,
        req: SteerRunRequest,
    ) -> Result<RunControlResponse, ApiError> {
        let message = req.message.trim();
        if message.is_empty() {
            return Err(ApiError::bad_request("Steer message must not be empty"));
        }
        let (run, gw) = self.controllable_run(run_id).await?;
        let target = self.run_gateway_target(&run).await;
        let answer = self
            .gateway
            .steer_run(&target, &gw, message)
            .await
            .map_err(|e| e.to_api_error())?;
        Ok(RunControlResponse {
            run: self.get_agent_run(run_id).await?,
            gateway: answer,
        })
    }

    /// `POST /api/agent-runs/{id}/approval`.
    pub async fn approve_agent_run(
        &self,
        run_id: Uuid,
        req: RunApprovalRequest,
    ) -> Result<RunControlResponse, ApiError> {
        let choice = normalize_approval_choice(&req.choice)?;
        let (run, gw) = self.controllable_run(run_id).await?;
        let target = self.run_gateway_target(&run).await;
        let answer = self
            .gateway
            .approve_run(
                &target,
                &gw,
                &choice,
                req.request_id.as_deref(),
                req.all.unwrap_or(false),
            )
            .await
            .map_err(|e| e.to_api_error())?;
        let run = if run.status == AgentRunStatus::WaitingForApproval {
            sqlx::query("UPDATE agent_runs SET pending_approval = NULL, updated_at = NOW() WHERE id = $1")
                .bind(run_id)
                .execute(&self.pool)
                .await?;
            self.publish_status_change(run.status, run_id, AgentRunStatus::Running)
                .await?
        } else {
            self.get_agent_run(run_id).await?
        };
        Ok(RunControlResponse {
            run,
            gateway: answer,
        })
    }

    /// `POST /api/agent-runs/{id}/clarify`.
    pub async fn clarify_agent_run(
        &self,
        run_id: Uuid,
        req: RunClarifyRequest,
    ) -> Result<RunControlResponse, ApiError> {
        let answer_text = req.answer.trim();
        if answer_text.is_empty() {
            return Err(ApiError::bad_request("Clarify answer must not be empty"));
        }
        let (run, gw) = self.controllable_run(run_id).await?;
        let target = self.run_gateway_target(&run).await;
        let answer = self
            .gateway
            .clarify_run(&target, &gw, answer_text, req.request_id.as_deref())
            .await
            .map_err(|e| e.to_api_error())?;
        sqlx::query(
            "UPDATE agent_runs SET pending_approval = NULL, updated_at = NOW() \
             WHERE id = $1 AND pending_approval->>'kind' = 'clarify'",
        )
        .bind(run_id)
        .execute(&self.pool)
        .await?;
        Ok(RunControlResponse {
            run: self.get_agent_run(run_id).await?,
            gateway: answer,
        })
    }

    /// The gateway event stream of a run for the browser (`GET /api/agent-runs/{id}/stream`),
    /// resumed after `last_seq`. `Err(run)` when the gateway has no stream for it any more (the
    /// caller then sends a one-event snapshot).
    pub async fn open_run_stream(
        &self,
        run_id: Uuid,
        last_seq: Option<i64>,
    ) -> Result<Result<reqwest::Response, AgentRun>, ApiError> {
        let run = self.get_agent_run(run_id).await?;
        let Some(gw) = run.gateway_run_id.clone() else {
            return Ok(Err(run));
        };
        let target = self.run_gateway_target(&run).await;
        match self.gateway.run_events(&target, &gw, last_seq).await {
            Ok(resp) => Ok(Ok(resp)),
            Err(e) if e.is_not_found() => Ok(Err(run)),
            Err(GatewayError::Offline) => Ok(Err(run)),
            Err(e) => Err(e.to_api_error()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verbs_for_native_vault_and_mcp_tools() {
        assert_eq!(tool_verb("read_file", Some("/vault/Inbox/note.md")), "Reading notes…");
        assert_eq!(tool_verb("read_file", Some("src/main.rs")), "Reading files…");
        assert_eq!(tool_verb("search_files", Some("query in /vault")), "Searching vault…");
        assert_eq!(tool_verb("terminal", Some("ls -la")), "Running commands…");
        assert_eq!(tool_verb("web_search", None), "Searching the web…");
        assert_eq!(tool_verb("browser_navigate", None), "Browsing…");
        assert_eq!(tool_verb("mcp__plm__todos_list_tasks", None), "Calling Todos…");
        assert_eq!(tool_verb("mcp__plm__finance_upsert_asset", None), "Calling Finance…");
        assert_eq!(tool_verb("mcp__github__create_issue", None), "Calling github…");
        assert_eq!(tool_verb("mcp_plm_goals_list", None), "Calling Goals…");
        assert_eq!(tool_verb("tool_search", None), "Looking up tools…");
        assert_eq!(tool_verb("some_new_tool", None), "Using some new tool…");
    }

    #[test]
    fn session_cost_prefers_actual() {
        assert_eq!(
            session_cost_usd(&json!({"estimated_cost_usd": 0.5, "actual_cost_usd": 0.7})),
            Some(0.7)
        );
        assert_eq!(
            session_cost_usd(&json!({"estimated_cost_usd": 0.5, "actual_cost_usd": 0})),
            Some(0.5)
        );
        assert_eq!(session_cost_usd(&json!({})), None);
    }
}
