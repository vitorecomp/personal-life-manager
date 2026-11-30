use chrono::Utc;
use hermes_domain::{
    Agent, AgentQueueResponse, AgentRun, AgentRunFilter, AgentTrigger, AgentTriggerType,
    AgentWithTelemetry, ApiError, ArenaZone, CreateAgentRequest, CreateAgentTriggerRequest,
    CreateQuestRequest, DispatchAgentRequest, EnqueueQuestResponse, QuestSource, SystemEvent,
    TurnOrderQueueItem, UpdateAgentRequest, UpdateAgentTriggerRequest, new_uuid_v7,
};
use sqlx::{Row, types::Json};
use tokio_cron_scheduler::{Job, JobScheduler};
use uuid::Uuid;

use crate::quests::{
    DEFAULT_QUEST_INPUT, WEBHOOK_SECRET_MIN_CHARS, generate_webhook_secret, hash_webhook_secret,
    knight_session_key, next_cron_occurrence, trigger_cron_expr,
};
use crate::service::IntelligenceService;

/// Longest knight briefing.
pub const KNIGHT_BRIEFING_MAX_CHARS: usize = 8_000;

#[derive(Debug, Clone)]
pub enum AgentLookup {
    Id(Uuid),
    Slug(String),
}

pub trait IntoAgentLookup {
    fn into_agent_lookup(self) -> AgentLookup;
}

impl IntoAgentLookup for Uuid {
    fn into_agent_lookup(self) -> AgentLookup {
        AgentLookup::Id(self)
    }
}

impl IntoAgentLookup for &Uuid {
    fn into_agent_lookup(self) -> AgentLookup {
        AgentLookup::Id(*self)
    }
}

impl IntoAgentLookup for &str {
    fn into_agent_lookup(self) -> AgentLookup {
        if let Ok(id) = Uuid::parse_str(self.trim()) {
            AgentLookup::Id(id)
        } else {
            AgentLookup::Slug(self.trim().to_string())
        }
    }
}

impl IntoAgentLookup for String {
    fn into_agent_lookup(self) -> AgentLookup {
        self.as_str().into_agent_lookup()
    }
}

impl IntoAgentLookup for &String {
    fn into_agent_lookup(self) -> AgentLookup {
        self.as_str().into_agent_lookup()
    }
}

pub fn slugify_knight_name(name: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in name.trim().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    let clean = out.trim_matches('-').to_string();
    if clean.is_empty() {
        format!("knight-{}", &new_uuid_v7().simple().to_string()[..8])
    } else {
        clean
    }
}

/// Normalizes 5-field cron strings (`0 7 * * *`) into 6-field cron strings
/// (`0 0 7 * * *`) expected by `tokio-cron-scheduler`.
pub fn normalize_cron_for_scheduler(expr: &str) -> String {
    let trimmed = expr.trim();
    let parts: Vec<&str> = trimmed.split_whitespace().collect();
    if parts.len() == 5 {
        format!("0 {trimmed}")
    } else {
        trimmed.to_string()
    }
}

impl IntelligenceService {
    pub async fn fetch_raw_agent(&self, lookup: impl IntoAgentLookup) -> Result<Agent, ApiError> {
        match lookup.into_agent_lookup() {
            AgentLookup::Id(id) => sqlx::query_as::<_, Agent>("SELECT * FROM agents WHERE id = $1")
                .bind(id)
                .fetch_optional(&self.pool)
                .await
                .map_err(ApiError::from)?
                .ok_or_else(|| ApiError::not_found(format!("Knight agent '{id}' not found"))),
            AgentLookup::Slug(slug) => {
                sqlx::query_as::<_, Agent>("SELECT * FROM agents WHERE slug = $1")
                    .bind(&slug)
                    .fetch_optional(&self.pool)
                    .await
                    .map_err(ApiError::from)?
                    .ok_or_else(|| ApiError::not_found(format!("Knight agent '{slug}' not found")))
            }
        }
    }

    pub async fn compute_agent_telemetry(
        &self,
        mut agent: Agent,
    ) -> Result<AgentWithTelemetry, ApiError> {
        let spend_row = sqlx::query(
            r#"
            SELECT
                COALESCE(ROUND(SUM(estimated_cost_usd) * 100.0)::BIGINT, 0) AS spent_month_cents
            FROM agent_runs
            WHERE agent_id = $1
              AND is_dry_run = FALSE
              AND started_at >= date_trunc('month', NOW() AT TIME ZONE 'UTC')
            "#,
        )
        .bind(agent.id)
        .fetch_one(&self.pool)
        .await
        .map_err(ApiError::from)?;

        let spent_month_cents: i64 = spend_row.try_get("spent_month_cents").unwrap_or(0);
        let hp_remaining_cents = (agent.monthly_budget_cents - spent_month_cents).max(0);
        let hp_pct = if agent.monthly_budget_cents > 0 {
            ((hp_remaining_cents as f64) / (agent.monthly_budget_cents as f64) * 100.0)
                .clamp(0.0, 100.0)
        } else {
            0.0
        };

        // Auto-transition to StandbyBarracks when monthly HP is depleted
        if hp_remaining_cents <= 0 && agent.grid_pos.zone != ArenaZone::StandbyBarracks {
            agent.grid_pos.zone = ArenaZone::StandbyBarracks;
            let _ = sqlx::query(
                "UPDATE agents SET grid_pos = $2, updated_at = NOW() WHERE id = $1",
            )
            .bind(agent.id)
            .bind(Json(&agent.grid_pos))
            .execute(&self.pool)
            .await;
        }

        let ep_row = sqlx::query(
            r#"
            SELECT
                COALESCE(SUM(input_tokens + output_tokens)::INTEGER, 0) AS ep_used_tokens
            FROM agent_runs
            WHERE agent_id = $1
              AND is_dry_run = FALSE
              AND started_at >= date_trunc('day', NOW() AT TIME ZONE 'UTC')
            "#,
        )
        .bind(agent.id)
        .fetch_one(&self.pool)
        .await
        .map_err(ApiError::from)?;

        let ep_used_tokens: i32 = ep_row.try_get("ep_used_tokens").unwrap_or(0);
        let ep_max_tokens = agent
            .model_config
            .get("ep_daily_tokens")
            .and_then(|v| v.as_i64())
            .unwrap_or(50_000)
            .max(1) as i32;
        let ep_pct = (((ep_max_tokens - ep_used_tokens).max(0) as f64) / (ep_max_tokens as f64)
            * 100.0)
            .clamp(0.0, 100.0);

        let is_paused = !agent.enabled
            || agent.grid_pos.zone == ArenaZone::StandbyBarracks
            || hp_remaining_cents <= 0;

        let triggers = self.list_agent_triggers(agent.id).await.unwrap_or_default();

        Ok(AgentWithTelemetry {
            agent,
            hp_remaining_cents,
            hp_pct,
            spent_month_cents,
            ep_used_tokens,
            ep_max_tokens,
            ep_pct,
            is_paused,
            triggers,
        })
    }

    pub async fn list_agents(&self) -> Result<Vec<AgentWithTelemetry>, ApiError> {
        let rows = sqlx::query_as::<_, Agent>(
            "SELECT * FROM agents ORDER BY created_at ASC, slug ASC",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(ApiError::from)?;

        let mut out = Vec::with_capacity(rows.len());
        for agent in rows {
            out.push(self.compute_agent_telemetry(agent).await?);
        }
        Ok(out)
    }

    pub async fn get_agent(
        &self,
        lookup: impl IntoAgentLookup,
    ) -> Result<AgentWithTelemetry, ApiError> {
        let agent = self.fetch_raw_agent(lookup).await?;
        self.compute_agent_telemetry(agent).await
    }

    pub async fn create_agent(
        &self,
        req: CreateAgentRequest,
    ) -> Result<AgentWithTelemetry, ApiError> {
        let name = req.name.trim();
        if name.is_empty() {
            return Err(ApiError::bad_request("Knight agent name must not be empty"));
        }
        let system_prompt = req.system_prompt.trim();
        if system_prompt.is_empty() {
            return Err(ApiError::bad_request(
                "Knight agent system_prompt (SOUL.md) must not be empty",
            ));
        }
        if req.monthly_budget_cents < 0 {
            return Err(ApiError::bad_request(
                "monthly_budget_cents must be non-negative",
            ));
        }

        let slug = req
            .slug
            .as_deref()
            .map(slugify_knight_name)
            .unwrap_or_else(|| slugify_knight_name(name));

        let crest_color = if req.crest_color.trim().is_empty() {
            "#F87C18".to_string()
        } else {
            req.crest_color.trim().to_string()
        };

        let grid_pos = req.grid_pos;

        let model_config = if req.model_config.is_null()
            || req
                .model_config
                .as_object()
                .is_some_and(|o| o.is_empty())
        {
            // No `model`: the gateway's default model serves the knight until one is chosen.
            serde_json::json!({
                "temperature": 0.2,
                "ep_daily_tokens": 50000
            })
        } else {
            req.model_config
        };

        let tools_policy = if req.tools_policy.is_null() {
            serde_json::json!({})
        } else {
            req.tools_policy
        };
        let briefing = normalize_briefing(req.briefing.as_deref())?;
        let id = new_uuid_v7();

        let created = sqlx::query_as::<_, Agent>(
            r#"
            INSERT INTO agents (
                id, slug, name, knight_archetype, crest_color, sprite_sheet_id,
                grid_pos, hermes_profile, system_prompt, model_config, tools_policy,
                monthly_budget_cents, is_mastermind_member, enabled, version,
                created_at, updated_at, gender, briefing, portrait_asset_id, sprite_asset_id
            )
            VALUES (
                $1, $2, $3, $4, $5, $6,
                $7, $8, $9, $10, $11,
                $12, $13, $14, 1,
                NOW(), NOW(), $15, $16, $17, $18
            )
            RETURNING *
            "#,
        )
        .bind(id)
        .bind(&slug)
        .bind(name)
        .bind(req.knight_archetype)
        .bind(&crest_color)
        .bind(&req.sprite_sheet_id)
        .bind(Json(grid_pos))
        // The profile belongs to champions and is set by the champion flow.
        .bind(None::<String>)
        .bind(system_prompt)
        .bind(&model_config)
        .bind(&tools_policy)
        .bind(req.monthly_budget_cents)
        .bind(req.is_mastermind_member)
        .bind(req.enabled)
        .bind(req.gender.unwrap_or_default())
        .bind(&briefing)
        .bind(req.portrait_asset_id)
        .bind(req.sprite_asset_id)
        .fetch_one(&self.pool)
        .await
        .map_err(ApiError::from)?;

        if req.is_champion.unwrap_or(false) {
            // A champion from the forge: provision its profile now; no knight without it.
            if let Err(e) = self
                .promote_agent(created.id, hermes_domain::PromoteAgentRequest::default())
                .await
            {
                let _ = sqlx::query("DELETE FROM agents WHERE id = $1")
                    .bind(created.id)
                    .execute(&self.pool)
                    .await;
                return Err(e);
            }
            return self.get_agent(created.id).await;
        }

        self.compute_agent_telemetry(created).await
    }

    pub async fn update_agent(
        &self,
        lookup: impl IntoAgentLookup,
        req: UpdateAgentRequest,
    ) -> Result<AgentWithTelemetry, ApiError> {
        let existing = self.fetch_raw_agent(lookup).await?;

        let name = if let Some(raw_name) = req.name {
            let t = raw_name.trim();
            if t.is_empty() {
                return Err(ApiError::bad_request("Knight agent name must not be empty"));
            }
            t.to_string()
        } else {
            existing.name
        };

        let knight_archetype = req.knight_archetype.unwrap_or(existing.knight_archetype);
        let crest_color = req.crest_color.unwrap_or(existing.crest_color);
        let sprite_sheet_id = req.sprite_sheet_id.or(existing.sprite_sheet_id);
        let req_grid_pos_is_none = req.grid_pos.is_none();
        let mut grid_pos = req.grid_pos.unwrap_or(existing.grid_pos);
        // Set by promote / demote only.
        let hermes_profile = existing.hermes_profile.clone();
        let soul_changed = req.system_prompt.is_some() || req.briefing.is_some();
        let system_prompt = if let Some(sp) = req.system_prompt {
            let t = sp.trim();
            if t.is_empty() {
                return Err(ApiError::bad_request("system_prompt must not be empty"));
            }
            t.to_string()
        } else {
            existing.system_prompt
        };
        let model_config = req.model_config.unwrap_or(existing.model_config);
        let tools_policy = req.tools_policy.unwrap_or(existing.tools_policy);
        let monthly_budget_cents = req
            .monthly_budget_cents
            .unwrap_or(existing.monthly_budget_cents);
        if monthly_budget_cents < 0 {
            return Err(ApiError::bad_request(
                "monthly_budget_cents must be non-negative",
            ));
        }

        // If the Knight was in StandbyBarracks due to the HP circuit breaker and the caller
        // did not pass an explicit grid_pos, unpause back to CronWatchtower when monthly_budget_cents
        // exceeds current month's spend.
        if req_grid_pos_is_none && grid_pos.zone == ArenaZone::StandbyBarracks {
            let spend_row = sqlx::query(
                r#"
                SELECT
                    COALESCE(ROUND(SUM(estimated_cost_usd) * 100.0)::BIGINT, 0) AS spent_month_cents
                FROM agent_runs
                WHERE agent_id = $1
                  AND is_dry_run = FALSE
                  AND started_at >= date_trunc('month', NOW() AT TIME ZONE 'UTC')
                "#,
            )
            .bind(existing.id)
            .fetch_one(&self.pool)
            .await
            .map_err(ApiError::from)?;
            let spent_month_cents: i64 = spend_row.try_get("spent_month_cents").unwrap_or(0);
            if monthly_budget_cents > spent_month_cents {
                grid_pos.zone = ArenaZone::CronWatchtower;
            }
        }

        let is_mastermind_member = req
            .is_mastermind_member
            .unwrap_or(existing.is_mastermind_member);
        let enabled = req.enabled.unwrap_or(existing.enabled);
        let gender = req.gender.unwrap_or(existing.gender);
        let briefing = match req.briefing.as_deref() {
            Some(b) => normalize_briefing(Some(b))?,
            None => existing.briefing.clone(),
        };
        let portrait_asset_id = req.portrait_asset_id.or(existing.portrait_asset_id);
        let sprite_asset_id = req.sprite_asset_id.or(existing.sprite_asset_id);

        let updated = sqlx::query_as::<_, Agent>(
            r#"
            UPDATE agents
            SET name = $2,
                knight_archetype = $3,
                crest_color = $4,
                sprite_sheet_id = $5,
                grid_pos = $6,
                hermes_profile = $7,
                system_prompt = $8,
                model_config = $9,
                tools_policy = $10,
                monthly_budget_cents = $11,
                is_mastermind_member = $12,
                enabled = $13,
                gender = $14,
                briefing = $15,
                portrait_asset_id = $16,
                sprite_asset_id = $17,
                version = version + 1,
                updated_at = NOW()
            WHERE id = $1
            RETURNING *
            "#,
        )
        .bind(existing.id)
        .bind(&name)
        .bind(knight_archetype)
        .bind(&crest_color)
        .bind(&sprite_sheet_id)
        .bind(Json(grid_pos))
        .bind(&hermes_profile)
        .bind(&system_prompt)
        .bind(&model_config)
        .bind(&tools_policy)
        .bind(monthly_budget_cents)
        .bind(is_mastermind_member)
        .bind(enabled)
        .bind(gender)
        .bind(&briefing)
        .bind(portrait_asset_id)
        .bind(sprite_asset_id)
        .fetch_one(&self.pool)
        .await
        .map_err(ApiError::from)?;

        if soul_changed {
            self.refresh_champion_soul(&updated).await;
        }
        self.compute_agent_telemetry(updated).await
    }

    /// Deletes a knight; a champion's profile is archived first (never deleted).
    pub async fn delete_agent(&self, lookup: impl IntoAgentLookup) -> Result<(), ApiError> {
        let existing = self.fetch_raw_agent(lookup).await?;
        self.archive_profile_before_delete(&existing).await?;
        sqlx::query("DELETE FROM agents WHERE id = $1")
            .bind(existing.id)
            .execute(&self.pool)
            .await
            .map_err(ApiError::from)?;
        Ok(())
    }

    pub async fn list_agent_triggers(
        &self,
        lookup: impl IntoAgentLookup,
    ) -> Result<Vec<AgentTrigger>, ApiError> {
        let agent = self.fetch_raw_agent(lookup).await?;
        let triggers = sqlx::query_as::<_, AgentTrigger>(
            "SELECT * FROM agent_triggers WHERE agent_id = $1 ORDER BY created_at ASC",
        )
        .bind(agent.id)
        .fetch_all(&self.pool)
        .await
        .map_err(ApiError::from)?;
        Ok(triggers)
    }

    pub async fn create_agent_trigger(
        &self,
        lookup: impl IntoAgentLookup,
        req: CreateAgentTriggerRequest,
    ) -> Result<AgentTrigger, ApiError> {
        let agent = self.fetch_raw_agent(lookup).await?;
        let mut config_json = if req.config_json.is_object() {
            req.config_json.clone()
        } else {
            serde_json::json!({})
        };
        let mut revealed_secret: Option<String> = None;
        let mut next_run_at = req.next_run_at;
        match req.trigger_type {
            AgentTriggerType::Cron => {
                let raw_cron = trigger_cron_expr(&config_json).ok_or_else(|| {
                    ApiError::bad_request(
                        "Cron trigger requires a non-empty cron expression in config_json.cron",
                    )
                })?;
                let next = next_cron_occurrence(&raw_cron, Utc::now()).map_err(|e| {
                    ApiError::bad_request(format!("Invalid cron expression '{raw_cron}': {e}"))
                })?;
                next_run_at = next_run_at.or(Some(next));
            }
            AgentTriggerType::Webhook => {
                revealed_secret = Some(prepare_webhook_secret(&mut config_json, None)?);
            }
            AgentTriggerType::Event => {}
        }
        let id = new_uuid_v7();

        let mut trigger = sqlx::query_as::<_, AgentTrigger>(
            r#"
            INSERT INTO agent_triggers (
                id, agent_id, type, config_json, enabled, last_run_at, next_run_at, created_at, updated_at
            )
            VALUES ($1, $2, $3, $4, $5, NULL, $6, NOW(), NOW())
            RETURNING *
            "#,
        )
        .bind(id)
        .bind(agent.id)
        .bind(req.trigger_type)
        .bind(&config_json)
        .bind(req.enabled)
        .bind(next_run_at)
        .fetch_one(&self.pool)
        .await
        .map_err(ApiError::from)?;

        self.register_cron_trigger_in_scheduler(&trigger).await;
        reveal_webhook_details(&mut trigger, revealed_secret);
        Ok(trigger)
    }

    pub async fn update_agent_trigger(
        &self,
        trigger_id: Uuid,
        req: UpdateAgentTriggerRequest,
    ) -> Result<AgentTrigger, ApiError> {
        let existing = sqlx::query_as::<_, AgentTrigger>(
            "SELECT * FROM agent_triggers WHERE id = $1",
        )
        .bind(trigger_id)
        .fetch_optional(&self.pool)
        .await
        .map_err(ApiError::from)?
        .ok_or_else(|| ApiError::not_found(format!("Agent trigger '{trigger_id}' not found")))?;

        let trigger_type = req.trigger_type.unwrap_or(existing.trigger_type);
        let config_changed = req.config_json.is_some();
        let mut config_json = match req.config_json {
            Some(cfg) if cfg.is_object() => cfg,
            Some(_) => serde_json::json!({}),
            None => existing.config_json.clone(),
        };
        let enabled = req.enabled.unwrap_or(existing.enabled);
        let mut next_run_at = req.next_run_at.or(existing.next_run_at);
        let mut revealed_secret: Option<String> = None;
        match trigger_type {
            AgentTriggerType::Cron => {
                let raw_cron = trigger_cron_expr(&config_json).ok_or_else(|| {
                    ApiError::bad_request("Cron trigger requires a non-empty cron expression")
                })?;
                let next = next_cron_occurrence(&raw_cron, Utc::now()).map_err(|e| {
                    ApiError::bad_request(format!("Invalid cron expression '{raw_cron}': {e}"))
                })?;
                if req.next_run_at.is_none()
                    && (config_changed
                        || existing.trigger_type != AgentTriggerType::Cron
                        || next_run_at.is_none_or(|t| t < Utc::now()))
                {
                    next_run_at = Some(next);
                }
            }
            AgentTriggerType::Webhook => {
                let keep = existing
                    .config_json
                    .get("secret_sha256")
                    .and_then(|v| v.as_str())
                    .map(str::to_string);
                if config_json.get("secret").is_some() || keep.is_none() {
                    revealed_secret = Some(prepare_webhook_secret(&mut config_json, None)?);
                } else {
                    prepare_webhook_secret(&mut config_json, keep)?;
                }
                next_run_at = None;
            }
            AgentTriggerType::Event => next_run_at = None,
        }

        let mut updated = sqlx::query_as::<_, AgentTrigger>(
            r#"
            UPDATE agent_triggers
            SET type = $2,
                config_json = $3,
                enabled = $4,
                next_run_at = $5,
                updated_at = NOW()
            WHERE id = $1
            RETURNING *
            "#,
        )
        .bind(trigger_id)
        .bind(trigger_type)
        .bind(&config_json)
        .bind(enabled)
        .bind(next_run_at)
        .fetch_one(&self.pool)
        .await
        .map_err(ApiError::from)?;

        self.register_cron_trigger_in_scheduler(&updated).await;
        reveal_webhook_details(&mut updated, revealed_secret);
        Ok(updated)
    }

    pub async fn delete_agent_trigger(&self, trigger_id: Uuid) -> Result<(), ApiError> {
        let res = sqlx::query("DELETE FROM agent_triggers WHERE id = $1")
            .bind(trigger_id)
            .execute(&self.pool)
            .await
            .map_err(ApiError::from)?;

        if res.rows_affected() == 0 {
            return Err(ApiError::not_found(format!(
                "Agent trigger '{trigger_id}' not found"
            )));
        }
        self.unregister_cron_job(trigger_id).await;
        Ok(())
    }


    pub async fn get_agent_queue(
        &self,
        limit: Option<usize>,
    ) -> Result<AgentQueueResponse, ApiError> {
        let agents = self.list_agents().await?;
        let mut queue = Vec::new();
        let now = Utc::now();

        for (idx, a) in agents.into_iter().enumerate() {
            if a.is_paused {
                continue;
            }
            for trig in a.triggers {
                if !trig.enabled {
                    continue;
                }
                let (label, scheduled_at) = match trig.trigger_type {
                    AgentTriggerType::Cron => {
                        let desc = trig
                            .config_json
                            .get("description")
                            .and_then(|v| v.as_str())
                            .or_else(|| trig.config_json.get("cron").and_then(|v| v.as_str()))
                            .unwrap_or("Scheduled Cron")
                            .to_string();
                        let sched = trig.next_run_at.unwrap_or_else(|| {
                            now + chrono::Duration::minutes(((idx as i64) + 1) * 15)
                        });
                        (desc, Some(sched))
                    }
                    AgentTriggerType::Event => {
                        let desc = trig
                            .config_json
                            .get("event")
                            .and_then(|v| v.as_str())
                            .or_else(|| {
                                trig.config_json.get("description").and_then(|v| v.as_str())
                            })
                            .unwrap_or("Event Ambush")
                            .to_string();
                        (desc, trig.next_run_at)
                    }
                    AgentTriggerType::Webhook => {
                        let desc = trig
                            .config_json
                            .get("description")
                            .and_then(|v| v.as_str())
                            .unwrap_or("Webhook Trigger")
                            .to_string();
                        (desc, trig.next_run_at)
                    }
                };

                queue.push(TurnOrderQueueItem {
                    trigger_id: trig.id,
                    agent_id: a.agent.id,
                    agent_slug: a.agent.slug.clone(),
                    agent_name: a.agent.name.clone(),
                    trigger_type: trig.trigger_type,
                    label,
                    scheduled_at,
                });
            }
        }

        queue.sort_by(|a, b| match (a.scheduled_at, b.scheduled_at) {
            (Some(sa), Some(sb)) => sa.cmp(&sb),
            (Some(_), None) => std::cmp::Ordering::Less,
            (None, Some(_)) => std::cmp::Ordering::Greater,
            (None, None) => a.agent_slug.cmp(&b.agent_slug),
        });

        if let Some(lim) = limit {
            queue.truncate(lim);
        }

        Ok(AgentQueueResponse { queue })
    }

    /// Interpolates live `SOUL.md` template variables:
    /// `{{today}}`, `{{active_goals}}`, `{{portfolio_summary}}`, `{{due_tasks}}`, `{{due_reviews}}`
    pub async fn render_soul_prompt(&self, raw_prompt: &str) -> Result<String, ApiError> {
        let today = Utc::now().date_naive();
        let today_str = today.format("%Y-%m-%d").to_string();

        let active_goals_str = match self.life_ops.goals().list_goals().await {
            Ok(goals) => {
                let items: Vec<String> = goals
                    .into_iter()
                    .take(5)
                    .map(|g| format!("{} ({:.1}%)", g.goal.title, g.goal.progress_pct))
                    .collect();
                if items.is_empty() {
                    "No active goals".to_string()
                } else {
                    items.join(", ")
                }
            }
            Err(_) => "No active goals".to_string(),
        };

        let portfolio_summary_str = match self.life_ops.finance().allocation().await {
            Ok(alloc) => format!(
                "BRL {:.2} / USD {:.2} (FX {:.4})",
                (alloc.total_brl_cents as f64) / 100.0,
                (alloc.total_usd_cents as f64) / 100.0,
                alloc.fx_usd_brl
            ),
            Err(_) => "BRL 0.00 / USD 0.00".to_string(),
        };

        let due_tasks_str = match self.life_ops.todos().list_tasks().await {
            Ok(tasks) => {
                let due: Vec<String> = tasks
                    .into_iter()
                    .filter(|t| {
                        t.completed_at.is_none()
                            && t.due_date.map(|d| d.date_naive() <= today).unwrap_or(true)
                    })
                    .take(5)
                    .map(|t| format!("{} [{:?}]", t.title, t.priority))
                    .collect();
                if due.is_empty() {
                    "No due tasks".to_string()
                } else {
                    due.join(", ")
                }
            }
            Err(_) => "No due tasks".to_string(),
        };

        let due_reviews_str = match self.life_ops.courses().due_reviews().await {
            Ok(reviews) => {
                let items: Vec<String> = reviews
                    .into_iter()
                    .take(5)
                    .map(|r| format!("{} ({})", r.lesson.title, r.interval_label))
                    .collect();
                if items.is_empty() {
                    "No due reviews".to_string()
                } else {
                    items.join(", ")
                }
            }
            Err(_) => "No due reviews".to_string(),
        };

        let rendered = raw_prompt
            .replace("{{today}}", &today_str)
            .replace("{{active_goals}}", &active_goals_str)
            .replace("{{portfolio_summary}}", &portfolio_summary_str)
            .replace("{{due_tasks}}", &due_tasks_str)
            .replace("{{due_reviews}}", &due_reviews_str);

        Ok(rendered)
    }

    /// `POST /api/agents/{id}/dispatch`. A dry run renders the SOUL and simulates the optional
    /// tool call right here (no gateway, no cost, nothing written but the run row). A live dispatch
    /// queues a quest and starts it when the knight is free and the gateway has room: the run then
    /// proceeds asynchronously (follow it with `GET /api/agent-runs/{id}` or the event stream).
    pub async fn dispatch_agent(
        &self,
        lookup: impl IntoAgentLookup,
        req: DispatchAgentRequest,
    ) -> Result<DispatchOutcome, ApiError> {
        let agent_telemetry = self.get_agent(lookup).await?;
        if req.dry_run.unwrap_or(false) {
            return self
                .dry_run_agent(agent_telemetry, req)
                .await
                .map(DispatchOutcome::Run);
        }

        if agent_telemetry.is_paused {
            if agent_telemetry.hp_remaining_cents <= 0
                && agent_telemetry.agent.grid_pos.zone != ArenaZone::StandbyBarracks
            {
                let mut grid_pos = agent_telemetry.agent.grid_pos.clone();
                grid_pos.zone = ArenaZone::StandbyBarracks;
                let _ = sqlx::query(
                    "UPDATE agents SET grid_pos = $2, updated_at = NOW() WHERE id = $1",
                )
                .bind(agent_telemetry.agent.id)
                .bind(Json(&grid_pos))
                .execute(&self.pool)
                .await;
            }
            return Err(ApiError::conflict(format!(
                "Knight '{}' is paused in standby_barracks (HP circuit breaker: {} / {} cents spent)",
                agent_telemetry.agent.slug,
                agent_telemetry.spent_month_cents,
                agent_telemetry.agent.monthly_budget_cents
            )));
        }

        let input = req
            .sample_input
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(DEFAULT_QUEST_INPUT)
            .to_string();
        let res = self
            .create_quest_and_try_start(
                agent_telemetry.agent.id,
                CreateQuestRequest {
                    input,
                    session_id: req.session_id.clone(),
                    title: None,
                },
                QuestSource::Manual,
                req.trigger_id,
            )
            .await?;
        Ok(match res.run {
            Some(run) => DispatchOutcome::Run(run),
            None => DispatchOutcome::Queued(Box::new(res)),
        })
    }

    /// The dry-run sandbox: SOUL interpolation plus a simulated tool call, recorded as a
    /// `completed` run with zero tokens and cost.
    async fn dry_run_agent(
        &self,
        agent_telemetry: AgentWithTelemetry,
        req: DispatchAgentRequest,
    ) -> Result<AgentRun, ApiError> {
        let agent = &agent_telemetry.agent;
        let rendered_soul = self.knight_instructions(agent).await?;
        let preview_tool = req.tool_call.as_ref().map(|tc| {
            serde_json::json!({
                "tool_name": tc.name,
                "arguments": tc.arguments,
                "simulated": true,
                "mutated_db": false,
            })
        });
        let steps = serde_json::json!([
            {
                "step": 1,
                "kind": "soul_interpolation",
                "rendered_prompt": rendered_soul,
                "sample_input": req.sample_input,
                "is_dry_run": true,
            },
            {
                "step": 2,
                "kind": "dry_run_tool_simulation",
                "tools_policy": agent.tools_policy,
                "preview_tool": preview_tool,
                "mutated_db": false,
                "summary": format!(
                    "Dry-Run Sandbox completed for Knight '{}' with zero database mutations and zero HP/EP deduction.",
                    agent.slug
                ),
            }
        ]);
        let run = sqlx::query_as::<_, AgentRun>(
            r#"
            INSERT INTO agent_runs (
                id, agent_id, trigger_id, hermes_session_key, is_dry_run, status,
                steps_trace, input_tokens, output_tokens, estimated_cost_usd,
                error_message, started_at, finished_at, updated_at
            )
            VALUES ($1, $2, $3, $4, TRUE, 'completed', $5, 0, 0, 0, NULL, NOW(), NOW(), NOW())
            RETURNING *
            "#,
        )
        .bind(new_uuid_v7())
        .bind(agent.id)
        .bind(req.trigger_id)
        .bind(knight_session_key(&agent.slug))
        .bind(&steps)
        .fetch_one(&self.pool)
        .await
        .map_err(ApiError::from)?;
        self.emit_event(SystemEvent::KnightRunUpdated {
            run_id: run.id,
            agent_id: agent.id,
            agent_slug: agent.slug.clone(),
            status: run.status.as_str().to_string(),
            timestamp: Utc::now(),
        });
        Ok(run)
    }


    pub async fn list_agent_runs(
        &self,
        filter: AgentRunFilter,
    ) -> Result<Vec<AgentRun>, ApiError> {
        let limit = filter.limit.unwrap_or(50).clamp(1, 500);
        let rows = if let Some(agent_id) = filter.agent_id {
            sqlx::query_as::<_, AgentRun>(
                "SELECT * FROM agent_runs WHERE agent_id = $1 ORDER BY started_at DESC LIMIT $2",
            )
            .bind(agent_id)
            .bind(limit)
            .fetch_all(&self.pool)
            .await
            .map_err(ApiError::from)?
        } else {
            sqlx::query_as::<_, AgentRun>(
                "SELECT * FROM agent_runs ORDER BY started_at DESC LIMIT $1",
            )
            .bind(limit)
            .fetch_all(&self.pool)
            .await
            .map_err(ApiError::from)?
        };

        let filtered = rows
            .into_iter()
            .filter(|r| {
                if let Some(st) = filter.status {
                    if r.status != st {
                        return false;
                    }
                }
                if let Some(dr) = filter.is_dry_run {
                    if r.is_dry_run != dr {
                        return false;
                    }
                }
                true
            })
            .collect();

        Ok(filtered)
    }

    pub async fn get_agent_run(&self, run_id: Uuid) -> Result<AgentRun, ApiError> {
        sqlx::query_as::<_, AgentRun>("SELECT * FROM agent_runs WHERE id = $1")
            .bind(run_id)
            .fetch_optional(&self.pool)
            .await
            .map_err(ApiError::from)?
            .ok_or_else(|| ApiError::not_found(format!("Agent run '{run_id}' not found")))
    }

    /// Event triggers (`YoutubeCrawlerSynced`, `PortfolioPriceAlert`, `GoalPaceAtRisk`): queues a
    /// quest (with the event as JSON) for every enabled knight watching `event`.
    pub async fn handle_system_event(
        &self,
        event: &SystemEvent,
    ) -> Result<Vec<EnqueueQuestResponse>, ApiError> {
        let Some(event_name) = event.trigger_event_name() else {
            return Ok(Vec::new());
        };

        let trigger_ids: Vec<Uuid> = sqlx::query_scalar(
            r#"
            SELECT t.id
            FROM agent_triggers t
            JOIN agents a ON a.id = t.agent_id
            WHERE t.enabled = TRUE
              AND a.enabled = TRUE
              AND t.type = 'event'
              AND t.config_json->>'event' = $1
            ORDER BY t.created_at ASC
            "#,
        )
        .bind(event_name)
        .fetch_all(&self.pool)
        .await
        .map_err(ApiError::from)?;

        let payload = serde_json::to_string_pretty(event).unwrap_or_default();
        let mut queued = Vec::new();
        for trigger_id in trigger_ids {
            match self
                .enqueue_trigger_quest(
                    trigger_id,
                    QuestSource::Event,
                    Some(format!("Event `{event_name}`:\n```json\n{payload}\n```")),
                )
                .await
            {
                Ok(Some(res)) => queued.push(res),
                Ok(None) => {}
                Err(e) => tracing::warn!(%trigger_id, error = %e, "event trigger failed"),
            }
        }
        Ok(queued)
    }

    async fn unregister_cron_job(&self, trigger_id: Uuid) {
        let job_id = self.cron_jobs.lock().await.remove(&trigger_id);
        if let Some(job_id) = job_id {
            let guard = self.knight_scheduler.lock().await;
            if let Some(ref scheduler) = *guard {
                let _ = scheduler.remove(&job_id).await;
            }
        }
    }

    /// (Re)schedules a cron trigger in the knight scheduler (no-op without one, e.g. in a process
    /// without the scheduler role); a disabled or non-cron trigger loses its job.
    async fn register_cron_trigger_in_scheduler(&self, trig: &AgentTrigger) {
        self.unregister_cron_job(trig.id).await;
        if !trig.enabled || trig.trigger_type != AgentTriggerType::Cron {
            return;
        }
        let Some(raw_cron) = trigger_cron_expr(&trig.config_json) else {
            return;
        };
        let guard = self.knight_scheduler.lock().await;
        let Some(ref scheduler) = *guard else {
            return;
        };
        let cron_expr = normalize_cron_for_scheduler(&raw_cron);
        let svc = self.clone();
        let trig_id = trig.id;
        match Job::new_async(cron_expr.as_str(), move |_uuid, _l| {
            let svc_inner = svc.clone();
            Box::pin(async move {
                if let Err(e) = svc_inner.fire_cron_trigger(trig_id).await {
                    tracing::warn!(trigger_id = %trig_id, error = %e, "cron trigger failed");
                }
            })
        }) {
            Ok(job) => match scheduler.add(job).await {
                Ok(job_id) => {
                    drop(guard);
                    self.cron_jobs.lock().await.insert(trig_id, job_id);
                }
                Err(e) => tracing::warn!(trigger_id = %trig_id, "cannot schedule cron trigger: {e}"),
            },
            Err(e) => tracing::warn!(trigger_id = %trig_id, "invalid cron trigger: {e}"),
        }
    }

    /// The knight scheduler role: cron triggers, the event-trigger listener, the quest dispatcher,
    /// and followers for the runs still active on the gateway.
    pub async fn spawn_knight_scheduler(&self) -> Result<JobScheduler, ApiError> {
        let scheduler = JobScheduler::new().await.map_err(|e| {
            ApiError::internal(format!("Failed to initialize JobScheduler: {e}"))
        })?;
        {
            let mut guard = self.knight_scheduler.lock().await;
            *guard = Some(scheduler.clone());
        }

        let cron_triggers = sqlx::query_as::<_, AgentTrigger>(
            r#"
            SELECT t.*
            FROM agent_triggers t
            JOIN agents a ON a.id = t.agent_id
            WHERE t.enabled = TRUE
              AND a.enabled = TRUE
              AND t.type = 'cron'
            "#,
        )
        .fetch_all(&self.pool)
        .await
        .map_err(ApiError::from)?;

        for trig in cron_triggers {
            self.register_cron_trigger_in_scheduler(&trig).await;
            // Keep the board's "next run" honest after downtime.
            if let Some(next) = trigger_cron_expr(&trig.config_json)
                .and_then(|expr| next_cron_occurrence(&expr, Utc::now()).ok())
                && trig.next_run_at.is_none_or(|t| t < Utc::now())
            {
                let _ = sqlx::query(
                    "UPDATE agent_triggers SET next_run_at = $2, updated_at = NOW() WHERE id = $1",
                )
                .bind(trig.id)
                .bind(next)
                .execute(&self.pool)
                .await;
            }
        }

        scheduler.start().await.map_err(|e| {
            ApiError::internal(format!("Failed to start JobScheduler: {e}"))
        })?;

        // Subscribe to SystemEvent bus for event triggers. In the split stack the bus is bridged
        // over Redis, so this also receives the goals / finance / courses services' events.
        let mut rx = self.life_ops.subscribe_events();
        let svc_events = self.clone();
        tokio::spawn(async move {
            loop {
                match rx.recv().await {
                    Ok(ev) => {
                        if ev.trigger_event_name().is_some() {
                            let _ = svc_events.handle_system_event(&ev).await;
                        }
                    }
                    // A burst outran the listener: skip what was missed instead of stopping.
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                }
            }
        });

        match self.reattach_run_followers().await {
            Ok(0) => {}
            Ok(n) => tracing::info!("knights: following {n} run(s) still active on the gateway"),
            Err(e) => tracing::warn!("knights: cannot re-attach run followers: {e}"),
        }
        self.spawn_quest_dispatcher();
        match self.resume_councils().await {
            Ok(0) => {}
            Ok(n) => tracing::info!("guild: resumed {n} council(s) still deliberating"),
            Err(e) => tracing::warn!("guild: cannot resume councils: {e}"),
        }

        Ok(scheduler)
    }
}

/// What a live `/dispatch` did: started a run, or queued the quest (knight busy, gateway full or
/// down).
#[derive(Debug, Clone)]
pub enum DispatchOutcome {
    Run(AgentRun),
    Queued(Box<EnqueueQuestResponse>),
}

/// Replaces a webhook trigger's plaintext `secret` with `secret_sha256` (generating a secret when
/// none is given and `keep` holds no hash). Returns the plaintext to show once.
fn prepare_webhook_secret(
    config: &mut serde_json::Value,
    keep: Option<String>,
) -> Result<String, ApiError> {
    let obj = config
        .as_object_mut()
        .ok_or_else(|| ApiError::bad_request("config_json must be an object"))?;
    let given = obj
        .remove("secret")
        .and_then(|v| v.as_str().map(|s| s.trim().to_string()));
    obj.remove("webhook_path");
    match (given, keep) {
        (Some(secret), _) => {
            if secret.chars().count() < WEBHOOK_SECRET_MIN_CHARS {
                return Err(ApiError::bad_request(format!(
                    "Webhook secret must be at least {WEBHOOK_SECRET_MIN_CHARS} characters"
                )));
            }
            obj.insert(
                "secret_sha256".to_string(),
                serde_json::Value::String(hash_webhook_secret(&secret)),
            );
            Ok(secret)
        }
        (None, Some(hash)) => {
            obj.insert("secret_sha256".to_string(), serde_json::Value::String(hash));
            Ok(String::new())
        }
        (None, None) => {
            let secret = generate_webhook_secret();
            obj.insert(
                "secret_sha256".to_string(),
                serde_json::Value::String(hash_webhook_secret(&secret)),
            );
            Ok(secret)
        }
    }
}

/// Adds the webhook URL path (and, right after it was set, the plaintext secret) to a webhook
/// trigger's response; neither is stored.
fn reveal_webhook_details(trigger: &mut AgentTrigger, secret: Option<String>) {
    if trigger.trigger_type != AgentTriggerType::Webhook {
        return;
    }
    if let Some(obj) = trigger.config_json.as_object_mut() {
        obj.insert(
            "webhook_path".to_string(),
            serde_json::Value::String(format!("/api/agents/triggers/{}/webhook", trigger.id)),
        );
        if let Some(secret) = secret.filter(|s| !s.is_empty()) {
            obj.insert("secret".to_string(), serde_json::Value::String(secret));
        }
    }
}

/// A briefing as stored: trimmed, `None` when empty, refused past [`KNIGHT_BRIEFING_MAX_CHARS`].
fn normalize_briefing(raw: Option<&str>) -> Result<Option<String>, ApiError> {
    let Some(b) = raw.map(str::trim).filter(|b| !b.is_empty()) else {
        return Ok(None);
    };
    if b.chars().count() > KNIGHT_BRIEFING_MAX_CHARS {
        return Err(ApiError::bad_request(format!(
            "briefing is longer than {KNIGHT_BRIEFING_MAX_CHARS} characters"
        )));
    }
    Ok(Some(b.to_string()))
}
