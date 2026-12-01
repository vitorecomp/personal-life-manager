//! Native Rust `/mcp` (`rmcp = "3.10.0"`) Streamable HTTP server exposing all 7 Life Ops
//! domains (`63` tools across `dashboards`, `todos`, `routines`, `goals`, `courses`, `finance`, `servers`)
//! and enforcing the 3-Tier Write Autonomy Gate (`READ`, `IMMEDIATE_UNDO`, `REQUIRE_APPROVAL`).
//!
//! This module owns the catalog, the gate, pending approvals and the undo journal
//! (`mcp_undo_actions`). The tools themselves run in the service that owns their domain
//! (`hermes_life_ops::mcp_tools`, reached through `LifeOpsService::domain(owner)`: in-process in the
//! monolith, `POST /internal/mcp/tools` in the split stack), and an undo is applied by the owner of
//! its kind (`hermes_life_ops::undo`, `POST /internal/undo`), so intelligence never writes another
//! domain's tables.

use std::{borrow::Cow, collections::HashSet, sync::Arc};

use axum::{
    Router,
    body::Body,
    extract::State,
    http::{HeaderValue, Request, StatusCode, header},
    response::{IntoResponse, Response},
    routing::any,
};
use chrono::{Duration as ChronoDuration, Utc};
use hermes_domain::{
    agents::SkillPolicyMode,
    dashboards::WidgetSourceKind,
    error::ApiError,
    events::SystemEvent,
    guild::McpIdentityKind,
    hermes::{
        ApprovalStatus, McpAutonomyTier, McpUndoAction, PendingMcpApproval,
        ResolveMcpApprovalRequest,
    },
    id::new_uuid_v7,
    internal::{McpDomainToolRequest, McpDomainToolResponse, McpToolMode, UndoRequest},
};
use hermes_life_ops::{
    dashboards::{validate_custom_sql_query, widget_requires_mcp_approval},
    mcp_tools::{owner_of_domain, parse_str_arg, parse_uuid_arg},
    undo::undo_owner,
};
use rmcp::{
    ErrorData, RoleServer, ServerHandler,
    model::{
        CallToolRequestParams, CallToolResponse, CallToolResult, ErrorCode, Implementation,
        JsonObject, ListToolsResult, PaginatedRequestParams, ServerCapabilities, ServerConfig,
        Tool, ToolAnnotations,
    },
    service::RequestContext,
    transport::streamable_http_server::{
        StreamableHttpServerConfig, StreamableHttpService, session::local::LocalSessionManager,
    },
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tower::ServiceExt;
use uuid::Uuid;

use hermes_kit::auth::{MCP_TOKEN_PREFIX, extract_bearer_or_cookie_or_query_token, strip_bearer};

use crate::service::IntelligenceService;

pub const MCP_UNDO_TTL_MINUTES: i64 = 15;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpToolSpec {
    pub name: &'static str,
    pub domain: &'static str,
    pub tier: McpAutonomyTier,
    pub description: &'static str,
    pub schema: Value,
}

#[derive(Debug, Clone, Default)]
pub struct McpCallContext {
    pub session_key: String,
    pub agent_run_id: Option<Uuid>,
    /// Trusted Knight `tools_policy`, loaded from the `agents` row by the Knight runner. Under
    /// `AUTO` it can turn `REQUIRE_APPROVAL` tools into `IMMEDIATE_UNDO` ones.
    pub knight_policy: Option<Value>,
    pub allowed_tools: Option<Vec<String>>,
    pub bypass_approval_gate: bool,
    /// Policy supplied by the caller of an untrusted entry point (`POST /api/mcp/call` body or
    /// `/mcp` `tools/call` params). It can only make the outcome stricter (READ-only, approval,
    /// forbidden), never looser than what the trusted context alone yields.
    pub requested_policy: Option<Value>,
    /// Who makes the call (recorded on approvals): a person, the shared identity (main Hermes
    /// profile, guild policy) or a champion (its own token and `tools_policy`).
    pub identity: McpIdentityKind,
    /// The champion knight making the call.
    pub agent_id: Option<Uuid>,
}

impl McpCallContext {
    pub fn direct(session_key: impl Into<String>) -> Self {
        let key = session_key.into();
        Self {
            session_key: if key.trim().is_empty() {
                "mcp-direct".to_string()
            } else {
                key
            },
            agent_run_id: None,
            knight_policy: None,
            allowed_tools: None,
            bypass_approval_gate: false,
            requested_policy: None,
            identity: McpIdentityKind::Human,
            agent_id: None,
        }
    }
}

/// Who calls `/mcp`, from the request's credential.
#[derive(Debug, Clone, PartialEq)]
pub enum McpCaller {
    /// No MCP token: a person (PAT, web session, service token, or no credential on the LAN).
    Human,
    /// The shared token (`PLM_MCP_TOKEN`): the main Hermes profile (default knights, visitors).
    Shared,
    /// A champion knight's own token.
    Champion {
        agent_id: Uuid,
        slug: String,
        tools_policy: Value,
    },
}

/// Whether a knight `tools_policy` leaves everything to the defaults (null, `{}`).
fn policy_is_empty(policy: &Value) -> bool {
    policy.is_null() || policy.as_object().is_some_and(|o| o.is_empty())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum McpToolExecutionOutcome {
    ExecutedRead {
        tool_name: String,
        autonomy_tier: McpAutonomyTier,
        result: Value,
    },
    ExecutedWithUndo {
        tool_name: String,
        autonomy_tier: McpAutonomyTier,
        undo_action: McpUndoAction,
        result: Value,
    },
    PendingApproval {
        tool_name: String,
        autonomy_tier: McpAutonomyTier,
        approval: PendingMcpApproval,
    },
}

impl McpToolExecutionOutcome {
    pub fn to_json_value(&self) -> Value {
        let mut base = match self {
            Self::ExecutedRead {
                tool_name,
                autonomy_tier,
                result,
            } => json!({
                "status": "executed",
                "tool_name": tool_name,
                "autonomy_tier": autonomy_tier,
                "result": result,
            }),
            Self::ExecutedWithUndo {
                tool_name,
                autonomy_tier,
                undo_action,
                result,
            } => json!({
                "status": "executed",
                "tool_name": tool_name,
                "autonomy_tier": autonomy_tier,
                "undo_id": undo_action.id,
                "expires_at": undo_action.expires_at,
                "result": result,
            }),
            Self::PendingApproval {
                tool_name,
                autonomy_tier,
                approval,
            } => json!({
                "status": "pending_approval",
                "tool_name": tool_name,
                "autonomy_tier": autonomy_tier,
                "approval_id": approval.id,
                "payload_json": approval.payload_json,
                "message": format!("Tool '{tool_name}' requires human operator approval before execution."),
            }),
        };

        let result_opt = match self {
            Self::ExecutedRead { result, .. } | Self::ExecutedWithUndo { result, .. } => {
                Some(result)
            }
            Self::PendingApproval { .. } => None,
        };

        if let (Some(Value::Object(res_map)), Some(base_map)) = (result_opt, base.as_object_mut()) {
            for (k, v) in res_map {
                if !base_map.contains_key(k) {
                    base_map.insert(k.clone(), v.clone());
                }
            }
        }

        base
    }
}

/// Complete catalog of all 63 `/mcp` tools across the 7 Life Ops domains (`PROJECT.md §5`).
pub fn mcp_tool_catalog() -> Vec<McpToolSpec> {
    vec![
        // ---------------------------------------------------------------------
        // 1. dashboards (10 tools)
        // ---------------------------------------------------------------------
        McpToolSpec {
            name: "dashboards_list",
            domain: "dashboards",
            tier: McpAutonomyTier::Read,
            description: "List all Room Monitor dashboards and their widgets.",
            schema: json!({ "type": "object", "properties": {} }),
        },
        McpToolSpec {
            name: "dashboards_get",
            domain: "dashboards",
            tier: McpAutonomyTier::Read,
            description: "Get a Room Monitor dashboard and its widgets by UUID or slug.",
            schema: json!({
                "type": "object",
                "properties": {
                    "id_or_slug": { "type": "string", "description": "Dashboard UUID or slug" }
                },
                "required": ["id_or_slug"]
            }),
        },
        McpToolSpec {
            name: "dashboards_get_life_score",
            domain: "dashboards",
            tier: McpAutonomyTier::Read,
            description: "Compute the 5-pillar Life Score (0-100) across Focus, Routines, Goals, Learning, and Wealth.",
            schema: json!({ "type": "object", "properties": {} }),
        },
        McpToolSpec {
            name: "dashboards_create",
            domain: "dashboards",
            tier: McpAutonomyTier::ImmediateUndo,
            description: "Create a new Room Monitor dashboard deck.",
            schema: json!({
                "type": "object",
                "properties": {
                    "title": { "type": "string" },
                    "slug": { "type": "string" },
                    "cycle_seconds": { "type": "integer", "default": 60 },
                    "in_rotation": { "type": "boolean", "default": true },
                    "layout_cols": { "type": "integer", "default": 12 },
                    "layout_rows": { "type": "integer", "default": 8 }
                },
                "required": ["title"]
            }),
        },
        McpToolSpec {
            name: "dashboards_switch_deck",
            domain: "dashboards",
            tier: McpAutonomyTier::ImmediateUndo,
            description: "Promote a dashboard deck to the front of the Room Monitor rotation.",
            schema: json!({
                "type": "object",
                "properties": {
                    "id_or_slug": { "type": "string" }
                },
                "required": ["id_or_slug"]
            }),
        },
        McpToolSpec {
            name: "dashboards_add_widget",
            domain: "dashboards",
            tier: McpAutonomyTier::ImmediateUndo,
            description: "Add a widget to a dashboard (command/sql widgets automatically escalate to REQUIRE_APPROVAL).",
            schema: json!({
                "type": "object",
                "properties": {
                    "dashboard_id": { "type": "string", "format": "uuid" },
                    "title": { "type": "string" },
                    "source_kind": { "type": "string", "enum": ["builtin", "command", "http", "sql", "hermes"] },
                    "renderer_kind": { "type": "string", "enum": ["kpi", "sparkline", "waffle", "bar", "table", "terminal", "custom_module"] },
                    "grid_rect": { "type": "object" },
                    "source_config": { "type": "object" },
                    "refresh_interval_seconds": { "type": "integer", "default": 60 }
                },
                "required": ["dashboard_id", "title"]
            }),
        },
        McpToolSpec {
            name: "dashboards_update_layout",
            domain: "dashboards",
            tier: McpAutonomyTier::ImmediateUndo,
            description: "Update a dashboard's layout/cycle settings or reposition a widget's grid_rect.",
            schema: json!({
                "type": "object",
                "properties": {
                    "dashboard_id": { "type": "string", "format": "uuid" },
                    "title": { "type": "string" },
                    "cycle_seconds": { "type": "integer" },
                    "in_rotation": { "type": "boolean" },
                    "layout_cols": { "type": "integer" },
                    "layout_rows": { "type": "integer" },
                    "widget_id": { "type": "string", "format": "uuid" },
                    "grid_rect": { "type": "object" }
                },
                "required": ["dashboard_id"]
            }),
        },
        McpToolSpec {
            name: "dashboards_delete",
            domain: "dashboards",
            tier: McpAutonomyTier::RequireApproval,
            description: "Delete a Room Monitor dashboard and its widgets (requires operator approval).",
            schema: json!({
                "type": "object",
                "properties": {
                    "dashboard_id": { "type": "string", "format": "uuid" }
                },
                "required": ["dashboard_id"]
            }),
        },
        McpToolSpec {
            name: "dashboards_configure_command_widget",
            domain: "dashboards",
            tier: McpAutonomyTier::RequireApproval,
            description: "Create or update a shell command telemetry widget (requires operator approval).",
            schema: json!({
                "type": "object",
                "properties": {
                    "dashboard_id": { "type": "string", "format": "uuid" },
                    "widget_id": { "type": "string", "format": "uuid" },
                    "title": { "type": "string" },
                    "command": { "type": "string" },
                    "grid_rect": { "type": "object" },
                    "refresh_interval_seconds": { "type": "integer", "default": 60 }
                },
                "required": ["dashboard_id", "command"]
            }),
        },
        McpToolSpec {
            name: "dashboards_configure_sql_widget",
            domain: "dashboards",
            tier: McpAutonomyTier::RequireApproval,
            description: "Create or update a read-only custom SQL telemetry widget (requires operator approval).",
            schema: json!({
                "type": "object",
                "properties": {
                    "dashboard_id": { "type": "string", "format": "uuid" },
                    "widget_id": { "type": "string", "format": "uuid" },
                    "title": { "type": "string" },
                    "query": { "type": "string" },
                    "sql_query": { "type": "string" },
                    "sql": { "type": "string" },
                    "grid_rect": { "type": "object" },
                    "refresh_interval_seconds": { "type": "integer", "default": 60 }
                },
                "required": ["dashboard_id"]
            }),
        },
        // ---------------------------------------------------------------------
        // 2. todos (12 tools)
        // ---------------------------------------------------------------------
        McpToolSpec {
            name: "todos_list_tasks",
            domain: "todos",
            tier: McpAutonomyTier::Read,
            description: "List tasks filtered by perspective, status, project_id, goal_id, priority, or search query.",
            schema: json!({
                "type": "object",
                "properties": {
                    "perspective": { "type": "string" },
                    "status": { "type": "string" },
                    "project_id": { "type": "string", "format": "uuid" },
                    "goal_id": { "type": "string", "format": "uuid" },
                    "priority": { "type": "string" },
                    "search": { "type": "string" }
                }
            }),
        },
        McpToolSpec {
            name: "todos_get_task",
            domain: "todos",
            tier: McpAutonomyTier::Read,
            description: "Get a single task by UUID.",
            schema: json!({
                "type": "object",
                "properties": {
                    "task_id": { "type": "string", "format": "uuid" }
                },
                "required": ["task_id"]
            }),
        },
        McpToolSpec {
            name: "todos_list_projects",
            domain: "todos",
            tier: McpAutonomyTier::Read,
            description: "List all active Todo projects.",
            schema: json!({ "type": "object", "properties": {} }),
        },
        McpToolSpec {
            name: "todos_get_active_timer",
            domain: "todos",
            tier: McpAutonomyTier::Read,
            description: "Get the currently running Stopwatch/Pomodoro focus timer session.",
            schema: json!({ "type": "object", "properties": {} }),
        },
        McpToolSpec {
            name: "todos_create_task",
            domain: "todos",
            tier: McpAutonomyTier::ImmediateUndo,
            description: "Create a new task or quick-capture item with immediate 15-minute undo support.",
            schema: json!({
                "type": "object",
                "properties": {
                    "title": { "type": "string" },
                    "quick_capture": { "type": "string" },
                    "description_md": { "type": "string" },
                    "status": { "type": "string" },
                    "priority": { "type": "string" },
                    "project_id": { "type": "string", "format": "uuid" },
                    "goal_id": { "type": "string", "format": "uuid" },
                    "estimated_minutes": { "type": "integer" },
                    "tags": { "type": "array", "items": { "type": "string" } }
                }
            }),
        },
        McpToolSpec {
            name: "todos_complete_task",
            domain: "todos",
            tier: McpAutonomyTier::ImmediateUndo,
            description: "Mark a task as done with immediate undo support.",
            schema: json!({
                "type": "object",
                "properties": {
                    "task_id": { "type": "string", "format": "uuid" }
                },
                "required": ["task_id"]
            }),
        },
        McpToolSpec {
            name: "todos_update_task",
            domain: "todos",
            tier: McpAutonomyTier::ImmediateUndo,
            description: "Update an existing task's fields with immediate undo support.",
            schema: json!({
                "type": "object",
                "properties": {
                    "task_id": { "type": "string", "format": "uuid" },
                    "title": { "type": "string" },
                    "description_md": { "type": "string" },
                    "status": { "type": "string" },
                    "priority": { "type": "string" },
                    "project_id": { "type": "string", "format": "uuid" },
                    "goal_id": { "type": "string", "format": "uuid" },
                    "estimated_minutes": { "type": "integer" }
                },
                "required": ["task_id"]
            }),
        },
        McpToolSpec {
            name: "todos_start_timer",
            domain: "todos",
            tier: McpAutonomyTier::ImmediateUndo,
            description: "Start a Stopwatch or Pomodoro focus timer session.",
            schema: json!({
                "type": "object",
                "properties": {
                    "task_id": { "type": "string", "format": "uuid" },
                    "course_id": { "type": "string", "format": "uuid" },
                    "category": { "type": "string" },
                    "timer_mode": { "type": "string" },
                    "notes": { "type": "string" }
                }
            }),
        },
        McpToolSpec {
            name: "todos_stop_timer",
            domain: "todos",
            tier: McpAutonomyTier::ImmediateUndo,
            description: "Stop the active focus timer session and roll up elapsed seconds.",
            schema: json!({
                "type": "object",
                "properties": {
                    "notes": { "type": "string" },
                    "duration_seconds": { "type": "integer" }
                }
            }),
        },
        McpToolSpec {
            name: "todos_delete_task",
            domain: "todos",
            tier: McpAutonomyTier::RequireApproval,
            description: "Delete a task (requires operator approval).",
            schema: json!({
                "type": "object",
                "properties": {
                    "task_id": { "type": "string", "format": "uuid" }
                },
                "required": ["task_id"]
            }),
        },
        McpToolSpec {
            name: "todos_bulk_update_tasks",
            domain: "todos",
            tier: McpAutonomyTier::RequireApproval,
            description: "Bulk-update status, priority, project, or deletion across multiple tasks (requires approval).",
            schema: json!({
                "type": "object",
                "properties": {
                    "task_ids": { "type": "array", "items": { "type": "string", "format": "uuid" } },
                    "status": { "type": "string" },
                    "priority": { "type": "string" },
                    "delete": { "type": "boolean" }
                },
                "required": ["task_ids"]
            }),
        },
        McpToolSpec {
            name: "todos_delete_project",
            domain: "todos",
            tier: McpAutonomyTier::RequireApproval,
            description: "Delete a project and unlink its tasks (requires operator approval).",
            schema: json!({
                "type": "object",
                "properties": {
                    "project_id": { "type": "string", "format": "uuid" }
                },
                "required": ["project_id"]
            }),
        },
        // ---------------------------------------------------------------------
        // 3. routines (9 tools)
        // ---------------------------------------------------------------------
        McpToolSpec {
            name: "routines_list",
            domain: "routines",
            tier: McpAutonomyTier::Read,
            description: "List routine stacks and their habit items.",
            schema: json!({
                "type": "object",
                "properties": {
                    "day_profile": { "type": "string" },
                    "log_date": { "type": "string" }
                }
            }),
        },
        McpToolSpec {
            name: "routines_get_today",
            domain: "routines",
            tier: McpAutonomyTier::Read,
            description: "Get today's active routine stacks, items, and completion logs.",
            schema: json!({
                "type": "object",
                "properties": {
                    "day_profile": { "type": "string" }
                }
            }),
        },
        McpToolSpec {
            name: "routines_get_streaks",
            domain: "routines",
            tier: McpAutonomyTier::Read,
            description: "Get habit streaks, 8x12 consistency matrix, and 365d analytics.",
            schema: json!({ "type": "object", "properties": {} }),
        },
        McpToolSpec {
            name: "routines_get_checkin",
            domain: "routines",
            tier: McpAutonomyTier::Read,
            description: "Get the daily bio/reflection check-in for a date (defaults to today).",
            schema: json!({
                "type": "object",
                "properties": {
                    "log_date": { "type": "string" }
                }
            }),
        },
        McpToolSpec {
            name: "routines_log_item",
            domain: "routines",
            tier: McpAutonomyTier::ImmediateUndo,
            description: "Log a habit item completion, partial, or skip for a date.",
            schema: json!({
                "type": "object",
                "properties": {
                    "routine_item_id": { "type": "string", "format": "uuid" },
                    "log_date": { "type": "string" },
                    "status": { "type": "string", "enum": ["completed", "partial", "skipped"] },
                    "numeric_value": { "type": "number" },
                    "notes": { "type": "string" }
                },
                "required": ["routine_item_id"]
            }),
        },
        McpToolSpec {
            name: "routines_upsert_checkin",
            domain: "routines",
            tier: McpAutonomyTier::ImmediateUndo,
            description: "Upsert a daily check-in (energy, mood, sleep, highlight, reflection) and export to Vault.",
            schema: json!({
                "type": "object",
                "properties": {
                    "log_date": { "type": "string" },
                    "day_profile_used": { "type": "string" },
                    "energy_score": { "type": "integer" },
                    "mood_score": { "type": "integer" },
                    "sleep_hours": { "type": "number" },
                    "highlight": { "type": "string" },
                    "reflection_md": { "type": "string" }
                }
            }),
        },
        McpToolSpec {
            name: "routines_set_day_profile",
            domain: "routines",
            tier: McpAutonomyTier::ImmediateUndo,
            description: "Switch the active Day Profile (workday, weekend, travel, minimum_viable) for a date.",
            schema: json!({
                "type": "object",
                "properties": {
                    "log_date": { "type": "string" },
                    "day_profile": { "type": "string", "enum": ["workday", "weekend", "travel", "minimum_viable", "all"] }
                },
                "required": ["day_profile"]
            }),
        },
        McpToolSpec {
            name: "routines_save_template",
            domain: "routines",
            tier: McpAutonomyTier::RequireApproval,
            description: "Create or update a routine stack template and its habit items (requires approval).",
            schema: json!({
                "type": "object",
                "properties": {
                    "routine_id": { "type": "string", "format": "uuid" },
                    "name": { "type": "string" },
                    "time_slot": { "type": "string" },
                    "day_profile": { "type": "string" },
                    "items": { "type": "array", "items": { "type": "object" } }
                },
                "required": ["name"]
            }),
        },
        McpToolSpec {
            name: "routines_delete",
            domain: "routines",
            tier: McpAutonomyTier::RequireApproval,
            description: "Delete a routine stack and its items (requires operator approval).",
            schema: json!({
                "type": "object",
                "properties": {
                    "routine_id": { "type": "string", "format": "uuid" }
                },
                "required": ["routine_id"]
            }),
        },
        // ---------------------------------------------------------------------
        // 4. goals (7 tools)
        // ---------------------------------------------------------------------
        McpToolSpec {
            name: "goals_list",
            domain: "goals",
            tier: McpAutonomyTier::Read,
            description: "List Yearly Goals and their Q1-Q4 Key Results.",
            schema: json!({
                "type": "object",
                "properties": {
                    "year": { "type": "integer" },
                    "pillar": { "type": "string" },
                    "status": { "type": "string" }
                }
            }),
        },
        McpToolSpec {
            name: "goals_get_blueprint",
            domain: "goals",
            tier: McpAutonomyTier::Read,
            description: "Get the REF-03 90-degree Manhattan orthogonal Yearly Goal Blueprint layout.",
            schema: json!({
                "type": "object",
                "properties": {
                    "year": { "type": "integer", "default": 2026 }
                }
            }),
        },
        McpToolSpec {
            name: "goals_get_pace_drift",
            domain: "goals",
            tier: McpAutonomyTier::Read,
            description: "Get pace drift health (on_track, at_risk, off_track) across Yearly Goals.",
            schema: json!({
                "type": "object",
                "properties": {
                    "year": { "type": "integer" }
                }
            }),
        },
        McpToolSpec {
            name: "goals_log_checkin",
            domain: "goals",
            tier: McpAutonomyTier::ImmediateUndo,
            description: "Log a progress/confidence check-in on a Yearly Goal.",
            schema: json!({
                "type": "object",
                "properties": {
                    "goal_id": { "type": "string", "format": "uuid" },
                    "confidence_score": { "type": "integer", "default": 80 },
                    "progress_snapshot": { "type": "number" },
                    "wins_md": { "type": "string" },
                    "blockers_md": { "type": "string" },
                    "next_steps_md": { "type": "string" }
                },
                "required": ["goal_id"]
            }),
        },
        McpToolSpec {
            name: "goals_update_kr_progress",
            domain: "goals",
            tier: McpAutonomyTier::ImmediateUndo,
            description: "Update a Key Result's current_value or milestones_json and recalculate parent Goal rollups.",
            schema: json!({
                "type": "object",
                "properties": {
                    "kr_id": { "type": "string", "format": "uuid" },
                    "current_value": { "type": "number" },
                    "milestones_json": { "type": "array" }
                },
                "required": ["kr_id"]
            }),
        },
        McpToolSpec {
            name: "goals_create_or_update",
            domain: "goals",
            tier: McpAutonomyTier::RequireApproval,
            description: "Create or update a Yearly Goal (requires operator approval).",
            schema: json!({
                "type": "object",
                "properties": {
                    "goal_id": { "type": "string", "format": "uuid" },
                    "year": { "type": "integer", "default": 2026 },
                    "pillar": { "type": "string" },
                    "title": { "type": "string" },
                    "why_motivation_md": { "type": "string" },
                    "status": { "type": "string" }
                },
                "required": ["title"]
            }),
        },
        McpToolSpec {
            name: "goals_delete",
            domain: "goals",
            tier: McpAutonomyTier::RequireApproval,
            description: "Delete a Yearly Goal and its Key Results (requires operator approval).",
            schema: json!({
                "type": "object",
                "properties": {
                    "goal_id": { "type": "string", "format": "uuid" }
                },
                "required": ["goal_id"]
            }),
        },
        // ---------------------------------------------------------------------
        // 5. courses (9 tools)
        // ---------------------------------------------------------------------
        McpToolSpec {
            name: "courses_list",
            domain: "courses",
            tier: McpAutonomyTier::Read,
            description: "List courses with optional status, provider, or goal_id filters.",
            schema: json!({
                "type": "object",
                "properties": {
                    "status": { "type": "string" },
                    "provider": { "type": "string" },
                    "goal_id": { "type": "string", "format": "uuid" }
                }
            }),
        },
        McpToolSpec {
            name: "courses_get_syllabus",
            domain: "courses",
            tier: McpAutonomyTier::Read,
            description: "Get a course's full 2-level module/lesson syllabus and velocity forecast.",
            schema: json!({
                "type": "object",
                "properties": {
                    "course_id": { "type": "string", "format": "uuid" }
                },
                "required": ["course_id"]
            }),
        },
        McpToolSpec {
            name: "courses_list_youtube_playlists",
            domain: "courses",
            tier: McpAutonomyTier::Read,
            description: "List candidate playlists from the read-only youtube-lists.sqlite crawler database.",
            schema: json!({ "type": "object", "properties": {} }),
        },
        McpToolSpec {
            name: "courses_get_due_reviews",
            domain: "courses",
            tier: McpAutonomyTier::Read,
            description: "List due 7d/30d/90d spaced-repetition lesson reviews.",
            schema: json!({ "type": "object", "properties": {} }),
        },
        McpToolSpec {
            name: "courses_update_lesson_status",
            domain: "courses",
            tier: McpAutonomyTier::ImmediateUndo,
            description: "Update a course lesson's completion status and key summary.",
            schema: json!({
                "type": "object",
                "properties": {
                    "lesson_id": { "type": "string", "format": "uuid" },
                    "status": { "type": "string", "enum": ["todo", "in_progress", "distilled", "completed"] },
                    "key_summary_md": { "type": "string" }
                },
                "required": ["lesson_id", "status"]
            }),
        },
        McpToolSpec {
            name: "courses_complete_review",
            domain: "courses",
            tier: McpAutonomyTier::ImmediateUndo,
            description: "Advance, snooze, or reset a spaced-repetition review stage on a lesson.",
            schema: json!({
                "type": "object",
                "properties": {
                    "lesson_id": { "type": "string", "format": "uuid" },
                    "action": { "type": "string", "enum": ["complete", "snooze", "again"] },
                    "rating": { "type": "string" },
                    "snooze_days": { "type": "integer" }
                },
                "required": ["lesson_id"]
            }),
        },
        McpToolSpec {
            name: "courses_spawn_lab_todo",
            domain: "courses",
            tier: McpAutonomyTier::ImmediateUndo,
            description: "Spawn a hands-on lab Todo task linked to a course and optional lesson.",
            schema: json!({
                "type": "object",
                "properties": {
                    "course_id": { "type": "string", "format": "uuid" },
                    "title": { "type": "string" },
                    "lesson_id": { "type": "string", "format": "uuid" },
                    "scheduled_date": { "type": "string" }
                },
                "required": ["course_id", "title"]
            }),
        },
        McpToolSpec {
            name: "courses_import_youtube_playlist",
            domain: "courses",
            tier: McpAutonomyTier::RequireApproval,
            description: "Import a YouTube playlist from youtube-lists.sqlite as a tracked Course (requires approval).",
            schema: json!({
                "type": "object",
                "properties": {
                    "playlist_id": { "type": "string" },
                    "goal_id": { "type": "string", "format": "uuid" },
                    "title_override": { "type": "string" }
                },
                "required": ["playlist_id"]
            }),
        },
        McpToolSpec {
            name: "courses_delete",
            domain: "courses",
            tier: McpAutonomyTier::RequireApproval,
            description: "Delete a course and its modules/lessons (requires operator approval).",
            schema: json!({
                "type": "object",
                "properties": {
                    "course_id": { "type": "string", "format": "uuid" }
                },
                "required": ["course_id"]
            }),
        },
        // ---------------------------------------------------------------------
        // 6. finance (11 tools — ALL writes require approval!)
        // ---------------------------------------------------------------------
        McpToolSpec {
            name: "finance_get_portfolio",
            domain: "finance",
            tier: McpAutonomyTier::Read,
            description: "List active portfolio holdings across BRL and USD markets.",
            schema: json!({
                "type": "object",
                "properties": {
                    "asset_class": { "type": "string" },
                    "currency": { "type": "string" }
                }
            }),
        },
        McpToolSpec {
            name: "finance_get_watchlist",
            domain: "finance",
            tier: McpAutonomyTier::Read,
            description: "List watchlist assets not currently held in the portfolio.",
            schema: json!({
                "type": "object",
                "properties": {
                    "asset_class": { "type": "string" },
                    "currency": { "type": "string" }
                }
            }),
        },
        McpToolSpec {
            name: "finance_get_rebalance_plan",
            domain: "finance",
            tier: McpAutonomyTier::Read,
            description: "Get the 200-tile Hare-Niemeyer Waffle allocation and buy-only rebalancing recommendations.",
            schema: json!({
                "type": "object",
                "properties": {
                    "base_currency": { "type": "string", "enum": ["BRL", "USD"] },
                    "new_contribution_cents": { "type": "integer" }
                }
            }),
        },
        McpToolSpec {
            name: "finance_get_fire_projection",
            domain: "finance",
            tier: McpAutonomyTier::Read,
            description: "Run or retrieve the Years-to-Retirement (FIRE) projection and trajectory.",
            schema: json!({
                "type": "object",
                "properties": {
                    "current_net_worth_brl_cents": { "type": "integer" },
                    "monthly_contribution_brl_cents": { "type": "integer" },
                    "monthly_retirement_spend_brl_cents": { "type": "integer" },
                    "expected_real_return_pct": { "type": "number" },
                    "safe_withdrawal_rate_pct": { "type": "number" }
                }
            }),
        },
        McpToolSpec {
            name: "finance_get_monthly_plan",
            domain: "finance",
            tier: McpAutonomyTier::Read,
            description: "Get the macro YYYY-MM Monthly Salary vs Planned/Actual Spend & Investment sheet.",
            schema: json!({
                "type": "object",
                "properties": {
                    "month": { "type": "string", "description": "YYYY-MM month key" }
                }
            }),
        },
        McpToolSpec {
            name: "finance_get_positions",
            domain: "finance",
            tier: McpAutonomyTier::Read,
            description: "Portfolio positions with P&L (cost basis, market value, unrealized/realized P&L, dividends, total return, weights; closed positions included) in BRL or USD.",
            schema: json!({
                "type": "object",
                "properties": {
                    "currency": { "type": "string", "enum": ["BRL", "USD"], "description": "Base currency (default BRL)" }
                }
            }),
        },
        McpToolSpec {
            name: "finance_get_market_candles",
            domain: "finance",
            tier: McpAutonomyTier::Read,
            description: "Stored OHLCV candles (Yahoo Finance, or Tesouro Direto prices) of an asset or benchmark symbol (PETR4, AAPL, BTC, ^BVSP, ^GSPC, BRL=X), with dividends and splits; at most 400 candles (the most recent).",
            schema: json!({
                "type": "object",
                "properties": {
                    "symbol": { "type": "string", "description": "App symbol (PETR4) or provider symbol (PETR4.SA, ^BVSP)" },
                    "interval": { "type": "string", "enum": ["15m", "1d", "1wk"] },
                    "range": { "type": "string", "enum": ["1D", "7D", "1M", "6M", "1Y", "YTD", "5Y", "ALL"] }
                },
                "required": ["symbol"]
            }),
        },
        McpToolSpec {
            name: "finance_upsert_asset",
            domain: "finance",
            tier: McpAutonomyTier::RequireApproval,
            description: "Create or update a portfolio/watchlist asset (ALWAYS requires human approval).",
            schema: json!({
                "type": "object",
                "properties": {
                    "id": { "type": "string", "format": "uuid" },
                    "symbol": { "type": "string" },
                    "name": { "type": "string" },
                    "asset_class": { "type": "string" },
                    "currency": { "type": "string" },
                    "in_portfolio": { "type": "boolean" },
                    "quantity": { "type": "number" },
                    "avg_cost_cents": { "type": "integer" },
                    "current_price_cents": { "type": "integer" },
                    "target_weight_pct": { "type": "number" },
                    "thesis_md": { "type": "string" }
                },
                "required": ["symbol", "name", "asset_class"]
            }),
        },
        McpToolSpec {
            name: "finance_delete_asset",
            domain: "finance",
            tier: McpAutonomyTier::RequireApproval,
            description: "Delete a portfolio or watchlist asset (ALWAYS requires human approval).",
            schema: json!({
                "type": "object",
                "properties": {
                    "asset_id": { "type": "string", "format": "uuid" }
                },
                "required": ["asset_id"]
            }),
        },
        McpToolSpec {
            name: "finance_upsert_monthly_plan",
            domain: "finance",
            tier: McpAutonomyTier::RequireApproval,
            description: "Upsert the macro YYYY-MM Monthly Salary/Spend/Investment plan (ALWAYS requires human approval).",
            schema: json!({
                "type": "object",
                "properties": {
                    "month": { "type": "string" },
                    "currency": { "type": "string" },
                    "salary_income_cents": { "type": "integer" },
                    "planned_spend_cents": { "type": "integer" },
                    "actual_spend_cents": { "type": "integer" },
                    "planned_investment_cents": { "type": "integer" },
                    "actual_invested_cents": { "type": "integer" },
                    "notes_md": { "type": "string" }
                },
                "required": ["month"]
            }),
        },
        McpToolSpec {
            name: "finance_update_retirement_config",
            domain: "finance",
            tier: McpAutonomyTier::RequireApproval,
            description: "Update the singleton FIRE retirement configuration (ALWAYS requires human approval).",
            schema: json!({
                "type": "object",
                "properties": {
                    "expected_real_return_pct": { "type": "number" },
                    "safe_withdrawal_rate_pct": { "type": "number" },
                    "override_retirement_monthly_spend_cents": { "type": "integer" },
                    "current_age": { "type": "integer" }
                }
            }),
        },
        // ---------------------------------------------------------------------
        // 7. servers (5 tools)
        // ---------------------------------------------------------------------
        McpToolSpec {
            name: "servers_list",
            domain: "servers",
            tier: McpAutonomyTier::Read,
            description: "List all monitored server infrastructure nodes and their latency history.",
            schema: json!({ "type": "object", "properties": {} }),
        },
        McpToolSpec {
            name: "servers_get_summary",
            domain: "servers",
            tier: McpAutonomyTier::Read,
            description: "Get aggregated server fleet health counts (online, degraded, offline) and average latency.",
            schema: json!({ "type": "object", "properties": {} }),
        },
        McpToolSpec {
            name: "servers_probe_now",
            domain: "servers",
            tier: McpAutonomyTier::Read,
            description: "Run an immediate TCP/HTTP health probe on a specific server or all servers.",
            schema: json!({
                "type": "object",
                "properties": {
                    "server_id": { "type": "string", "format": "uuid" }
                }
            }),
        },
        McpToolSpec {
            name: "servers_create_or_update",
            domain: "servers",
            tier: McpAutonomyTier::ImmediateUndo,
            description: "Create or update a monitored server node with immediate undo support.",
            schema: json!({
                "type": "object",
                "properties": {
                    "server_id": { "type": "string", "format": "uuid" },
                    "name": { "type": "string" },
                    "host": { "type": "string" },
                    "port": { "type": "integer", "default": 22 },
                    "check_type": { "type": "string", "enum": ["tcp", "http"] },
                    "http_url": { "type": "string" },
                    "tags": { "type": "array", "items": { "type": "string" } }
                },
                "required": ["name", "host"]
            }),
        },
        McpToolSpec {
            name: "servers_delete",
            domain: "servers",
            tier: McpAutonomyTier::RequireApproval,
            description: "Delete a monitored server node (requires operator approval).",
            schema: json!({
                "type": "object",
                "properties": {
                    "server_id": { "type": "string", "format": "uuid" }
                },
                "required": ["server_id"]
            }),
        },
    ]
}

pub fn build_rmcp_tools() -> Vec<Tool> {
    mcp_tool_catalog()
        .into_iter()
        .map(|spec| {
            let schema_map: JsonObject =
                serde_json::from_value(spec.schema).unwrap_or_default();
            let is_read_only = spec.tier == McpAutonomyTier::Read;
            let is_destructive = spec.tier == McpAutonomyTier::RequireApproval;
            Tool::new(spec.name, spec.description, Arc::new(schema_map)).with_annotations(
                ToolAnnotations::new()
                    .read_only(is_read_only)
                    .destructive(is_destructive)
                    .idempotent(is_read_only),
            )
        })
        .collect()
}


fn parse_skill_policy_mode(val: &Value) -> Option<SkillPolicyMode> {
    let s = val.as_str()?.trim().to_ascii_uppercase();
    match s.as_str() {
        "READ" => Some(SkillPolicyMode::Read),
        "APPROVE" | "REQUIRE_APPROVAL" => Some(SkillPolicyMode::Approve),
        "AUTO" | "IMMEDIATE_UNDO" => Some(SkillPolicyMode::Auto),
        _ => None,
    }
}

fn resolve_knight_policy_for_tool(
    tool_name: &str,
    domain: &str,
    policy_val: &Value,
) -> Result<Option<SkillPolicyMode>, ApiError> {
    if policy_val.is_null() {
        return Ok(None);
    }
    if let Some(mode) = parse_skill_policy_mode(policy_val) {
        return Ok(Some(mode));
    }
    let Some(map) = policy_val.as_object() else {
        return Ok(None);
    };
    if map.is_empty() {
        return Ok(None);
    }

    let dot_name = tool_name.replacen('_', ".", 1);
    let domain_dot_star = format!("{domain}.*");
    let domain_under_star = format!("{domain}_*");

    for candidate in [
        tool_name,
        dot_name.as_str(),
        domain_dot_star.as_str(),
        domain_under_star.as_str(),
        domain,
        "*",
    ] {
        if let Some(v) = map.get(candidate) {
            if let Some(mode) = parse_skill_policy_mode(v) {
                return Ok(Some(mode));
            }
        }
    }

    Err(ApiError::forbidden(format!(
        "Knight tools_policy does not authorize tool '{tool_name}'"
    )))
}

/// Whether a call must always go through operator approval, whatever Knight policy applies:
/// finance writes, and anything that configures shell (`command`) or SQL widgets.
fn always_requires_operator_approval(spec: &McpToolSpec, args: &Value) -> bool {
    if spec.domain == "finance" && spec.tier != McpAutonomyTier::Read {
        return true;
    }
    match spec.name {
        "dashboards_configure_command_widget" | "dashboards_configure_sql_widget" => true,
        // Parse `source_kind` exactly like the executor does (any JSON shape serde accepts, e.g.
        // `{"command": null}`), so a non-string value can't slip past the gate.
        "dashboards_add_widget" => args
            .get("source_kind")
            .and_then(|v| serde_json::from_value::<WidgetSourceKind>(v.clone()).ok())
            .is_some_and(|sk| widget_requires_mcp_approval(&sk)),
        _ => false,
    }
}

fn tier_strictness(tier: McpAutonomyTier) -> u8 {
    match tier {
        McpAutonomyTier::Read => 0,
        McpAutonomyTier::ImmediateUndo => 1,
        McpAutonomyTier::RequireApproval => 2,
    }
}

pub fn evaluate_effective_autonomy_tier(
    spec: &McpToolSpec,
    args: &Value,
    ctx: &McpCallContext,
) -> Result<McpAutonomyTier, ApiError> {
    let tier = evaluate_tier_for_policy(spec, args, ctx, ctx.knight_policy.as_ref())?;
    if ctx.bypass_approval_gate {
        return Ok(tier);
    }
    // A caller-supplied policy may tighten (READ-only, APPROVE, or not authorizing the tool at all)
    // but never loosen: e.g. `"tools_policy": "AUTO"` must not downgrade a REQUIRE_APPROVAL tool.
    match ctx.requested_policy.as_ref().filter(|v| !v.is_null()) {
        Some(requested) => {
            let requested_tier = evaluate_tier_for_policy(spec, args, ctx, Some(requested))?;
            Ok(if tier_strictness(requested_tier) > tier_strictness(tier) {
                requested_tier
            } else {
                tier
            })
        }
        None => Ok(tier),
    }
}

fn evaluate_tier_for_policy(
    spec: &McpToolSpec,
    args: &Value,
    ctx: &McpCallContext,
    policy: Option<&Value>,
) -> Result<McpAutonomyTier, ApiError> {
    // 1. Check explicit allowed_tools whitelist if present
    if let Some(ref allowed) = ctx.allowed_tools {
        let domain_dot_star = format!("{}.*", spec.domain);
        let domain_under_star = format!("{}_*", spec.domain);
        let permitted = allowed.iter().any(|pattern| {
            let p = pattern.trim();
            p == "*"
                || p == spec.name
                || p == spec.domain
                || p == domain_dot_star
                || p == domain_under_star
                || p == spec.name.replacen('_', ".", 1)
        });
        if !permitted {
            return Err(ApiError::forbidden(format!(
                "Knight is not authorized to invoke tool '{}'",
                spec.name
            )));
        }
    }

    // 2. Determine intrinsic tier (with dynamic escalation, e.g. `dashboards_add_widget` with a
    // `command`/`sql` source)
    let hard_approval = always_requires_operator_approval(spec, args);
    let intrinsic_tier = if hard_approval {
        McpAutonomyTier::RequireApproval
    } else {
        spec.tier
    };

    // 3. If operator explicitly approved this action via `approve_mcp_action`, execute via ImmediateUndo
    if ctx.bypass_approval_gate {
        return Ok(if intrinsic_tier == McpAutonomyTier::Read {
            McpAutonomyTier::Read
        } else {
            McpAutonomyTier::ImmediateUndo
        });
    }

    // 4. Evaluate Knight tools_policy override if present
    if let Some(policy_val) = policy {
        if let Some(mode) = resolve_knight_policy_for_tool(spec.name, spec.domain, policy_val)? {
            if intrinsic_tier == McpAutonomyTier::Read {
                return Ok(McpAutonomyTier::Read);
            }
            if mode == SkillPolicyMode::Read {
                return Err(ApiError::forbidden(format!(
                    "Knight policy is READ-only for tool '{}'",
                    spec.name
                )));
            }
            return match mode {
                SkillPolicyMode::Read => Err(ApiError::forbidden(format!(
                    "Knight policy is READ-only for tool '{}'",
                    spec.name
                ))),
                SkillPolicyMode::Approve => Ok(McpAutonomyTier::RequireApproval),
                // HARD INVARIANT: finance writes and shell/SQL widgets ALWAYS require human
                // approval, even under AUTO.
                SkillPolicyMode::Auto if hard_approval => Ok(McpAutonomyTier::RequireApproval),
                SkillPolicyMode::Auto => Ok(McpAutonomyTier::ImmediateUndo),
            };
        }
    }

    // 5. Enforce Finance Write-Gate invariant on standard calls
    if spec.domain == "finance" && intrinsic_tier != McpAutonomyTier::Read {
        return Ok(McpAutonomyTier::RequireApproval);
    }

    Ok(intrinsic_tier)
}

impl IntelligenceService {
    pub fn list_mcp_tool_specs(&self) -> Vec<McpToolSpec> {
        mcp_tool_catalog()
    }

    /// Who calls `/mcp`: an MCP token (`plm_mcp_...`) is the shared identity (`PLM_MCP_TOKEN`,
    /// constant-time comparison) or a champion (SHA-256 match on `agents.mcp_token_sha256`); an
    /// unknown MCP token is refused (401). Anything else is a person: the auth middleware already
    /// checked a PAT / session / service token, or the LAN needs none.
    pub async fn resolve_mcp_caller(
        &self,
        headers: &axum::http::HeaderMap,
        uri: &axum::http::Uri,
    ) -> Result<McpCaller, ApiError> {
        let (raw, _) = extract_bearer_or_cookie_or_query_token(headers, uri);
        let Some(token) = raw.as_deref().map(strip_bearer).filter(|t| !t.is_empty()) else {
            return Ok(McpCaller::Human);
        };
        if !token.starts_with(MCP_TOKEN_PREFIX) {
            return Ok(McpCaller::Human);
        }
        if let Some(shared) = self.champions.shared_mcp_token.as_deref()
            && crate::quests::constant_time_eq(shared.trim().as_bytes(), token.as_bytes())
        {
            return Ok(McpCaller::Shared);
        }
        let row: Option<(Uuid, String, Value)> = sqlx::query_as(
            "SELECT id, slug, tools_policy FROM agents WHERE mcp_token_sha256 = $1 AND is_champion",
        )
        .bind(crate::champions::mcp_token_sha256(token))
        .fetch_optional(&self.pool)
        .await?;
        match row {
            Some((agent_id, slug, tools_policy)) => Ok(McpCaller::Champion {
                agent_id,
                slug,
                tools_policy,
            }),
            None => Err(ApiError::unauthorized("Unknown or revoked MCP token")),
        }
    }

    /// The gate context of a `/mcp` call by `caller`. The shared identity runs under the guild
    /// policy; a champion under its `tools_policy` (the guild policy when it has none), its calls
    /// tied to its current run. A caller-supplied policy / tool list still only tightens.
    pub async fn mcp_context_for(
        &self,
        caller: &McpCaller,
        session_key: Option<String>,
        requested_policy: Option<Value>,
        allowed_tools: Option<Vec<String>>,
    ) -> Result<McpCallContext, ApiError> {
        let session_key = session_key.map(|k| k.trim().to_string()).filter(|k| !k.is_empty());
        let base = McpCallContext {
            requested_policy,
            allowed_tools,
            ..McpCallContext::default()
        };
        Ok(match caller {
            McpCaller::Human => McpCallContext {
                session_key: session_key.unwrap_or_else(|| "mcp-direct".to_string()),
                ..base
            },
            McpCaller::Shared => McpCallContext {
                session_key: session_key.unwrap_or_else(|| "mcp-shared".to_string()),
                knight_policy: Some(self.guild_policy().await?.to_policy_value()),
                identity: McpIdentityKind::Shared,
                ..base
            },
            McpCaller::Champion {
                agent_id,
                slug,
                tools_policy,
            } => {
                let policy = if policy_is_empty(tools_policy) {
                    self.guild_policy().await?.to_policy_value()
                } else {
                    tools_policy.clone()
                };
                let run_id: Option<Uuid> = sqlx::query_scalar(
                    "SELECT id FROM agent_runs WHERE agent_id = $1 AND is_dry_run = FALSE \
                     AND status IN ('queued', 'running', 'waiting_for_approval', 'stopping') \
                     ORDER BY started_at DESC LIMIT 1",
                )
                .bind(agent_id)
                .fetch_optional(&self.pool)
                .await?;
                McpCallContext {
                    session_key: session_key
                        .unwrap_or_else(|| crate::quests::knight_session_key(slug)),
                    agent_run_id: run_id,
                    knight_policy: Some(policy),
                    identity: McpIdentityKind::Champion,
                    agent_id: Some(*agent_id),
                    ..base
                }
            }
        })
    }

    pub async fn execute_mcp_tool_with_autonomy(
        &self,
        tool_name: &str,
        arguments: Value,
        ctx: McpCallContext,
    ) -> Result<McpToolExecutionOutcome, ApiError> {
        let catalog = mcp_tool_catalog();
        let raw_normalized = tool_name.trim().replace('.', "_");
        let normalized_name = match raw_normalized.as_str() {
            "finance_add_asset" | "finance_create_asset" | "finance_update_asset" => {
                "finance_upsert_asset"
            }
            "todos_add_task" => "todos_create_task",
            "goals_create" | "goals_create_goal" | "goals_update_goal" => "goals_create_or_update",
            "dashboards_create_deck" => "dashboards_create",
            other => other,
        };
        let spec = catalog
            .iter()
            .find(|t| t.name == tool_name || t.name == normalized_name)
            .ok_or_else(|| ApiError::not_found(format!("Unknown MCP tool '{tool_name}'")))?;

        let args = if arguments.is_null() {
            json!({})
        } else {
            arguments
        };

        let effective_tier = evaluate_effective_autonomy_tier(spec, &args, &ctx)?;

        match effective_tier {
            McpAutonomyTier::Read => {
                let result = self
                    .run_domain_tool(spec, &args, McpToolMode::Read)
                    .await?
                    .result;
                Ok(McpToolExecutionOutcome::ExecutedRead {
                    tool_name: spec.name.to_string(),
                    autonomy_tier: McpAutonomyTier::Read,
                    result,
                })
            }
            McpAutonomyTier::ImmediateUndo => {
                let response = self
                    .run_domain_tool(spec, &args, McpToolMode::Mutate)
                    .await?;
                let mutation = response.mutation.ok_or_else(|| {
                    ApiError::internal(format!(
                        "MCP tool '{}' returned no undo snapshot",
                        spec.name
                    ))
                })?;
                let undo_id = new_uuid_v7();
                let now = Utc::now();
                let expires_at = now + ChronoDuration::minutes(MCP_UNDO_TTL_MINUTES);
                let session_key = if ctx.session_key.trim().is_empty() {
                    "mcp-direct".to_string()
                } else {
                    ctx.session_key.clone()
                };

                let undo_action: McpUndoAction = sqlx::query_as(
                    "INSERT INTO mcp_undo_actions \
                        (id, session_key, tool_name, entity_table, entity_id, undo_kind, undo_payload, expires_at, created_at) \
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) \
                     RETURNING id, session_key, tool_name, entity_table, entity_id, undo_kind, undo_payload, undone_at, expires_at, created_at",
                )
                .bind(undo_id)
                .bind(&session_key)
                .bind(spec.name)
                .bind(&mutation.entity_table)
                .bind(&mutation.entity_id)
                .bind(&mutation.undo_kind)
                .bind(&mutation.undo_payload)
                .bind(expires_at)
                .bind(now)
                .fetch_one(&self.pool)
                .await?;

                self.emit_event(SystemEvent::McpUndoAvailable {
                    undo_id: undo_action.id,
                    session_key,
                    tool_name: spec.name.to_string(),
                    timestamp: now,
                });

                Ok(McpToolExecutionOutcome::ExecutedWithUndo {
                    tool_name: spec.name.to_string(),
                    autonomy_tier: McpAutonomyTier::ImmediateUndo,
                    undo_action,
                    result: response.result,
                })
            }
            McpAutonomyTier::RequireApproval => {
                // Pre-validate arguments before queueing approval
                self.prevalidate_approval_tool_args(spec.name, &args).await?;

                let approval_id = new_uuid_v7();
                let now = Utc::now();
                let session_key = if ctx.session_key.trim().is_empty() {
                    "mcp-direct".to_string()
                } else {
                    ctx.session_key.clone()
                };

                let approval: PendingMcpApproval = sqlx::query_as(
                    "INSERT INTO pending_mcp_approvals \
                        (id, session_key, agent_run_id, tool_name, payload_json, status, created_at, \
                         agent_id, mcp_identity) \
                     VALUES ($1, $2, $3, $4, $5, 'pending', $6, $7, $8) \
                     RETURNING *",
                )
                .bind(approval_id)
                .bind(&session_key)
                .bind(ctx.agent_run_id)
                .bind(spec.name)
                .bind(&args)
                .bind(now)
                .bind(ctx.agent_id)
                .bind(ctx.identity.as_str())
                .fetch_one(&self.pool)
                .await?;

                self.emit_event(SystemEvent::McpApprovalRequired {
                    approval_id: approval.id,
                    session_key,
                    tool_name: spec.name.to_string(),
                    timestamp: now,
                });

                Ok(McpToolExecutionOutcome::PendingApproval {
                    tool_name: spec.name.to_string(),
                    autonomy_tier: McpAutonomyTier::RequireApproval,
                    approval,
                })
            }
        }
    }

    async fn prevalidate_approval_tool_args(
        &self,
        tool_name: &str,
        args: &Value,
    ) -> Result<(), ApiError> {
        match tool_name {
            "dashboards_configure_sql_widget" => {
                let query = parse_str_arg(args, &["query", "sql_query", "sql", "statement"])?;
                validate_custom_sql_query(query)?;
                let _ = parse_uuid_arg(args, &["dashboard_id", "id"])?;
            }
            "dashboards_configure_command_widget" => {
                let _ = parse_str_arg(args, &["command", "cmd"])?;
                let _ = parse_uuid_arg(args, &["dashboard_id", "id"])?;
            }
            "dashboards_delete" => {
                let _ = parse_uuid_arg(args, &["dashboard_id", "id"])?;
            }
            "todos_delete_task" => {
                let _ = parse_uuid_arg(args, &["task_id", "id"])?;
            }
            "todos_delete_project" => {
                let _ = parse_uuid_arg(args, &["project_id", "id"])?;
            }
            "routines_delete" => {
                let _ = parse_uuid_arg(args, &["routine_id", "id"])?;
            }
            "goals_delete" => {
                let _ = parse_uuid_arg(args, &["goal_id", "id"])?;
            }
            "courses_delete" => {
                let _ = parse_uuid_arg(args, &["course_id", "id"])?;
            }
            "finance_delete_asset" => {
                let _ = parse_uuid_arg(args, &["asset_id", "id"])?;
            }
            "finance_upsert_monthly_plan" => {
                let month = parse_str_arg(args, &["month"])?;
                if month.len() != 7
                    || month.as_bytes().get(4) != Some(&b'-')
                    || !month[..4].chars().all(|c| c.is_ascii_digit())
                    || !month[5..]
                        .parse::<u32>()
                        .is_ok_and(|m| (1..=12).contains(&m))
                {
                    return Err(ApiError::bad_request(
                        "month must be formatted as YYYY-MM",
                    ));
                }
            }
            "servers_delete" => {
                let _ = parse_uuid_arg(args, &["server_id", "id"])?;
            }
            _ => {}
        }
        Ok(())
    }

    /// Runs `tool_name` in the service that owns its domain (in-process in the monolith, else
    /// `POST /internal/mcp/tools`): READ tools return their result, mutations also their undo
    /// snapshot. Intelligence never writes another domain's tables itself.
    async fn run_domain_tool(
        &self,
        spec: &McpToolSpec,
        args: &Value,
        mode: McpToolMode,
    ) -> Result<McpDomainToolResponse, ApiError> {
        let owner = owner_of_domain(spec.domain).ok_or_else(|| {
            ApiError::internal(format!(
                "MCP tool '{}' has no owning domain ({})",
                spec.name, spec.domain
            ))
        })?;
        self.life_ops
            .domain(owner)
            .run_mcp_tool(McpDomainToolRequest {
                tool_name: spec.name.to_string(),
                args: args.clone(),
                mode,
            })
            .await
    }

    // =========================================================================
    // Approvals & Undo Resolution API
    // =========================================================================

    pub async fn list_pending_approvals(
        &self,
        session_key: Option<&str>,
        status_filter: Option<ApprovalStatus>,
    ) -> Result<Vec<PendingMcpApproval>, ApiError> {
        let rows: Vec<PendingMcpApproval> = match (session_key, status_filter) {
            (Some(sk), Some(st)) => {
                sqlx::query_as(
                    "SELECT * FROM pending_mcp_approvals WHERE session_key = $1 AND status = $2 ORDER BY created_at DESC",
                )
                .bind(sk)
                .bind(st)
                .fetch_all(&self.pool)
                .await?
            }
            (Some(sk), None) => {
                sqlx::query_as(
                    "SELECT * FROM pending_mcp_approvals WHERE session_key = $1 ORDER BY created_at DESC",
                )
                .bind(sk)
                .fetch_all(&self.pool)
                .await?
            }
            (None, Some(st)) => {
                sqlx::query_as(
                    "SELECT * FROM pending_mcp_approvals WHERE status = $1 ORDER BY created_at DESC",
                )
                .bind(st)
                .fetch_all(&self.pool)
                .await?
            }
            (None, None) => {
                sqlx::query_as(
                    "SELECT * FROM pending_mcp_approvals WHERE status = 'pending' ORDER BY created_at DESC",
                )
                .fetch_all(&self.pool)
                .await?
            }
        };
        Ok(rows)
    }

    pub async fn get_pending_approval(
        &self,
        approval_id: Uuid,
    ) -> Result<PendingMcpApproval, ApiError> {
        let row: Option<PendingMcpApproval> =
            sqlx::query_as("SELECT * FROM pending_mcp_approvals WHERE id = $1")
                .bind(approval_id)
                .fetch_optional(&self.pool)
                .await?;
        row.ok_or_else(|| {
            ApiError::not_found(format!("Pending MCP approval '{approval_id}' not found"))
        })
    }

    /// Error for an approval that is missing or no longer `pending` (the claim found no row).
    async fn approval_not_pending_error(&self, approval_id: Uuid) -> ApiError {
        match self.get_pending_approval(approval_id).await {
            Ok(existing) => ApiError::conflict(format!(
                "MCP approval '{approval_id}' has already been resolved ({:?})",
                existing.status
            )),
            Err(err) => err,
        }
    }

    pub async fn approve_mcp_action(
        &self,
        approval_id: Uuid,
        req: ResolveMcpApprovalRequest,
    ) -> Result<PendingMcpApproval, ApiError> {
        // Atomically claim the approval (pending -> approved) BEFORE running the mutation, so a
        // double click or an approve racing a reject can never apply the action twice.
        let claimed: Option<PendingMcpApproval> = sqlx::query_as(
            "UPDATE pending_mcp_approvals \
             SET status = 'approved', resolved_at = NOW() \
             WHERE id = $1 AND status = 'pending' \
             RETURNING *",
        )
        .bind(approval_id)
        .fetch_optional(&self.pool)
        .await?;
        let Some(existing) = claimed else {
            return Err(self.approval_not_pending_error(approval_id).await);
        };

        // Merge or replace payload_json if operator supplied edited arguments
        let effective_payload = match req.payload_json {
            Some(Value::Object(edited_map)) => {
                let mut base_map = existing
                    .payload_json
                    .as_object()
                    .cloned()
                    .unwrap_or_default();
                for (k, v) in edited_map {
                    base_map.insert(k, v);
                }
                Value::Object(base_map)
            }
            Some(other) if !other.is_null() => other,
            _ => existing.payload_json.clone(),
        };

        // Execute the approved mutation through the ImmediateUndo path so an undo snapshot is also recorded
        let outcome = match self
            .execute_mcp_tool_with_autonomy(
                &existing.tool_name,
                effective_payload.clone(),
                McpCallContext {
                    session_key: existing.session_key.clone(),
                    agent_run_id: existing.agent_run_id,
                    bypass_approval_gate: true,
                    agent_id: existing.agent_id,
                    ..McpCallContext::default()
                },
            )
            .await
        {
            Ok(outcome) => outcome,
            Err(err) => {
                // The mutation failed, so nothing was applied: hand the approval back to `pending`
                // so the operator can retry (or reject) it, as before the claim existed.
                let _ = sqlx::query(
                    "UPDATE pending_mcp_approvals SET status = 'pending', resolved_at = NULL \
                     WHERE id = $1 AND status = 'approved' AND result_json IS NULL",
                )
                .bind(approval_id)
                .execute(&self.pool)
                .await;
                return Err(err);
            }
        };

        let result_json = outcome.to_json_value();

        let updated: PendingMcpApproval = sqlx::query_as(
            "UPDATE pending_mcp_approvals \
             SET payload_json = $2, result_json = $3, resolved_at = NOW() \
             WHERE id = $1 \
             RETURNING *",
        )
        .bind(approval_id)
        .bind(&effective_payload)
        .bind(&result_json)
        .fetch_one(&self.pool)
        .await?;

        // A knight run linked to the approval keeps going on the gateway (the tool call it made
        // returned "pending approval"); its status follows the gateway, not this table.
        Ok(updated)
    }

    pub async fn reject_mcp_action(
        &self,
        approval_id: Uuid,
    ) -> Result<PendingMcpApproval, ApiError> {
        // Guarded transition: only a still-pending approval can be rejected.
        let updated: Option<PendingMcpApproval> = sqlx::query_as(
            "UPDATE pending_mcp_approvals \
             SET status = 'rejected', resolved_at = NOW() \
             WHERE id = $1 AND status = 'pending' \
             RETURNING *",
        )
        .bind(approval_id)
        .fetch_optional(&self.pool)
        .await?;
        let Some(updated) = updated else {
            return Err(self.approval_not_pending_error(approval_id).await);
        };

        Ok(updated)
    }

    pub async fn list_undo_actions(
        &self,
        session_key: Option<&str>,
    ) -> Result<Vec<McpUndoAction>, ApiError> {
        let rows: Vec<McpUndoAction> = if let Some(sk) = session_key {
            sqlx::query_as(
                "SELECT * FROM mcp_undo_actions WHERE session_key = $1 ORDER BY created_at DESC",
            )
            .bind(sk)
            .fetch_all(&self.pool)
            .await?
        } else {
            sqlx::query_as("SELECT * FROM mcp_undo_actions ORDER BY created_at DESC")
                .fetch_all(&self.pool)
                .await?
        };
        Ok(rows)
    }

    pub async fn undo_mcp_action(&self, undo_id: Uuid) -> Result<McpUndoAction, ApiError> {
        // Atomically claim the undo (undone_at NULL -> NOW()) before restoring, so two concurrent
        // undo requests can't both restore the snapshot.
        let claimed: Option<McpUndoAction> = sqlx::query_as(
            "UPDATE mcp_undo_actions SET undone_at = NOW() \
             WHERE id = $1 AND undone_at IS NULL AND expires_at >= NOW() \
             RETURNING id, session_key, tool_name, entity_table, entity_id, undo_kind, undo_payload, undone_at, expires_at, created_at",
        )
        .bind(undo_id)
        .fetch_optional(&self.pool)
        .await?;

        let Some(action) = claimed else {
            let existing: Option<McpUndoAction> =
                sqlx::query_as("SELECT * FROM mcp_undo_actions WHERE id = $1")
                    .bind(undo_id)
                    .fetch_optional(&self.pool)
                    .await?;
            return Err(match existing {
                None => ApiError::not_found(format!("MCP undo action '{undo_id}' not found")),
                Some(a) if a.undone_at.is_some() => ApiError::conflict(format!(
                    "MCP action '{undo_id}' has already been undone"
                )),
                Some(_) => ApiError::conflict(format!(
                    "MCP undo window for '{undo_id}' has expired"
                )),
            });
        };

        if let Err(err) = self.restore_undo_snapshot(&action).await {
            // Restoring failed: release the claim so the undo can be retried.
            let _ = sqlx::query("UPDATE mcp_undo_actions SET undone_at = NULL WHERE id = $1")
                .bind(undo_id)
                .execute(&self.pool)
                .await;
            return Err(err);
        }

        Ok(action)
    }

    async fn restore_undo_snapshot(&self, action: &McpUndoAction) -> Result<(), ApiError> {
        // The domain that owns the changed rows applies the undo (in-process or `/internal/undo`).
        let owner = undo_owner(&action.undo_kind).ok_or_else(|| {
            ApiError::internal(format!("Unsupported undo_kind '{}'", action.undo_kind))
        })?;
        self.life_ops
            .domain(owner)
            .apply_undo(UndoRequest {
                undo_kind: action.undo_kind.clone(),
                undo_payload: action.undo_payload.clone(),
            })
            .await
    }
}

// =============================================================================
// `rmcp = "3.10.0"` ServerHandler Implementation & Hybrid Axum Router
// =============================================================================

#[derive(Clone)]
pub struct HermesMcpServer {
    pub service: Arc<IntelligenceService>,
}

impl HermesMcpServer {
    pub fn new(service: Arc<IntelligenceService>) -> Self {
        Self { service }
    }

    pub fn tools(&self) -> Vec<Tool> {
        build_rmcp_tools()
    }
}

impl ServerHandler for HermesMcpServer {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("hermes-os-mcp", "1.0.0"))
            .with_instructions(
                "Personal Life Manager MCP Server (7 domains: dashboards, todos, routines, goals, courses, finance, servers)",
            )
    }

    fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> impl std::future::Future<Output = Result<ListToolsResult, ErrorData>> + Send + '_ {
        std::future::ready(Ok(ListToolsResult::with_all_items(self.tools())))
    }

    fn get_tool(&self, name: &str) -> Option<Tool> {
        self.tools().into_iter().find(|t| t.name == name)
    }

    fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> impl std::future::Future<Output = Result<CallToolResponse, ErrorData>> + Send + '_ {
        let svc = self.service.clone();
        let parts = context
            .extensions
            .get::<axum::http::request::Parts>()
            .cloned();
        let session_key = parts.as_ref().and_then(|parts| {
            parts
                .headers
                .get("x-hermes-session-key")
                .or_else(|| parts.headers.get("mcp-session-id"))
                .and_then(|v| v.to_str().ok())
                .map(str::to_string)
        });

        async move {
            let tool_name = request.name.as_ref();
            let args_val = request
                .arguments
                .map(Value::Object)
                .unwrap_or_else(|| json!({}));

            let ctx = async {
                let caller = match parts.as_ref() {
                    Some(p) => svc.resolve_mcp_caller(&p.headers, &p.uri).await?,
                    None => McpCaller::Human,
                };
                svc.mcp_context_for(&caller, session_key, None, None).await
            };
            let result = match ctx.await {
                Ok(ctx) => {
                    svc.execute_mcp_tool_with_autonomy(tool_name, args_val, ctx)
                        .await
                }
                Err(e) => Err(e),
            };
            match result {
                Ok(outcome) => {
                    let payload = outcome.to_json_value();
                    Ok(CallToolResult::structured(payload).into())
                }
                Err(api_err) => {
                    let code = match api_err.status_code() {
                        400 | 422 => ErrorCode::INVALID_PARAMS,
                        401 | 403 => ErrorCode(-32003),
                        404 => ErrorCode::METHOD_NOT_FOUND,
                        _ => ErrorCode::INTERNAL_ERROR,
                    };
                    Err(ErrorData::new(
                        code,
                        Cow::Owned(api_err.message().to_string()),
                        Some(serde_json::to_value(api_err.to_body()).unwrap_or(Value::Null)),
                    ))
                }
            }
        }
    }
}

pub fn build_all_mcp_tools() -> Vec<McpToolSpec> {
    mcp_tool_catalog()
}

pub fn classify_tool_autonomy(tool_name: &str, args: &Value) -> McpAutonomyTier {
    if let Some(spec) = mcp_tool_catalog().into_iter().find(|t| t.name == tool_name) {
        evaluate_effective_autonomy_tier(&spec, args, &McpCallContext::default())
            .unwrap_or(spec.tier)
    } else {
        McpAutonomyTier::RequireApproval
    }
}

pub fn build_mcp_service(
    service: Arc<IntelligenceService>,
) -> StreamableHttpService<HermesMcpServer, LocalSessionManager> {
    let session_manager = Arc::new(LocalSessionManager::default());
    // rmcp's own Host check only knows loopback names, which would lock out LAN clients.
    // hermes-server applies its Host allowlist (DNS-rebinding guard, `ALLOWED_HOSTS`) to every
    // route, `/mcp` included, so rmcp's is disabled here.
    let config = StreamableHttpServerConfig::default()
        .disable_allowed_hosts()
        .with_json_response(true)
        .with_sse_keep_alive(None);

    StreamableHttpService::new(
        move || Ok(HermesMcpServer::new(service.clone())),
        session_manager,
        config,
    )
}

#[derive(Clone)]
struct HybridMcpState {
    service: Arc<IntelligenceService>,
    streamable: StreamableHttpService<HermesMcpServer, LocalSessionManager>,
}

/// Builds an Axum router mounted at `/mcp` that supports both stateful `rmcp`
/// `StreamableHttpService` sessions (`initialize` + `Mcp-Session-Id` + SSE/JSON)
/// AND direct stateless JSON-RPC 2.0 `POST /mcp` requests (`tools/list`, `tools/call`, `ping`).
pub fn mcp_router(service: Arc<IntelligenceService>) -> Router {
    let streamable = build_mcp_service(service.clone());
    let state = HybridMcpState {
        service,
        streamable,
    };

    Router::new()
        .route("/mcp", any(handle_hybrid_mcp_request))
        .with_state(state)
}

async fn handle_hybrid_mcp_request(
    State(state): State<HybridMcpState>,
    req: Request<Body>,
) -> Response {
    let method = req.method().clone();
    let has_session_id = req.headers().contains_key("mcp-session-id");

    // Extract session key header if present
    let session_key = req
        .headers()
        .get("x-hermes-session-key")
        .or_else(|| req.headers().get("mcp-session-id"))
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);

    // An MCP token must be one the app issued (the shared identity's or a champion's).
    let caller = match state
        .service
        .resolve_mcp_caller(req.headers(), req.uri())
        .await
    {
        Ok(caller) => caller,
        Err(err) => {
            let status = StatusCode::from_u16(err.status_code()).unwrap_or(StatusCode::UNAUTHORIZED);
            return (
                status,
                axum::Json(json!({
                    "jsonrpc": "2.0",
                    "id": null,
                    "error": { "code": -32003, "message": err.message(), "data": err.to_body() }
                })),
            )
                .into_response();
        }
    };

    // If POST without `Mcp-Session-Id`, inspect JSON-RPC method to support direct stateless calls
    if method == axum::http::Method::POST && !has_session_id {
        let (mut parts, body) = req.into_parts();
        let bytes = match axum::body::to_bytes(body, 4 * 1024 * 1024).await {
            Ok(b) => b,
            Err(e) => {
                return (
                    StatusCode::BAD_REQUEST,
                    axum::Json(json!({
                        "jsonrpc": "2.0",
                        "id": null,
                        "error": { "code": -32700, "message": format!("Invalid request body: {e}") }
                    })),
                )
                    .into_response();
            }
        };

        if let Ok(rpc_val) = serde_json::from_slice::<Value>(&bytes) {
            let rpc_method = rpc_val.get("method").and_then(|v| v.as_str()).unwrap_or("");
            let rpc_id = rpc_val.get("id").cloned().unwrap_or(Value::Null);

            match rpc_method {
                "tools/list" => {
                    let tools = build_rmcp_tools();
                    return (
                        StatusCode::OK,
                        axum::Json(json!({
                            "jsonrpc": "2.0",
                            "id": rpc_id,
                            "result": {
                                "tools": tools
                            }
                        })),
                    )
                        .into_response();
                }
                "tools/call" => {
                    let params = rpc_val.get("params").cloned().unwrap_or_else(|| json!({}));
                    let tool_name = params
                        .get("name")
                        .and_then(|v| v.as_str())
                        .unwrap_or_default();
                    let arguments = params
                        .get("arguments")
                        .cloned()
                        .unwrap_or_else(|| json!({}));

                    // Optional caller policy / allowed tools passed in params._meta or params.
                    // The caller (e.g. a prompt-injected agent) is untrusted, so its policy can
                    // only tighten the tiers, never loosen them.
                    let requested_policy = params
                        .get("tools_policy")
                        .cloned()
                        .or_else(|| params.get("_meta").and_then(|m| m.get("tools_policy")).cloned());
                    let allowed_tools = params
                        .get("allowed_tools")
                        .and_then(|v| serde_json::from_value::<Vec<String>>(v.clone()).ok());

                    let outcome = match state
                        .service
                        .mcp_context_for(&caller, session_key, requested_policy, allowed_tools)
                        .await
                    {
                        Ok(ctx) => {
                            state
                                .service
                                .execute_mcp_tool_with_autonomy(tool_name, arguments, ctx)
                                .await
                        }
                        Err(e) => Err(e),
                    };
                    match outcome {
                        Ok(outcome) => {
                            let val = outcome.to_json_value();
                            let call_result = CallToolResult::structured(val);
                            return (
                                StatusCode::OK,
                                axum::Json(json!({
                                    "jsonrpc": "2.0",
                                    "id": rpc_id,
                                    "result": call_result
                                })),
                            )
                                .into_response();
                        }
                        Err(err) => {
                            let code = match err.status_code() {
                                400 | 422 => -32602,
                                401 | 403 => -32003,
                                404 => -32601,
                                _ => -32603,
                            };
                            return (
                                StatusCode::OK,
                                axum::Json(json!({
                                    "jsonrpc": "2.0",
                                    "id": rpc_id,
                                    "error": {
                                        "code": code,
                                        "message": err.message(),
                                        "data": err.to_body()
                                    }
                                })),
                            )
                                .into_response();
                        }
                    }
                }
                "ping" => {
                    return (
                        StatusCode::OK,
                        axum::Json(json!({
                            "jsonrpc": "2.0",
                            "id": rpc_id,
                            "result": {}
                        })),
                    )
                        .into_response();
                }
                "notifications/initialized" => {
                    return StatusCode::ACCEPTED.into_response();
                }
                "initialize" => {
                    let mut normalized_rpc = rpc_val.clone();
                    if let Some(root_obj) = normalized_rpc.as_object_mut() {
                        let params_val = root_obj.entry("params").or_insert_with(|| json!({}));
                        if !params_val.is_object() {
                            *params_val = json!({});
                        }
                        if let Some(p) = params_val.as_object_mut() {
                            p.entry("protocolVersion")
                                .or_insert_with(|| json!("2025-03-26"));
                            p.entry("capabilities").or_insert_with(|| json!({}));
                            p.entry("clientInfo").or_insert_with(|| {
                                json!({
                                    "name": "hermes-client",
                                    "version": "1.0.0"
                                })
                            });
                        }
                    }
                    let normalized_bytes =
                        serde_json::to_vec(&normalized_rpc).unwrap_or_else(|_| bytes.to_vec());
                    parts
                        .headers
                        .insert(header::HOST, HeaderValue::from_static("localhost"));
                    parts.headers.insert(
                        header::ACCEPT,
                        HeaderValue::from_static("application/json, text/event-stream"),
                    );
                    let rebuilt = Request::from_parts(parts, Body::from(normalized_bytes));
                    return match state.streamable.clone().oneshot(rebuilt).await {
                        Ok(resp) => resp.into_response(),
                        Err(infallible) => match infallible {},
                    };
                }
                _ => {
                    // Fall through to `StreamableHttpService`
                }
            }
        }

        // Normalize `Host` and `Accept` headers for `StreamableHttpService`
        parts
            .headers
            .insert(header::HOST, HeaderValue::from_static("localhost"));
        parts.headers.insert(
            header::ACCEPT,
            HeaderValue::from_static("application/json, text/event-stream"),
        );
        let rebuilt = Request::from_parts(parts, Body::from(bytes));
        return match state.streamable.clone().oneshot(rebuilt).await {
            Ok(resp) => resp.into_response(),
            Err(infallible) => match infallible {},
        };
    }

    // Stateful request with `Mcp-Session-Id` or GET/DELETE SSE stream
    let (mut parts, body) = req.into_parts();
    parts
        .headers
        .insert(header::HOST, HeaderValue::from_static("localhost"));
    if method == axum::http::Method::POST {
        parts.headers.insert(
            header::ACCEPT,
            HeaderValue::from_static("application/json, text/event-stream"),
        );
    }
    let rebuilt = Request::from_parts(parts, body);
    match state.streamable.clone().oneshot(rebuilt).await {
        Ok(resp) => resp.into_response(),
        Err(infallible) => match infallible {},
    }
}

/// Validates that all 7 domains are represented in the catalog.
pub fn distinct_mcp_domains() -> HashSet<&'static str> {
    mcp_tool_catalog().into_iter().map(|t| t.domain).collect()
}
