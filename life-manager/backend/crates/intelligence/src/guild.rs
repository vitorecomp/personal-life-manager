//! `GET /api/guild/state`: everything the guild hall draws, in one snapshot. Knights with their
//! derived state (idle / queued / working / waiting / failed), current run and budget; the quest
//! board; visitors (recent gateway sessions no knight owns); gateway capacity; the shared MCP
//! identity's policy (`GET/PUT /api/guild/policy`, table `guild_policy`); the shrine (MCP approvals
//! of every identity and the gateway approval / clarify requests knight runs wait on).

use std::collections::HashMap;

use chrono::{DateTime, Duration as ChronoDuration, Utc};
use hermes_domain::{
    AgentRun, AgentRunStatus, ApiError, GatewaySessionsQuery, GuildCapacity, GuildKnight,
    GuildKnightState, GuildPendingCounts, GuildPolicy, GuildRunBrief, GuildState, GuildVisitor,
    KnightGender, McpIdentityKind, QuestListQuery, ShrineItem, ShrineItemKind, SkillPolicyMode,
    UpdateGuildPolicyRequest, VisitorLook,
};
use serde_json::Value;
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{
    gallery::{LookUrls, knight_placeholder_key, pick_visitor_look},
    service::IntelligenceService,
};

/// A gateway session counts as a visitor while active within this many minutes.
pub const VISITOR_ACTIVE_MINUTES: i64 = 15;
/// A knight whose last run failed shows as `failed` for this long (unless it ran again).
pub const FAILED_STATE_HOURS: i64 = 6;

/// How a visitor looks, from its session's gateway source.
pub fn visitor_look(source: Option<&str>) -> VisitorLook {
    match source.unwrap_or("").trim().to_ascii_lowercase().as_str() {
        "api_server" | "web" | "hermes_browser" | "browser" | "dashboard" | "desktop" => {
            VisitorLook::Traveler
        }
        "telegram" => VisitorLook::Courier,
        "cli" => VisitorLook::Scribe,
        _ => VisitorLook::Pilgrim,
    }
}

/// A visitor's gender and seed, stable per session id (SHA-256 of the id).
pub fn visitor_identity(session_id: &str) -> (KnightGender, u32) {
    let digest = Sha256::digest(session_id.as_bytes());
    let seed = u32::from_be_bytes([digest[0], digest[1], digest[2], digest[3]]);
    let gender = if digest[4] & 1 == 1 {
        KnightGender::Female
    } else {
        KnightGender::Male
    };
    (gender, seed)
}

/// A knight's state from its current run, queued quests and last finished run.
pub fn derive_knight_state(
    current: Option<&AgentRun>,
    queued_quests: i64,
    last_finished: Option<(AgentRunStatus, Option<DateTime<Utc>>)>,
    now: DateTime<Utc>,
) -> GuildKnightState {
    if let Some(run) = current {
        let waiting_on_operator = run.status == AgentRunStatus::WaitingForApproval
            || run.pending_approval.is_some();
        return if waiting_on_operator {
            GuildKnightState::Waiting
        } else if run.status == AgentRunStatus::Queued {
            GuildKnightState::Queued
        } else {
            GuildKnightState::Working
        };
    }
    if queued_quests > 0 {
        return GuildKnightState::Queued;
    }
    if let Some((status, finished_at)) = last_finished
        && matches!(status, AgentRunStatus::Failed | AgentRunStatus::Interrupted)
        && finished_at.is_some_and(|t| now - t < ChronoDuration::hours(FAILED_STATE_HOURS))
    {
        return GuildKnightState::Failed;
    }
    GuildKnightState::Idle
}

/// A knight's last finished run: status, when it ended, its error.
type LastFinished = (AgentRunStatus, Option<DateTime<Utc>>, Option<String>);

fn parse_mode(raw: &str) -> Option<SkillPolicyMode> {
    match raw.trim().to_ascii_uppercase().as_str() {
        "READ" => Some(SkillPolicyMode::Read),
        "APPROVE" => Some(SkillPolicyMode::Approve),
        "AUTO" => Some(SkillPolicyMode::Auto),
        _ => None,
    }
}

fn mode_str(mode: SkillPolicyMode) -> &'static str {
    match mode {
        SkillPolicyMode::Read => "READ",
        SkillPolicyMode::Approve => "APPROVE",
        SkillPolicyMode::Auto => "AUTO",
    }
}

/// The choices of a gateway approval event (`choices`, else the gateway's four).
fn approval_choices(event: &Value) -> Vec<String> {
    event
        .get("choices")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|c| c.as_str().map(str::to_string))
                .collect::<Vec<_>>()
        })
        .filter(|c| !c.is_empty())
        .unwrap_or_else(|| {
            ["once", "session", "always", "deny"]
                .into_iter()
                .map(str::to_string)
                .collect()
        })
}

/// One line describing a gateway approval / clarify event.
fn gateway_request_summary(event: &Value, kind: ShrineItemKind) -> String {
    let field = |k: &str| {
        event
            .get(k)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
    };
    let text = match kind {
        ShrineItemKind::GatewayClarify => field("question").or_else(|| field("prompt")),
        _ => field("description").or_else(|| field("command")),
    }
    .or_else(|| field("preview"))
    .or_else(|| field("tool"));
    let fallback = if kind == ShrineItemKind::GatewayClarify {
        "The knight asks a question"
    } else {
        "The knight asks for approval"
    };
    crate::quests::truncate_chars(text.unwrap_or(fallback), 200)
}

impl IntelligenceService {
    /// Per-domain `READ` | `APPROVE` | `AUTO` for MCP calls made with the shared identity (the
    /// main Hermes profile: default knights and visitors). A domain the operator never set is
    /// `APPROVE` (writes wait on the shrine, reads run).
    pub async fn guild_policy(&self) -> Result<GuildPolicy, ApiError> {
        let rows: Vec<(String, String)> = sqlx::query_as("SELECT domain, mode FROM guild_policy")
            .fetch_all(&self.pool)
            .await?;
        let mut policy = GuildPolicy::default();
        for (domain, mode) in rows {
            if let Some(mode) = parse_mode(&mode) {
                policy.set(&domain, mode);
            }
        }
        Ok(policy)
    }

    /// `PUT /api/guild/policy`: sets the given domains (the others keep their mode).
    pub async fn update_guild_policy(
        &self,
        req: UpdateGuildPolicyRequest,
    ) -> Result<GuildPolicy, ApiError> {
        let changes = req.changes();
        if !changes.is_empty() {
            let mut tx = self.pool.begin().await?;
            for (domain, mode) in changes {
                sqlx::query(
                    "INSERT INTO guild_policy (domain, mode, updated_at) VALUES ($1, $2, NOW()) \
                     ON CONFLICT (domain) DO UPDATE SET mode = EXCLUDED.mode, updated_at = NOW()",
                )
                .bind(domain)
                .bind(mode_str(mode))
                .execute(&mut *tx)
                .await?;
            }
            tx.commit().await?;
        }
        self.guild_policy().await
    }

    /// The shrine: pending MCP approvals (any identity) and the gateway approval / clarify
    /// requests of active knight runs, newest first.
    pub async fn guild_shrine(&self) -> Result<Vec<ShrineItem>, ApiError> {
        type McpRow = (
            Uuid,
            String,
            Value,
            Option<Uuid>,
            Option<String>,
            chrono::DateTime<Utc>,
            Option<Uuid>,
            Option<String>,
            Option<String>,
        );
        let mcp: Vec<McpRow> = sqlx::query_as(
            "SELECT p.id, p.tool_name, p.payload_json, p.agent_run_id, p.mcp_identity, p.created_at, \
                    a.id, a.slug, a.name \
             FROM pending_mcp_approvals p \
             LEFT JOIN agent_runs r ON r.id = p.agent_run_id \
             LEFT JOIN agents a ON a.id = COALESCE(p.agent_id, r.agent_id) \
             WHERE p.status = 'pending' \
             ORDER BY p.created_at DESC LIMIT 200",
        )
        .fetch_all(&self.pool)
        .await?;
        let mut items: Vec<ShrineItem> = mcp
            .into_iter()
            .map(
                |(id, tool, payload, run_id, identity, created_at, agent_id, slug, name)| {
                    let identity = match identity.as_deref() {
                        Some("shared") => Some(McpIdentityKind::Shared),
                        Some("champion") => Some(McpIdentityKind::Champion),
                        Some("human") => Some(McpIdentityKind::Human),
                        _ => None,
                    };
                    ShrineItem {
                        kind: ShrineItemKind::McpApproval,
                        id: id.to_string(),
                        approval_id: Some(id),
                        run_id,
                        agent_id,
                        agent_slug: slug,
                        agent_name: name,
                        identity,
                        summary: tool.clone(),
                        tool_name: Some(tool),
                        payload,
                        choices: vec!["approve".to_string(), "reject".to_string()],
                        created_at,
                    }
                },
            )
            .collect();

        let gateway: Vec<(Uuid, Uuid, String, String, Value, chrono::DateTime<Utc>)> = sqlx::query_as(
            "SELECT r.id, a.id, a.slug, a.name, r.pending_approval, r.updated_at \
             FROM agent_runs r JOIN agents a ON a.id = r.agent_id \
             WHERE r.pending_approval IS NOT NULL AND r.is_dry_run = FALSE \
               AND r.status IN ('queued', 'running', 'waiting_for_approval', 'stopping') \
             ORDER BY r.updated_at DESC",
        )
        .fetch_all(&self.pool)
        .await?;
        for (run_id, agent_id, slug, name, pending, at) in gateway {
            let kind = if pending.get("kind").and_then(Value::as_str) == Some("clarify") {
                ShrineItemKind::GatewayClarify
            } else {
                ShrineItemKind::GatewayApproval
            };
            let event = pending.get("event").cloned().unwrap_or(Value::Null);
            items.push(ShrineItem {
                kind,
                id: run_id.to_string(),
                approval_id: None,
                run_id: Some(run_id),
                agent_id: Some(agent_id),
                agent_slug: Some(slug),
                agent_name: Some(name),
                identity: None,
                tool_name: event.get("tool").and_then(Value::as_str).map(str::to_string),
                summary: gateway_request_summary(&event, kind),
                choices: if kind == ShrineItemKind::GatewayApproval {
                    approval_choices(&event)
                } else {
                    Vec::new()
                },
                payload: event,
                created_at: at,
            });
        }
        items.sort_by_key(|i| std::cmp::Reverse(i.created_at));
        Ok(items)
    }

    /// Recent gateway sessions no knight owns (`VISITOR_ACTIVE_MINUTES`), and whether the gateway
    /// answered. Each wears an approved visitor look of the gallery picked by its seed.
    pub async fn guild_visitors(&self) -> Result<(Vec<GuildVisitor>, bool), ApiError> {
        let looks = self.approved_visitor_looks().await?;
        let list = self
            .list_gateway_sessions(GatewaySessionsQuery {
                active_minutes: Some(VISITOR_ACTIVE_MINUTES),
                limit: Some(100),
                ..Default::default()
            })
            .await?;
        let visitors = list
            .data
            .into_iter()
            .filter(|s| s.owner_agent_id.is_none() && s.ended_at.is_none())
            .map(|s| {
                let (gender, seed) = visitor_identity(&s.id);
                let look = visitor_look(s.source.as_deref());
                let asset = pick_visitor_look(&looks, look, gender, seed);
                GuildVisitor {
                    look,
                    gender,
                    seed,
                    look_asset_id: asset.map(|a| a.id),
                    portrait_url: asset.and_then(|a| a.portrait_url.clone()),
                    sprite_url: asset.map(|a| a.sheet_url.clone()),
                    look_builtin: asset.is_none_or(|a| a.built_in),
                    session_id: s.id,
                    source: s.source,
                    title: s.title,
                    last_active: s.last_active,
                }
            })
            .collect();
        Ok((visitors, list.gateway_online))
    }

    /// `GET /api/guild/state`.
    pub async fn guild_state(&self) -> Result<GuildState, ApiError> {
        let now = Utc::now();
        let agents = self.list_agents().await?;

        let active_runs: Vec<AgentRun> = sqlx::query_as(
            "SELECT * FROM agent_runs WHERE is_dry_run = FALSE \
             AND status IN ('queued', 'running', 'waiting_for_approval', 'stopping') \
             ORDER BY started_at DESC",
        )
        .fetch_all(&self.pool)
        .await?;
        let mut current: HashMap<Uuid, AgentRun> = HashMap::new();
        for run in active_runs {
            current.entry(run.agent_id).or_insert(run);
        }

        let last_finished: HashMap<Uuid, LastFinished> =
            sqlx::query_as::<_, (Uuid, AgentRunStatus, Option<DateTime<Utc>>, Option<String>)>(
                "SELECT DISTINCT ON (agent_id) agent_id, status, finished_at, error_message \
                 FROM agent_runs \
                 WHERE is_dry_run = FALSE \
                   AND status IN ('completed', 'failed', 'cancelled', 'interrupted') \
                 ORDER BY agent_id, COALESCE(finished_at, started_at) DESC",
            )
            .fetch_all(&self.pool)
            .await?
            .into_iter()
            .map(|(a, s, f, e)| (a, (s, f, e)))
            .collect();

        let queue = self.list_quests(QuestListQuery::default()).await?;
        let mut queued_per_agent: HashMap<Uuid, i64> = HashMap::new();
        for q in &queue {
            *queued_per_agent.entry(q.agent_id).or_default() += 1;
        }

        let quest_ids: Vec<Uuid> = current.values().filter_map(|r| r.quest_id).collect();
        let quest_titles: HashMap<Uuid, String> = if quest_ids.is_empty() {
            HashMap::new()
        } else {
            sqlx::query_as::<_, (Uuid, String)>(
                "SELECT id, title FROM agent_quests WHERE id = ANY($1)",
            )
            .bind(&quest_ids)
            .fetch_all(&self.pool)
            .await?
            .into_iter()
            .collect()
        };

        let shrine = self.guild_shrine().await?;
        let mut pending_mcp: HashMap<Uuid, i64> = HashMap::new();
        let mut counts = GuildPendingCounts::default();
        for item in &shrine {
            counts.total += 1;
            match item.kind {
                ShrineItemKind::McpApproval => {
                    counts.mcp += 1;
                    match item.identity {
                        Some(McpIdentityKind::Shared) => counts.shared += 1,
                        Some(McpIdentityKind::Champion) => counts.champion += 1,
                        _ => {}
                    }
                    if let Some(agent_id) = item.agent_id {
                        *pending_mcp.entry(agent_id).or_default() += 1;
                    }
                }
                ShrineItemKind::GatewayApproval | ShrineItemKind::GatewayClarify => {
                    counts.gateway += 1;
                }
            }
        }

        // Looks of the knights (only approved ones are worn; otherwise the placeholder).
        let look_ids: Vec<Uuid> = agents
            .iter()
            .flat_map(|t| [t.agent.sprite_asset_id, t.agent.portrait_asset_id])
            .flatten()
            .collect();
        let looks: HashMap<Uuid, LookUrls> = self
            .gallery_look_urls(&look_ids)
            .await?
            .into_iter()
            .filter(|(_, l)| {
                l.status == hermes_domain::GalleryReviewStatus::Approved
                    && l.kind == hermes_domain::GalleryKind::Knight
            })
            .collect();

        let knights = agents
            .into_iter()
            .map(|t| {
                let a = &t.agent;
                let run = current.get(&a.id);
                let queued = queued_per_agent.get(&a.id).copied().unwrap_or(0);
                let finished = last_finished.get(&a.id);
                let state = derive_knight_state(
                    run,
                    queued,
                    finished.map(|(s, f, _)| (*s, *f)),
                    now,
                );
                GuildKnight {
                    id: a.id,
                    slug: a.slug.clone(),
                    name: a.name.clone(),
                    archetype: a.knight_archetype,
                    gender: a.gender,
                    is_champion: a.is_champion,
                    hermes_profile: a.hermes_profile.clone().filter(|_| a.is_champion),
                    crest_color: a.crest_color.clone(),
                    enabled: a.enabled,
                    is_paused: t.is_paused,
                    state,
                    current_quest_title: run
                        .and_then(|r| r.quest_id)
                        .and_then(|q| quest_titles.get(&q).cloned()),
                    elapsed_s: run.map(|r| (now - r.started_at).num_seconds().max(0)),
                    current_run: run.map(|r| GuildRunBrief {
                        id: r.id,
                        status: r.status,
                        quest_id: r.quest_id,
                        gateway_run_id: r.gateway_run_id.clone(),
                        gateway_session_id: r.gateway_session_id.clone(),
                        started_at: r.started_at,
                        pending_approval: r.pending_approval.clone(),
                    }),
                    budget_left_pct: t.hp_pct,
                    tokens_left_pct: t.ep_pct,
                    pending_approvals: pending_mcp.get(&a.id).copied().unwrap_or(0)
                        + i64::from(run.is_some_and(|r| r.pending_approval.is_some())),
                    queued_quests: queued,
                    look_asset_id: a.sprite_asset_id.filter(|id| looks.contains_key(id)),
                    portrait_url: a
                        .portrait_asset_id
                        .and_then(|id| looks.get(&id))
                        .and_then(|l| l.portrait_url.clone()),
                    sprite_url: a
                        .sprite_asset_id
                        .and_then(|id| looks.get(&id))
                        .map(|l| l.sheet_url.clone()),
                    placeholder_key: knight_placeholder_key(a.knight_archetype, a.gender),
                    look_builtin: a
                        .sprite_asset_id
                        .and_then(|id| looks.get(&id))
                        .is_none_or(|l| l.built_in),
                    last_error: (state == GuildKnightState::Failed)
                        .then(|| finished.and_then(|(_, _, e)| e.clone()))
                        .flatten(),
                }
            })
            .collect();

        let (visitors, gateway_online) = self.guild_visitors().await?;

        Ok(GuildState {
            knights,
            queue,
            visitors,
            capacity: GuildCapacity {
                active: self.active_gateway_runs().await?,
                max: self.gateway_max_runs,
                busy_until: self.gateway_busy_until(),
            },
            policy: self.guild_policy().await?,
            pending_approvals: counts,
            shrine,
            gateway_online,
            generated_at: now,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn looks_from_sources() {
        assert_eq!(visitor_look(Some("api_server")), VisitorLook::Traveler);
        assert_eq!(visitor_look(Some("web")), VisitorLook::Traveler);
        assert_eq!(visitor_look(Some("TELEGRAM")), VisitorLook::Courier);
        assert_eq!(visitor_look(Some("cli")), VisitorLook::Scribe);
        assert_eq!(visitor_look(Some("discord")), VisitorLook::Pilgrim);
        assert_eq!(visitor_look(None), VisitorLook::Pilgrim);
    }

    #[test]
    fn visitor_identity_is_stable_and_spread() {
        assert_eq!(visitor_identity("abc"), visitor_identity("abc"));
        assert_ne!(visitor_identity("abc").1, visitor_identity("abd").1);
        let females = (0..200)
            .filter(|i| visitor_identity(&format!("session-{i}")).0 == KnightGender::Female)
            .count();
        assert!((60..140).contains(&females), "{females} of 200");
    }
}
