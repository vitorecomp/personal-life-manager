//! The Guild: the knights' quest queue, run controls, gateway-backed Hermes sessions and the
//! `/api/guild/state` snapshot the isometric hall is drawn from.

use chrono::{DateTime, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::agents::{AgentRunStatus, KnightArchetype, KnightGender, SkillPolicyMode};

// =============================================================================
// Quests
// =============================================================================

/// `agent_quests.status`: waiting on the board, handed to the gateway (`run_id` set), or dropped.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema, sqlx::Type)]
#[sqlx(type_name = "TEXT", rename_all = "snake_case")]
#[serde(rename_all = "snake_case")]
pub enum QuestStatus {
    Queued,
    Dispatched,
    Cancelled,
}

/// Where a quest came from (`agent_quests.source`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema, sqlx::Type)]
#[sqlx(type_name = "TEXT", rename_all = "snake_case")]
#[serde(rename_all = "snake_case")]
pub enum QuestSource {
    #[default]
    Manual,
    Cron,
    Event,
    Webhook,
    Council,
    Recruit,
}

/// One quest on the board (`agent_quests`), with its knight's slug and name.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema, sqlx::FromRow)]
pub struct AgentQuest {
    pub id: Uuid,
    pub agent_id: Uuid,
    #[sqlx(default)]
    pub agent_slug: String,
    #[sqlx(default)]
    pub agent_name: String,
    /// Short label (the input's first line unless given).
    pub title: String,
    /// The prompt sent to the gateway as the run's `input`.
    pub input: String,
    /// Gateway session to continue (`None`: the knight's latest live session).
    pub session_id: Option<String>,
    /// Order on the board among queued quests (lower runs first).
    pub position: i64,
    pub status: QuestStatus,
    pub source: QuestSource,
    pub trigger_id: Option<Uuid>,
    /// The run that carries the quest out, once dispatched.
    pub run_id: Option<Uuid>,
    /// Failed start attempts (gateway busy or unreachable).
    pub attempts: i32,
    /// Earliest next start attempt after a refusal (backoff).
    pub next_attempt_at: Option<DateTime<Utc>>,
    /// Why the last start attempt didn't happen (`gateway at capacity`, `knight paused`, ...).
    pub last_error: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub dispatched_at: Option<DateTime<Utc>>,
}

/// `POST /api/agents/{id}/quests`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct CreateQuestRequest {
    #[serde(alias = "prompt", alias = "message")]
    pub input: String,
    /// Continue this gateway session instead of the knight's latest one.
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
}

/// `PATCH /api/quests/{id}`: move a queued quest or cancel it. Moving: `before_quest_id` (the
/// queued quest it goes in front of; `null` = the end of the board), resolved against the current
/// board in one transaction, so concurrent changes can't misplace it (409 when that quest is no
/// longer queued); or `position` (0-based index among queued quests, from the client's snapshot;
/// kept for compatibility). `before_quest_id` wins when both are sent.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct UpdateQuestRequest {
    #[serde(default)]
    pub position: Option<i64>,
    #[serde(
        default,
        deserialize_with = "crate::nullable::deserialize",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(value_type = Option<Uuid>, nullable)]
    #[schemars(with = "Option<Uuid>")]
    pub before_quest_id: Option<Option<Uuid>>,
    #[serde(default)]
    pub status: Option<QuestStatus>,
    #[serde(default)]
    pub title: Option<String>,
}

/// `GET /api/quests` filters (default: queued quests only).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct QuestListQuery {
    #[serde(default)]
    pub status: Option<QuestStatus>,
    #[serde(default)]
    pub agent_id: Option<Uuid>,
    #[serde(default)]
    pub limit: Option<i64>,
}

/// A queued quest, and the run when it could start right away.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct EnqueueQuestResponse {
    pub quest: AgentQuest,
    pub run: Option<crate::agents::AgentRun>,
}

// =============================================================================
// Run controls
// =============================================================================

/// `POST /api/agent-runs/{id}/steer`: a message injected into the running turn.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct SteerRunRequest {
    #[serde(alias = "input", alias = "text")]
    pub message: String,
}

/// `POST /api/agent-runs/{id}/approval`: answer the run's `approval.request`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct RunApprovalRequest {
    /// `once` | `session` | `always` | `deny`.
    pub choice: String,
    #[serde(default)]
    pub request_id: Option<String>,
    #[serde(default)]
    pub all: Option<bool>,
}

/// `POST /api/agent-runs/{id}/clarify`: answer the run's `clarify.request`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct RunClarifyRequest {
    pub answer: String,
    #[serde(default)]
    pub request_id: Option<String>,
}

/// The gateway's answer to a run control, with the run as stored after it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct RunControlResponse {
    pub run: crate::agents::AgentRun,
    pub gateway: serde_json::Value,
}

/// `KnightRunActivity.kind`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum KnightActivityKind {
    ToolStarted,
    ToolCompleted,
    Message,
    ApprovalRequested,
    ClarifyRequested,
    Steered,
}

// =============================================================================
// Gateway-backed Hermes sessions
// =============================================================================

/// App-side metadata of a gateway session (`session_meta`); the transcript lives in the gateway.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema, sqlx::FromRow)]
pub struct SessionMeta {
    pub gateway_session_id: String,
    pub pinned: bool,
    pub folder: Option<String>,
    /// The knight whose runs write this transcript (not a visitor).
    pub owner_agent_id: Option<Uuid>,
    /// `hermes_view` | `frieren_popover` | `knight_run` | `guild` | `council` | `recruit` | `external`.
    pub origin: String,
    pub archived: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// One gateway session row merged with its `session_meta`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct GatewaySessionView {
    pub id: String,
    /// `api_server`, `cli`, `telegram`, `hermes_browser`, ...
    pub source: Option<String>,
    pub title: Option<String>,
    pub preview: Option<String>,
    pub model: Option<String>,
    pub started_at: Option<DateTime<Utc>>,
    pub last_active: Option<DateTime<Utc>>,
    pub ended_at: Option<DateTime<Utc>>,
    pub end_reason: Option<String>,
    pub message_count: Option<i64>,
    pub tool_call_count: Option<i64>,
    pub input_tokens: Option<i64>,
    pub output_tokens: Option<i64>,
    pub estimated_cost_usd: Option<f64>,
    pub parent_session_id: Option<String>,
    pub pinned: bool,
    pub archived: bool,
    pub folder: Option<String>,
    pub owner_agent_id: Option<Uuid>,
    pub owner_agent_slug: Option<String>,
    pub origin: Option<String>,
}

/// `GET /api/hermes/gateway/sessions`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct GatewaySessionList {
    pub data: Vec<GatewaySessionView>,
    pub limit: i64,
    pub offset: i64,
    pub has_more: bool,
    /// False when the gateway couldn't be reached (`data` is then empty).
    pub gateway_online: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// `GET /api/hermes/gateway/sessions` query.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct GatewaySessionsQuery {
    /// Only sessions of this gateway source (`api_server`, `cli`, `telegram`, ...).
    #[serde(default)]
    pub source: Option<String>,
    /// Only sessions active within the last N minutes.
    #[serde(default)]
    pub active_minutes: Option<i64>,
    #[serde(default)]
    pub limit: Option<i64>,
    #[serde(default)]
    pub offset: Option<i64>,
    /// Include sessions archived in `session_meta` (default false).
    #[serde(default)]
    pub include_archived: Option<bool>,
}

/// `POST /api/hermes/gateway/sessions`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct CreateGatewaySessionRequest {
    #[serde(default)]
    pub title: Option<String>,
    /// Session id to use (the gateway makes one up otherwise).
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub folder: Option<String>,
    #[serde(default)]
    pub origin: Option<String>,
}

/// `PATCH /api/hermes/gateway/sessions/{id}`: `title` goes to the gateway, the rest to
/// `session_meta`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct UpdateGatewaySessionRequest {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub pinned: Option<bool>,
    /// `""` clears the folder.
    #[serde(default)]
    pub folder: Option<String>,
    #[serde(default)]
    pub archived: Option<bool>,
}

/// `POST /api/hermes/gateway/sessions/{id}/fork`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct ForkGatewaySessionRequest {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub id: Option<String>,
}

// =============================================================================
// Guild state
// =============================================================================

/// What a knight is doing, as the hall draws it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum GuildKnightState {
    Idle,
    Queued,
    Working,
    Waiting,
    Failed,
}

/// The run a knight is on (compact).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct GuildRunBrief {
    pub id: Uuid,
    pub status: AgentRunStatus,
    pub quest_id: Option<Uuid>,
    pub gateway_run_id: Option<String>,
    pub gateway_session_id: Option<String>,
    pub started_at: DateTime<Utc>,
    pub pending_approval: Option<serde_json::Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct GuildKnight {
    pub id: Uuid,
    pub slug: String,
    pub name: String,
    pub archetype: KnightArchetype,
    pub gender: KnightGender,
    pub is_champion: bool,
    pub hermes_profile: Option<String>,
    pub crest_color: String,
    pub enabled: bool,
    pub is_paused: bool,
    pub state: GuildKnightState,
    pub current_run: Option<GuildRunBrief>,
    pub current_quest_title: Option<String>,
    /// Seconds since the current run started.
    pub elapsed_s: Option<i64>,
    pub budget_left_pct: f64,
    pub tokens_left_pct: f64,
    /// Open MCP approvals of the knight's runs plus a gateway approval/clarify its run waits on.
    pub pending_approvals: i64,
    pub queued_quests: i64,
    /// The knight's look from the character gallery (its approved knight asset), else `null`.
    pub look_asset_id: Option<Uuid>,
    /// `/api/gallery/{id}/portrait.png?v=…` of that look; `null`: draw `placeholder_key`.
    pub portrait_url: Option<String>,
    /// `/api/game/assets/{id}/sheet.png?v=…` (288×384 character sheet); `null`: draw
    /// `placeholder_key`.
    pub sprite_url: Option<String>,
    /// The code-drawn placeholder for the knight's archetype and gender
    /// (`knight-<archetype>-<gender>`, archetype in kebab case: `knight-lore-warden-female`), the
    /// key of the matching built-in gallery look.
    pub placeholder_key: String,
    /// The knight is drawn with a code-drawn placeholder (no approved look, or a built-in gallery
    /// look): the hall tints its crest pixels; AI looks keep their own colours.
    pub look_builtin: bool,
    /// The last finished run's error, when the knight is `failed`.
    pub last_error: Option<String>,
}

/// How a visitor is drawn, from its session's source.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum VisitorLook {
    Traveler,
    Courier,
    Scribe,
    Pilgrim,
}

/// A recent non-knight gateway session, drawn as a visitor in the tavern.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct GuildVisitor {
    pub session_id: String,
    pub source: Option<String>,
    pub title: Option<String>,
    pub last_active: Option<DateTime<Utc>>,
    pub look: VisitorLook,
    pub gender: KnightGender,
    /// Stable per session (from a hash of its id): picks the palette / variant.
    pub seed: u32,
    /// An approved visitor look from the character gallery, picked by `seed` among those of this
    /// look and gender (else this look, else any visitor look); `null` when there is none.
    pub look_asset_id: Option<Uuid>,
    pub portrait_url: Option<String>,
    pub sprite_url: Option<String>,
    /// The visitor wears a built-in placeholder look (or none): tint it like the placeholders.
    pub look_builtin: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct GuildCapacity {
    /// Knight runs the gateway is working on now.
    pub active: i64,
    /// `HERMES_GATEWAY_MAX_RUNS` when set (the gateway's `max_concurrent_runs`).
    pub max: Option<i64>,
    /// Until when the gateway said it was full (429), if it did recently.
    pub busy_until: Option<DateTime<Utc>>,
}

/// `GET /api/guild/state`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct GuildState {
    pub knights: Vec<GuildKnight>,
    pub queue: Vec<AgentQuest>,
    pub visitors: Vec<GuildVisitor>,
    pub capacity: GuildCapacity,
    /// Per-domain `READ` | `APPROVE` | `AUTO` for the shared MCP identity.
    pub policy: GuildPolicy,
    /// What waits on the operator, counted.
    pub pending_approvals: GuildPendingCounts,
    /// What waits on the operator, item by item (newest first): MCP approvals of any identity and
    /// the gateway approval / clarify requests knight runs wait on.
    pub shrine: Vec<ShrineItem>,
    pub gateway_online: bool,
    pub generated_at: DateTime<Utc>,
}

// =============================================================================
// Guild policy (the shared MCP identity)
// =============================================================================

/// Per-domain `READ` | `APPROVE` | `AUTO` for MCP calls made with the shared identity
/// (`PLM_MCP_TOKEN`: the main Hermes profile, i.e. default knights and visitors). Reads always run;
/// `READ` forbids writes, `APPROVE` sends them to the shrine, `AUTO` runs them with a 15-minute undo
/// (finance writes and shell / SQL widgets still wait for approval). Default: `APPROVE` everywhere.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct GuildPolicy {
    pub dashboards: SkillPolicyMode,
    pub todos: SkillPolicyMode,
    pub routines: SkillPolicyMode,
    pub goals: SkillPolicyMode,
    pub courses: SkillPolicyMode,
    pub finance: SkillPolicyMode,
    pub servers: SkillPolicyMode,
}

impl Default for GuildPolicy {
    fn default() -> Self {
        Self::uniform(SkillPolicyMode::Approve)
    }
}

impl GuildPolicy {
    /// The 7 MCP domains, in the order of the fields.
    pub const DOMAINS: [&'static str; 7] = [
        "dashboards", "todos", "routines", "goals", "courses", "finance", "servers",
    ];

    pub fn uniform(mode: SkillPolicyMode) -> Self {
        Self {
            dashboards: mode,
            todos: mode,
            routines: mode,
            goals: mode,
            courses: mode,
            finance: mode,
            servers: mode,
        }
    }

    pub fn get(&self, domain: &str) -> Option<SkillPolicyMode> {
        Some(match domain {
            "dashboards" => self.dashboards,
            "todos" => self.todos,
            "routines" => self.routines,
            "goals" => self.goals,
            "courses" => self.courses,
            "finance" => self.finance,
            "servers" => self.servers,
            _ => return None,
        })
    }

    pub fn set(&mut self, domain: &str, mode: SkillPolicyMode) -> bool {
        let slot = match domain {
            "dashboards" => &mut self.dashboards,
            "todos" => &mut self.todos,
            "routines" => &mut self.routines,
            "goals" => &mut self.goals,
            "courses" => &mut self.courses,
            "finance" => &mut self.finance,
            "servers" => &mut self.servers,
            _ => return false,
        };
        *slot = mode;
        true
    }

    /// `{domain: "READ" | "APPROVE" | "AUTO"}`: the shape the MCP gate reads as a knight policy.
    pub fn to_policy_value(&self) -> serde_json::Value {
        serde_json::to_value(self).unwrap_or_default()
    }
}

/// `PUT /api/guild/policy`: the domains to change (the others keep their mode).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct UpdateGuildPolicyRequest {
    #[serde(default)]
    pub dashboards: Option<SkillPolicyMode>,
    #[serde(default)]
    pub todos: Option<SkillPolicyMode>,
    #[serde(default)]
    pub routines: Option<SkillPolicyMode>,
    #[serde(default)]
    pub goals: Option<SkillPolicyMode>,
    #[serde(default)]
    pub courses: Option<SkillPolicyMode>,
    #[serde(default)]
    pub finance: Option<SkillPolicyMode>,
    #[serde(default)]
    pub servers: Option<SkillPolicyMode>,
}

impl UpdateGuildPolicyRequest {
    /// `(domain, mode)` of every domain set in the request.
    pub fn changes(&self) -> Vec<(&'static str, SkillPolicyMode)> {
        [
            ("dashboards", self.dashboards),
            ("todos", self.todos),
            ("routines", self.routines),
            ("goals", self.goals),
            ("courses", self.courses),
            ("finance", self.finance),
            ("servers", self.servers),
        ]
        .into_iter()
        .filter_map(|(d, m)| m.map(|m| (d, m)))
        .collect()
    }
}

// =============================================================================
// The shrine (what waits on the operator)
// =============================================================================

/// Which identity made an MCP call (`pending_mcp_approvals.mcp_identity`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum McpIdentityKind {
    /// A person: the web app, `/api/mcp/call`, `/mcp` with a PAT / session or no token.
    #[default]
    Human,
    /// The shared token (`PLM_MCP_TOKEN`) of the main Hermes profile, under the guild policy.
    Shared,
    /// A champion knight's own token, under its `tools_policy`.
    Champion,
}

impl McpIdentityKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Human => "human",
            Self::Shared => "shared",
            Self::Champion => "champion",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ShrineItemKind {
    /// A pending MCP write (`pending_mcp_approvals`): answer with
    /// `POST /api/mcp/approvals/{approval_id}/approve | reject`.
    McpApproval,
    /// A knight run's gateway `approval.request` (e.g. a dangerous command): answer with
    /// `POST /api/agent-runs/{run_id}/approval {choice}`.
    GatewayApproval,
    /// A knight run's gateway `clarify.request`: answer with
    /// `POST /api/agent-runs/{run_id}/clarify {answer}`.
    GatewayClarify,
}

/// One thing waiting on the operator.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct ShrineItem {
    pub kind: ShrineItemKind,
    /// The approval id (MCP) or the agent run id (gateway).
    pub id: String,
    pub approval_id: Option<Uuid>,
    pub run_id: Option<Uuid>,
    /// The knight it is for (`None`: an MCP call of the shared identity no run can be tied to, or a
    /// person's).
    pub agent_id: Option<Uuid>,
    pub agent_slug: Option<String>,
    pub agent_name: Option<String>,
    /// MCP approvals: who asked.
    pub identity: Option<McpIdentityKind>,
    pub tool_name: Option<String>,
    /// One line for the card ("todos_create_task", "Dangerous command: recursive delete", ...).
    pub summary: String,
    /// The MCP arguments, or the gateway event.
    pub payload: serde_json::Value,
    /// Gateway approvals: the accepted choices (`once`, `session`, `always`, `deny`).
    pub choices: Vec<String>,
    pub created_at: DateTime<Utc>,
}

/// Counts of [`ShrineItem`]s.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct GuildPendingCounts {
    pub total: i64,
    /// Pending MCP approvals (any identity).
    pub mcp: i64,
    /// Gateway approval / clarify requests of knight runs.
    pub gateway: i64,
    /// MCP approvals of the shared identity.
    pub shared: i64,
    /// MCP approvals of champions.
    pub champion: i64,
}

// =============================================================================
// Champions
// =============================================================================

/// `POST /api/agents/{id}/promote` (body optional).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct PromoteAgentRequest {
    /// On a champion: issue a new MCP token (Hermes reconnects under a new server name, `plm_vN`).
    #[serde(default)]
    pub rotate_token: Option<bool>,
}

/// What a promote / demote did.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct ChampionResponse {
    pub agent: crate::agents::AgentWithTelemetry,
    /// The knight's Hermes profile (`knight-<slug>`) while it is a champion.
    pub hermes_profile: Option<String>,
    /// `provisioned` | `refreshed` | `rotated` | `demoted`.
    pub action: String,
    /// The archive folder (`.archived/knight-<slug>-<timestamp>`) a demote (or a re-provision over a
    /// leftover folder) moved the profile to.
    pub archived_as: Option<String>,
    /// The MCP server name in the profile's config.yaml (`plm`, then `plm_v2`, ... after rotations).
    pub mcp_server_name: Option<String>,
}

// =============================================================================
// Council
// =============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema, sqlx::Type)]
#[sqlx(type_name = "TEXT", rename_all = "snake_case")]
#[serde(rename_all = "snake_case")]
pub enum CouncilStatus {
    /// A round is running.
    Deliberating,
    /// Waiting for the operator: another round, or conclude.
    Open,
    /// The deliverables are being drafted.
    Concluding,
    /// Deliverables ready for approval.
    Concluded,
    /// Quests queued, minutes written.
    Approved,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema, sqlx::Type)]
#[sqlx(type_name = "TEXT", rename_all = "snake_case")]
#[serde(rename_all = "snake_case")]
pub enum CouncilTurnStatus {
    Queued,
    Running,
    Completed,
    Failed,
    Skipped,
}

/// `POST /api/guild/council`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct CreateCouncilRequest {
    /// 2-4 knights (UUIDs), in speaking order.
    pub agent_ids: Vec<Uuid>,
    pub topic: String,
    /// Rounds to deliberate before waiting for the operator (default 2, 1-6).
    #[serde(default)]
    pub rounds: Option<i32>,
}

/// One quest the council proposes (or the operator approves).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct CouncilDeliverable {
    pub agent_id: Uuid,
    pub title: String,
    pub input: String,
}

/// `guild_councils` row.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema, sqlx::FromRow)]
pub struct Council {
    pub id: Uuid,
    pub topic: String,
    pub agent_ids: Vec<Uuid>,
    pub rounds_planned: i32,
    pub rounds_done: i32,
    pub status: CouncilStatus,
    /// The drafted (then approved) deliverables.
    pub deliverables: Option<serde_json::Value>,
    /// Quests queued on approval.
    pub quest_ids: Vec<Uuid>,
    /// Vault path of the minutes (`Reviews/Council/<date>-<slug>.md`), once approved.
    pub minutes_path: Option<String>,
    pub last_error: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub concluded_at: Option<DateTime<Utc>>,
    pub approved_at: Option<DateTime<Utc>>,
}

/// `guild_council_turns` row: one knight speaking in one round.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema, sqlx::FromRow)]
pub struct CouncilTurn {
    pub id: Uuid,
    pub council_id: Uuid,
    pub round: i32,
    pub position: i32,
    pub agent_id: Option<Uuid>,
    pub agent_slug: String,
    pub agent_name: String,
    pub status: CouncilTurnStatus,
    pub quest_id: Option<Uuid>,
    pub run_id: Option<Uuid>,
    pub content: Option<String>,
    pub error: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub finished_at: Option<DateTime<Utc>>,
}

/// A council participant.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct CouncilMember {
    pub id: Uuid,
    pub slug: String,
    pub name: String,
}

/// `GET /api/guild/council/{id}`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct CouncilDetail {
    #[serde(flatten)]
    pub council: Council,
    pub members: Vec<CouncilMember>,
    /// In speaking order (round, position).
    pub turns: Vec<CouncilTurn>,
    /// Whether this process is running its rounds right now.
    pub running: bool,
}

/// `POST /api/guild/council/{id}/approve`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct ApproveCouncilRequest {
    /// The deliverables to turn into quests (as drafted or edited; empty: minutes only).
    #[serde(default)]
    pub deliverables: Vec<CouncilDeliverable>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct ApproveCouncilResponse {
    pub council: CouncilDetail,
    pub quests: Vec<EnqueueQuestResponse>,
    /// Deliverables that could not become quests (knight paused, ...), or the minutes that could
    /// not be written.
    pub errors: Vec<String>,
    /// Vault path of the minutes (`Reviews/Council/<date>-<slug>.md`).
    pub minutes_path: Option<String>,
}

// =============================================================================
// Recruit (a gateway session becomes a knight, or a knight takes it over)
// =============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum RecruitMode {
    /// Draft a new knight from the session (not saved: the forge saves it).
    NewKnight,
    /// Give the session to a knight: it owns the transcript and a quest continues it.
    HandTo,
}

/// `POST /api/hermes/gateway/sessions/{id}/recruit`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct RecruitRequest {
    pub mode: RecruitMode,
    /// `hand_to`: the knight (UUID or slug).
    #[serde(default)]
    pub agent_id: Option<String>,
    /// `hand_to`: the quest's input (default: continue the conversation).
    #[serde(default)]
    pub input: Option<String>,
}

/// A knight drafted from a session (the forge's starting point).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct RecruitDraft {
    pub name: String,
    pub archetype: KnightArchetype,
    pub gender: KnightGender,
    /// The SOUL prompt (`system_prompt`).
    pub instructions: String,
    pub source_session_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct RecruitResponse {
    pub mode: RecruitMode,
    /// `new_knight`.
    pub draft: Option<RecruitDraft>,
    /// `hand_to`.
    pub quest: Option<EnqueueQuestResponse>,
    /// `hand_to` a champion: its runs live in its own profile's store, so the quest carries a copy of
    /// the transcript instead of continuing the session (which stays a visitor).
    pub transcript_copied: bool,
}
