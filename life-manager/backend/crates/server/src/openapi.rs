//! OpenAPI 3.1 Specification (`utoipa::OpenApi`) for `HERMES // OS`.
//!
//! Exposes `ApiDoc` registering all 216 `hermes_domain` `ToSchema` types and
//! all REST & SSE endpoints across all 12 Life Ops & Intelligence domains.

#![allow(dead_code)]

use hermes_domain::*;
use utoipa::{
    Modify, OpenApi,
    openapi::security::{HttpAuthScheme, HttpBuilder, SecurityScheme},
};

pub struct SecurityAddon;

impl Modify for SecurityAddon {
    fn modify(&self, openapi: &mut utoipa::openapi::OpenApi) {
        let components = openapi.components.get_or_insert_with(Default::default);
        components.add_security_scheme(
            "bearer_pat",
            SecurityScheme::Http(
                HttpBuilder::new()
                    .scheme(HttpAuthScheme::Bearer)
                    .bearer_format("PAT")
                    .description(Some(
                        "Personal Access Token (`plm_pat_...`) or web session bearer token",
                    ))
                    .build(),
            ),
        );
    }
}

// =============================================================================
// 1. Health & Auth (F07)
// =============================================================================

#[utoipa::path(
    get,
    path = "/api/health",
    operation_id = "getHealth",
    tag = "health",
    responses(
        (status = 200, description = "System health & subsystem status", body = HealthStatusResponse)
    )
)]
pub async fn doc_get_health() {}

#[utoipa::path(
    get,
    path = "/api/openapi.json",
    operation_id = "getOpenapiSpec",
    tag = "health",
    responses(
        (status = 200, description = "OpenAPI 3.1 JSON specification", body = Object)
    )
)]
pub async fn doc_get_openapi() {}

#[utoipa::path(
    get,
    path = "/api/auth/verify",
    operation_id = "verifyAuth",
    tag = "auth",
    security(("bearer_pat" = [])),
    responses(
        (status = 200, description = "Token verified", body = AuthVerifyResponse),
        (status = 401, description = "Missing, malformed, or revoked token", body = ApiErrorBody)
    )
)]
pub async fn doc_verify_auth() {}

#[utoipa::path(
    post,
    path = "/api/auth/login",
    operation_id = "login",
    tag = "auth",
    request_body = LoginRequest,
    responses(
        (status = 200, description = "Authenticated session", body = LoginResponse),
        (status = 401, description = "Invalid credentials", body = ApiErrorBody)
    )
)]
pub async fn doc_login() {}

#[utoipa::path(
    post,
    path = "/api/auth/logout",
    operation_id = "logout",
    tag = "auth",
    responses(
        (status = 200, description = "Session logged out", body = Value)
    )
)]
pub async fn doc_logout() {}

#[utoipa::path(
    get,
    path = "/api/auth/me",
    operation_id = "getMe",
    tag = "auth",
    responses(
        (status = 200, description = "Current operator profile", body = User)
    )
)]
pub async fn doc_get_me() {}

#[utoipa::path(
    get,
    path = "/api/auth/tokens",
    operation_id = "listPatTokens",
    tag = "auth",
    responses(
        (status = 200, description = "Active and revoked Personal Access Tokens", body = Vec<ApiTokenSummary>)
    )
)]
pub async fn doc_list_tokens() {}

#[utoipa::path(
    post,
    path = "/api/auth/tokens",
    operation_id = "createPatToken",
    tag = "auth",
    request_body = CreatePatRequest,
    responses(
        (status = 201, description = "Newly minted Personal Access Token", body = CreatedPatResponse)
    )
)]
pub async fn doc_create_token() {}

#[utoipa::path(
    delete,
    path = "/api/auth/tokens/{id}",
    operation_id = "revokePatToken",
    tag = "auth",
    params(
        ("id" = Uuid, Path, description = "PAT UUID")
    ),
    responses(
        (status = 200, description = "Token revoked", body = ApiTokenSummary),
        (status = 404, description = "Token not found", body = ApiErrorBody)
    )
)]
pub async fn doc_revoke_token() {}

#[utoipa::path(
    post,
    path = "/api/auth/pairing-qr",
    operation_id = "createPairingQr",
    tag = "auth",
    request_body = PairingQrRequest,
    responses(
        (status = 200, description = "Mobile Companion pairing QR payload", body = PairingQrResponse)
    )
)]
pub async fn doc_create_pairing_qr() {}

// =============================================================================
// 2. Scoped Mobile Delta Sync (F08)
// =============================================================================

#[utoipa::path(
    post,
    path = "/api/sync/push",
    operation_id = "syncPush",
    tag = "sync",
    security(("bearer_pat" = [])),
    request_body = SyncPushRequest,
    responses(
        (status = 200, description = "Mutations applied with LWW / set-union resolution", body = SyncPushResponse),
        (status = 400, description = "Forbidden table or invalid mutation", body = ApiErrorBody),
        (status = 401, description = "Unauthorized", body = ApiErrorBody)
    )
)]
pub async fn doc_sync_push() {}

#[utoipa::path(
    get,
    path = "/api/sync/pull",
    operation_id = "syncPull",
    tag = "sync",
    security(("bearer_pat" = [])),
    params(
        ("since" = Option<i64>, Query, description = "Last seen server_seq cursor (0 for bootstrap)"),
        ("limit" = Option<i64>, Query, description = "Maximum changes to return")
    ),
    responses(
        (status = 200, description = "Incremental delta changes", body = SyncPullResponse),
        (status = 401, description = "Unauthorized", body = ApiErrorBody)
    )
)]
pub async fn doc_sync_pull() {}

// =============================================================================
// 3. Multi-Dashboard Room Monitor, Life Score, Servers & SSE (F11)
// =============================================================================

#[utoipa::path(
    get,
    path = "/api/dashboards",
    operation_id = "listDashboards",
    tag = "dashboards",
    responses(
        (status = 200, description = "Ordered Room Monitor dashboards with widgets", body = Vec<DashboardWithWidgets>)
    )
)]
pub async fn doc_list_dashboards() {}

#[utoipa::path(
    post,
    path = "/api/dashboards",
    operation_id = "createDashboard",
    tag = "dashboards",
    request_body = CreateDashboardRequest,
    responses(
        (status = 201, description = "Created dashboard deck", body = DashboardWithWidgets)
    )
)]
pub async fn doc_create_dashboard() {}

#[utoipa::path(
    get,
    path = "/api/dashboards/{id}",
    operation_id = "getDashboard",
    tag = "dashboards",
    params(
        ("id" = String, Path, description = "Dashboard UUID or slug")
    ),
    responses(
        (status = 200, description = "Dashboard with widgets", body = DashboardWithWidgets),
        (status = 404, description = "Dashboard not found", body = ApiErrorBody)
    )
)]
pub async fn doc_get_dashboard() {}

#[utoipa::path(
    put,
    path = "/api/dashboards/{id}",
    operation_id = "updateDashboard",
    tag = "dashboards",
    params(
        ("id" = String, Path, description = "Dashboard UUID or slug")
    ),
    request_body = UpdateDashboardRequest,
    responses(
        (status = 200, description = "Updated dashboard", body = DashboardWithWidgets)
    )
)]
pub async fn doc_update_dashboard() {}

#[utoipa::path(
    delete,
    path = "/api/dashboards/{id}",
    operation_id = "deleteDashboard",
    tag = "dashboards",
    params(
        ("id" = String, Path, description = "Dashboard UUID or slug")
    ),
    responses(
        (status = 200, description = "Deleted dashboard", body = Value)
    )
)]
pub async fn doc_delete_dashboard() {}

#[utoipa::path(
    post,
    path = "/api/dashboards/{id}/clone",
    operation_id = "cloneDashboard",
    tag = "dashboards",
    params(
        ("id" = String, Path, description = "Source dashboard UUID or slug")
    ),
    request_body = CloneDashboardRequest,
    responses(
        (status = 201, description = "Cloned dashboard with widgets", body = DashboardWithWidgets)
    )
)]
pub async fn doc_clone_dashboard() {}

#[utoipa::path(
    post,
    path = "/api/dashboards/reorder",
    operation_id = "reorderDashboards",
    tag = "dashboards",
    request_body = ReorderDashboardsRequest,
    responses(
        (status = 200, description = "Reordered dashboards", body = Vec<Dashboard>)
    )
)]
pub async fn doc_reorder_dashboards() {}

#[utoipa::path(
    post,
    path = "/api/dashboards/{id}/widgets",
    operation_id = "createDashboardWidget",
    tag = "dashboards",
    params(
        ("id" = Uuid, Path, description = "Dashboard UUID")
    ),
    request_body = CreateWidgetRequest,
    responses(
        (status = 201, description = "Created widget", body = DashboardWidget)
    )
)]
pub async fn doc_create_widget() {}

#[utoipa::path(
    put,
    path = "/api/dashboards/{id}/widgets/{widget_id}",
    operation_id = "updateDashboardWidget",
    tag = "dashboards",
    params(
        ("id" = Uuid, Path, description = "Dashboard UUID"),
        ("widget_id" = Uuid, Path, description = "Widget UUID")
    ),
    request_body = UpdateWidgetRequest,
    responses(
        (status = 200, description = "Updated widget", body = DashboardWidget)
    )
)]
pub async fn doc_update_widget() {}

#[utoipa::path(
    delete,
    path = "/api/dashboards/{id}/widgets/{widget_id}",
    operation_id = "deleteDashboardWidget",
    tag = "dashboards",
    params(
        ("id" = Uuid, Path, description = "Dashboard UUID"),
        ("widget_id" = Uuid, Path, description = "Widget UUID")
    ),
    responses(
        (status = 200, description = "Deleted widget", body = Value)
    )
)]
pub async fn doc_delete_widget() {}

#[utoipa::path(
    post,
    path = "/api/widgets/{widget_id}/refresh",
    operation_id = "refreshWidget",
    tag = "dashboards",
    params(
        ("widget_id" = Uuid, Path, description = "Widget UUID")
    ),
    responses(
        (status = 200, description = "Refreshed widget payload", body = DashboardWidget)
    )
)]
pub async fn doc_refresh_widget() {}

#[utoipa::path(
    get,
    path = "/api/telemetry/life-score",
    operation_id = "getLifeScore",
    tag = "dashboards",
    responses(
        (status = 200, description = "5-Pillar composite Life Score (0..100)", body = LifeScoreResponse)
    )
)]
pub async fn doc_get_life_score() {}

#[utoipa::path(
    get,
    path = "/api/servers",
    operation_id = "listServers",
    tag = "servers",
    responses(
        (status = 200, description = "Monitored server nodes", body = Vec<ServerNode>)
    )
)]
pub async fn doc_list_servers() {}

#[utoipa::path(
    post,
    path = "/api/servers",
    operation_id = "createServer",
    tag = "servers",
    request_body = CreateServerRequest,
    responses(
        (status = 201, description = "Created server node", body = ServerNode)
    )
)]
pub async fn doc_create_server() {}

#[utoipa::path(
    get,
    path = "/api/servers/summary",
    operation_id = "getServersSummary",
    tag = "servers",
    responses(
        (status = 200, description = "Server fleet health summary", body = ServerSummaryResponse)
    )
)]
pub async fn doc_get_servers_summary() {}

#[utoipa::path(
    post,
    path = "/api/servers/check-all",
    operation_id = "checkAllServers",
    tag = "servers",
    responses(
        (status = 200, description = "Probed all server nodes", body = Vec<ServerNode>)
    )
)]
pub async fn doc_check_all_servers() {}

#[utoipa::path(
    get,
    path = "/api/servers/{id}",
    operation_id = "getServer",
    tag = "servers",
    params(
        ("id" = Uuid, Path, description = "Server UUID")
    ),
    responses(
        (status = 200, description = "Server node detail", body = ServerNode)
    )
)]
pub async fn doc_get_server() {}

#[utoipa::path(
    put,
    path = "/api/servers/{id}",
    operation_id = "updateServer",
    tag = "servers",
    params(
        ("id" = Uuid, Path, description = "Server UUID")
    ),
    request_body = UpdateServerRequest,
    responses(
        (status = 200, description = "Updated server node", body = ServerNode)
    )
)]
pub async fn doc_update_server() {}

#[utoipa::path(
    delete,
    path = "/api/servers/{id}",
    operation_id = "deleteServer",
    tag = "servers",
    params(
        ("id" = Uuid, Path, description = "Server UUID")
    ),
    responses(
        (status = 200, description = "Deleted server node", body = Value)
    )
)]
pub async fn doc_delete_server() {}

#[utoipa::path(
    post,
    path = "/api/servers/{id}/check",
    operation_id = "checkServer",
    tag = "servers",
    params(
        ("id" = Uuid, Path, description = "Server UUID")
    ),
    responses(
        (status = 200, description = "Server probe result", body = ServerNode)
    )
)]
pub async fn doc_check_server() {}

#[utoipa::path(
    get,
    path = "/api/events/stream",
    operation_id = "streamSystemEvents",
    tag = "events",
    responses(
        (status = 200, description = "Real-time SSE SystemEvent stream", body = SystemEvent)
    )
)]
pub async fn doc_stream_events() {}

// =============================================================================
// 4. Hermes Gateway, Sessions & Chat SSE (F09)
// =============================================================================

#[utoipa::path(
    get,
    path = "/api/hermes/health",
    operation_id = "getHermesGatewayHealth",
    tag = "hermes",
    responses(
        (status = 200, description = "Hermes gateway status", body = Value)
    )
)]
pub async fn doc_get_hermes_health() {}

#[utoipa::path(
    get,
    path = "/api/hermes/sessions",
    operation_id = "listHermesSessions",
    tag = "hermes",
    params(
        ("q" = Option<String>, Query, description = "Search query"),
        ("pinned" = Option<bool>, Query, description = "Filter by pinned status"),
        ("archived" = Option<bool>, Query, description = "Filter by archived status"),
        ("origin" = Option<String>, Query, description = "Filter by session origin")
    ),
    responses(
        (status = 200, description = "Hermes sessions list", body = Vec<HermesSession>)
    )
)]
pub async fn doc_list_hermes_sessions() {}

#[utoipa::path(
    post,
    path = "/api/hermes/sessions",
    operation_id = "createHermesSession",
    tag = "hermes",
    request_body = CreateHermesSessionRequest,
    responses(
        (status = 201, description = "Created or updated Hermes session", body = HermesSession)
    )
)]
pub async fn doc_create_hermes_session() {}

#[utoipa::path(
    get,
    path = "/api/hermes/sessions/{key}",
    operation_id = "getHermesSession",
    tag = "hermes",
    params(
        ("key" = String, Path, description = "X-Hermes-Session-Key")
    ),
    responses(
        (status = 200, description = "Hermes session detail", body = HermesSession)
    )
)]
pub async fn doc_get_hermes_session() {}

#[utoipa::path(
    patch,
    path = "/api/hermes/sessions/{key}",
    operation_id = "updateHermesSession",
    tag = "hermes",
    params(
        ("key" = String, Path, description = "X-Hermes-Session-Key")
    ),
    request_body = UpdateHermesSessionRequest,
    responses(
        (status = 200, description = "Updated Hermes session", body = HermesSession)
    )
)]
pub async fn doc_update_hermes_session() {}

#[utoipa::path(
    delete,
    path = "/api/hermes/sessions/{key}",
    operation_id = "deleteHermesSession",
    tag = "hermes",
    params(
        ("key" = String, Path, description = "X-Hermes-Session-Key")
    ),
    responses(
        (status = 200, description = "Deleted Hermes session", body = Value)
    )
)]
pub async fn doc_delete_hermes_session() {}

#[utoipa::path(
    post,
    path = "/api/hermes/sessions/{key}/fork",
    operation_id = "forkHermesSession",
    tag = "hermes",
    params(
        ("key" = String, Path, description = "Parent X-Hermes-Session-Key")
    ),
    request_body = ForkHermesSessionRequest,
    responses(
        (status = 201, description = "Forked child Hermes session", body = HermesSession)
    )
)]
pub async fn doc_fork_hermes_session() {}

#[utoipa::path(
    post,
    path = "/api/hermes/chat/stream",
    operation_id = "streamHermesChat",
    tag = "hermes",
    request_body = ChatStreamRequest,
    responses(
        (status = 200, description = "SSE stream of HermesStreamEvent frames", body = HermesStreamEvent)
    )
)]
pub async fn doc_stream_hermes_chat() {}

#[utoipa::path(
    post,
    path = "/api/hermes/chat",
    operation_id = "hermesChat",
    tag = "hermes",
    request_body = ChatStreamRequest,
    responses(
        (status = 200, description = "SSE stream of HermesStreamEvent frames", body = HermesStreamEvent)
    )
)]
pub async fn doc_hermes_chat() {}

// =============================================================================
// 5. MCP Autonomy, Approvals & Undo (F10)
// =============================================================================

#[utoipa::path(
    get,
    path = "/api/mcp/tools",
    operation_id = "listMcpTools",
    tag = "mcp",
    responses(
        (status = 200, description = "Registered MCP tools across all 7 Life Ops domains", body = Vec<Value>)
    )
)]
pub async fn doc_list_mcp_tools() {}

#[utoipa::path(
    post,
    path = "/api/mcp/call",
    operation_id = "callMcpToolRest",
    tag = "mcp",
    request_body = Value,
    responses(
        (status = 200, description = "MCP tool execution or approval queue result", body = Value)
    )
)]
pub async fn doc_call_mcp_tool() {}

#[utoipa::path(
    get,
    path = "/api/mcp/approvals",
    operation_id = "listMcpApprovals",
    tag = "mcp",
    params(
        ("session_key" = Option<String>, Query, description = "Optional session key filter"),
        ("status" = Option<String>, Query, description = "Optional approval status filter")
    ),
    responses(
        (status = 200, description = "Pending and resolved MCP approvals", body = Vec<PendingMcpApproval>)
    )
)]
pub async fn doc_list_mcp_approvals() {}

#[utoipa::path(
    post,
    path = "/api/mcp/approvals/{id}/approve",
    operation_id = "approveMcpAction",
    tag = "mcp",
    params(
        ("id" = Uuid, Path, description = "Pending approval UUID")
    ),
    request_body = ResolveMcpApprovalRequest,
    responses(
        (status = 200, description = "Approved and executed MCP tool call", body = Value)
    )
)]
pub async fn doc_approve_mcp_action() {}

#[utoipa::path(
    post,
    path = "/api/mcp/approvals/{id}/reject",
    operation_id = "rejectMcpAction",
    tag = "mcp",
    params(
        ("id" = Uuid, Path, description = "Pending approval UUID")
    ),
    request_body = Value,
    responses(
        (status = 200, description = "Rejected pending MCP tool call", body = PendingMcpApproval)
    )
)]
pub async fn doc_reject_mcp_action() {}

#[utoipa::path(
    get,
    path = "/api/mcp/undo",
    operation_id = "listMcpUndoActions",
    tag = "mcp",
    params(
        ("session_key" = Option<String>, Query, description = "Optional session key filter")
    ),
    responses(
        (status = 200, description = "Available 15-minute MCP undo actions", body = Vec<McpUndoAction>)
    )
)]
pub async fn doc_list_mcp_undo() {}

#[utoipa::path(
    post,
    path = "/api/mcp/undo/{id}",
    operation_id = "undoMcpAction",
    tag = "mcp",
    params(
        ("id" = Uuid, Path, description = "Undo action UUID")
    ),
    responses(
        (status = 200, description = "Reverted immediate-undo MCP mutation", body = Value)
    )
)]
pub async fn doc_undo_mcp_action() {}

// =============================================================================
// 6. Agent Studio Knights, Vault Inspector & Companion (F12)
// =============================================================================

#[utoipa::path(
    get,
    path = "/api/agents",
    operation_id = "listAgents",
    tag = "agents",
    responses(
        (status = 200, description = "Order of Knights with HP/EP telemetry", body = Vec<AgentWithTelemetry>)
    )
)]
pub async fn doc_list_agents() {}

#[utoipa::path(
    post,
    path = "/api/agents",
    operation_id = "createAgent",
    tag = "agents",
    request_body = CreateAgentRequest,
    responses(
        (status = 201, description = "Created Knight agent", body = AgentWithTelemetry)
    )
)]
pub async fn doc_create_agent() {}

#[utoipa::path(
    get,
    path = "/api/agents/queue",
    operation_id = "getAgentQueue",
    tag = "agents",
    responses(
        (status = 200, description = "Upcoming Knight turn-order queue", body = AgentQueueResponse)
    )
)]
pub async fn doc_get_agent_queue() {}

#[utoipa::path(
    get,
    path = "/api/agent-runs",
    operation_id = "listAgentRuns",
    tag = "agents",
    params(
        ("agent_id" = Option<Uuid>, Query, description = "Optional Knight UUID filter"),
        ("limit" = Option<i64>, Query, description = "Max runs to return")
    ),
    responses(
        (status = 200, description = "Knight run history", body = Vec<AgentRun>)
    )
)]
pub async fn doc_list_agent_runs() {}

#[utoipa::path(
    get,
    path = "/api/agent-runs/{run_id}",
    operation_id = "getAgentRun",
    tag = "agents",
    params(
        ("run_id" = Uuid, Path, description = "Agent run UUID")
    ),
    responses(
        (status = 200, description = "Knight run detail with steps trace", body = AgentRun)
    )
)]
pub async fn doc_get_agent_run() {}

#[utoipa::path(
    get,
    path = "/api/agents/{id}",
    operation_id = "getAgent",
    tag = "agents",
    params(
        ("id" = String, Path, description = "Knight UUID or slug")
    ),
    responses(
        (status = 200, description = "Knight detail with telemetry", body = AgentWithTelemetry)
    )
)]
pub async fn doc_get_agent() {}

#[utoipa::path(
    put,
    path = "/api/agents/{id}",
    operation_id = "updateAgent",
    tag = "agents",
    params(
        ("id" = String, Path, description = "Knight UUID or slug")
    ),
    request_body = UpdateAgentRequest,
    responses(
        (status = 200, description = "Updated Knight agent", body = AgentWithTelemetry)
    )
)]
pub async fn doc_update_agent() {}

#[utoipa::path(
    delete,
    path = "/api/agents/{id}",
    operation_id = "deleteAgent",
    tag = "agents",
    params(
        ("id" = String, Path, description = "Knight UUID or slug")
    ),
    responses(
        (status = 200, description = "Deleted Knight agent", body = Value)
    )
)]
pub async fn doc_delete_agent() {}

#[utoipa::path(
    get,
    path = "/api/agents/{id}/runs",
    operation_id = "listRunsForAgent",
    tag = "agents",
    params(
        ("id" = String, Path, description = "Knight UUID or slug")
    ),
    responses(
        (status = 200, description = "Runs for specific Knight", body = Vec<AgentRun>)
    )
)]
pub async fn doc_list_runs_for_agent() {}

#[utoipa::path(
    post,
    path = "/api/agents/{id}/dispatch",
    operation_id = "dispatchAgent",
    tag = "agents",
    params(
        ("id" = String, Path, description = "Knight UUID or slug")
    ),
    request_body = DispatchAgentRequest,
    responses(
        (status = 200, description = "Dry run, or a live run that started (it proceeds on the gateway; follow it with /api/agent-runs/{id} or its stream)", body = AgentRun),
        (status = 202, description = "Live dispatch queued: the knight is busy or the gateway is full or down", body = EnqueueQuestResponse),
        (status = 409, description = "The knight is paused (disabled, in the barracks, or out of budget)", body = ApiErrorBody)
    )
)]
pub async fn doc_dispatch_agent() {}

// The Guild: quests, run controls, run event stream, webhook triggers, gateway sessions.

#[utoipa::path(
    get,
    path = "/api/guild/state",
    operation_id = "getGuildState",
    tag = "guild",
    responses(
        (status = 200, description = "Knights (derived state, current run, budget), quest board, visitors, capacity, policy", body = GuildState)
    )
)]
pub async fn doc_get_guild_state() {}

#[utoipa::path(
    get,
    path = "/api/quests",
    operation_id = "listQuests",
    tag = "guild",
    params(
        ("status" = Option<QuestStatus>, Query, description = "queued (default) | dispatched | cancelled"),
        ("agent_id" = Option<Uuid>, Query, description = "Only this knight's quests"),
        ("limit" = Option<i64>, Query, description = "Max quests (default 200)")
    ),
    responses(
        (status = 200, description = "Quests in board order", body = Vec<AgentQuest>)
    )
)]
pub async fn doc_list_quests() {}

#[utoipa::path(
    patch,
    path = "/api/quests/{id}",
    operation_id = "updateQuest",
    tag = "guild",
    params(("id" = Uuid, Path, description = "Quest UUID")),
    request_body = UpdateQuestRequest,
    responses(
        (status = 200, description = "Reordered, retitled or cancelled queued quest", body = AgentQuest),
        (status = 409, description = "The quest is no longer queued", body = ApiErrorBody)
    )
)]
pub async fn doc_update_quest() {}

#[utoipa::path(
    post,
    path = "/api/agents/{id}/quests",
    operation_id = "createAgentQuest",
    tag = "guild",
    params(("id" = String, Path, description = "Knight UUID or slug")),
    request_body = CreateQuestRequest,
    responses(
        (status = 201, description = "Queued quest, with its run when it could start at once", body = EnqueueQuestResponse),
        (status = 409, description = "The knight is paused", body = ApiErrorBody)
    )
)]
pub async fn doc_create_agent_quest() {}

#[utoipa::path(
    post,
    path = "/api/agent-runs/{run_id}/stop",
    operation_id = "stopAgentRun",
    tag = "guild",
    params(("run_id" = Uuid, Path, description = "Agent run UUID")),
    responses(
        (status = 200, description = "Stop requested on the gateway", body = RunControlResponse),
        (status = 409, description = "The run has ended or never reached the gateway", body = ApiErrorBody)
    )
)]
pub async fn doc_stop_agent_run() {}

#[utoipa::path(
    post,
    path = "/api/agent-runs/{run_id}/steer",
    operation_id = "steerAgentRun",
    tag = "guild",
    params(("run_id" = Uuid, Path, description = "Agent run UUID")),
    request_body = SteerRunRequest,
    responses(
        (status = 200, description = "Message injected into the running turn", body = RunControlResponse)
    )
)]
pub async fn doc_steer_agent_run() {}

#[utoipa::path(
    post,
    path = "/api/agent-runs/{run_id}/approval",
    operation_id = "approveAgentRun",
    tag = "guild",
    params(("run_id" = Uuid, Path, description = "Agent run UUID")),
    request_body = RunApprovalRequest,
    responses(
        (status = 200, description = "Answer to the run's approval.request", body = RunControlResponse)
    )
)]
pub async fn doc_approve_agent_run() {}

#[utoipa::path(
    post,
    path = "/api/agent-runs/{run_id}/clarify",
    operation_id = "clarifyAgentRun",
    tag = "guild",
    params(("run_id" = Uuid, Path, description = "Agent run UUID")),
    request_body = RunClarifyRequest,
    responses(
        (status = 200, description = "Answer to the run's clarify.request", body = RunControlResponse)
    )
)]
pub async fn doc_clarify_agent_run() {}

#[utoipa::path(
    get,
    path = "/api/agent-runs/{run_id}/stream",
    operation_id = "streamAgentRun",
    tag = "guild",
    params(
        ("run_id" = Uuid, Path, description = "Agent run UUID"),
        ("last_seq" = Option<i64>, Query, description = "Resume after this sequence number (or the Last-Event-ID header)")
    ),
    responses(
        (status = 200, description = "SSE: the gateway's run events (`id: N`, `data: {event, run_id, timestamp, ..., seq}`), or one `run.snapshot` event when the gateway has no stream for the run", content_type = "text/event-stream", body = String)
    )
)]
pub async fn doc_stream_agent_run() {}

#[utoipa::path(
    post,
    path = "/api/agents/triggers/{id}/webhook",
    operation_id = "fireWebhookTrigger",
    tag = "guild",
    params(
        ("id" = Uuid, Path, description = "Webhook trigger UUID"),
        ("X-Webhook-Secret" = String, Header, description = "The trigger's shared secret")
    ),
    request_body(content = String, description = "Any payload; appended to the quest input", content_type = "application/json"),
    responses(
        (status = 202, description = "Quest queued (and started when possible)", body = EnqueueQuestResponse),
        (status = 401, description = "Missing or wrong secret", body = ApiErrorBody)
    )
)]
pub async fn doc_fire_webhook_trigger() {}

#[utoipa::path(
    post,
    path = "/api/agents/{id}/promote",
    operation_id = "promoteAgent",
    tag = "guild",
    params(("id" = String, Path, description = "Knight UUID or slug")),
    request_body(content = PromoteAgentRequest, description = "Optional: `{rotate_token: true}` issues a new MCP token for a champion"),
    responses(
        (status = 200, description = "Champion profile provisioned (`provisioned`), rewritten (`refreshed`) or given a new MCP token (`rotated`)", body = ChampionResponse),
        (status = 409, description = "Champions are not configured (HERMES_PROFILES_DIR, the main model)", body = ApiErrorBody)
    )
)]
pub async fn doc_promote_agent() {}

#[utoipa::path(
    post,
    path = "/api/agents/{id}/demote",
    operation_id = "demoteAgent",
    tag = "guild",
    params(("id" = String, Path, description = "Knight UUID or slug")),
    responses(
        (status = 200, description = "Profile archived to profiles/.archived/; the knight is a default knight again", body = ChampionResponse),
        (status = 409, description = "Not a champion, or on a run", body = ApiErrorBody)
    )
)]
pub async fn doc_demote_agent() {}

#[utoipa::path(
    get,
    path = "/api/guild/policy",
    operation_id = "getGuildPolicy",
    tag = "guild",
    responses(
        (status = 200, description = "Per-domain READ | APPROVE | AUTO of the shared MCP identity (default APPROVE)", body = GuildPolicy)
    )
)]
pub async fn doc_get_guild_policy() {}

#[utoipa::path(
    put,
    path = "/api/guild/policy",
    operation_id = "updateGuildPolicy",
    tag = "guild",
    request_body = UpdateGuildPolicyRequest,
    responses(
        (status = 200, description = "The whole policy after the change", body = GuildPolicy)
    )
)]
pub async fn doc_update_guild_policy() {}

#[utoipa::path(
    get,
    path = "/api/guild/council",
    operation_id = "listCouncils",
    tag = "guild",
    params(("limit" = Option<i64>, Query, description = "Max councils (default 20)")),
    responses(
        (status = 200, description = "Recent councils, newest first", body = Vec<Council>)
    )
)]
pub async fn doc_list_councils() {}

#[utoipa::path(
    post,
    path = "/api/guild/council",
    operation_id = "createCouncil",
    tag = "guild",
    request_body = CreateCouncilRequest,
    responses(
        (status = 201, description = "The council, deliberating (its rounds run in the background)", body = CouncilDetail),
        (status = 409, description = "A knight is paused", body = ApiErrorBody)
    )
)]
pub async fn doc_create_council() {}

#[utoipa::path(
    get,
    path = "/api/guild/council/{id}",
    operation_id = "getCouncil",
    tag = "guild",
    params(("id" = Uuid, Path, description = "Council UUID")),
    responses(
        (status = 200, description = "The council with its members and turns", body = CouncilDetail)
    )
)]
pub async fn doc_get_council() {}

#[utoipa::path(
    post,
    path = "/api/guild/council/{id}/round",
    operation_id = "councilNextRound",
    tag = "guild",
    params(("id" = Uuid, Path, description = "Council UUID")),
    responses(
        (status = 200, description = "One more round started (or a council a restart left deliberating resumed)", body = CouncilDetail),
        (status = 409, description = "Concluding, approved, or at the round limit", body = ApiErrorBody)
    )
)]
pub async fn doc_council_next_round() {}

#[utoipa::path(
    post,
    path = "/api/guild/council/{id}/conclude",
    operation_id = "concludeCouncil",
    tag = "guild",
    params(("id" = Uuid, Path, description = "Council UUID")),
    responses(
        (status = 200, description = "Deliverables drafted by one chat completion (`deliverables`: [{agent_id, title, input}])", body = CouncilDetail),
        (status = 409, description = "Still deliberating, or nobody spoke", body = ApiErrorBody),
        (status = 502, description = "The gateway could not draft usable deliverables", body = ApiErrorBody)
    )
)]
pub async fn doc_conclude_council() {}

#[utoipa::path(
    post,
    path = "/api/guild/council/{id}/approve",
    operation_id = "approveCouncil",
    tag = "guild",
    params(("id" = Uuid, Path, description = "Council UUID")),
    request_body = ApproveCouncilRequest,
    responses(
        (status = 200, description = "Quests queued (source council) and minutes written to Reviews/Council/<date>-<slug>.md", body = ApproveCouncilResponse),
        (status = 409, description = "Not waiting for approval", body = ApiErrorBody)
    )
)]
pub async fn doc_approve_council() {}

#[utoipa::path(
    post,
    path = "/api/hermes/gateway/sessions/{id}/recruit",
    operation_id = "recruitFromGatewaySession",
    tag = "hermes",
    params(("id" = String, Path, description = "Gateway session id")),
    request_body = RecruitRequest,
    responses(
        (status = 200, description = "new_knight: a drafted knight (not saved); hand_to: the quest continuing the session", body = RecruitResponse),
        (status = 502, description = "The gateway could not draft a usable knight", body = ApiErrorBody)
    )
)]
pub async fn doc_recruit_from_gateway_session() {}

#[utoipa::path(
    post,
    path = "/api/hermes/gateway/runs/{run_id}/approval",
    operation_id = "approveGatewayRun",
    tag = "hermes",
    params(
        ("run_id" = String, Path, description = "Gateway run id (the run_id of a session chat stream)"),
        ("profile" = Option<String>, Query, description = "knight-<slug>: the run is on that champion's profile (default: the main profile)")
    ),
    request_body = RunApprovalRequest,
    responses(
        (status = 200, description = "The gateway's answer to the approval (once | session | always | deny)", body = Value),
        (status = 409, description = "The run has no pending approval", body = ApiErrorBody)
    )
)]
pub async fn doc_approve_gateway_run() {}

#[utoipa::path(
    post,
    path = "/api/hermes/gateway/runs/{run_id}/clarify",
    operation_id = "clarifyGatewayRun",
    tag = "hermes",
    params(
        ("run_id" = String, Path, description = "Gateway run id"),
        ("profile" = Option<String>, Query, description = "knight-<slug> for a champion's run")
    ),
    request_body = RunClarifyRequest,
    responses(
        (status = 200, description = "The gateway's answer", body = Value)
    )
)]
pub async fn doc_clarify_gateway_run() {}

#[utoipa::path(
    post,
    path = "/api/hermes/gateway/runs/{run_id}/stop",
    operation_id = "stopGatewayRun",
    tag = "hermes",
    params(
        ("run_id" = String, Path, description = "Gateway run id"),
        ("profile" = Option<String>, Query, description = "knight-<slug> for a champion's run")
    ),
    responses(
        (status = 200, description = "Stop requested (the gateway's answer, e.g. {status: stopping})", body = Value)
    )
)]
pub async fn doc_stop_gateway_run() {}

#[utoipa::path(
    get,
    path = "/api/hermes/gateway/sessions",
    operation_id = "listGatewaySessions",
    tag = "hermes",
    params(
        ("source" = Option<String>, Query, description = "Gateway source: api_server, cli, telegram, ..."),
        ("active_minutes" = Option<i64>, Query, description = "Only sessions active within N minutes"),
        ("limit" = Option<i64>, Query, description = "Page size (default 50, max 200)"),
        ("offset" = Option<i64>, Query, description = "Page offset"),
        ("include_archived" = Option<bool>, Query, description = "Include sessions archived in the app")
    ),
    responses(
        (status = 200, description = "Gateway sessions merged with app metadata", body = GatewaySessionList)
    )
)]
pub async fn doc_list_gateway_sessions() {}

#[utoipa::path(
    post,
    path = "/api/hermes/gateway/sessions",
    operation_id = "createGatewaySession",
    tag = "hermes",
    request_body = CreateGatewaySessionRequest,
    responses(
        (status = 201, description = "New gateway session", body = GatewaySessionView)
    )
)]
pub async fn doc_create_gateway_session() {}

#[utoipa::path(
    patch,
    path = "/api/hermes/gateway/sessions/{id}",
    operation_id = "updateGatewaySession",
    tag = "hermes",
    params(("id" = String, Path, description = "Gateway session id")),
    request_body = UpdateGatewaySessionRequest,
    responses(
        (status = 200, description = "Session after the update", body = GatewaySessionView)
    )
)]
pub async fn doc_update_gateway_session() {}

#[utoipa::path(
    delete,
    path = "/api/hermes/gateway/sessions/{id}",
    operation_id = "deleteGatewaySession",
    tag = "hermes",
    params(("id" = String, Path, description = "Gateway session id")),
    responses(
        (status = 200, description = "Deleted in the gateway and in the app metadata", body = Value)
    )
)]
pub async fn doc_delete_gateway_session() {}

#[utoipa::path(
    get,
    path = "/api/hermes/gateway/sessions/{id}/messages",
    operation_id = "listGatewaySessionMessages",
    tag = "hermes",
    params(
        ("id" = String, Path, description = "Gateway session id"),
        ("limit" = Option<i64>, Query, description = "Max messages (gateway default 500)"),
        ("offset" = Option<i64>, Query, description = "Offset"),
        ("order" = Option<String>, Query, description = "oldest | latest")
    ),
    responses(
        (status = 200, description = "The gateway's transcript page ({object, session_id, data, pagination})", body = Value)
    )
)]
pub async fn doc_list_gateway_session_messages() {}

#[utoipa::path(
    post,
    path = "/api/hermes/gateway/sessions/{id}/fork",
    operation_id = "forkGatewaySession",
    tag = "hermes",
    params(("id" = String, Path, description = "Gateway session id")),
    request_body = ForkGatewaySessionRequest,
    responses(
        (status = 201, description = "The fork", body = GatewaySessionView)
    )
)]
pub async fn doc_fork_gateway_session() {}

#[utoipa::path(
    post,
    path = "/api/hermes/gateway/sessions/{id}/chat/stream",
    operation_id = "streamGatewaySessionChat",
    tag = "hermes",
    params(("id" = String, Path, description = "Gateway session id")),
    request_body(content = Value, description = "{message, ...} forwarded to the gateway as is", content_type = "application/json"),
    responses(
        (status = 200, description = "The gateway's SSE as is: run.started, assistant.delta, tool.*, approval.request, assistant.completed, run.completed, done", content_type = "text/event-stream", body = String)
    )
)]
pub async fn doc_stream_gateway_session_chat() {}

#[utoipa::path(
    get,
    path = "/api/agents/{id}/triggers",
    operation_id = "listAgentTriggers",
    tag = "agents",
    params(
        ("id" = String, Path, description = "Knight UUID or slug")
    ),
    responses(
        (status = 200, description = "Triggers configured on Knight", body = Vec<AgentTrigger>)
    )
)]
pub async fn doc_list_agent_triggers() {}

#[utoipa::path(
    post,
    path = "/api/agents/{id}/triggers",
    operation_id = "createAgentTrigger",
    tag = "agents",
    params(
        ("id" = String, Path, description = "Knight UUID or slug")
    ),
    request_body = CreateAgentTriggerRequest,
    responses(
        (status = 201, description = "Created Knight trigger", body = AgentTrigger)
    )
)]
pub async fn doc_create_agent_trigger() {}

#[utoipa::path(
    put,
    path = "/api/agents/{id}/triggers/{tid}",
    operation_id = "updateAgentTrigger",
    tag = "agents",
    params(
        ("id" = String, Path, description = "Knight UUID or slug"),
        ("tid" = Uuid, Path, description = "Trigger UUID")
    ),
    request_body = UpdateAgentTriggerRequest,
    responses(
        (status = 200, description = "Updated Knight trigger", body = AgentTrigger)
    )
)]
pub async fn doc_update_agent_trigger() {}

#[utoipa::path(
    delete,
    path = "/api/agents/{id}/triggers/{tid}",
    operation_id = "deleteAgentTrigger",
    tag = "agents",
    params(
        ("id" = String, Path, description = "Knight UUID or slug"),
        ("tid" = Uuid, Path, description = "Trigger UUID")
    ),
    responses(
        (status = 200, description = "Deleted Knight trigger", body = Value)
    )
)]
pub async fn doc_delete_agent_trigger() {}

#[utoipa::path(
    get,
    path = "/api/vault/notes",
    operation_id = "listVaultNotes",
    tag = "vault",
    params(
        ("q" = Option<String>, Query, description = "Optional search query")
    ),
    responses(
        (status = 200, description = "Second Brain Markdown notes", body = Vec<VaultNoteSummary>)
    )
)]
pub async fn doc_list_vault_notes() {}

#[utoipa::path(
    get,
    path = "/api/vault/note",
    operation_id = "getVaultNote",
    tag = "vault",
    params(
        ("path" = String, Query, description = "Relative path inside Second Brain vault")
    ),
    responses(
        (status = 200, description = "Markdown note content", body = VaultNoteDetail)
    )
)]
pub async fn doc_get_vault_note() {}

#[utoipa::path(
    post,
    path = "/api/vault/distill",
    operation_id = "distillToVault",
    tag = "vault",
    request_body = DistillVaultRequest,
    responses(
        (status = 201, description = "Distilled Markdown note into Vault Inbox", body = DistillVaultResponse)
    )
)]
pub async fn doc_distill_to_vault() {}

#[utoipa::path(
    get,
    path = "/api/vault/tree",
    operation_id = "getVaultTree",
    tag = "vault",
    responses(
        (status = 200, description = "Second Brain Markdown directory tree and notes", body = Value)
    )
)]
pub async fn doc_get_vault_tree() {}

#[utoipa::path(
    get,
    path = "/api/vault/search",
    operation_id = "searchVaultNotes",
    tag = "vault",
    params(
        ("q" = Option<String>, Query, description = "Search query"),
        ("semantic" = Option<bool>, Query, description = "Enable pgvector semantic search")
    ),
    responses(
        (status = 200, description = "Matching Second Brain notes", body = Vec<VaultNoteSummary>)
    )
)]
pub async fn doc_search_vault() {}

#[utoipa::path(
    post,
    path = "/api/vault/reindex",
    operation_id = "reindexVault",
    tag = "vault",
    responses(
        (status = 200, description = "Re-indexed Second Brain Markdown notes", body = Value)
    )
)]
pub async fn doc_reindex_vault() {}

#[utoipa::path(
    get,
    path = "/api/companion/state",
    operation_id = "getCompanionState",
    tag = "companion",
    responses(
        (status = 200, description = "Frieren companion mood and active nudges", body = Value)
    )
)]
pub async fn doc_get_companion_state() {}

#[utoipa::path(
    get,
    path = "/api/companion/nudges",
    operation_id = "getCompanionNudges",
    tag = "companion",
    responses(
        (status = 200, description = "Proactive Frieren companion nudges", body = Vec<CompanionNudge>)
    )
)]
pub async fn doc_get_companion_nudges() {}

#[utoipa::path(
    post,
    path = "/api/companion/nudges/{id}/dismiss",
    operation_id = "dismissCompanionNudge",
    tag = "companion",
    params(
        ("id" = Uuid, Path, description = "Nudge UUID")
    ),
    responses(
        (status = 200, description = "Dismissed companion nudge", body = Value)
    )
)]
pub async fn doc_dismiss_companion_nudge() {}

#[utoipa::path(
    get,
    path = "/api/companion/phrases",
    operation_id = "listCompanionPhrases",
    tag = "companion",
    params(
        ("trigger_context" = Option<String>, Query, description = "Optional trigger context filter")
    ),
    responses(
        (status = 200, description = "Offline Frieren companion phrases", body = Vec<CompanionOfflinePhrase>)
    )
)]
pub async fn doc_list_companion_phrases() {}

#[utoipa::path(
    post,
    path = "/api/companion/phrases",
    operation_id = "createCompanionPhrase",
    tag = "companion",
    request_body = CreateCompanionPhraseRequest,
    responses(
        (status = 201, description = "Created companion offline phrase", body = CompanionOfflinePhrase)
    )
)]
pub async fn doc_create_companion_phrase() {}

#[utoipa::path(
    delete,
    path = "/api/companion/phrases/{id}",
    operation_id = "deleteCompanionPhrase",
    tag = "companion",
    params(
        ("id" = Uuid, Path, description = "Companion phrase UUID")
    ),
    responses(
        (status = 200, description = "Soft-deleted companion phrase", body = Value)
    )
)]
pub async fn doc_delete_companion_phrase() {}

// =============================================================================
// 6b. Top-bar Idle Game Assets
// =============================================================================

/// Raw PNG bytes (`image/png`).
#[derive(utoipa::ToSchema)]
#[schema(value_type = String, format = Binary)]
pub struct PngBytes(Vec<u8>);

#[utoipa::path(
    get,
    path = "/api/game/assets",
    operation_id = "listGameAssets",
    tag = "game",
    params(
        ("kind" = Option<GameAssetKind>, Query, description = "Only assets of this kind (monster)")
    ),
    responses(
        (status = 200, description = "Every game asset, enabled or not: built-ins first, then by name (PNG bytes at sheet_url)", body = Vec<GameAsset>),
        (status = 400, description = "Unknown kind", body = ApiErrorBody)
    )
)]
pub async fn doc_list_game_assets() {}

#[utoipa::path(
    post,
    path = "/api/game/assets",
    operation_id = "createGameAsset",
    tag = "game",
    request_body = CreateGameAssetRequest,
    responses(
        (status = 201, description = "Created user asset", body = GameAsset),
        (status = 400, description = "Invalid name, animations or sheet (PNG of 32x32 frames, 96 px tall, width a multiple of 32 px covering the longest animation, at most 32 frames, at most 256 KB)", body = ApiErrorBody)
    )
)]
pub async fn doc_create_game_asset() {}

#[utoipa::path(
    get,
    path = "/api/game/assets/{id}",
    operation_id = "getGameAsset",
    tag = "game",
    params(
        ("id" = Uuid, Path, description = "Game asset UUID")
    ),
    responses(
        (status = 200, description = "Game asset", body = GameAsset),
        (status = 404, description = "Unknown asset", body = ApiErrorBody)
    )
)]
pub async fn doc_get_game_asset() {}

#[utoipa::path(
    patch,
    path = "/api/game/assets/{id}",
    operation_id = "updateGameAsset",
    tag = "game",
    params(
        ("id" = Uuid, Path, description = "Game asset UUID")
    ),
    request_body = UpdateGameAssetRequest,
    responses(
        (status = 200, description = "Updated asset (a new sheet clears placeholder)", body = GameAsset),
        (status = 400, description = "Invalid name, animations or sheet", body = ApiErrorBody),
        (status = 404, description = "Unknown asset", body = ApiErrorBody)
    )
)]
pub async fn doc_update_game_asset() {}

#[utoipa::path(
    delete,
    path = "/api/game/assets/{id}",
    operation_id = "deleteGameAsset",
    tag = "game",
    params(
        ("id" = Uuid, Path, description = "Game asset UUID")
    ),
    responses(
        (status = 204, description = "Deleted"),
        (status = 404, description = "Unknown asset", body = ApiErrorBody),
        (status = 409, description = "Built-in assets can't be deleted (disable them or replace their art)", body = ApiErrorBody)
    )
)]
pub async fn doc_delete_game_asset() {}

#[utoipa::path(
    get,
    path = "/api/game/assets/{id}/sheet.png",
    operation_id = "getGameAssetSheet",
    tag = "game",
    params(
        ("id" = Uuid, Path, description = "Game asset UUID"),
        ("v" = Option<String>, Query, description = "Cache buster (updated_at, epoch milliseconds); ignored by the server")
    ),
    responses(
        (status = 200, description = "Sprite sheet PNG (Cache-Control: no-cache, ETag from updated_at)", content_type = "image/png", body = PngBytes),
        (status = 304, description = "Not modified (If-None-Match matched the ETag)"),
        (status = 404, description = "Unknown asset", body = ApiErrorBody)
    )
)]
pub async fn doc_get_game_asset_sheet() {}

#[utoipa::path(
    post,
    path = "/api/game/generate",
    operation_id = "generateGameImage",
    tag = "game",
    request_body = GenerateGameImageRequest,
    responses(
        (status = 200, description = "One image from the image model (NANOBANANA_MODEL): the reference creature, or the approved base in a pose (side view facing left, flat white background); remaining_today counts this process' generations left today", body = GenerateGameImageResponse),
        (status = 400, description = "Invalid step or pose, missing prompt/base image, text over 1000 characters, or an input image that isn't a PNG/JPEG of at most 4 MB", body = ApiErrorBody),
        (status = 429, description = "daily_limit: NANOBANANA_DAILY_LIMIT generations used today (Retry-After: seconds until 00:00 UTC)", body = ApiErrorBody),
        (status = 502, description = "upstream: the image provider failed or returned no image (the key is never in the message)", body = ApiErrorBody),
        (status = 503, description = "not_configured: NANOBANANA_API is unset", body = ApiErrorBody)
    )
)]
pub async fn doc_generate_game_image() {}

// =============================================================================
// 6c. Character Gallery (looks of guild knights and visitors)
// =============================================================================

#[utoipa::path(
    get,
    path = "/api/gallery",
    operation_id = "listGalleryAssets",
    tag = "gallery",
    params(
        ("kind" = Option<GalleryKind>, Query, description = "knight | visitor"),
        ("status" = Option<GalleryReviewStatus>, Query, description = "pending | approved | rejected | retired"),
        ("archetype" = Option<KnightArchetype>, Query, description = "Knight looks made for this archetype"),
        ("look" = Option<VisitorLook>, Query, description = "Visitor looks of this kind"),
        ("gender" = Option<KnightGender>, Query, description = "male | female")
    ),
    responses(
        (status = 200, description = "Looks: AI ones first (newest first), then the 18 built-in placeholders; sheets at sheet_url (288x384), portraits at portrait_url (96x96)", body = Vec<GalleryAsset>),
        (status = 400, description = "Unknown filter value", body = ApiErrorBody)
    )
)]
pub async fn doc_list_gallery_assets() {}

#[utoipa::path(
    get,
    path = "/api/gallery/{id}",
    operation_id = "getGalleryAsset",
    tag = "gallery",
    params(("id" = Uuid, Path, description = "Look (game asset) UUID")),
    responses(
        (status = 200, description = "The look and its raw AI images (sources)", body = GalleryAssetDetail),
        (status = 404, description = "Unknown look", body = ApiErrorBody)
    )
)]
pub async fn doc_get_gallery_asset() {}

#[utoipa::path(
    patch,
    path = "/api/gallery/{id}",
    operation_id = "updateGalleryAsset",
    tag = "gallery",
    params(("id" = Uuid, Path, description = "Look UUID")),
    request_body = UpdateGalleryAssetRequest,
    responses(
        (status = 200, description = "Renamed / retagged look", body = GalleryAssetDetail),
        (status = 400, description = "Name not 1-60 characters, more than 12 tags or a tag over 32 characters", body = ApiErrorBody),
        (status = 404, description = "Unknown look", body = ApiErrorBody)
    )
)]
pub async fn doc_update_gallery_asset() {}

#[utoipa::path(
    delete,
    path = "/api/gallery/{id}",
    operation_id = "deleteGalleryAsset",
    tag = "gallery",
    params(("id" = Uuid, Path, description = "Look UUID")),
    responses(
        (status = 204, description = "Deleted (with its raw images)"),
        (status = 404, description = "Unknown look", body = ApiErrorBody),
        (status = 409, description = "A built-in placeholder, still being generated, or worn by knights", body = ApiErrorBody)
    )
)]
pub async fn doc_delete_gallery_asset() {}

#[utoipa::path(
    get,
    path = "/api/gallery/{id}/portrait.png",
    operation_id = "getGalleryPortrait",
    tag = "gallery",
    params(
        ("id" = Uuid, Path, description = "Look UUID"),
        ("v" = Option<String>, Query, description = "Cache buster (updated_at, epoch milliseconds); ignored by the server")
    ),
    responses(
        (status = 200, description = "96x96 portrait PNG (Cache-Control: no-cache, ETag)", content_type = "image/png", body = PngBytes),
        (status = 304, description = "Not modified"),
        (status = 404, description = "Unknown look or no portrait yet", body = ApiErrorBody)
    )
)]
pub async fn doc_get_gallery_portrait() {}

#[utoipa::path(
    get,
    path = "/api/gallery/{id}/sources/{file}",
    operation_id = "getGallerySource",
    tag = "gallery",
    params(
        ("id" = Uuid, Path, description = "Look UUID"),
        ("file" = String, Path, description = "reference.png, portrait.png or pose:<name>.png")
    ),
    responses(
        (status = 200, description = "A raw AI image as the model returned it (usually PNG)", content_type = "image/png", body = PngBytes),
        (status = 304, description = "Not modified"),
        (status = 404, description = "Unknown look or image", body = ApiErrorBody)
    )
)]
pub async fn doc_get_gallery_source() {}

#[utoipa::path(
    post,
    path = "/api/gallery/{id}/approve",
    operation_id = "approveGalleryAsset",
    tag = "gallery",
    params(("id" = Uuid, Path, description = "Look UUID")),
    responses(
        (status = 200, description = "Approved (a look generated for a knight now dresses that knight)", body = GalleryAssetDetail),
        (status = 404, description = "Unknown look", body = ApiErrorBody),
        (status = 409, description = "Still being generated", body = ApiErrorBody)
    )
)]
pub async fn doc_approve_gallery_asset() {}

#[utoipa::path(
    post,
    path = "/api/gallery/{id}/reject",
    operation_id = "rejectGalleryAsset",
    tag = "gallery",
    params(("id" = Uuid, Path, description = "Look UUID")),
    responses(
        (status = 200, description = "Rejected", body = GalleryAssetDetail),
        (status = 409, description = "Still being generated", body = ApiErrorBody)
    )
)]
pub async fn doc_reject_gallery_asset() {}

#[utoipa::path(
    post,
    path = "/api/gallery/{id}/retire",
    operation_id = "retireGalleryAsset",
    tag = "gallery",
    params(("id" = Uuid, Path, description = "Look UUID")),
    responses(
        (status = 200, description = "Retired (no longer worn or offered; approve brings it back)", body = GalleryAssetDetail),
        (status = 409, description = "Still being generated", body = ApiErrorBody)
    )
)]
pub async fn doc_retire_gallery_asset() {}

#[utoipa::path(
    post,
    path = "/api/gallery/{id}/poses/{pose}/regenerate",
    operation_id = "regenerateGalleryPose",
    tag = "gallery",
    params(
        ("id" = Uuid, Path, description = "Look UUID"),
        ("pose" = String, Path, description = "portrait, walk_se, walk_ne, work, kneel, sleep or victory")
    ),
    request_body(content = RegenerateGalleryPoseRequest, description = "Optional extra direction"),
    responses(
        (status = 200, description = "Redrawn from the reference, re-pixelated and saved (one pose generation used; past the allowance one credit buys 16 more)", body = GalleryAssetDetail),
        (status = 400, description = "Unknown pose or notes over 500 characters", body = ApiErrorBody),
        (status = 402, description = "insufficient_credits: the allowance is used up and there is no credit left", body = ApiErrorBody),
        (status = 409, description = "A built-in placeholder, no reference image, or still being generated", body = ApiErrorBody),
        (status = 422, description = "The new image could not be pixelated (the look is unchanged)", body = ApiErrorBody),
        (status = 429, description = "daily_limit: NANOBANANA_DAILY_LIMIT reached (Retry-After)", body = ApiErrorBody),
        (status = 502, description = "upstream: the image provider failed", body = ApiErrorBody),
        (status = 503, description = "not_configured: NANOBANANA_API is unset", body = ApiErrorBody)
    )
)]
pub async fn doc_regenerate_gallery_pose() {}

#[utoipa::path(
    post,
    path = "/api/gallery/{id}/repixelate",
    operation_id = "repixelateGalleryAsset",
    tag = "gallery",
    params(("id" = Uuid, Path, description = "Look UUID")),
    request_body = RepixelateGalleryRequest,
    responses(
        (status = 200, description = "The sheet and portrait from the raw images with these settings (data URLs); saved unless dry_run", body = RepixelateGalleryResponse),
        (status = 409, description = "No raw AI images (built-in placeholders) or still being generated", body = ApiErrorBody),
        (status = 422, description = "The reference can't be cut out with these settings", body = ApiErrorBody)
    )
)]
pub async fn doc_repixelate_gallery_asset() {}

#[utoipa::path(
    get,
    path = "/api/gallery/credits",
    operation_id = "getGalleryCredits",
    tag = "gallery",
    responses(
        (status = 200, description = "Balance, the last 100 changes, and the image model's daily limit", body = GalleryCredits)
    )
)]
pub async fn doc_get_gallery_credits() {}

#[utoipa::path(
    post,
    path = "/api/gallery/credits",
    operation_id = "addGalleryCredits",
    tag = "gallery",
    request_body = AddGalleryCreditsRequest,
    responses(
        (status = 200, description = "Credits added (1 credit = 1 character with 16 pose generations)", body = GalleryCredits),
        (status = 400, description = "add must be 1-1000", body = ApiErrorBody)
    )
)]
pub async fn doc_add_gallery_credits() {}

#[utoipa::path(
    get,
    path = "/api/gallery/jobs",
    operation_id = "listGalleryJobs",
    tag = "gallery",
    params(("status" = Option<GalleryJobStatus>, Query, description = "queued | running | done | failed | cancelled")),
    responses(
        (status = 200, description = "Open jobs first, then the newest (at most 100); live updates arrive as gallery_job_updated events on /api/events/stream", body = Vec<GalleryJob>)
    )
)]
pub async fn doc_list_gallery_jobs() {}

#[utoipa::path(
    post,
    path = "/api/gallery/jobs",
    operation_id = "createGalleryJobs",
    tag = "gallery",
    request_body = CreateGalleryJobsRequest,
    responses(
        (status = 201, description = "One queued job per character, one credit reserved each (refunded if the job fails or is cancelled)", body = CreateGalleryJobsResponse),
        (status = 400, description = "Invalid count, kind / archetype / look mix, crest colour or style notes", body = ApiErrorBody),
        (status = 402, description = "insufficient_credits", body = ApiErrorBody),
        (status = 404, description = "Unknown assign_to_agent_id", body = ApiErrorBody),
        (status = 503, description = "not_configured: NANOBANANA_API is unset", body = ApiErrorBody)
    )
)]
pub async fn doc_create_gallery_jobs() {}

#[utoipa::path(
    get,
    path = "/api/gallery/jobs/{id}",
    operation_id = "getGalleryJob",
    tag = "gallery",
    params(("id" = Uuid, Path, description = "Job UUID")),
    responses(
        (status = 200, description = "The job", body = GalleryJob),
        (status = 404, description = "Unknown job", body = ApiErrorBody)
    )
)]
pub async fn doc_get_gallery_job() {}

#[utoipa::path(
    delete,
    path = "/api/gallery/jobs/{id}",
    operation_id = "cancelGalleryJob",
    tag = "gallery",
    params(("id" = Uuid, Path, description = "Job UUID")),
    responses(
        (status = 200, description = "Cancelled (its credit is refunded)", body = GalleryJob),
        (status = 404, description = "Unknown job", body = ApiErrorBody),
        (status = 409, description = "Only queued jobs can be cancelled", body = ApiErrorBody)
    )
)]
pub async fn doc_cancel_gallery_job() {}

#[utoipa::path(
    post,
    path = "/api/agents/{id}/look",
    operation_id = "setAgentLook",
    tag = "gallery",
    params(("id" = String, Path, description = "Knight UUID or slug")),
    request_body = SetAgentLookRequest,
    responses(
        (status = 200, description = "The knight wears the look (sprite_asset_id and portrait_asset_id); null asset_id restores its placeholder", body = AgentWithTelemetry),
        (status = 400, description = "A visitor look", body = ApiErrorBody),
        (status = 404, description = "Unknown knight or look", body = ApiErrorBody),
        (status = 409, description = "The look is not approved", body = ApiErrorBody)
    )
)]
pub async fn doc_set_agent_look() {}

// =============================================================================
// 7. Todos, Projects & Focus Timer (F13)
// =============================================================================

#[utoipa::path(
    get,
    path = "/api/projects",
    operation_id = "listProjects",
    tag = "todos",
    responses(
        (status = 200, description = "Projects list", body = Vec<Project>)
    )
)]
pub async fn doc_list_projects() {}

#[utoipa::path(
    post,
    path = "/api/projects",
    operation_id = "createProject",
    tag = "todos",
    request_body = CreateProjectRequest,
    responses(
        (status = 201, description = "Created project", body = Project)
    )
)]
pub async fn doc_create_project() {}

#[utoipa::path(
    get,
    path = "/api/projects/{id}",
    operation_id = "getProject",
    tag = "todos",
    params(
        ("id" = Uuid, Path, description = "Project UUID")
    ),
    responses(
        (status = 200, description = "Project detail", body = Project)
    )
)]
pub async fn doc_get_project() {}

#[utoipa::path(
    put,
    path = "/api/projects/{id}",
    operation_id = "updateProject",
    tag = "todos",
    params(
        ("id" = Uuid, Path, description = "Project UUID")
    ),
    request_body = UpdateProjectRequest,
    responses(
        (status = 200, description = "Updated project", body = Project)
    )
)]
pub async fn doc_update_project() {}

#[utoipa::path(
    delete,
    path = "/api/projects/{id}",
    operation_id = "deleteProject",
    tag = "todos",
    params(
        ("id" = Uuid, Path, description = "Project UUID")
    ),
    responses(
        (status = 200, description = "Soft-deleted project", body = Value)
    )
)]
pub async fn doc_delete_project() {}

#[utoipa::path(
    get,
    path = "/api/tasks",
    operation_id = "listTasks",
    tag = "todos",
    params(
        ("status" = Option<String>, Query, description = "Filter by TaskStatus"),
        ("priority" = Option<String>, Query, description = "Filter by TaskPriority"),
        ("project_id" = Option<Uuid>, Query, description = "Filter by project UUID"),
        ("goal_id" = Option<Uuid>, Query, description = "Filter by goal UUID"),
        ("course_id" = Option<Uuid>, Query, description = "Filter by course UUID"),
        ("tag" = Option<String>, Query, description = "Filter by tag"),
        ("search" = Option<String>, Query, description = "Search title/description")
    ),
    responses(
        (status = 200, description = "Tasks list", body = Vec<Task>)
    )
)]
pub async fn doc_list_tasks() {}

#[utoipa::path(
    post,
    path = "/api/tasks",
    operation_id = "createTask",
    tag = "todos",
    request_body = CreateTaskRequest,
    responses(
        (status = 201, description = "Created task", body = Task)
    )
)]
pub async fn doc_create_task() {}

#[utoipa::path(
    post,
    path = "/api/tasks/parse",
    operation_id = "parseQuickCaptureTask",
    tag = "todos",
    request_body = QuickCaptureParseRequest,
    responses(
        (status = 200, description = "Parsed quick-capture tokens", body = QuickCaptureParsed)
    )
)]
pub async fn doc_parse_task() {}

#[utoipa::path(
    post,
    path = "/api/tasks/bulk",
    operation_id = "bulkUpdateTasks",
    tag = "todos",
    request_body = BulkUpdateTasksRequest,
    responses(
        (status = 200, description = "Bulk update result", body = Value)
    )
)]
pub async fn doc_bulk_update_tasks() {}

#[utoipa::path(
    get,
    path = "/api/tasks/flow",
    operation_id = "getTaskFlowGraph",
    tag = "todos",
    params(
        ("project_id" = Option<Uuid>, Query, description = "Optional project UUID filter")
    ),
    responses(
        (status = 200, description = "DAG dependency graph with critical path", body = ProjectFlowTopologyResponse)
    )
)]
pub async fn doc_get_task_flow() {}

#[utoipa::path(
    get,
    path = "/api/tasks/capacity",
    operation_id = "getTodayCapacity",
    tag = "todos",
    params(
        ("cap_minutes" = Option<i32>, Query, description = "Optional capacity cap in minutes (default 360)")
    ),
    responses(
        (status = 200, description = "Today's 6h capacity gauge", body = TodayCapacityMeter)
    )
)]
pub async fn doc_get_task_capacity() {}

#[utoipa::path(
    get,
    path = "/api/tasks/{id}",
    operation_id = "getTask",
    tag = "todos",
    params(
        ("id" = Uuid, Path, description = "Task UUID")
    ),
    responses(
        (status = 200, description = "Task detail", body = Task)
    )
)]
pub async fn doc_get_task() {}

#[utoipa::path(
    put,
    path = "/api/tasks/{id}",
    operation_id = "updateTask",
    tag = "todos",
    params(
        ("id" = Uuid, Path, description = "Task UUID")
    ),
    request_body = UpdateTaskRequest,
    responses(
        (status = 200, description = "Updated task", body = Task)
    )
)]
pub async fn doc_update_task() {}

#[utoipa::path(
    delete,
    path = "/api/tasks/{id}",
    operation_id = "deleteTask",
    tag = "todos",
    params(
        ("id" = Uuid, Path, description = "Task UUID")
    ),
    responses(
        (status = 200, description = "Soft-deleted task", body = Value)
    )
)]
pub async fn doc_delete_task() {}

#[utoipa::path(
    patch,
    path = "/api/tasks/{id}/status",
    operation_id = "patchTaskStatus",
    tag = "todos",
    params(
        ("id" = Uuid, Path, description = "Task UUID")
    ),
    request_body = UpdateTaskStatusRequest,
    responses(
        (status = 200, description = "Updated task status", body = Task)
    )
)]
pub async fn doc_patch_task_status() {}

#[utoipa::path(
    post,
    path = "/api/tasks/{id}/complete",
    operation_id = "completeTask",
    tag = "todos",
    params(
        ("id" = Uuid, Path, description = "Task UUID")
    ),
    responses(
        (status = 200, description = "Completed task (spawning next recurring instance if configured)", body = Task)
    )
)]
pub async fn doc_complete_task() {}

#[utoipa::path(
    get,
    path = "/api/time/timer",
    operation_id = "getActiveTimer",
    tag = "todos",
    responses(
        (status = 200, description = "Active focus timer state", body = ActiveTimerResponse)
    )
)]
pub async fn doc_get_active_timer() {}

#[utoipa::path(
    get,
    path = "/api/time-sessions/active",
    operation_id = "getActiveTimeSession",
    tag = "todos",
    responses(
        (status = 200, description = "Active focus timer state", body = ActiveTimerResponse)
    )
)]
pub async fn doc_get_time_sessions_active() {}

#[utoipa::path(
    post,
    path = "/api/time/timer/start",
    operation_id = "startTimer",
    tag = "todos",
    request_body = StartTimerRequest,
    responses(
        (status = 200, description = "Started focus timer session", body = ActiveTimerResponse)
    )
)]
pub async fn doc_start_timer() {}

#[utoipa::path(
    post,
    path = "/api/time/timer/stop",
    operation_id = "stopTimer",
    tag = "todos",
    request_body = StopTimerRequest,
    responses(
        (status = 200, description = "Stopped focus timer session and rolled up seconds", body = TimeSession)
    )
)]
pub async fn doc_stop_timer() {}

#[utoipa::path(
    post,
    path = "/api/time/timer/discard",
    operation_id = "discardTimer",
    tag = "todos",
    responses(
        (status = 200, description = "Discarded active focus timer", body = ActiveTimerResponse)
    )
)]
pub async fn doc_discard_timer() {}

#[utoipa::path(
    get,
    path = "/api/time/sessions",
    operation_id = "listTimeSessions",
    tag = "todos",
    params(
        ("task_id" = Option<Uuid>, Query, description = "Optional task UUID filter"),
        ("limit" = Option<i64>, Query, description = "Maximum sessions to return")
    ),
    responses(
        (status = 200, description = "Focus time sessions", body = Vec<TimeSession>)
    )
)]
pub async fn doc_list_time_sessions() {}

#[utoipa::path(
    post,
    path = "/api/time/sessions",
    operation_id = "createTimeSession",
    tag = "todos",
    request_body = CreateTimeSessionRequest,
    responses(
        (status = 201, description = "Logged manual focus time session", body = TimeSession)
    )
)]
pub async fn doc_create_time_session() {}

#[utoipa::path(
    delete,
    path = "/api/time/sessions/{id}",
    operation_id = "deleteTimeSession",
    tag = "todos",
    params(
        ("id" = Uuid, Path, description = "Time session UUID")
    ),
    responses(
        (status = 200, description = "Deleted time session", body = Value)
    )
)]
pub async fn doc_delete_time_session() {}

#[utoipa::path(
    get,
    path = "/api/time/stats",
    operation_id = "getTimeStats",
    tag = "todos",
    responses(
        (status = 200, description = "Focus time statistics by category and day", body = TimeStatsResponse)
    )
)]
pub async fn doc_get_time_stats() {}

// =============================================================================
// 8. Routines, Habit Engine, Ideal Week & Weekly Review (F14)
// =============================================================================

#[utoipa::path(
    get,
    path = "/api/routines",
    operation_id = "listRoutines",
    tag = "routines",
    params(
        ("day_profile" = Option<String>, Query, description = "Filter by DayProfile"),
        ("date" = Option<String>, Query, description = "Target log date (YYYY-MM-DD)")
    ),
    responses(
        (status = 200, description = "Routine stacks with habits, streaks, and logs", body = Vec<RoutineStackWithItems>)
    )
)]
pub async fn doc_list_routines() {}

#[utoipa::path(
    post,
    path = "/api/routines",
    operation_id = "createRoutine",
    tag = "routines",
    request_body = CreateRoutineRequest,
    responses(
        (status = 201, description = "Created routine stack", body = RoutineStackWithItems)
    )
)]
pub async fn doc_create_routine() {}

#[utoipa::path(
    get,
    path = "/api/routines/analytics",
    operation_id = "getRoutinesAnalytics",
    tag = "routines",
    responses(
        (status = 200, description = "365-day heatmap, streaks, and recovery analytics", body = RoutineAnalyticsResponse)
    )
)]
pub async fn doc_get_routines_analytics() {}

#[utoipa::path(
    get,
    path = "/api/ideal-week",
    operation_id = "getIdealWeek",
    tag = "routines",
    responses(
        (status = 200, description = "Ideal Week blocks and actual vs planned adherence", body = IdealWeekResponse)
    )
)]
pub async fn doc_get_ideal_week() {}

#[utoipa::path(
    put,
    path = "/api/ideal-week",
    operation_id = "replaceIdealWeek",
    tag = "routines",
    request_body = UpsertIdealWeekRequest,
    responses(
        (status = 200, description = "Updated Ideal Week template", body = IdealWeekResponse)
    )
)]
pub async fn doc_replace_ideal_week() {}

#[utoipa::path(
    get,
    path = "/api/routines/ideal-week",
    operation_id = "getRoutinesIdealWeek",
    tag = "routines",
    responses(
        (status = 200, description = "Ideal Week blocks and actual vs planned adherence", body = IdealWeekResponse)
    )
)]
pub async fn doc_get_routines_ideal_week() {}

#[utoipa::path(
    post,
    path = "/api/routines/day-profile",
    operation_id = "setDayProfile",
    tag = "routines",
    request_body = Value,
    responses(
        (status = 200, description = "Updated active day profile", body = DailyCheckin)
    )
)]
pub async fn doc_set_day_profile() {}

#[utoipa::path(
    post,
    path = "/api/routines/logs",
    operation_id = "logRoutineItem",
    tag = "routines",
    request_body = LogRoutineItemRequest,
    responses(
        (status = 200, description = "Logged habit completion or skip", body = RoutineLog)
    )
)]
pub async fn doc_log_routine_item() {}

#[utoipa::path(
    get,
    path = "/api/routines/checkins/{date}",
    operation_id = "getDailyCheckin",
    tag = "routines",
    params(
        ("date" = String, Path, description = "Date (YYYY-MM-DD)")
    ),
    responses(
        (status = 200, description = "Daily bio/mood/energy check-in", body = DailyCheckin)
    )
)]
pub async fn doc_get_daily_checkin() {}

#[utoipa::path(
    put,
    path = "/api/routines/checkins/{date}",
    operation_id = "upsertDailyCheckin",
    tag = "routines",
    params(
        ("date" = String, Path, description = "Date (YYYY-MM-DD)")
    ),
    request_body = UpsertDailyCheckinRequest,
    responses(
        (status = 200, description = "Upserted daily check-in", body = DailyCheckin)
    )
)]
pub async fn doc_upsert_daily_checkin() {}

#[utoipa::path(
    get,
    path = "/api/weekly-review/summary",
    operation_id = "getWeeklyReviewSummary",
    tag = "routines",
    params(
        ("week" = Option<String>, Query, description = "ISO week (YYYY-Www) or date")
    ),
    responses(
        (status = 200, description = "Weekly Review summary and Markdown export", body = WeeklyReviewSummaryResponse)
    )
)]
pub async fn doc_get_weekly_review() {}

#[utoipa::path(
    get,
    path = "/api/reviews/weekly",
    operation_id = "getReviewsWeekly",
    tag = "routines",
    params(
        ("week" = Option<String>, Query, description = "ISO week (YYYY-Www) or date")
    ),
    responses(
        (status = 200, description = "Weekly Review summary and Markdown export", body = WeeklyReviewSummaryResponse)
    )
)]
pub async fn doc_get_reviews_weekly() {}

#[utoipa::path(
    get,
    path = "/api/reviews/{week_key}",
    operation_id = "getWeeklyReviewByKey",
    tag = "routines",
    params(
        ("week_key" = String, Path, description = "ISO week (YYYY-Www) or date")
    ),
    responses(
        (status = 200, description = "Weekly Review summary and saved reflections", body = WeeklyReviewSummaryResponse)
    )
)]
pub async fn doc_get_review_by_week() {}

#[utoipa::path(
    put,
    path = "/api/reviews/{week_key}",
    operation_id = "upsertWeeklyReviewByKey",
    tag = "routines",
    params(
        ("week_key" = String, Path, description = "ISO week (YYYY-Www) or date")
    ),
    request_body = Value,
    responses(
        (status = 200, description = "Upserted Weekly Review and exported Vault Markdown note", body = WeeklyReviewSummaryResponse)
    )
)]
pub async fn doc_upsert_review_by_week() {}

#[utoipa::path(
    get,
    path = "/api/routines/{id}",
    operation_id = "getRoutine",
    tag = "routines",
    params(
        ("id" = Uuid, Path, description = "Routine UUID")
    ),
    responses(
        (status = 200, description = "Routine stack with items", body = RoutineStackWithItems)
    )
)]
pub async fn doc_get_routine() {}

#[utoipa::path(
    put,
    path = "/api/routines/{id}",
    operation_id = "updateRoutine",
    tag = "routines",
    params(
        ("id" = Uuid, Path, description = "Routine UUID")
    ),
    request_body = UpdateRoutineRequest,
    responses(
        (status = 200, description = "Updated routine stack", body = RoutineStackWithItems)
    )
)]
pub async fn doc_update_routine() {}

#[utoipa::path(
    delete,
    path = "/api/routines/{id}",
    operation_id = "deleteRoutine",
    tag = "routines",
    params(
        ("id" = Uuid, Path, description = "Routine UUID")
    ),
    responses(
        (status = 200, description = "Soft-deleted routine stack", body = Value)
    )
)]
pub async fn doc_delete_routine() {}

#[utoipa::path(
    post,
    path = "/api/routines/{id}/items",
    operation_id = "createRoutineItem",
    tag = "routines",
    params(
        ("id" = Uuid, Path, description = "Routine UUID")
    ),
    request_body = CreateRoutineItemRequest,
    responses(
        (status = 201, description = "Created habit item", body = RoutineItem)
    )
)]
pub async fn doc_create_routine_item() {}

#[utoipa::path(
    put,
    path = "/api/routines/items/{item_id}",
    operation_id = "updateRoutineItem",
    tag = "routines",
    params(
        ("item_id" = Uuid, Path, description = "Routine item UUID")
    ),
    request_body = UpdateRoutineItemRequest,
    responses(
        (status = 200, description = "Updated habit item", body = RoutineItem)
    )
)]
pub async fn doc_update_routine_item() {}

#[utoipa::path(
    delete,
    path = "/api/routines/items/{item_id}",
    operation_id = "deleteRoutineItem",
    tag = "routines",
    params(
        ("item_id" = Uuid, Path, description = "Routine item UUID")
    ),
    responses(
        (status = 200, description = "Soft-deleted habit item", body = Value)
    )
)]
pub async fn doc_delete_routine_item() {}

// =============================================================================
// 9. Goals, OKRs & Q1–Q4 Yearly Blueprint (F15)
// =============================================================================

#[utoipa::path(
    get,
    path = "/api/goals/cycles",
    operation_id = "listYearlyCycles",
    tag = "goals",
    responses(
        (status = 200, description = "Yearly cycles", body = Vec<YearlyCycle>)
    )
)]
pub async fn doc_list_yearly_cycles() {}

#[utoipa::path(
    post,
    path = "/api/goals/cycles",
    operation_id = "upsertYearlyCycle",
    tag = "goals",
    request_body = UpsertYearlyCycleRequest,
    responses(
        (status = 200, description = "Upserted yearly cycle", body = YearlyCycle)
    )
)]
pub async fn doc_upsert_yearly_cycle() {}

#[utoipa::path(
    get,
    path = "/api/goals/cycles/{year}",
    operation_id = "getYearlyCycle",
    tag = "goals",
    params(
        ("year" = i32, Path, description = "Cycle year (e.g. 2026)")
    ),
    responses(
        (status = 200, description = "Yearly cycle detail", body = YearlyCycle)
    )
)]
pub async fn doc_get_yearly_cycle() {}

#[utoipa::path(
    get,
    path = "/api/goals",
    operation_id = "listGoals",
    tag = "goals",
    params(
        ("year" = Option<i32>, Query, description = "Filter by year"),
        ("pillar" = Option<String>, Query, description = "Filter by GoalPillar"),
        ("status" = Option<String>, Query, description = "Filter by GoalStatus")
    ),
    responses(
        (status = 200, description = "Goals with Key Results and pace drift", body = Vec<GoalWithDetails>)
    )
)]
pub async fn doc_list_goals() {}

#[utoipa::path(
    post,
    path = "/api/goals",
    operation_id = "createGoal",
    tag = "goals",
    request_body = CreateGoalRequest,
    responses(
        (status = 201, description = "Created goal", body = GoalWithDetails)
    )
)]
pub async fn doc_create_goal() {}

#[utoipa::path(
    get,
    path = "/api/goals/blueprint",
    operation_id = "getGoalBlueprint",
    tag = "goals",
    params(
        ("year" = Option<i32>, Query, description = "Blueprint year (default 2026)")
    ),
    responses(
        (status = 200, description = "Q1–Q4 Yearly Blueprint graph", body = BlueprintLayoutResponse)
    )
)]
pub async fn doc_get_goal_blueprint() {}

#[utoipa::path(
    get,
    path = "/api/goals/pace-drift",
    operation_id = "getGoalsPaceDrift",
    tag = "goals",
    params(
        ("year" = Option<i32>, Query, description = "Optional year filter")
    ),
    responses(
        (status = 200, description = "Goals pace drift report", body = Vec<GoalWithDetails>)
    )
)]
pub async fn doc_get_goals_pace_drift() {}

#[utoipa::path(
    get,
    path = "/api/goals/{id}",
    operation_id = "getGoal",
    tag = "goals",
    params(
        ("id" = Uuid, Path, description = "Goal UUID")
    ),
    responses(
        (status = 200, description = "Goal with Key Results, check-ins, and linked items", body = GoalWithDetails)
    )
)]
pub async fn doc_get_goal() {}

#[utoipa::path(
    put,
    path = "/api/goals/{id}",
    operation_id = "updateGoal",
    tag = "goals",
    params(
        ("id" = Uuid, Path, description = "Goal UUID")
    ),
    request_body = UpdateGoalRequest,
    responses(
        (status = 200, description = "Updated goal", body = GoalWithDetails)
    )
)]
pub async fn doc_update_goal() {}

#[utoipa::path(
    delete,
    path = "/api/goals/{id}",
    operation_id = "deleteGoal",
    tag = "goals",
    params(
        ("id" = Uuid, Path, description = "Goal UUID")
    ),
    responses(
        (status = 200, description = "Deleted goal", body = Value)
    )
)]
pub async fn doc_delete_goal() {}

#[utoipa::path(
    patch,
    path = "/api/goals/{id}/blueprint-pos",
    operation_id = "updateGoalBlueprintPos",
    tag = "goals",
    params(
        ("id" = Uuid, Path, description = "Goal UUID")
    ),
    request_body = UpdateGoalBlueprintPosRequest,
    responses(
        (status = 200, description = "Updated goal blueprint coordinates", body = GoalWithDetails)
    )
)]
pub async fn doc_update_goal_blueprint_pos() {}

#[utoipa::path(
    post,
    path = "/api/goals/{id}/key-results",
    operation_id = "createKeyResult",
    tag = "goals",
    params(
        ("id" = Uuid, Path, description = "Goal UUID")
    ),
    request_body = CreateKeyResultRequest,
    responses(
        (status = 201, description = "Created Key Result and recalculated goal progress", body = GoalKeyResult)
    )
)]
pub async fn doc_create_key_result() {}

#[utoipa::path(
    put,
    path = "/api/goals/key-results/{kr_id}",
    operation_id = "updateKeyResult",
    tag = "goals",
    params(
        ("kr_id" = Uuid, Path, description = "Key Result UUID")
    ),
    request_body = UpdateKeyResultRequest,
    responses(
        (status = 200, description = "Updated Key Result and recalculated goal progress", body = GoalKeyResult)
    )
)]
pub async fn doc_update_key_result() {}

#[utoipa::path(
    delete,
    path = "/api/goals/key-results/{kr_id}",
    operation_id = "deleteKeyResult",
    tag = "goals",
    params(
        ("kr_id" = Uuid, Path, description = "Key Result UUID")
    ),
    responses(
        (status = 200, description = "Deleted Key Result", body = Value)
    )
)]
pub async fn doc_delete_key_result() {}

#[utoipa::path(
    get,
    path = "/api/goals/{id}/checkins",
    operation_id = "listGoalCheckins",
    tag = "goals",
    params(
        ("id" = Uuid, Path, description = "Goal UUID")
    ),
    responses(
        (status = 200, description = "Goal confidence check-ins", body = Vec<GoalCheckin>)
    )
)]
pub async fn doc_list_goal_checkins() {}

#[utoipa::path(
    post,
    path = "/api/goals/{id}/checkins",
    operation_id = "createGoalCheckin",
    tag = "goals",
    params(
        ("id" = Uuid, Path, description = "Goal UUID")
    ),
    request_body = CreateGoalCheckinRequest,
    responses(
        (status = 201, description = "Logged goal confidence check-in", body = GoalCheckin)
    )
)]
pub async fn doc_create_goal_checkin() {}

// =============================================================================
// 10. Courses, Syllabus, Read-Only YouTube Import & Spaced Repetition (F16)
// =============================================================================

#[utoipa::path(
    get,
    path = "/api/courses",
    operation_id = "listCourses",
    tag = "courses",
    params(
        ("status" = Option<String>, Query, description = "Filter by CourseStatus"),
        ("provider" = Option<String>, Query, description = "Filter by CourseProvider"),
        ("goal_id" = Option<Uuid>, Query, description = "Filter by linked Goal UUID")
    ),
    responses(
        (status = 200, description = "Courses list", body = Vec<Course>)
    )
)]
pub async fn doc_list_courses() {}

#[utoipa::path(
    post,
    path = "/api/courses",
    operation_id = "createCourse",
    tag = "courses",
    request_body = CreateCourseRequest,
    responses(
        (status = 201, description = "Created course", body = CourseSyllabusResponse)
    )
)]
pub async fn doc_create_course() {}

#[utoipa::path(
    get,
    path = "/api/courses/youtube-playlists",
    operation_id = "listYoutubePlaylists",
    tag = "courses",
    responses(
        (status = 200, description = "Playlists discovered from read-only youtube-lists.sqlite", body = YoutubePlaylistsResponse)
    )
)]
pub async fn doc_list_youtube_playlists() {}

#[utoipa::path(
    get,
    path = "/api/courses/youtube/playlists",
    operation_id = "listYoutubePlaylistsNested",
    tag = "courses",
    responses(
        (status = 200, description = "Playlists discovered from read-only youtube-lists.sqlite", body = YoutubePlaylistsResponse)
    )
)]
pub async fn doc_list_youtube_playlists_nested() {}

#[utoipa::path(
    post,
    path = "/api/courses/import-youtube",
    operation_id = "importYoutubePlaylist",
    tag = "courses",
    request_body = ImportYoutubePlaylistRequest,
    responses(
        (status = 201, description = "Imported YouTube playlist as course", body = CourseSyllabusResponse)
    )
)]
pub async fn doc_import_youtube_playlist() {}

#[utoipa::path(
    post,
    path = "/api/courses/youtube/import",
    operation_id = "importYoutubePlaylistNested",
    tag = "courses",
    request_body = ImportYoutubePlaylistRequest,
    responses(
        (status = 201, description = "Imported YouTube playlist as course", body = CourseSyllabusResponse)
    )
)]
pub async fn doc_import_youtube_playlist_nested() {}

#[utoipa::path(
    get,
    path = "/api/courses/spaced-reviews/due",
    operation_id = "listDueSpacedReviews",
    tag = "courses",
    responses(
        (status = 200, description = "Lessons due for 1d/7d/30d spaced repetition review", body = Vec<SpacedReviewDueItem>)
    )
)]
pub async fn doc_list_due_reviews() {}

#[utoipa::path(
    get,
    path = "/api/courses/reviews/due",
    operation_id = "listDueCourseReviews",
    tag = "courses",
    responses(
        (status = 200, description = "Lessons due for 1d/7d/30d spaced repetition review", body = Vec<SpacedReviewDueItem>)
    )
)]
pub async fn doc_list_due_course_reviews() {}

#[utoipa::path(
    post,
    path = "/api/courses/lessons/{lesson_id}/review",
    operation_id = "completeLessonReview",
    tag = "courses",
    params(
        ("lesson_id" = Uuid, Path, description = "Lesson UUID")
    ),
    request_body = ReviewLessonRequest,
    responses(
        (status = 200, description = "Advanced spaced repetition stage", body = CourseLesson)
    )
)]
pub async fn doc_complete_lesson_review() {}

#[utoipa::path(
    get,
    path = "/api/courses/{id}",
    operation_id = "getCourse",
    tag = "courses",
    params(
        ("id" = Uuid, Path, description = "Course UUID")
    ),
    responses(
        (status = 200, description = "Course with modules, lessons, and quizzes", body = CourseSyllabusResponse)
    )
)]
pub async fn doc_get_course() {}

#[utoipa::path(
    put,
    path = "/api/courses/{id}",
    operation_id = "updateCourse",
    tag = "courses",
    params(
        ("id" = Uuid, Path, description = "Course UUID")
    ),
    request_body = UpdateCourseRequest,
    responses(
        (status = 200, description = "Updated course", body = CourseSyllabusResponse)
    )
)]
pub async fn doc_update_course() {}

#[utoipa::path(
    delete,
    path = "/api/courses/{id}",
    operation_id = "deleteCourse",
    tag = "courses",
    params(
        ("id" = Uuid, Path, description = "Course UUID")
    ),
    responses(
        (status = 200, description = "Deleted course", body = Value)
    )
)]
pub async fn doc_delete_course() {}

#[utoipa::path(
    post,
    path = "/api/courses/{id}/sync-youtube",
    operation_id = "syncYoutubeCourse",
    tag = "courses",
    params(
        ("id" = Uuid, Path, description = "Course UUID")
    ),
    responses(
        (status = 200, description = "Re-synchronized YouTube playlist course", body = CourseSyllabusResponse)
    )
)]
pub async fn doc_sync_youtube_course() {}

#[utoipa::path(
    post,
    path = "/api/courses/{id}/import-outline",
    operation_id = "importCourseOutline",
    tag = "courses",
    params(
        ("id" = Uuid, Path, description = "Course UUID")
    ),
    request_body = ImportOutlineRequest,
    responses(
        (status = 200, description = "Imported Markdown syllabus outline", body = CourseSyllabusResponse)
    )
)]
pub async fn doc_import_course_outline() {}

#[utoipa::path(
    post,
    path = "/api/courses/{id}/modules",
    operation_id = "createCourseModule",
    tag = "courses",
    params(
        ("id" = Uuid, Path, description = "Course UUID")
    ),
    request_body = CreateCourseModuleRequest,
    responses(
        (status = 201, description = "Created syllabus module", body = CourseModule)
    )
)]
pub async fn doc_create_course_module() {}

#[utoipa::path(
    put,
    path = "/api/courses/modules/{module_id}",
    operation_id = "updateCourseModule",
    tag = "courses",
    params(
        ("module_id" = Uuid, Path, description = "Module UUID")
    ),
    request_body = UpdateCourseModuleRequest,
    responses(
        (status = 200, description = "Updated syllabus module", body = CourseModule)
    )
)]
pub async fn doc_update_course_module() {}

#[utoipa::path(
    delete,
    path = "/api/courses/modules/{module_id}",
    operation_id = "deleteCourseModule",
    tag = "courses",
    params(
        ("module_id" = Uuid, Path, description = "Module UUID")
    ),
    responses(
        (status = 200, description = "Deleted syllabus module", body = Value)
    )
)]
pub async fn doc_delete_course_module() {}

#[utoipa::path(
    post,
    path = "/api/courses/modules/{module_id}/lessons",
    operation_id = "createCourseLesson",
    tag = "courses",
    params(
        ("module_id" = Uuid, Path, description = "Module UUID")
    ),
    request_body = CreateCourseLessonRequest,
    responses(
        (status = 201, description = "Created course lesson", body = CourseLesson)
    )
)]
pub async fn doc_create_course_lesson() {}

#[utoipa::path(
    put,
    path = "/api/courses/lessons/{lesson_id}",
    operation_id = "updateCourseLesson",
    tag = "courses",
    params(
        ("lesson_id" = Uuid, Path, description = "Lesson UUID")
    ),
    request_body = UpdateCourseLessonRequest,
    responses(
        (status = 200, description = "Updated course lesson and recalculated rollups", body = CourseLesson)
    )
)]
pub async fn doc_update_course_lesson() {}

#[utoipa::path(
    patch,
    path = "/api/courses/lessons/{lesson_id}/status",
    operation_id = "patchCourseLessonStatus",
    tag = "courses",
    params(
        ("lesson_id" = Uuid, Path, description = "Lesson UUID")
    ),
    request_body = UpdateLessonStatusRequest,
    responses(
        (status = 200, description = "Patched lesson status and recalculated rollups", body = CourseLesson)
    )
)]
pub async fn doc_patch_course_lesson_status() {}

#[utoipa::path(
    delete,
    path = "/api/courses/lessons/{lesson_id}",
    operation_id = "deleteCourseLesson",
    tag = "courses",
    params(
        ("lesson_id" = Uuid, Path, description = "Lesson UUID")
    ),
    responses(
        (status = 200, description = "Deleted course lesson", body = Value)
    )
)]
pub async fn doc_delete_course_lesson() {}

#[utoipa::path(
    post,
    path = "/api/courses/{id}/quizzes",
    operation_id = "createCourseQuiz",
    tag = "courses",
    params(
        ("id" = Uuid, Path, description = "Course UUID")
    ),
    request_body = CourseQuizRequest,
    responses(
        (status = 201, description = "Created course quiz", body = CourseQuizResponse)
    )
)]
pub async fn doc_create_course_quiz() {}

#[utoipa::path(
    post,
    path = "/api/courses/{id}/spawn-todo",
    operation_id = "spawnCourseTodo",
    tag = "courses",
    params(
        ("id" = Uuid, Path, description = "Course UUID")
    ),
    request_body = SpawnCourseTodoRequest,
    responses(
        (status = 201, description = "Spawned study/practice task linked to course", body = Task)
    )
)]
pub async fn doc_spawn_course_todo() {}

// =============================================================================
// 11. Multi-Market Finance, Allocation & FIRE Simulator (F17)
// =============================================================================

#[utoipa::path(
    get,
    path = "/api/finance/assets",
    operation_id = "listFinanceAssets",
    tag = "finance",
    params(
        ("in_portfolio" = Option<bool>, Query, description = "Filter by portfolio holdings"),
        ("is_watchlist" = Option<bool>, Query, description = "Filter by watchlist items"),
        ("asset_class" = Option<String>, Query, description = "Filter by AssetClass"),
        ("currency" = Option<String>, Query, description = "Filter by CurrencyCode")
    ),
    responses(
        (status = 200, description = "Portfolio and watchlist assets", body = Vec<PortfolioAsset>)
    )
)]
pub async fn doc_list_finance_assets() {}

#[utoipa::path(
    post,
    path = "/api/finance/assets",
    operation_id = "createFinanceAsset",
    tag = "finance",
    request_body = CreatePortfolioAssetRequest,
    responses(
        (status = 201, description = "Created or upserted portfolio/watchlist asset", body = PortfolioAsset)
    )
)]
pub async fn doc_create_finance_asset() {}

#[utoipa::path(
    get,
    path = "/api/finance/assets/{id}",
    operation_id = "getFinanceAsset",
    tag = "finance",
    params(
        ("id" = Uuid, Path, description = "Asset UUID")
    ),
    responses(
        (status = 200, description = "Portfolio asset detail", body = PortfolioAsset)
    )
)]
pub async fn doc_get_finance_asset() {}

#[utoipa::path(
    put,
    path = "/api/finance/assets/{id}",
    operation_id = "updateFinanceAsset",
    tag = "finance",
    params(
        ("id" = Uuid, Path, description = "Asset UUID")
    ),
    request_body = UpdatePortfolioAssetRequest,
    responses(
        (status = 200, description = "Updated portfolio asset", body = PortfolioAsset)
    )
)]
pub async fn doc_update_finance_asset() {}

#[utoipa::path(
    delete,
    path = "/api/finance/assets/{id}",
    operation_id = "deleteFinanceAsset",
    tag = "finance",
    params(
        ("id" = Uuid, Path, description = "Asset UUID")
    ),
    responses(
        (status = 200, description = "Deleted portfolio asset", body = Value)
    )
)]
pub async fn doc_delete_finance_asset() {}

#[utoipa::path(
    get,
    path = "/api/finance/assets/{id}/candles",
    operation_id = "getFinanceAssetCandles",
    tag = "finance",
    params(
        ("id" = Uuid, Path, description = "Asset UUID"),
        ("range" = Option<String>, Query, description = "Timeframe range (1M, 3M, 6M, 1Y)")
    ),
    responses(
        (status = 200, description = "OHLCV candlestick series", body = AssetCandlesResponse)
    )
)]
pub async fn doc_get_finance_asset_candles() {}

#[utoipa::path(
    post,
    path = "/api/finance/quotes/refresh",
    operation_id = "refreshFinanceQuotes",
    tag = "finance",
    responses(
        (status = 200, description = "Refreshed market quotes and USD/BRL FX rate", body = QuoteRefreshResponse)
    )
)]
pub async fn doc_refresh_finance_quotes() {}

#[utoipa::path(
    get,
    path = "/api/finance/allocation",
    operation_id = "getPortfolioAllocation",
    tag = "finance",
    params(
        ("base_currency" = Option<String>, Query, description = "Base currency (BRL or USD)"),
        ("new_contribution_cents" = Option<i64>, Query, description = "New cash contribution in cents for buy-only rebalance")
    ),
    responses(
        (status = 200, description = "200-tile waffle allocation and buy-only rebalance recommendations", body = AllocationResponse)
    )
)]
pub async fn doc_get_portfolio_allocation() {}

#[utoipa::path(
    get,
    path = "/api/finance/monthly-plans",
    operation_id = "listMonthlyPlans",
    tag = "finance",
    params(
        ("limit" = Option<i64>, Query, description = "Maximum monthly plans to return")
    ),
    responses(
        (status = 200, description = "Monthly budget plans", body = Vec<MonthlyInvestmentPlan>)
    )
)]
pub async fn doc_list_monthly_plans() {}

#[utoipa::path(
    get,
    path = "/api/finance/monthly-plans/{month}",
    operation_id = "getMonthlyPlan",
    tag = "finance",
    params(
        ("month" = String, Path, description = "Month key (YYYY-MM)")
    ),
    responses(
        (status = 200, description = "Monthly plan detail", body = MonthlyInvestmentPlan)
    )
)]
pub async fn doc_get_monthly_plan() {}

#[utoipa::path(
    put,
    path = "/api/finance/monthly-plans/{month}",
    operation_id = "upsertMonthlyPlan",
    tag = "finance",
    params(
        ("month" = String, Path, description = "Month key (YYYY-MM)")
    ),
    request_body = UpsertMonthlyInvestmentPlanRequest,
    responses(
        (status = 200, description = "Upserted monthly plan", body = MonthlyInvestmentPlan)
    )
)]
pub async fn doc_upsert_monthly_plan() {}

#[utoipa::path(
    get,
    path = "/api/finance/retirement",
    operation_id = "getRetirementConfig",
    tag = "finance",
    responses(
        (status = 200, description = "Singleton FIRE retirement projection and configuration", body = FireProjectionResponse)
    )
)]
pub async fn doc_get_retirement_config() {}

#[utoipa::path(
    put,
    path = "/api/finance/retirement",
    operation_id = "updateRetirementConfig",
    tag = "finance",
    request_body = UpdateRetirementConfigRequest,
    responses(
        (status = 200, description = "Updated FIRE retirement configuration", body = RetirementConfig)
    )
)]
pub async fn doc_update_retirement_config() {}

#[utoipa::path(
    get,
    path = "/api/finance/retirement/projection",
    operation_id = "getRetirementProjection",
    tag = "finance",
    responses(
        (status = 200, description = "Deterministic Lean/Base/Fat FIRE trajectory", body = FireProjectionResponse)
    )
)]
pub async fn doc_get_retirement_projection() {}

#[utoipa::path(
    post,
    path = "/api/finance/retirement/simulate",
    operation_id = "simulateRetirement",
    tag = "finance",
    request_body = FireSimulationRequest,
    responses(
        (status = 200, description = "Ad-hoc FIRE trajectory simulation", body = FireProjectionResponse)
    )
)]
pub async fn doc_simulate_retirement() {}

#[utoipa::path(
    get,
    path = "/api/finance/snapshots",
    operation_id = "listPortfolioSnapshots",
    tag = "finance",
    params(
        ("limit" = Option<i64>, Query, description = "Maximum snapshots to return")
    ),
    responses(
        (status = 200, description = "Historical net-worth snapshots", body = Vec<PortfolioSnapshot>)
    )
)]
pub async fn doc_list_portfolio_snapshots() {}

#[utoipa::path(
    post,
    path = "/api/finance/snapshots",
    operation_id = "createPortfolioSnapshot",
    tag = "finance",
    request_body = CreatePortfolioSnapshotRequest,
    responses(
        (status = 201, description = "Captured net-worth snapshot", body = PortfolioSnapshot)
    )
)]
pub async fn doc_create_portfolio_snapshot() {}

// --- Market data, transactions ledger and portfolio views ---------------------------------

#[utoipa::path(
    get,
    path = "/api/finance/market/candles",
    operation_id = "getMarketCandles",
    tag = "finance",
    params(
        ("symbol" = String, Query, description = "App symbol (PETR4, AAPL, BTC, a Tesouro title) or provider symbol (PETR4.SA, ^BVSP, ^GSPC, BRL=X)"),
        ("interval" = Option<String>, Query, description = "15m | 1d | 1wk (default: 15m for 1D/7D, 1wk for 5Y/ALL, else 1d). 1wk is aggregated from daily bars; 15m falls back to 1d when no intraday bars are stored"),
        ("range" = Option<String>, Query, description = "1D | 7D | 1M | 6M | 1Y | YTD | 5Y | ALL (default 1M; 1D = the last session)")
    ),
    responses(
        (status = 200, description = "Stored candles (prices as numbers in the asset's currency), dividends and splits; `source: none` and no candles when nothing is stored", body = MarketCandlesResponse),
        (status = 400, description = "Missing symbol, unknown range or interval", body = ApiErrorBody)
    )
)]
pub async fn doc_get_market_candles() {}

#[utoipa::path(
    post,
    path = "/api/finance/market/refresh",
    operation_id = "refreshMarketData",
    tag = "finance",
    request_body(content = MarketRefreshRequest, description = "Optional; `symbols` limits the refresh (app or provider symbols)"),
    responses(
        (status = 200, description = "Fetched now, ignoring exchange hours (also the daily CDI/IPCA/Tesouro passes when due)", body = MarketRefreshResponse),
        (status = 503, description = "market_data_disabled: MARKET_DATA_URL is unset", body = ApiErrorBody)
    )
)]
pub async fn doc_refresh_market_data() {}

#[utoipa::path(
    get,
    path = "/api/finance/transactions",
    operation_id = "listFinanceTransactions",
    tag = "finance",
    params(
        ("asset_id" = Option<Uuid>, Query, description = "Only this asset's transactions"),
        ("from" = Option<String>, Query, description = "Trade date on or after (YYYY-MM-DD)"),
        ("to" = Option<String>, Query, description = "Trade date on or before (YYYY-MM-DD)")
    ),
    responses(
        (status = 200, description = "Ledger entries, newest first", body = Vec<PortfolioTransaction>)
    )
)]
pub async fn doc_list_finance_transactions() {}

#[utoipa::path(
    post,
    path = "/api/finance/transactions",
    operation_id = "createFinanceTransaction",
    tag = "finance",
    request_body = CreateTransactionRequest,
    responses(
        (status = 201, description = "Recorded; the asset's quantity and average cost are recomputed from its ledger (quantity 0 moves it to the watchlist)", body = PortfolioTransaction),
        (status = 400, description = "Invalid kind/quantity/price, or a currency other than the asset's", body = ApiErrorBody),
        (status = 404, description = "Unknown asset: create it first", body = ApiErrorBody)
    )
)]
pub async fn doc_create_finance_transaction() {}

#[utoipa::path(
    get,
    path = "/api/finance/transactions/{id}",
    operation_id = "getFinanceTransaction",
    tag = "finance",
    params(("id" = Uuid, Path, description = "Transaction UUID")),
    responses(
        (status = 200, description = "Ledger entry", body = PortfolioTransaction),
        (status = 404, description = "Not found", body = ApiErrorBody)
    )
)]
pub async fn doc_get_finance_transaction() {}

#[utoipa::path(
    patch,
    path = "/api/finance/transactions/{id}",
    operation_id = "updateFinanceTransaction",
    tag = "finance",
    params(("id" = Uuid, Path, description = "Transaction UUID")),
    request_body = UpdateTransactionRequest,
    responses(
        (status = 200, description = "Updated; holdings recomputed", body = PortfolioTransaction),
        (status = 400, description = "Invalid values", body = ApiErrorBody),
        (status = 404, description = "Not found", body = ApiErrorBody)
    )
)]
pub async fn doc_update_finance_transaction() {}

#[utoipa::path(
    delete,
    path = "/api/finance/transactions/{id}",
    operation_id = "deleteFinanceTransaction",
    tag = "finance",
    params(("id" = Uuid, Path, description = "Transaction UUID")),
    responses(
        (status = 200, description = "`{id, deleted: true}`; holdings recomputed", body = Value),
        (status = 404, description = "Not found", body = ApiErrorBody)
    )
)]
pub async fn doc_delete_finance_transaction() {}

#[utoipa::path(
    get,
    path = "/api/finance/transactions/template.csv",
    operation_id = "getFinanceTransactionsTemplate",
    tag = "finance",
    responses(
        (status = 200, description = "The generic import template: header `date,kind,symbol,quantity,price,fees,currency,broker,notes` and example rows (dates ISO or dd/MM/yyyy, decimal dot or comma, kinds = the ledger kinds)", content_type = "text/csv", body = String)
    )
)]
pub async fn doc_get_finance_transactions_template() {}

#[utoipa::path(
    post,
    path = "/api/finance/transactions/import",
    operation_id = "importFinanceTransactions",
    tag = "finance",
    request_body = ImportTransactionsRequest,
    responses(
        (status = 200, description = "Per-row statuses (new / duplicate / skipped / error) and the assets the import creates; with `dry_run: false` the new rows are committed in one transaction (the file itself is never stored) and `batch_id` is set", body = ImportTransactionsResponse),
        (status = 400, description = "Invalid base64, unreadable or unrecognised file (B3 Negociação, B3 Movimentação or the template, as .xlsx or .csv)", body = ApiErrorBody)
    )
)]
pub async fn doc_import_finance_transactions() {}

#[utoipa::path(
    get,
    path = "/api/finance/transactions/imports",
    operation_id = "listFinanceImportBatches",
    tag = "finance",
    responses(
        (status = 200, description = "Committed imports, newest first", body = Vec<ImportBatch>)
    )
)]
pub async fn doc_list_finance_import_batches() {}

#[utoipa::path(
    delete,
    path = "/api/finance/transactions/imports/{batch_id}",
    operation_id = "deleteFinanceImportBatch",
    tag = "finance",
    params(("batch_id" = Uuid, Path, description = "Import batch UUID")),
    responses(
        (status = 200, description = "Undone: the batch's transactions are deleted, holdings recomputed, and assets it created removed when nothing else uses them", body = DeleteImportBatchResponse),
        (status = 404, description = "Not found", body = ApiErrorBody)
    )
)]
pub async fn doc_delete_finance_import_batch() {}

#[utoipa::path(
    get,
    path = "/api/finance/portfolio/positions",
    operation_id = "getPortfolioPositions",
    tag = "finance",
    params(("currency" = Option<String>, Query, description = "Base currency BRL (default) or USD")),
    responses(
        (status = 200, description = "Open and closed positions with P&L; base-currency cost basis uses the USD/BRL rate of each trade date, market value today's rate", body = PositionsResponse)
    )
)]
pub async fn doc_get_portfolio_positions() {}

#[utoipa::path(
    get,
    path = "/api/finance/portfolio/history",
    operation_id = "getPortfolioHistory",
    tag = "finance",
    params(
        ("range" = Option<String>, Query, description = "1M | 6M | 1Y (default) | YTD | ALL (also 3M, 2Y, 5Y)"),
        ("currency" = Option<String>, Query, description = "Base currency BRL (default) or USD")
    ),
    responses(
        (status = 200, description = "Portfolio value candles in base-currency cents (Σ quantity × split factor × OHLC × FX per day; `h`/`l` sum the holdings' highs/lows, so they bound the real intraday range), the invested line, the TWR index and the IBOVESPA / S&P 500 / CDI / IPCA benchmarks indexed to 100", body = PortfolioHistoryResponse),
        (status = 400, description = "Unknown range or currency", body = ApiErrorBody)
    )
)]
pub async fn doc_get_portfolio_history() {}

#[utoipa::path(
    get,
    path = "/api/finance/portfolio/allocation-history",
    operation_id = "getPortfolioAllocationHistory",
    tag = "finance",
    params(
        ("range" = Option<String>, Query, description = "1M | 6M | 1Y (default) | YTD | ALL"),
        ("currency" = Option<String>, Query, description = "Base currency BRL (default) or USD"),
        ("by" = Option<String>, Query, description = "class (default; keyed like the retirement macro-class targets when set) or currency")
    ),
    responses(
        (status = 200, description = "Weekly weights and the targets", body = AllocationHistoryResponse),
        (status = 400, description = "Unknown range, currency or grouping", body = ApiErrorBody)
    )
)]
pub async fn doc_get_portfolio_allocation_history() {}

// =============================================================================
// Unified OpenAPI 3.1 Document
// =============================================================================

#[derive(OpenApi)]
#[openapi(
    info(
        title = "Personal Life Manager API",
        version = "1.0.0",
        description = "Unified Rust 2024 REST + SSE + /mcp API for Personal Life Manager (Second Brain & Life Operations)"
    ),
    modifiers(&SecurityAddon),
    paths(
        // 1. Health & Auth
        doc_get_health,
        doc_get_openapi,
        doc_verify_auth,
        doc_login,
        doc_logout,
        doc_get_me,
        doc_list_tokens,
        doc_create_token,
        doc_revoke_token,
        doc_create_pairing_qr,
        // 2. Sync
        doc_sync_push,
        doc_sync_pull,
        // 3. Dashboards, Life Score, Servers & SSE
        doc_list_dashboards,
        doc_create_dashboard,
        doc_get_dashboard,
        doc_update_dashboard,
        doc_delete_dashboard,
        doc_clone_dashboard,
        doc_reorder_dashboards,
        doc_create_widget,
        doc_update_widget,
        doc_delete_widget,
        doc_refresh_widget,
        doc_get_life_score,
        doc_list_servers,
        doc_create_server,
        doc_get_servers_summary,
        doc_check_all_servers,
        doc_get_server,
        doc_update_server,
        doc_delete_server,
        doc_check_server,
        doc_stream_events,
        // 4. Hermes Gateway & Sessions
        doc_get_hermes_health,
        doc_list_hermes_sessions,
        doc_create_hermes_session,
        doc_get_hermes_session,
        doc_update_hermes_session,
        doc_delete_hermes_session,
        doc_fork_hermes_session,
        doc_stream_hermes_chat,
        doc_hermes_chat,
        // 5. MCP Autonomy, Approvals & Undo
        doc_list_mcp_tools,
        doc_call_mcp_tool,
        doc_list_mcp_approvals,
        doc_approve_mcp_action,
        doc_reject_mcp_action,
        doc_list_mcp_undo,
        doc_undo_mcp_action,
        // 6. Agent Studio Knights, Vault & Companion
        doc_list_agents,
        doc_create_agent,
        doc_get_agent_queue,
        doc_list_agent_runs,
        doc_get_agent_run,
        doc_get_agent,
        doc_update_agent,
        doc_delete_agent,
        doc_list_runs_for_agent,
        doc_dispatch_agent,
        doc_get_guild_state,
        doc_list_quests,
        doc_update_quest,
        doc_create_agent_quest,
        doc_stop_agent_run,
        doc_steer_agent_run,
        doc_approve_agent_run,
        doc_clarify_agent_run,
        doc_stream_agent_run,
        doc_fire_webhook_trigger,
        doc_promote_agent,
        doc_demote_agent,
        doc_get_guild_policy,
        doc_update_guild_policy,
        doc_list_councils,
        doc_create_council,
        doc_get_council,
        doc_council_next_round,
        doc_conclude_council,
        doc_approve_council,
        doc_recruit_from_gateway_session,
        doc_approve_gateway_run,
        doc_clarify_gateway_run,
        doc_stop_gateway_run,
        doc_list_gateway_sessions,
        doc_create_gateway_session,
        doc_update_gateway_session,
        doc_delete_gateway_session,
        doc_list_gateway_session_messages,
        doc_fork_gateway_session,
        doc_stream_gateway_session_chat,
        doc_list_agent_triggers,
        doc_create_agent_trigger,
        doc_update_agent_trigger,
        doc_delete_agent_trigger,
        doc_list_vault_notes,
        doc_get_vault_note,
        doc_distill_to_vault,
        doc_get_vault_tree,
        doc_search_vault,
        doc_reindex_vault,
        doc_get_companion_state,
        doc_get_companion_nudges,
        doc_dismiss_companion_nudge,
        doc_list_companion_phrases,
        doc_create_companion_phrase,
        doc_delete_companion_phrase,
        // 6b. Top-bar Idle Game Assets
        doc_list_game_assets,
        doc_create_game_asset,
        doc_get_game_asset,
        doc_update_game_asset,
        doc_delete_game_asset,
        doc_get_game_asset_sheet,
        doc_generate_game_image,
        // 6c. Character Gallery
        doc_list_gallery_assets,
        doc_get_gallery_asset,
        doc_update_gallery_asset,
        doc_delete_gallery_asset,
        doc_get_gallery_portrait,
        doc_get_gallery_source,
        doc_approve_gallery_asset,
        doc_reject_gallery_asset,
        doc_retire_gallery_asset,
        doc_regenerate_gallery_pose,
        doc_repixelate_gallery_asset,
        doc_get_gallery_credits,
        doc_add_gallery_credits,
        doc_list_gallery_jobs,
        doc_create_gallery_jobs,
        doc_get_gallery_job,
        doc_cancel_gallery_job,
        doc_set_agent_look,
        // 7. Todos, Projects & Focus Timer
        doc_list_projects,
        doc_create_project,
        doc_get_project,
        doc_update_project,
        doc_delete_project,
        doc_list_tasks,
        doc_create_task,
        doc_parse_task,
        doc_bulk_update_tasks,
        doc_get_task_flow,
        doc_get_task_capacity,
        doc_get_task,
        doc_update_task,
        doc_delete_task,
        doc_patch_task_status,
        doc_complete_task,
        doc_get_active_timer,
        doc_get_time_sessions_active,
        doc_start_timer,
        doc_stop_timer,
        doc_discard_timer,
        doc_list_time_sessions,
        doc_create_time_session,
        doc_delete_time_session,
        doc_get_time_stats,
        // 8. Routines, Habit Engine & Ideal Week
        doc_list_routines,
        doc_create_routine,
        doc_get_routines_analytics,
        doc_get_ideal_week,
        doc_replace_ideal_week,
        doc_get_routines_ideal_week,
        doc_set_day_profile,
        doc_log_routine_item,
        doc_get_daily_checkin,
        doc_upsert_daily_checkin,
        doc_get_weekly_review,
        doc_get_reviews_weekly,
        doc_get_review_by_week,
        doc_upsert_review_by_week,
        doc_get_routine,
        doc_update_routine,
        doc_delete_routine,
        doc_create_routine_item,
        doc_update_routine_item,
        doc_delete_routine_item,
        // 9. Goals, OKRs & Blueprint
        doc_list_yearly_cycles,
        doc_upsert_yearly_cycle,
        doc_get_yearly_cycle,
        doc_list_goals,
        doc_create_goal,
        doc_get_goal_blueprint,
        doc_get_goals_pace_drift,
        doc_get_goal,
        doc_update_goal,
        doc_delete_goal,
        doc_update_goal_blueprint_pos,
        doc_create_key_result,
        doc_update_key_result,
        doc_delete_key_result,
        doc_list_goal_checkins,
        doc_create_goal_checkin,
        // 10. Courses, Syllabus, YouTube & Spaced Repetition
        doc_list_courses,
        doc_create_course,
        doc_list_youtube_playlists,
        doc_list_youtube_playlists_nested,
        doc_import_youtube_playlist,
        doc_import_youtube_playlist_nested,
        doc_list_due_reviews,
        doc_list_due_course_reviews,
        doc_complete_lesson_review,
        doc_get_course,
        doc_update_course,
        doc_delete_course,
        doc_sync_youtube_course,
        doc_import_course_outline,
        doc_create_course_module,
        doc_update_course_module,
        doc_delete_course_module,
        doc_create_course_lesson,
        doc_update_course_lesson,
        doc_patch_course_lesson_status,
        doc_delete_course_lesson,
        doc_create_course_quiz,
        doc_spawn_course_todo,
        // 11. Finance, Allocation & FIRE Simulator
        doc_list_finance_assets,
        doc_create_finance_asset,
        doc_get_finance_asset,
        doc_update_finance_asset,
        doc_delete_finance_asset,
        doc_get_finance_asset_candles,
        doc_refresh_finance_quotes,
        doc_get_portfolio_allocation,
        doc_list_monthly_plans,
        doc_get_monthly_plan,
        doc_upsert_monthly_plan,
        doc_get_retirement_config,
        doc_update_retirement_config,
        doc_get_retirement_projection,
        doc_simulate_retirement,
        doc_list_portfolio_snapshots,
        doc_create_portfolio_snapshot,
        doc_get_market_candles,
        doc_refresh_market_data,
        doc_list_finance_transactions,
        doc_create_finance_transaction,
        doc_get_finance_transaction,
        doc_update_finance_transaction,
        doc_delete_finance_transaction,
        doc_get_finance_transactions_template,
        doc_import_finance_transactions,
        doc_list_finance_import_batches,
        doc_delete_finance_import_batch,
        doc_get_portfolio_positions,
        doc_get_portfolio_history,
        doc_get_portfolio_allocation_history
    ),
    components(
        schemas(
            // agents.rs (18)
            KnightArchetype,
            ArenaZone,
            SkillPolicyMode,
            KnightGridPos,
            AgentTriggerType,
            AgentRunStatus,
            Agent,
            AgentWithTelemetry,
            CreateAgentRequest,
            UpdateAgentRequest,
            AgentTrigger,
            CreateAgentTriggerRequest,
            UpdateAgentTriggerRequest,
            AgentRun,
            DispatchAgentRequest,
            AgentRunFilter,
            TurnOrderQueueItem,
            AgentQueueResponse,
            KnightGender,
            // guild.rs
            QuestStatus,
            QuestSource,
            AgentQuest,
            CreateQuestRequest,
            UpdateQuestRequest,
            QuestListQuery,
            EnqueueQuestResponse,
            SteerRunRequest,
            RunApprovalRequest,
            RunClarifyRequest,
            RunControlResponse,
            KnightActivityKind,
            SessionMeta,
            GatewaySessionView,
            GatewaySessionList,
            GatewaySessionsQuery,
            CreateGatewaySessionRequest,
            UpdateGatewaySessionRequest,
            ForkGatewaySessionRequest,
            GuildKnightState,
            GuildRunBrief,
            GuildKnight,
            VisitorLook,
            GuildVisitor,
            GuildCapacity,
            GuildState,
            GuildPolicy,
            UpdateGuildPolicyRequest,
            McpIdentityKind,
            ShrineItemKind,
            ShrineItem,
            GuildPendingCounts,
            PromoteAgentRequest,
            ChampionResponse,
            CouncilStatus,
            CouncilTurnStatus,
            CreateCouncilRequest,
            CouncilDeliverable,
            Council,
            CouncilTurn,
            CouncilMember,
            CouncilDetail,
            ApproveCouncilRequest,
            ApproveCouncilResponse,
            RecruitMode,
            RecruitRequest,
            RecruitDraft,
            RecruitResponse,
            // auth.rs (12)
            GatewayHealthMode,
            HealthStatusResponse,
            UserRole,
            User,
            LoginRequest,
            LoginResponse,
            AuthVerifyResponse,
            ApiTokenSummary,
            CreatePatRequest,
            CreatedPatResponse,
            PairingQrRequest,
            PairingQrResponse,
            // courses.rs (25)
            CourseProvider,
            CourseStatus,
            LessonStatus,
            SpacedReviewAction,
            Course,
            CreateCourseRequest,
            UpdateCourseRequest,
            CourseModule,
            CreateCourseModuleRequest,
            UpdateCourseModuleRequest,
            CourseLesson,
            CreateCourseLessonRequest,
            UpdateCourseLessonRequest,
            UpdateLessonStatusRequest,
            CourseModuleWithLessons,
            CourseSyllabusResponse,
            ImportOutlineRequest,
            YoutubePlaylistCandidate,
            YoutubePlaylistsResponse,
            ImportYoutubePlaylistRequest,
            CourseQuizRequest,
            CourseQuizResponse,
            SpawnCourseTodoRequest,
            SpacedReviewDueItem,
            ReviewLessonRequest,
            // dashboards.rs (16)
            WidgetSourceKind,
            WidgetRendererKind,
            BuiltinWidgetType,
            GridRect,
            Dashboard,
            DashboardWidget,
            DashboardWithWidgets,
            CreateDashboardRequest,
            UpdateDashboardRequest,
            CloneDashboardRequest,
            ReorderDashboardsRequest,
            CreateWidgetRequest,
            UpdateWidgetRequest,
            LifeScorePillars,
            PillarWeights,
            LifeScoreResponse,
            // error.rs (2)
            ApiErrorBody,
            ApiError,
            // events.rs (1)
            SystemEvent,
            // finance.rs (21)
            AssetClass,
            CurrencyCode,
            AssetListFilter,
            PortfolioAsset,
            CreatePortfolioAssetRequest,
            UpdatePortfolioAssetRequest,
            CandlestickBar,
            AssetCandlesResponse,
            QuoteRefreshResponse,
            WaffleTile,
            RebalanceRecommendation,
            AllocationResponse,
            MonthlyInvestmentPlan,
            UpsertMonthlyInvestmentPlanRequest,
            RetirementConfig,
            UpdateRetirementConfigRequest,
            FireTrajectoryPoint,
            FireProjectionResponse,
            FireSimulationRequest,
            PortfolioSnapshot,
            CreatePortfolioSnapshotRequest,
            // portfolio.rs (market data, ledger, imports, portfolio views)
            FixedIncomeIndex,
            MarketCandle,
            MarketEventKind,
            MarketEvent,
            MarketCandlesResponse,
            MarketRefreshRequest,
            MarketRefreshFailure,
            MarketRefreshResponse,
            TransactionKind,
            TransactionSource,
            PortfolioTransaction,
            CreateTransactionRequest,
            UpdateTransactionRequest,
            TransactionListQuery,
            ImportOverride,
            ImportTransactionsRequest,
            ImportRowStatus,
            ImportRow,
            ImportNewAsset,
            ImportTotals,
            ImportBatchKind,
            ImportTransactionsResponse,
            ImportBatch,
            DeleteImportBatchResponse,
            PortfolioPosition,
            PositionTotals,
            PositionsResponse,
            ValueCandle,
            TimeValue,
            HistoryBenchmarks,
            HistoryCoverage,
            PortfolioHistoryResponse,
            AllocationPoint,
            AllocationHistoryResponse,
            // game.rs (14)
            GameAssetKind,
            GameAssetEnergy,
            GameAssetTier,
            GameAnimation,
            GameAnimations,
            GameAnimationPatch,
            GameAnimationsPatch,
            GameAsset,
            CreateGameAssetRequest,
            UpdateGameAssetRequest,
            GameGenerateStep,
            GameGeneratePose,
            GenerateGameImageRequest,
            GenerateGameImageResponse,
            // gallery.rs (25)
            GalleryKind,
            GalleryReviewStatus,
            GalleryGenderChoice,
            GalleryPose,
            GalleryPixelParams,
            GalleryPixelParamsPatch,
            GalleryAssetUser,
            GalleryAsset,
            GallerySource,
            GalleryAssetDetail,
            UpdateGalleryAssetRequest,
            RegenerateGalleryPoseRequest,
            RepixelateGalleryRequest,
            RepixelateGalleryResponse,
            GalleryCreditReason,
            GalleryCreditLogEntry,
            GalleryCredits,
            AddGalleryCreditsRequest,
            GalleryJobStatus,
            GalleryJobParams,
            GalleryJobProgress,
            GalleryJob,
            CreateGalleryJobsRequest,
            CreateGalleryJobsResponse,
            SetAgentLookRequest,
            // goals.rs (26)
            CycleStatus,
            GoalPillar,
            GoalStatus,
            OkrQuarter,
            KrMetricType,
            PaceHealthStatus,
            BlueprintPos,
            YearlyCycle,
            UpsertYearlyCycleRequest,
            UpdateYearlyCycleRequest,
            Goal,
            CreateGoalRequest,
            UpdateGoalRequest,
            UpdateGoalBlueprintPosRequest,
            GoalKeyResult,
            CreateKeyResultRequest,
            UpdateKeyResultRequest,
            GoalCheckin,
            CreateGoalCheckinRequest,
            GoalWithDetails,
            BlueprintTitleBlock,
            BlueprintQuarterMatrixCell,
            BlueprintPillarZone,
            BlueprintNode,
            BlueprintCorridor,
            BlueprintLayoutResponse,
            // hermes.rs (28)
            SessionOrigin,
            McpAutonomyTier,
            ApprovalStatus,
            TriggerContext,
            CompanionAnimationHint,
            ListHermesSessionsQuery,
            HermesChatMessage,
            HermesSession,
            CreateHermesSessionRequest,
            UpdateHermesSessionRequest,
            ForkHermesSessionRequest,
            PageContextPayload,
            ChatToolCallDirective,
            ChatStreamRequest,
            ThinkingOrbState,
            HermesStreamEvent,
            PendingMcpApproval,
            ResolveMcpApprovalRequest,
            McpUndoAction,
            VaultNoteListQuery,
            VaultNoteSummary,
            VaultNoteDetail,
            DistillVaultRequest,
            DistillVaultResponse,
            VaultEmbeddingRecord,
            CompanionOfflinePhrase,
            CreateCompanionPhraseRequest,
            CompanionNudge,
            // routines.rs (25)
            RoutineTimeSlot,
            DayProfile,
            HabitTrackingType,
            HabitFrequencyType,
            RoutineLogStatus,
            Routine,
            CreateRoutineRequest,
            UpdateRoutineRequest,
            RoutineItem,
            CreateRoutineItemRequest,
            UpdateRoutineItemRequest,
            RoutineLog,
            LogRoutineItemRequest,
            DailyCheckin,
            UpsertDailyCheckinRequest,
            IdealWeekBlock,
            UpsertIdealWeekRequest,
            IdealWeekCategoryVariance,
            IdealWeekResponse,
            RoutineStackWithItems,
            HabitStreakSummary,
            RoutineHeatmapDay,
            RoutineStackAdherence,
            RoutineAnalyticsResponse,
            WeeklyReviewSummaryResponse,
            // servers.rs (6)
            ServerCheckType,
            ServerStatus,
            ServerNode,
            CreateServerRequest,
            UpdateServerRequest,
            ServerSummaryResponse,
            // sync.rs (7)
            SyncOp,
            SyncMutationInput,
            SyncPushRequest,
            SyncPushResponse,
            SyncChangeEntry,
            SyncPullQuery,
            SyncPullResponse,
            // todos.rs (29)
            ProjectArea,
            ProjectStatus,
            TaskStatus,
            TaskPriority,
            TaskEnergyLevel,
            TimeCategory,
            TimerMode,
            Project,
            CreateProjectRequest,
            UpdateProjectRequest,
            Task,
            CreateTaskRequest,
            UpdateTaskRequest,
            UpdateTaskStatusRequest,
            TaskListFilter,
            BulkUpdateTasksRequest,
            TodayCapacityMeter,
            TimeSession,
            CreateTimeSessionRequest,
            ActiveTimerResponse,
            StartTimerRequest,
            StopTimerRequest,
            QuickCaptureParseRequest,
            QuickCaptureParsed,
            TimeStatsResponse,
            FlowNode,
            FlowEdge,
            FlowStageSummary,
            ProjectFlowTopologyResponse
        )
    )
)]
pub struct ApiDoc;

pub fn openapi_pretty_json() -> String {
    let mut json = ApiDoc::openapi()
        .to_pretty_json()
        .expect("Failed to serialize OpenAPI 3.1 document");
    if !json.ends_with('\n') {
        json.push('\n');
    }
    json
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn openapi_31_contract_and_export() {
        let json_str = openapi_pretty_json();
        let val: serde_json::Value =
            serde_json::from_str(&json_str).expect("OpenAPI JSON must parse");

        let version = val["openapi"].as_str().unwrap_or("");
        assert!(
            version.starts_with("3.1"),
            "Expected OpenAPI 3.1.x, got {version}"
        );
        assert!(
            !json_str.contains("pgvector::Vector"),
            "OpenAPI spec must not leak pgvector::Vector"
        );

        let schemas = val["components"]["schemas"]
            .as_object()
            .expect("components.schemas must exist");
        assert!(
            schemas.len() >= 200,
            "Expected >= 200 schemas, got {}",
            schemas.len()
        );
        for key in schemas.keys() {
            assert!(
                !key.contains("::"),
                "Schema key '{key}' must not contain Rust module path separator '::'"
            );
        }

        let paths = val["paths"].as_object().expect("paths must exist");
        let required_paths = [
            "/api/health",
            "/api/openapi.json",
            "/api/auth/verify",
            "/api/auth/login",
            "/api/auth/tokens",
            "/api/auth/pairing-qr",
            "/api/sync/push",
            "/api/sync/pull",
            "/api/dashboards",
            "/api/telemetry/life-score",
            "/api/servers",
            "/api/events/stream",
            "/api/hermes/sessions",
            "/api/hermes/chat",
            "/api/hermes/chat/stream",
            "/api/companion/state",
            "/api/companion/nudges",
            "/api/companion/nudges/{id}/dismiss",
            "/api/companion/phrases",
            "/api/game/assets",
            "/api/game/assets/{id}",
            "/api/game/assets/{id}/sheet.png",
            "/api/game/generate",
            "/api/mcp/approvals",
            "/api/mcp/undo",
            "/api/vault/notes",
            "/api/vault/tree",
            "/api/vault/search",
            "/api/vault/reindex",
            "/api/agents",
            "/api/agent-runs",
            "/api/projects",
            "/api/tasks",
            "/api/time/timer",
            "/api/time-sessions/active",
            "/api/routines",
            "/api/routines/ideal-week",
            "/api/ideal-week",
            "/api/weekly-review/summary",
            "/api/reviews/weekly",
            "/api/reviews/{week_key}",
            "/api/goals",
            "/api/goals/cycles",
            "/api/goals/blueprint",
            "/api/courses",
            "/api/courses/youtube/playlists",
            "/api/courses/youtube/import",
            "/api/courses/spaced-reviews/due",
            "/api/courses/reviews/due",
            "/api/finance/assets",
            "/api/finance/allocation",
            "/api/finance/monthly-plans",
            "/api/finance/retirement",
            "/api/finance/retirement/simulate",
            "/api/finance/market/candles",
            "/api/finance/market/refresh",
            "/api/finance/transactions",
            "/api/finance/transactions/{id}",
            "/api/finance/transactions/import",
            "/api/finance/transactions/imports",
            "/api/finance/transactions/imports/{batch_id}",
            "/api/finance/transactions/template.csv",
            "/api/finance/portfolio/positions",
            "/api/finance/portfolio/history",
            "/api/finance/portfolio/allocation-history",
        ];
        for req_path in required_paths {
            assert!(
                paths.contains_key(req_path),
                "Missing required OpenAPI path: {req_path}"
            );
        }

        let sdk_openapi_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../packages/api-client/openapi.json");
        let existing_disk = std::fs::read_to_string(&sdk_openapi_path).ok();
        if std::env::var("WRITE_OPENAPI_JSON").ok().as_deref() == Some("1")
            || existing_disk.as_deref() != Some(json_str.as_str())
        {
            std::fs::write(&sdk_openapi_path, &json_str)
                .expect("Failed to write packages/api-client/openapi.json");
        }

        let on_disk = std::fs::read_to_string(&sdk_openapi_path)
            .expect("packages/api-client/openapi.json must exist");
        assert_eq!(
            on_disk, json_str,
            "packages/api-client/openapi.json must match ApiDoc::openapi() byte-for-byte"
        );
    }
}

