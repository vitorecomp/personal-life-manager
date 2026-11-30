//! The quest board (`agent_quests`) and its dispatcher.
//!
//! A quest is a prompt for one knight. It comes from the operator (`POST /api/agents/{id}/quests`,
//! the legacy `/dispatch`), a cron / event / webhook trigger, or (later) the council and recruit
//! flows. Quests wait on the board in `position` order until the dispatcher hands them to the
//! gateway (`POST /v1/runs`): one run per knight at a time, never past `HERMES_GATEWAY_MAX_RUNS`
//! when set. A 429 (gateway full) or an unreachable gateway leaves the quest queued with a growing
//! backoff (`attempts`, `next_attempt_at`); a request the gateway rejects outright becomes a failed
//! run. The quest id is the run's `Idempotency-Key`, so a retry after a lost answer can't start the
//! run twice.
//!
//! The dispatcher loop runs in the process holding the knight scheduler role; starting a quest
//! from a request (the "start right away if there is room" path) goes through the same
//! [`IntelligenceService::try_start_quest`], which claims the row first (`claimed_until`).

use chrono::{DateTime, Duration as ChronoDuration, Utc};
use hermes_domain::{
    Agent, AgentQuest, AgentRun, AgentRunStatus, AgentTrigger, AgentTriggerType, ApiError,
    CreateQuestRequest, EnqueueQuestResponse, QuestListQuery, QuestSource, QuestStatus,
    SystemEvent, UpdateQuestRequest, new_uuid_v7,
};
use rust_decimal::Decimal;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::gateway_client::{CreateRunRequest, GatewayError, GatewayTarget};
use crate::knights::IntoAgentLookup;
use crate::service::IntelligenceService;

/// Longest quest input (`agent_quests.input`).
pub const QUEST_INPUT_MAX_CHARS: usize = 32_000;
/// Longest quest title.
pub const QUEST_TITLE_MAX_CHARS: usize = 120;
/// Input of a quest started without one (the legacy `/dispatch` with no input).
pub const DEFAULT_QUEST_INPUT: &str = "Carry out your standing orders for today and report back.";
/// Header carrying a webhook trigger's shared secret.
pub const WEBHOOK_SECRET_HEADER: &str = "x-webhook-secret";
/// Shortest accepted webhook secret.
pub const WEBHOOK_SECRET_MIN_CHARS: usize = 16;

/// The memory scope of a knight's runs (`X-Hermes-Session-Key`).
pub fn knight_session_key(slug: &str) -> String {
    format!("knight-{slug}")
}

/// The run's `Idempotency-Key` for a quest.
pub fn quest_idempotency_key(quest_id: Uuid) -> String {
    format!("quest-{}", quest_id.simple())
}

/// A quest's label: its input's first non-empty line, cut to [`QUEST_TITLE_MAX_CHARS`].
pub fn quest_title_from_input(input: &str) -> String {
    let line = input
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("Quest");
    truncate_chars(line, QUEST_TITLE_MAX_CHARS)
}

pub(crate) fn truncate_chars(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let cut: String = text.chars().take(max.saturating_sub(1)).collect();
    format!("{}…", cut.trim_end())
}

/// The next time a cron expression fires after `after` (UTC, like the scheduler). Accepts 5-field
/// (`0 7 * * *`) and 6-field (`0 0 7 * * *`, seconds first) expressions.
pub fn next_cron_occurrence(expr: &str, after: DateTime<Utc>) -> Result<DateTime<Utc>, String> {
    let normalized = crate::knights::normalize_cron_for_scheduler(expr);
    let cron = croner::parser::CronParser::builder()
        .seconds(croner::parser::Seconds::Required)
        .dom_and_dow(true)
        .build()
        .parse(&normalized)
        .map_err(|e| e.to_string())?;
    cron.find_next_occurrence(&after, false)
        .map_err(|e| e.to_string())
}

/// The cron expression of a trigger's `config_json` (`cron`, or the older `cron_expr`).
pub fn trigger_cron_expr(config: &Value) -> Option<String> {
    config
        .get("cron")
        .or_else(|| config.get("cron_expr"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

/// Hex SHA-256 of a webhook secret (what `config_json.secret_sha256` stores).
pub fn hash_webhook_secret(secret: &str) -> String {
    hex::encode(Sha256::digest(secret.as_bytes()))
}

/// Compares two byte strings in time independent of where they differ.
pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Whether `presented` is the webhook secret whose hash `config_json.secret_sha256` holds.
pub fn webhook_secret_matches(config: &Value, presented: &str) -> bool {
    let Some(stored) = config.get("secret_sha256").and_then(Value::as_str) else {
        return false;
    };
    let Ok(stored) = hex::decode(stored) else {
        return false;
    };
    let presented = Sha256::digest(presented.trim().as_bytes());
    constant_time_eq(&stored, presented.as_slice())
}

/// A random webhook secret (32 bytes, hex).
pub fn generate_webhook_secret() -> String {
    use rand::RngCore;
    let mut bytes = [0u8; 32];
    rand::rng().fill_bytes(&mut bytes);
    format!("plm_whk_{}", hex::encode(bytes))
}

/// Why a quest didn't start now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeferReason {
    /// The knight is on another run.
    KnightBusy,
    /// Disabled, in the barracks, or out of budget.
    KnightPaused,
    /// The gateway is at `max_concurrent_runs` (429 or `HERMES_GATEWAY_MAX_RUNS`).
    GatewayFull,
    /// The gateway is down, unconfigured, or refuses our key.
    GatewayUnavailable,
}

/// What [`IntelligenceService::try_start_quest`] did.
#[derive(Debug, Clone)]
pub enum QuestStart {
    /// Handed to the gateway (or refused outright: the run is then `failed`).
    Dispatched(AgentRun),
    /// Still queued.
    Deferred {
        quest: AgentQuest,
        reason: DeferReason,
    },
    /// Not queued any more, or another dispatcher holds it.
    Skipped(AgentQuest),
}

/// `SELECT` of a quest with its knight's slug and name.
const QUEST_SELECT: &str = "SELECT q.*, a.slug AS agent_slug, a.name AS agent_name \
     FROM agent_quests q JOIN agents a ON a.id = q.agent_id";

/// `base * 2^(attempts - 1)`, capped at `max`.
fn backoff(base: std::time::Duration, max: std::time::Duration, attempts: i32) -> ChronoDuration {
    let exp = attempts.clamp(1, 16) - 1;
    let secs = (base.as_secs_f64().max(0.01) * 2f64.powi(exp)).min(max.as_secs_f64());
    ChronoDuration::milliseconds((secs * 1000.0) as i64)
}

impl IntelligenceService {
    // ------------------------------------------------------------------ reads

    pub async fn get_quest(&self, quest_id: Uuid) -> Result<AgentQuest, ApiError> {
        sqlx::query_as::<_, AgentQuest>(&format!("{QUEST_SELECT} WHERE q.id = $1"))
            .bind(quest_id)
            .fetch_optional(&self.pool)
            .await?
            .ok_or_else(|| ApiError::not_found(format!("Quest '{quest_id}' not found")))
    }

    /// Quests on the board (default: the queued ones, in run order).
    pub async fn list_quests(&self, query: QuestListQuery) -> Result<Vec<AgentQuest>, ApiError> {
        let status = query.status.unwrap_or(QuestStatus::Queued);
        let limit = query.limit.unwrap_or(200).clamp(1, 500);
        let order = if status == QuestStatus::Queued {
            "q.position ASC, q.created_at ASC"
        } else {
            "q.updated_at DESC"
        };
        let rows = sqlx::query_as::<_, AgentQuest>(&format!(
            "{QUEST_SELECT} WHERE q.status = $1 AND ($2::uuid IS NULL OR q.agent_id = $2) \
             ORDER BY {order} LIMIT $3"
        ))
        .bind(status)
        .bind(query.agent_id)
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows)
    }

    /// Knight runs the gateway is working on (not final, admitted).
    pub async fn active_gateway_runs(&self) -> Result<i64, ApiError> {
        let n: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM agent_runs \
             WHERE gateway_run_id IS NOT NULL \
               AND status IN ('queued', 'running', 'waiting_for_approval', 'stopping')",
        )
        .fetch_one(&self.pool)
        .await?;
        Ok(n)
    }

    /// Until when the gateway said it was full, if still in the future.
    pub fn gateway_busy_until(&self) -> Option<DateTime<Utc>> {
        let guard = self.gateway_busy_until.lock().ok()?;
        guard.filter(|t| *t > Utc::now())
    }

    fn mark_gateway_busy(&self, until: DateTime<Utc>) {
        if let Ok(mut guard) = self.gateway_busy_until.lock() {
            *guard = Some(guard.map_or(until, |t| t.max(until)));
        }
    }

    /// Wakes the dispatcher (no-op when none runs in this process).
    pub fn wake_dispatcher(&self) {
        self.dispatch_notify.notify_one();
    }

    /// Where a knight's runs go: default knights share the main profile; a champion's go to its own
    /// profile (`/p/knight-<slug>/...`) with that profile's `API_SERVER_KEY` (see `champions`).
    pub async fn knight_gateway_target(&self, agent: &Agent) -> GatewayTarget {
        if agent.is_champion
            && let Some(profile) = agent
                .hermes_profile
                .as_deref()
                .map(str::trim)
                .filter(|p| !p.is_empty())
        {
            return GatewayTarget::profile(profile, self.champion_api_key(agent).await);
        }
        GatewayTarget::main()
    }

    /// A champion profile's `API_SERVER_KEY`, read from the profile's `.env` at call time.
    pub async fn champion_api_key(&self, agent: &Agent) -> Option<String> {
        self.read_champion_api_key(agent).await
    }

    /// The target of an existing run (the profile it was sent to).
    pub async fn run_gateway_target(&self, run: &AgentRun) -> GatewayTarget {
        match run.gateway_profile.as_deref().filter(|p| !p.is_empty()) {
            Some(profile) => {
                let agent = self.fetch_raw_agent(run.agent_id).await.ok();
                let key = match agent {
                    Some(ref a) => self.champion_api_key(a).await,
                    None => None,
                };
                GatewayTarget::profile(profile, key)
            }
            None => GatewayTarget::main(),
        }
    }

    // ---------------------------------------------------------------- writes

    /// Puts a quest on the board for a knight. Refused (409) while the knight is disabled, in the
    /// barracks or out of budget, as dispatching was.
    pub async fn enqueue_quest(
        &self,
        lookup: impl IntoAgentLookup,
        req: CreateQuestRequest,
        source: QuestSource,
        trigger_id: Option<Uuid>,
    ) -> Result<AgentQuest, ApiError> {
        let quest = self.insert_quest(lookup, req, source, trigger_id).await?;
        self.wake_dispatcher();
        Ok(quest)
    }

    async fn insert_quest(
        &self,
        lookup: impl IntoAgentLookup,
        req: CreateQuestRequest,
        source: QuestSource,
        trigger_id: Option<Uuid>,
    ) -> Result<AgentQuest, ApiError> {
        let telemetry = self.get_agent(lookup).await?;
        let input = req.input.trim();
        if input.is_empty() {
            return Err(ApiError::bad_request("Quest input must not be empty"));
        }
        if input.chars().count() > QUEST_INPUT_MAX_CHARS {
            return Err(ApiError::bad_request(format!(
                "Quest input is longer than {QUEST_INPUT_MAX_CHARS} characters"
            )));
        }
        let session_id = req
            .session_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        if session_id.as_ref().is_some_and(|s| s.len() > 256) {
            return Err(ApiError::bad_request("session_id is longer than 256 characters"));
        }
        if telemetry.is_paused {
            return Err(ApiError::conflict(format!(
                "Knight '{}' is paused (disabled, in the standby barracks, or out of budget: {} / {} cents spent)",
                telemetry.agent.slug, telemetry.spent_month_cents, telemetry.agent.monthly_budget_cents
            )));
        }
        let title = req
            .title
            .as_deref()
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .map(|t| truncate_chars(t, QUEST_TITLE_MAX_CHARS))
            .unwrap_or_else(|| quest_title_from_input(input));

        let id = new_uuid_v7();
        sqlx::query(
            r#"
            INSERT INTO agent_quests (
                id, agent_id, title, input, session_id, position, status, source, trigger_id,
                created_at, updated_at
            )
            VALUES (
                $1, $2, $3, $4, $5,
                (SELECT COALESCE(MAX(position) + 1, 0) FROM agent_quests WHERE status = 'queued'),
                'queued', $6, $7, NOW(), NOW()
            )
            "#,
        )
        .bind(id)
        .bind(telemetry.agent.id)
        .bind(&title)
        .bind(input)
        .bind(&session_id)
        .bind(source)
        .bind(trigger_id)
        .execute(&self.pool)
        .await?;

        self.get_quest(id).await
    }

    /// Queues a quest and starts it right away when the knight is free and the gateway has room.
    pub async fn create_quest_and_try_start(
        &self,
        lookup: impl IntoAgentLookup,
        req: CreateQuestRequest,
        source: QuestSource,
        trigger_id: Option<Uuid>,
    ) -> Result<EnqueueQuestResponse, ApiError> {
        // Tried here first; the dispatcher is woken only when the quest has to wait.
        let quest = self.insert_quest(lookup, req, source, trigger_id).await?;
        let started = self.try_start_quest(quest.id).await;
        let res = match started {
            Ok(QuestStart::Dispatched(run)) => {
                return Ok(EnqueueQuestResponse {
                    quest: self.get_quest(quest.id).await?,
                    run: Some(run),
                });
            }
            Ok(QuestStart::Deferred { quest, .. }) => EnqueueQuestResponse { quest, run: None },
            // A dispatcher got to it first: report its run when it has one.
            Ok(QuestStart::Skipped(quest)) => {
                let run = match quest.run_id {
                    Some(run_id) => self.get_agent_run(run_id).await.ok(),
                    None => None,
                };
                EnqueueQuestResponse { quest, run }
            }
            Err(e) => {
                self.wake_dispatcher();
                return Err(e);
            }
        };
        self.wake_dispatcher();
        Ok(res)
    }

    /// `PATCH /api/quests/{id}`: reorder (0-based index among queued quests), retitle or cancel a
    /// queued quest.
    pub async fn update_quest(
        &self,
        quest_id: Uuid,
        req: UpdateQuestRequest,
    ) -> Result<AgentQuest, ApiError> {
        let quest = self.get_quest(quest_id).await?;
        if quest.status != QuestStatus::Queued {
            return Err(ApiError::conflict(format!(
                "Quest '{quest_id}' is {} (only queued quests change; stop its run instead)",
                match quest.status {
                    QuestStatus::Dispatched => "already dispatched",
                    QuestStatus::Cancelled => "cancelled",
                    QuestStatus::Queued => "queued",
                }
            )));
        }

        if let Some(title) = req.title.as_deref() {
            let t = title.trim();
            if t.is_empty() {
                return Err(ApiError::bad_request("Quest title must not be empty"));
            }
            sqlx::query(
                "UPDATE agent_quests SET title = $2, updated_at = NOW() WHERE id = $1 AND status = 'queued'",
            )
            .bind(quest_id)
            .bind(truncate_chars(t, QUEST_TITLE_MAX_CHARS))
            .execute(&self.pool)
            .await?;
        }

        match req.status {
            Some(QuestStatus::Cancelled) => {
                let done = sqlx::query(
                    "UPDATE agent_quests SET status = 'cancelled', claimed_until = NULL, updated_at = NOW() \
                     WHERE id = $1 AND status = 'queued'",
                )
                .bind(quest_id)
                .execute(&self.pool)
                .await?;
                if done.rows_affected() == 0 {
                    return Err(ApiError::conflict(format!(
                        "Quest '{quest_id}' was dispatched meanwhile; stop its run instead"
                    )));
                }
                return self.get_quest(quest_id).await;
            }
            Some(QuestStatus::Queued) | None => {}
            Some(QuestStatus::Dispatched) => {
                return Err(ApiError::bad_request(
                    "A quest is dispatched by the dispatcher, not by PATCH",
                ));
            }
        }

        // `before_quest_id` (resolved against the board as it is now) wins over `position` (an
        // index from the client's snapshot).
        let target = match (req.before_quest_id, req.position) {
            (Some(before), _) => Some(Err(before)),
            (None, Some(index)) => Some(Ok(index)),
            (None, None) => None,
        };
        if let Some(target) = target {
            let mut tx = self.pool.begin().await?;
            let mut ids: Vec<Uuid> = sqlx::query_scalar(
                "SELECT id FROM agent_quests WHERE status = 'queued' \
                 ORDER BY position ASC, created_at ASC FOR UPDATE",
            )
            .fetch_all(&mut *tx)
            .await?;
            if let Some(pos) = ids.iter().position(|id| *id == quest_id) {
                ids.remove(pos);
                let at = match target {
                    Ok(index) => (index.max(0) as usize).min(ids.len()),
                    Err(None) => ids.len(),
                    Err(Some(before)) if before == quest_id => pos.min(ids.len()),
                    Err(Some(before)) => match ids.iter().position(|id| *id == before) {
                        Some(at) => at,
                        None => {
                            return Err(ApiError::conflict(format!(
                                "Quest '{before}' is no longer on the board (dispatched, cancelled \
                                 or unknown): refresh the board and move the quest again"
                            )));
                        }
                    },
                };
                ids.insert(at, quest_id);
                let positions: Vec<i64> = (0..ids.len() as i64).collect();
                sqlx::query(
                    "UPDATE agent_quests SET position = data.pos, updated_at = NOW() \
                     FROM UNNEST($1::uuid[], $2::bigint[]) AS data(id, pos) \
                     WHERE agent_quests.id = data.id",
                )
                .bind(&ids)
                .bind(&positions)
                .execute(&mut *tx)
                .await?;
            }
            tx.commit().await?;
        }

        self.get_quest(quest_id).await
    }

    async fn release_quest(
        &self,
        quest_id: Uuid,
        last_error: Option<&str>,
        retry_in: Option<ChronoDuration>,
        count_attempt: bool,
    ) -> Result<AgentQuest, ApiError> {
        let next = retry_in.map(|d| Utc::now() + d);
        sqlx::query(
            "UPDATE agent_quests \
             SET claimed_until = NULL, \
                 last_error = COALESCE($2, last_error), \
                 next_attempt_at = $3, \
                 attempts = attempts + CASE WHEN $4 THEN 1 ELSE 0 END, \
                 updated_at = NOW() \
             WHERE id = $1",
        )
        .bind(quest_id)
        .bind(last_error)
        .bind(next)
        .bind(count_attempt)
        .execute(&self.pool)
        .await?;
        self.get_quest(quest_id).await
    }

    /// The `instructions` of a knight's runs: its rendered SOUL plus its briefing.
    pub async fn knight_instructions(&self, agent: &Agent) -> Result<String, ApiError> {
        let mut soul = self.render_soul_prompt(&agent.system_prompt).await?;
        if let Some(briefing) = agent
            .briefing
            .as_deref()
            .map(str::trim)
            .filter(|b| !b.is_empty())
        {
            soul.push_str("\n\n## Briefing\n");
            soul.push_str(briefing);
        }
        Ok(soul)
    }

    /// The `POST /v1/runs` body of a quest.
    pub async fn quest_run_request(
        &self,
        agent: &Agent,
        quest: &AgentQuest,
    ) -> Result<CreateRunRequest, ApiError> {
        let cfg = &agent.model_config;
        let text = |key: &str| {
            cfg.get(key)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        };
        Ok(CreateRunRequest {
            input: quest.input.clone(),
            instructions: Some(self.knight_instructions(agent).await?),
            session_id: quest.session_id.clone(),
            model: text("model"),
            provider: text("provider"),
            model_options: cfg
                .get("model_options")
                .filter(|v| v.as_object().is_some_and(|o| !o.is_empty()))
                .cloned(),
        })
    }

    /// Tries to hand one queued quest to the gateway now. See the module docs.
    pub async fn try_start_quest(&self, quest_id: Uuid) -> Result<QuestStart, ApiError> {
        let tuning = self.guild_tuning;
        let claimed: Option<AgentQuest> = sqlx::query_as(
            "WITH c AS ( \
                UPDATE agent_quests \
                SET claimed_until = NOW() + make_interval(secs => $2), updated_at = NOW() \
                WHERE id = $1 AND status = 'queued' \
                  AND (claimed_until IS NULL OR claimed_until < NOW()) \
                RETURNING * \
             ) \
             SELECT c.*, a.slug AS agent_slug, a.name AS agent_name \
             FROM c JOIN agents a ON a.id = c.agent_id",
        )
        .bind(quest_id)
        .bind(tuning.claim_ttl.as_secs_f64())
        .fetch_optional(&self.pool)
        .await?;
        let Some(quest) = claimed else {
            return Ok(QuestStart::Skipped(self.get_quest(quest_id).await?));
        };

        let telemetry = match self.get_agent(quest.agent_id).await {
            Ok(t) => t,
            Err(e) => {
                self.release_quest(quest.id, Some(e.message()), None, false)
                    .await?;
                return Err(e);
            }
        };
        let agent = telemetry.agent.clone();

        if telemetry.is_paused {
            let quest = self
                .release_quest(
                    quest.id,
                    Some("knight paused (disabled, in the barracks, or out of budget)"),
                    Some(ChronoDuration::seconds(60)),
                    false,
                )
                .await?;
            return Ok(QuestStart::Deferred {
                quest,
                reason: DeferReason::KnightPaused,
            });
        }

        let busy: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM agent_runs WHERE agent_id = $1 AND is_dry_run = FALSE \
             AND status IN ('queued', 'running', 'waiting_for_approval', 'stopping'))",
        )
        .bind(agent.id)
        .fetch_one(&self.pool)
        .await?;
        if busy {
            let quest = self.release_quest(quest.id, None, None, false).await?;
            return Ok(QuestStart::Deferred {
                quest,
                reason: DeferReason::KnightBusy,
            });
        }

        if self.gateway_busy_until().is_some() {
            let quest = self
                .release_quest(quest.id, Some("gateway at capacity"), None, false)
                .await?;
            return Ok(QuestStart::Deferred {
                quest,
                reason: DeferReason::GatewayFull,
            });
        }
        if let Some(max) = self.gateway_max_runs
            && self.active_gateway_runs().await? >= max
        {
            let quest = self
                .release_quest(
                    quest.id,
                    Some(&format!("gateway at capacity ({max} runs)")),
                    None,
                    false,
                )
                .await?;
            return Ok(QuestStart::Deferred {
                quest,
                reason: DeferReason::GatewayFull,
            });
        }

        let body = match self.quest_run_request(&agent, &quest).await {
            Ok(b) => b,
            Err(e) => {
                self.release_quest(quest.id, Some(e.message()), None, false)
                    .await?;
                return Err(e);
            }
        };
        let target = self.knight_gateway_target(&agent).await;
        let session_key = knight_session_key(&agent.slug);
        let idempotency_key = quest_idempotency_key(quest.id);

        match self
            .gateway
            .create_run(&target, &body, Some(&session_key), Some(&idempotency_key))
            .await
        {
            Ok(accepted) => {
                let status = AgentRunStatus::from_gateway(&accepted.status)
                    .unwrap_or(AgentRunStatus::Queued);
                let trace = json!([{
                    "kind": "dispatched",
                    "at": Utc::now(),
                    "quest_id": quest.id,
                    "source": quest.source,
                    "gateway_run_id": accepted.run_id,
                    "replayed": accepted.replayed,
                    "profile": target.profile,
                }]);
                let mut tx = self.pool.begin().await?;
                let run: AgentRun = sqlx::query_as(
                    r#"
                    INSERT INTO agent_runs (
                        id, agent_id, trigger_id, quest_id, hermes_session_key, is_dry_run, status,
                        steps_trace, input_tokens, output_tokens, estimated_cost_usd, error_message,
                        started_at, finished_at, gateway_run_id, gateway_session_id, gateway_profile,
                        updated_at
                    )
                    VALUES (
                        $1, $2, $3, $4, $5, FALSE, $6,
                        $7, 0, 0, 0, NULL,
                        NOW(), NULL, $8, $9, $10,
                        NOW()
                    )
                    ON CONFLICT (gateway_run_id) WHERE gateway_run_id IS NOT NULL
                    DO UPDATE SET updated_at = NOW()
                    RETURNING *
                    "#,
                )
                .bind(new_uuid_v7())
                .bind(agent.id)
                .bind(quest.trigger_id)
                .bind(quest.id)
                .bind(&session_key)
                .bind(status)
                .bind(&trace)
                .bind(&accepted.run_id)
                .bind(&quest.session_id)
                .bind(&target.profile)
                .fetch_one(&mut *tx)
                .await?;
                sqlx::query(
                    "UPDATE agent_quests SET status = 'dispatched', run_id = $2, dispatched_at = NOW(), \
                     claimed_until = NULL, last_error = NULL, next_attempt_at = NULL, updated_at = NOW() \
                     WHERE id = $1",
                )
                .bind(quest.id)
                .bind(run.id)
                .execute(&mut *tx)
                .await?;
                tx.commit().await?;

                if let Some(trigger_id) = quest.trigger_id {
                    let _ = sqlx::query(
                        "UPDATE agent_triggers SET last_run_at = NOW(), updated_at = NOW() WHERE id = $1",
                    )
                    .bind(trigger_id)
                    .execute(&self.pool)
                    .await;
                }

                self.emit_event(SystemEvent::KnightRunUpdated {
                    run_id: run.id,
                    agent_id: agent.id,
                    agent_slug: agent.slug.clone(),
                    status: run.status.as_str().to_string(),
                    timestamp: Utc::now(),
                });

                // Some gateways (and test doubles) answer with the finished run right away.
                let run = if status.is_final() {
                    self.finish_run_from_payload(run.id, status, &accepted.body)
                        .await?
                } else {
                    self.spawn_run_follower(run.id);
                    run
                };
                Ok(QuestStart::Dispatched(run))
            }
            Err(GatewayError::Capacity {
                retry_after,
                message,
            }) => {
                let wait = retry_after
                    .map(|d| ChronoDuration::milliseconds(d.as_millis() as i64))
                    .unwrap_or_else(|| {
                        backoff(tuning.quest_backoff_base, tuning.quest_backoff_max, 1)
                    });
                self.mark_gateway_busy(Utc::now() + wait);
                let attempts = quest.attempts + 1;
                let quest = self
                    .release_quest(
                        quest.id,
                        Some(&format!("gateway at capacity: {message}")),
                        Some(backoff(
                            tuning.quest_backoff_base,
                            tuning.quest_backoff_max,
                            attempts,
                        )),
                        true,
                    )
                    .await?;
                Ok(QuestStart::Deferred {
                    quest,
                    reason: DeferReason::GatewayFull,
                })
            }
            Err(err) if err.is_transient() => {
                let attempts = quest.attempts + 1;
                let quest = self
                    .release_quest(
                        quest.id,
                        Some(&err.to_string()),
                        Some(backoff(
                            tuning.quest_backoff_base,
                            tuning.quest_backoff_max,
                            attempts,
                        )),
                        true,
                    )
                    .await?;
                Ok(QuestStart::Deferred {
                    quest,
                    reason: DeferReason::GatewayUnavailable,
                })
            }
            Err(err) => {
                // The gateway refuses this request as such: retrying won't help.
                let message = err.to_string();
                let trace = json!([{
                    "kind": "rejected",
                    "at": Utc::now(),
                    "quest_id": quest.id,
                    "error": message,
                }]);
                let mut tx = self.pool.begin().await?;
                let run: AgentRun = sqlx::query_as(
                    r#"
                    INSERT INTO agent_runs (
                        id, agent_id, trigger_id, quest_id, hermes_session_key, is_dry_run, status,
                        steps_trace, input_tokens, output_tokens, estimated_cost_usd, error_message,
                        started_at, finished_at, gateway_profile, updated_at
                    )
                    VALUES ($1, $2, $3, $4, $5, FALSE, 'failed', $6, 0, 0, 0, $7, NOW(), NOW(), $8, NOW())
                    RETURNING *
                    "#,
                )
                .bind(new_uuid_v7())
                .bind(agent.id)
                .bind(quest.trigger_id)
                .bind(quest.id)
                .bind(&session_key)
                .bind(&trace)
                .bind(&message)
                .bind(&target.profile)
                .fetch_one(&mut *tx)
                .await?;
                sqlx::query(
                    "UPDATE agent_quests SET status = 'dispatched', run_id = $2, dispatched_at = NOW(), \
                     claimed_until = NULL, last_error = $3, updated_at = NOW() WHERE id = $1",
                )
                .bind(quest.id)
                .bind(run.id)
                .bind(&message)
                .execute(&mut *tx)
                .await?;
                tx.commit().await?;
                self.emit_event(SystemEvent::KnightRunUpdated {
                    run_id: run.id,
                    agent_id: agent.id,
                    agent_slug: agent.slug.clone(),
                    status: AgentRunStatus::Failed.as_str().to_string(),
                    timestamp: Utc::now(),
                });
                Ok(QuestStart::Dispatched(run))
            }
        }
    }

    /// One pass over the board: starts what can start, in order. Returns how many started.
    pub async fn dispatch_queued_quests(&self) -> Result<usize, ApiError> {
        if self.gateway_busy_until().is_some() {
            return Ok(0);
        }
        let candidates: Vec<Uuid> = sqlx::query_scalar(
            "SELECT id FROM agent_quests \
             WHERE status = 'queued' \
               AND (next_attempt_at IS NULL OR next_attempt_at <= NOW()) \
               AND (claimed_until IS NULL OR claimed_until < NOW()) \
             ORDER BY position ASC, created_at ASC \
             LIMIT 100",
        )
        .fetch_all(&self.pool)
        .await?;
        let mut started = 0;
        for id in candidates {
            match self.try_start_quest(id).await {
                Ok(QuestStart::Dispatched(_)) => started += 1,
                Ok(QuestStart::Deferred {
                    reason: DeferReason::GatewayFull | DeferReason::GatewayUnavailable,
                    ..
                }) => break,
                Ok(_) => {}
                Err(e) => tracing::warn!(quest_id = %id, error = %e, "quest dispatch failed"),
            }
        }
        Ok(started)
    }

    /// The dispatcher loop (knight scheduler role): a pass on every wake-up and every
    /// `dispatch_tick`.
    pub fn spawn_quest_dispatcher(&self) -> tokio::task::JoinHandle<()> {
        let svc = self.clone();
        tokio::spawn(async move {
            loop {
                if let Err(e) = svc.dispatch_queued_quests().await {
                    tracing::warn!(error = %e, "quest dispatcher pass failed");
                }
                tokio::select! {
                    _ = svc.dispatch_notify.notified() => {}
                    _ = tokio::time::sleep(svc.guild_tuning.dispatch_tick) => {}
                }
            }
        })
    }

    // -------------------------------------------------------------- triggers

    /// Queues the quest of a trigger firing (`extra` is appended to its input: the event payload,
    /// the webhook body). `None` when the trigger is gone, disabled, or its knight is paused.
    pub async fn enqueue_trigger_quest(
        &self,
        trigger_id: Uuid,
        source: QuestSource,
        extra: Option<String>,
    ) -> Result<Option<EnqueueQuestResponse>, ApiError> {
        let Some(trigger) =
            sqlx::query_as::<_, AgentTrigger>("SELECT * FROM agent_triggers WHERE id = $1")
                .bind(trigger_id)
                .fetch_optional(&self.pool)
                .await?
        else {
            return Ok(None);
        };
        if !trigger.enabled {
            return Ok(None);
        }
        let base = trigger_quest_input(&trigger);
        let input = match extra.map(|e| e.trim().to_string()).filter(|e| !e.is_empty()) {
            Some(e) => truncate_chars(&format!("{base}\n\n{e}"), QUEST_INPUT_MAX_CHARS),
            None => base,
        };
        let title = trigger
            .config_json
            .get("label")
            .or_else(|| trigger.config_json.get("description"))
            .and_then(Value::as_str)
            .map(str::to_string);
        match self
            .create_quest_and_try_start(
                trigger.agent_id,
                CreateQuestRequest {
                    input,
                    session_id: None,
                    title,
                },
                source,
                Some(trigger.id),
            )
            .await
        {
            Ok(res) => Ok(Some(res)),
            Err(e) if e.status_code() == 409 => {
                tracing::info!(trigger_id = %trigger.id, "trigger skipped: {}", e.message());
                Ok(None)
            }
            Err(e) => Err(e),
        }
    }

    /// A cron trigger fired: queue its quest, stamp `last_run_at`, compute `next_run_at`.
    pub async fn fire_cron_trigger(
        &self,
        trigger_id: Uuid,
    ) -> Result<Option<EnqueueQuestResponse>, ApiError> {
        let res = self
            .enqueue_trigger_quest(trigger_id, QuestSource::Cron, None)
            .await?;
        if let Some(trigger) =
            sqlx::query_as::<_, AgentTrigger>("SELECT * FROM agent_triggers WHERE id = $1")
                .bind(trigger_id)
                .fetch_optional(&self.pool)
                .await?
        {
            let next = trigger_cron_expr(&trigger.config_json)
                .and_then(|expr| next_cron_occurrence(&expr, Utc::now()).ok());
            sqlx::query(
                "UPDATE agent_triggers SET last_run_at = NOW(), next_run_at = $2, updated_at = NOW() WHERE id = $1",
            )
            .bind(trigger_id)
            .bind(next)
            .execute(&self.pool)
            .await?;
        }
        Ok(res)
    }

    /// `POST /api/agents/triggers/{id}/webhook`: checks the shared secret (constant time) and
    /// queues the trigger's quest with the request body.
    pub async fn fire_webhook_trigger(
        &self,
        trigger_id: Uuid,
        presented_secret: Option<&str>,
        body: &[u8],
    ) -> Result<EnqueueQuestResponse, ApiError> {
        let trigger =
            sqlx::query_as::<_, AgentTrigger>("SELECT * FROM agent_triggers WHERE id = $1")
                .bind(trigger_id)
                .fetch_optional(&self.pool)
                .await?
                .filter(|t| t.trigger_type == AgentTriggerType::Webhook)
                .ok_or_else(|| {
                    ApiError::not_found(format!("Webhook trigger '{trigger_id}' not found"))
                })?;
        if trigger.config_json.get("secret_sha256").is_none() {
            return Err(ApiError::forbidden(
                "This webhook trigger has no secret; set one before calling it",
            ));
        }
        let presented = presented_secret.map(str::trim).unwrap_or("");
        if presented.is_empty() || !webhook_secret_matches(&trigger.config_json, presented) {
            return Err(ApiError::unauthorized(format!(
                "Missing or wrong webhook secret (`{WEBHOOK_SECRET_HEADER}` header)"
            )));
        }
        if !trigger.enabled {
            return Err(ApiError::conflict("This webhook trigger is disabled"));
        }
        let payload = String::from_utf8_lossy(body);
        let payload = payload.trim();
        let extra = (!payload.is_empty())
            .then(|| format!("Webhook payload:\n{}", truncate_chars(payload, 16_000)));
        let base = trigger_quest_input(&trigger);
        let input = match extra {
            Some(e) => truncate_chars(&format!("{base}\n\n{e}"), QUEST_INPUT_MAX_CHARS),
            None => base,
        };
        let title = trigger
            .config_json
            .get("label")
            .or_else(|| trigger.config_json.get("description"))
            .and_then(Value::as_str)
            .map(str::to_string);
        self.create_quest_and_try_start(
            trigger.agent_id,
            CreateQuestRequest {
                input,
                session_id: None,
                title,
            },
            QuestSource::Webhook,
            Some(trigger.id),
        )
        .await
    }
}

/// A trigger's quest input: `config_json.input` / `prompt`, else its label.
pub fn trigger_quest_input(trigger: &AgentTrigger) -> String {
    let cfg = &trigger.config_json;
    let text = |k: &str| {
        cfg.get(k)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    };
    text("input")
        .or_else(|| text("prompt"))
        .or_else(|| {
            let label = text("label").or_else(|| text("description"))?;
            Some(match trigger.trigger_type {
                AgentTriggerType::Cron => format!("Scheduled quest: {label}"),
                AgentTriggerType::Event => format!("Event quest: {label}"),
                AgentTriggerType::Webhook => format!("Webhook quest: {label}"),
            })
        })
        .unwrap_or_else(|| match trigger.trigger_type {
            AgentTriggerType::Cron => "Scheduled quest: carry out your standing orders.".to_string(),
            AgentTriggerType::Event => {
                "A domain event you watch fired. Review it and act on it.".to_string()
            }
            AgentTriggerType::Webhook => {
                "A webhook you watch was called. Review its payload and act on it.".to_string()
            }
        })
}

/// Cost of a run in USD from what the gateway reported: `usage.cost_usd` (or `estimated_cost_usd`)
/// when present, else the growth of the session's cost since `baseline` (only with a baseline: a
/// knight's session spans many runs), else the knight's `model_config` prices
/// (`usd_per_mtok_input` / `usd_per_mtok_output`), else 0.
pub fn run_cost_usd(
    usage: Option<&Value>,
    session_cost_now: Option<f64>,
    baseline: Option<Decimal>,
    model_config: &Value,
    input_tokens: i64,
    output_tokens: i64,
) -> Decimal {
    let num = |v: Option<&Value>| v.and_then(|x| x.as_f64().or_else(|| x.as_str()?.parse().ok()));
    if let Some(cost) = num(usage.and_then(|u| u.get("cost_usd")))
        .or_else(|| num(usage.and_then(|u| u.get("estimated_cost_usd"))))
        .filter(|c| *c > 0.0)
    {
        return Decimal::from_f64_retain(cost)
            .unwrap_or_default()
            .round_dp(6);
    }
    if let (Some(now), Some(base)) = (
        session_cost_now,
        baseline.and_then(|b| rust_decimal::prelude::ToPrimitive::to_f64(&b)),
    ) {
        let delta = now - base;
        if delta > 0.0 {
            return Decimal::from_f64_retain(delta).unwrap_or_default().round_dp(6);
        }
    }
    let price_in = num(model_config.get("usd_per_mtok_input")).unwrap_or(0.0);
    let price_out = num(model_config.get("usd_per_mtok_output")).unwrap_or(0.0);
    let estimate =
        (input_tokens.max(0) as f64 * price_in + output_tokens.max(0) as f64 * price_out) / 1e6;
    if estimate > 0.0 {
        return Decimal::from_f64_retain(estimate)
            .unwrap_or_default()
            .round_dp(6);
    }
    Decimal::ZERO
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn titles_keys_and_backoff() {
        assert_eq!(quest_title_from_input("\n  Review the vault\nmore"), "Review the vault");
        let long = "x".repeat(300);
        assert_eq!(quest_title_from_input(&long).chars().count(), QUEST_TITLE_MAX_CHARS);
        assert_eq!(knight_session_key("sir-chronos"), "knight-sir-chronos");
        let id = Uuid::parse_str("01932a00-0000-7000-8000-000000000301").unwrap();
        assert_eq!(
            quest_idempotency_key(id),
            "quest-01932a00000070008000000000000301"
        );
        let base = std::time::Duration::from_secs(5);
        let max = std::time::Duration::from_secs(300);
        assert_eq!(backoff(base, max, 1).num_seconds(), 5);
        assert_eq!(backoff(base, max, 2).num_seconds(), 10);
        assert_eq!(backoff(base, max, 4).num_seconds(), 40);
        assert_eq!(backoff(base, max, 12).num_seconds(), 300);
    }

    #[test]
    fn cron_next_run_is_computed_for_5_and_6_field_expressions() {
        let after = DateTime::parse_from_rfc3339("2026-11-30T06:30:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let next = next_cron_occurrence("0 7 * * *", after).unwrap();
        assert_eq!(next.to_rfc3339(), "2026-11-30T07:00:00+00:00");
        let next = next_cron_occurrence("0 0 7 * * *", after).unwrap();
        assert_eq!(next.to_rfc3339(), "2026-11-30T07:00:00+00:00");
        // Past today's slot -> tomorrow.
        let late = after + ChronoDuration::hours(2);
        let next = next_cron_occurrence("0 7 * * *", late).unwrap();
        assert_eq!(next.to_rfc3339(), "2026-12-01T07:00:00+00:00");
        // Every 15 minutes.
        let next = next_cron_occurrence("*/15 * * * *", after).unwrap();
        assert_eq!(next.to_rfc3339(), "2026-11-30T06:45:00+00:00");
        assert!(next_cron_occurrence("not-a-valid-cron", after).is_err());
    }

    #[test]
    fn webhook_secrets_are_hashed_and_compared_in_constant_time() {
        let secret = generate_webhook_secret();
        assert!(secret.len() > WEBHOOK_SECRET_MIN_CHARS);
        let config = json!({ "secret_sha256": hash_webhook_secret(&secret) });
        assert!(webhook_secret_matches(&config, &secret));
        assert!(webhook_secret_matches(&config, &format!("  {secret} ")));
        assert!(!webhook_secret_matches(&config, "wrong-secret-value"));
        assert!(!webhook_secret_matches(&json!({}), &secret));
        assert!(!webhook_secret_matches(&json!({"secret_sha256": "zz"}), &secret));
        assert!(constant_time_eq(b"abc", b"abc"));
        assert!(!constant_time_eq(b"abc", b"abd"));
        assert!(!constant_time_eq(b"abc", b"abcd"));
    }

    #[test]
    fn run_cost_prefers_reported_cost_then_session_delta_then_prices() {
        let cfg = json!({ "usd_per_mtok_input": 3.0, "usd_per_mtok_output": 15.0 });
        let usage = json!({ "input_tokens": 1000, "output_tokens": 100, "cost_usd": 0.0123 });
        assert_eq!(
            run_cost_usd(Some(&usage), Some(9.0), None, &cfg, 1000, 100),
            Decimal::new(12300, 6)
        );
        let usage = json!({ "input_tokens": 1000, "output_tokens": 100 });
        assert_eq!(
            run_cost_usd(Some(&usage), Some(0.75), Some(Decimal::new(50, 2)), &cfg, 1000, 100),
            Decimal::new(250000, 6)
        );
        // No session growth: model_config prices (1000 * 3 + 100 * 15) / 1e6 = 0.0045.
        assert_eq!(
            run_cost_usd(Some(&usage), Some(0.5), Some(Decimal::new(50, 2)), &cfg, 1000, 100),
            Decimal::new(4500, 6)
        );
        assert_eq!(
            run_cost_usd(None, None, None, &json!({}), 1000, 100),
            Decimal::ZERO
        );
        // No baseline: the session's whole history is not charged to this run.
        assert_eq!(
            run_cost_usd(Some(&usage), Some(9.0), None, &json!({}), 1000, 100),
            Decimal::ZERO
        );
    }
}
