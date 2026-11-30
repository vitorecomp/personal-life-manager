//! Module 05 — Agent Studio Isometric Knights, Triggers, Runs & Turn-Order Queue DTOs.

use chrono::{DateTime, Utc};
use rust_decimal::Decimal;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::hermes::ChatToolCallDirective;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema, sqlx::Type)]
#[sqlx(type_name = "TEXT", rename_all = "snake_case")]
#[serde(rename_all = "snake_case")]
pub enum KnightArchetype {
    #[serde(alias = "Paladin", alias = "PALADIN")]
    Paladin,
    #[serde(
        alias = "Vanguard",
        alias = "VANGUARD",
        alias = "Ranger",
        alias = "ranger",
        alias = "RANGER"
    )]
    Vanguard,
    #[serde(
        alias = "LoreWarden",
        alias = "Lore_Warden",
        alias = "Lore-Warden",
        alias = "Lore Warden",
        alias = "lore-warden",
        alias = "LORE_WARDEN",
        alias = "Strategist",
        alias = "strategist",
        alias = "STRATEGIST",
        alias = "Scholar",
        alias = "scholar",
        alias = "SCHOLAR"
    )]
    LoreWarden,
    #[serde(
        alias = "Inquisitor",
        alias = "INQUISITOR",
        alias = "Sentinel",
        alias = "sentinel",
        alias = "SENTINEL"
    )]
    Inquisitor,
    #[serde(alias = "Artificer", alias = "ARTIFICER")]
    Artificer,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ArenaZone {
    CronWatchtower,
    EventAmbush,
    MastermindCouncil,
    StandbyBarracks,
}

impl Default for ArenaZone {
    fn default() -> Self {
        Self::CronWatchtower
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "UPPERCASE")]
pub enum SkillPolicyMode {
    #[serde(alias = "read")]
    Read,
    #[serde(alias = "approve")]
    Approve,
    #[serde(alias = "auto")]
    Auto,
}

pub type AgentToolsPolicy = SkillPolicyMode;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct KnightGridPos {
    pub x: i32,
    pub y: i32,
    #[serde(default)]
    pub zone: ArenaZone,
}

impl Default for KnightGridPos {
    fn default() -> Self {
        Self {
            x: 0,
            y: 0,
            zone: ArenaZone::CronWatchtower,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema, sqlx::Type)]
#[sqlx(type_name = "TEXT", rename_all = "snake_case")]
#[serde(rename_all = "snake_case")]
pub enum AgentTriggerType {
    Cron,
    #[serde(alias = "sse_event", alias = "domain_event", alias = "system_event")]
    Event,
    Webhook,
}

/// A knight run's status: the Hermes gateway's run statuses (`GET /v1/runs/{id}`). Dry runs end
/// `completed` at once. The pre-gateway names (`succeeded`, `awaiting_approval`) are still accepted
/// on input (filters) and were renamed in the database by migration 0007.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema, sqlx::Type)]
#[sqlx(type_name = "TEXT", rename_all = "snake_case")]
#[serde(rename_all = "snake_case")]
pub enum AgentRunStatus {
    Queued,
    Running,
    #[serde(alias = "awaiting_approval")]
    WaitingForApproval,
    Stopping,
    #[serde(alias = "succeeded")]
    Completed,
    Failed,
    Cancelled,
    Interrupted,
}

impl AgentRunStatus {
    pub const ACTIVE: [AgentRunStatus; 4] = [
        AgentRunStatus::Queued,
        AgentRunStatus::Running,
        AgentRunStatus::WaitingForApproval,
        AgentRunStatus::Stopping,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Running => "running",
            Self::WaitingForApproval => "waiting_for_approval",
            Self::Stopping => "stopping",
            Self::Completed => "completed",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
            Self::Interrupted => "interrupted",
        }
    }

    /// The gateway's status string (`started`, the 202 admission status, counts as `queued`).
    pub fn from_gateway(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "queued" | "started" | "accepted" | "pending" => Some(Self::Queued),
            "running" | "in_progress" => Some(Self::Running),
            "waiting_for_approval" | "awaiting_approval" | "requires_action" => {
                Some(Self::WaitingForApproval)
            }
            "stopping" => Some(Self::Stopping),
            "completed" | "succeeded" | "success" | "done" => Some(Self::Completed),
            "failed" | "error" => Some(Self::Failed),
            "cancelled" | "canceled" => Some(Self::Cancelled),
            "interrupted" | "expired" => Some(Self::Interrupted),
            _ => None,
        }
    }

    /// Whether the run has ended (no more events will change it).
    pub fn is_final(self) -> bool {
        matches!(
            self,
            Self::Completed | Self::Failed | Self::Cancelled | Self::Interrupted
        )
    }
}

impl std::fmt::Display for AgentRunStatus {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

/// How a knight is drawn (`agents.gender`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema, sqlx::Type)]
#[sqlx(type_name = "TEXT", rename_all = "snake_case")]
#[serde(rename_all = "snake_case")]
pub enum KnightGender {
    #[default]
    #[serde(alias = "MALE", alias = "Male", alias = "m")]
    Male,
    #[serde(alias = "FEMALE", alias = "Female", alias = "f")]
    Female,
}

impl KnightGender {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Male => "male",
            Self::Female => "female",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema, sqlx::FromRow)]
pub struct Agent {
    pub id: Uuid,
    pub slug: String,
    pub name: String,
    pub knight_archetype: KnightArchetype,
    pub crest_color: String,
    pub sprite_sheet_id: Option<String>,
    #[sqlx(json)]
    pub grid_pos: KnightGridPos,
    pub hermes_profile: Option<String>,
    pub system_prompt: String,
    pub model_config: serde_json::Value,
    pub tools_policy: serde_json::Value,
    pub monthly_budget_cents: i64,
    pub is_mastermind_member: bool,
    pub enabled: bool,
    pub version: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    /// How the guild draws the knight.
    #[serde(default)]
    pub gender: KnightGender,
    /// A champion runs on its own Hermes profile (`hermes_profile`, `knight-<slug>`) with its own
    /// MCP identity; a default knight shares the main profile.
    #[serde(default)]
    pub is_champion: bool,
    /// Extra standing instructions appended to the SOUL prompt.
    #[serde(default)]
    pub briefing: Option<String>,
    /// `game_assets` rows (kind `knight`) for the portrait and the sprite sheet.
    #[serde(default)]
    pub portrait_asset_id: Option<Uuid>,
    #[serde(default)]
    pub sprite_asset_id: Option<Uuid>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct AgentWithTelemetry {
    #[serde(flatten)]
    pub agent: Agent,
    pub hp_remaining_cents: i64,
    pub hp_pct: f64,
    pub spent_month_cents: i64,
    pub ep_used_tokens: i32,
    pub ep_max_tokens: i32,
    pub ep_pct: f64,
    #[serde(default)]
    pub is_paused: bool,
    #[serde(default)]
    pub triggers: Vec<AgentTrigger>,
}

fn default_crest_color() -> String {
    "#F87C18".to_string()
}
fn default_budget_cents() -> i64 {
    500
}
fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct CreateAgentRequest {
    pub slug: Option<String>,
    pub name: String,
    #[serde(alias = "archetype")]
    pub knight_archetype: KnightArchetype,
    #[serde(default = "default_crest_color")]
    pub crest_color: String,
    pub sprite_sheet_id: Option<String>,
    #[serde(default)]
    pub grid_pos: KnightGridPos,
    /// Ignored: the champion flow sets the profile (`knight-<slug>`).
    #[serde(alias = "profile_slug", alias = "profile")]
    pub hermes_profile: Option<String>,
    pub system_prompt: String,
    #[serde(default)]
    pub model_config: serde_json::Value,
    #[serde(default)]
    pub tools_policy: serde_json::Value,
    #[serde(default = "default_budget_cents")]
    pub monthly_budget_cents: i64,
    #[serde(default)]
    pub is_mastermind_member: bool,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub gender: Option<KnightGender>,
    #[serde(default)]
    pub briefing: Option<String>,
    #[serde(default)]
    pub portrait_asset_id: Option<Uuid>,
    #[serde(default)]
    pub sprite_asset_id: Option<Uuid>,
    /// Create the knight as a champion (its own Hermes profile `knight-<slug>`, provisioned at once;
    /// the knight is not created when provisioning fails).
    #[serde(default)]
    pub is_champion: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct UpdateAgentRequest {
    pub slug: Option<String>,
    pub name: Option<String>,
    #[serde(alias = "archetype")]
    pub knight_archetype: Option<KnightArchetype>,
    pub crest_color: Option<String>,
    pub sprite_sheet_id: Option<String>,
    pub grid_pos: Option<KnightGridPos>,
    /// Ignored: promote / demote set the profile.
    #[serde(alias = "profile_slug", alias = "profile")]
    pub hermes_profile: Option<String>,
    pub system_prompt: Option<String>,
    pub model_config: Option<serde_json::Value>,
    pub tools_policy: Option<serde_json::Value>,
    pub monthly_budget_cents: Option<i64>,
    pub is_mastermind_member: Option<bool>,
    pub enabled: Option<bool>,
    pub gender: Option<KnightGender>,
    /// `""` clears the briefing.
    pub briefing: Option<String>,
    pub portrait_asset_id: Option<Uuid>,
    pub sprite_asset_id: Option<Uuid>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema, sqlx::FromRow)]
pub struct AgentTrigger {
    pub id: Uuid,
    pub agent_id: Uuid,
    #[sqlx(rename = "type")]
    #[serde(rename = "type", alias = "trigger_type")]
    pub trigger_type: AgentTriggerType,
    pub config_json: serde_json::Value,
    pub enabled: bool,
    pub last_run_at: Option<DateTime<Utc>>,
    pub next_run_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct CreateAgentTriggerRequest {
    #[serde(rename = "type", alias = "trigger_type")]
    pub trigger_type: AgentTriggerType,
    #[serde(default)]
    pub config_json: serde_json::Value,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub next_run_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct UpdateAgentTriggerRequest {
    #[serde(rename = "type", alias = "trigger_type")]
    pub trigger_type: Option<AgentTriggerType>,
    pub config_json: Option<serde_json::Value>,
    pub enabled: Option<bool>,
    pub next_run_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema, sqlx::FromRow)]
pub struct AgentRun {
    pub id: Uuid,
    pub agent_id: Uuid,
    pub trigger_id: Option<Uuid>,
    pub hermes_session_key: Option<String>,
    pub is_dry_run: bool,
    pub status: AgentRunStatus,
    pub steps_trace: serde_json::Value,
    pub input_tokens: i32,
    pub output_tokens: i32,
    pub estimated_cost_usd: Decimal,
    pub error_message: Option<String>,
    pub started_at: DateTime<Utc>,
    pub finished_at: Option<DateTime<Utc>>,
    /// The quest this run carries out (`agent_quests`), if any.
    #[serde(default)]
    pub quest_id: Option<Uuid>,
    /// The gateway's run id (`run_<hex>`) and transcript (`session_id`).
    #[serde(default)]
    pub gateway_run_id: Option<String>,
    #[serde(default)]
    pub gateway_session_id: Option<String>,
    /// The Hermes profile the run went to (`None`: the main profile).
    #[serde(default)]
    pub gateway_profile: Option<String>,
    /// Last gateway event sequence number applied (resume point of the follower).
    #[serde(default)]
    pub last_event_seq: Option<i64>,
    /// The final answer (`run.completed.output`).
    #[serde(default)]
    pub output_text: Option<String>,
    /// The open `approval.request` / `clarify.request` event while the run waits on the operator.
    #[serde(default)]
    pub pending_approval: Option<serde_json::Value>,
    #[serde(default = "Utc::now")]
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct DispatchAgentRequest {
    pub dry_run: Option<bool>,
    #[serde(alias = "input", alias = "prompt")]
    pub sample_input: Option<String>,
    /// Continue this gateway session (transcript) instead of the knight's latest one.
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub trigger_id: Option<Uuid>,
    #[serde(default)]
    pub tool_call: Option<ChatToolCallDirective>,
    #[serde(default)]
    pub estimated_cost_cents: Option<i64>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct AgentRunFilter {
    pub agent_id: Option<Uuid>,
    pub status: Option<AgentRunStatus>,
    pub is_dry_run: Option<bool>,
    pub limit: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct TurnOrderQueueItem {
    pub trigger_id: Uuid,
    pub agent_id: Uuid,
    pub agent_slug: String,
    pub agent_name: String,
    pub trigger_type: AgentTriggerType,
    pub label: String,
    pub scheduled_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct AgentQueueResponse {
    pub queue: Vec<TurnOrderQueueItem>,
}
