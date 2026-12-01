//! The domain side of the MCP tools: what each of the 63 tools reads or changes, run by the
//! service that owns the tool's domain (`POST /internal/mcp/tools`, or in-process in the monolith).
//! The intelligence service keeps the catalog, the autonomy gate, approvals and the undo journal
//! (`mcp_undo_actions`); it sends the owner the tool name, its arguments and the mode (READ, or a
//! mutation that returns its undo snapshot). Undo itself is `crate::undo`.
//!
//! A tool's domain is the prefix of its name (`todos_create_task` -> todos); the owner of a domain
//! is the service of the same name ([`owner_of_domain`]).

use chrono::{NaiveDate, Utc};
use hermes_domain::{
    courses::{
        CourseLesson, CourseProvider, CourseStatus, ImportYoutubePlaylistRequest, LessonStatus,
        ReviewLessonRequest, SpacedReviewAction, SpawnCourseTodoRequest, UpdateLessonStatusRequest,
    },
    dashboards::{
        CreateDashboardRequest, CreateWidgetRequest, GridRect, ReorderDashboardsRequest,
        UpdateDashboardRequest, UpdateWidgetRequest, WidgetRendererKind, WidgetSourceKind,
    },
    error::ApiError,
    finance::{
        AssetClass, AssetListFilter, CreatePortfolioAssetRequest, CurrencyCode,
        FireSimulationRequest, PortfolioAsset, UpdateRetirementConfigRequest,
        UpsertMonthlyInvestmentPlanRequest,
    },
    goals::{
        CreateGoalCheckinRequest, CreateGoalRequest, GoalKeyResult, GoalPillar, GoalStatus,
        UpdateGoalRequest, UpdateKeyResultRequest,
    },
    internal::{McpDomainToolRequest, McpDomainToolResponse, McpMutationRecord, McpToolMode},
    routines::{
        CreateRoutineItemRequest, CreateRoutineRequest, DailyCheckin, DayProfile,
        LogRoutineItemRequest, RoutineLog, RoutineTimeSlot, UpsertDailyCheckinRequest,
    },
    servers::{CreateServerRequest, UpdateServerRequest},
    todos::{
        BulkUpdateTasksRequest, CreateTaskRequest, StartTimerRequest, StopTimerRequest,
        TaskListFilter, UpdateTaskRequest,
    },
};
use hermes_kit::Service;
use rust_decimal::Decimal;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::{LifeOpsService, dashboards::validate_custom_sql_query};

/// Most candles `finance_get_market_candles` returns.
pub const MCP_MAX_CANDLES: usize = 400;

/// The service that owns MCP domain `domain` (the catalog's `dashboards`, `todos`, `routines`,
/// `goals`, `courses`, `finance`, `servers`).
pub fn owner_of_domain(domain: &str) -> Option<Service> {
    match domain {
        "dashboards" => Some(Service::Dashboards),
        "todos" => Some(Service::Todos),
        "routines" => Some(Service::Routines),
        "goals" => Some(Service::Goals),
        "courses" => Some(Service::Courses),
        "finance" => Some(Service::Finance),
        "servers" => Some(Service::Servers),
        _ => None,
    }
}

/// The service that owns the (normalized) tool `tool_name`, from its domain prefix.
pub fn owner_of_tool(tool_name: &str) -> Option<Service> {
    tool_name
        .split_once('_')
        .and_then(|(domain, _)| owner_of_domain(domain))
}

pub fn parse_uuid_arg(args: &Value, keys: &[&str]) -> Result<Uuid, ApiError> {
    for key in keys {
        if let Some(raw) = args.get(*key).and_then(|v| v.as_str()) {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                return Uuid::parse_str(trimmed).map_err(|_| {
                    ApiError::bad_request(format!("Invalid UUID for field '{key}': {trimmed}"))
                });
            }
        }
    }
    Err(ApiError::bad_request(format!(
        "Missing required UUID argument (expected one of: {})",
        keys.join(", ")
    )))
}

pub fn parse_opt_uuid_arg(args: &Value, keys: &[&str]) -> Result<Option<Uuid>, ApiError> {
    for key in keys {
        if let Some(val) = args.get(*key) {
            if val.is_null() {
                continue;
            }
            if let Some(raw) = val.as_str() {
                let trimmed = raw.trim();
                if !trimmed.is_empty() {
                    let parsed = Uuid::parse_str(trimmed).map_err(|_| {
                        ApiError::bad_request(format!("Invalid UUID for field '{key}': {trimmed}"))
                    })?;
                    return Ok(Some(parsed));
                }
            }
        }
    }
    Ok(None)
}

pub fn parse_str_arg<'a>(args: &'a Value, keys: &[&str]) -> Result<&'a str, ApiError> {
    for key in keys {
        if let Some(s) = args.get(*key).and_then(|v| v.as_str()) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Ok(trimmed);
            }
        }
    }
    Err(ApiError::bad_request(format!(
        "Missing required string argument (expected one of: {})",
        keys.join(", ")
    )))
}

pub fn parse_opt_date_arg(args: &Value, key: &str) -> Result<Option<NaiveDate>, ApiError> {
    let Some(raw) = args.get(key).and_then(|v| v.as_str()) else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    NaiveDate::parse_from_str(trimmed, "%Y-%m-%d")
        .map(Some)
        .map_err(|_| {
            ApiError::bad_request(format!("Invalid YYYY-MM-DD date for '{key}': {trimmed}"))
        })
}

/// What a mutating tool changed, how to revert it, and its result.
struct MutationRecord {
    entity_table: Option<String>,
    entity_id: Option<String>,
    undo_kind: String,
    undo_payload: Value,
    result: Value,
}

impl LifeOpsService {
    /// Runs one MCP tool of a domain this process owns (the autonomy gate already ran).
    pub async fn run_mcp_domain_tool(
        &self,
        req: McpDomainToolRequest,
    ) -> Result<McpDomainToolResponse, ApiError> {
        let args = if req.args.is_null() {
            json!({})
        } else {
            req.args
        };
        match req.mode {
            McpToolMode::Read => Ok(McpDomainToolResponse {
                result: self.execute_read_tool(&req.tool_name, &args).await?,
                mutation: None,
            }),
            McpToolMode::Mutate => {
                let m = self
                    .execute_mutating_tool_with_snapshot(&req.tool_name, &args)
                    .await?;
                Ok(McpDomainToolResponse {
                    result: m.result,
                    mutation: Some(McpMutationRecord {
                        entity_table: m.entity_table,
                        entity_id: m.entity_id,
                        undo_kind: m.undo_kind,
                        undo_payload: m.undo_payload,
                    }),
                })
            }
        }
    }

    async fn execute_read_tool(&self, tool_name: &str, args: &Value) -> Result<Value, ApiError> {
        let svc = self;
        match tool_name {
            // Dashboards READ
            "dashboards_list" => {
                let res = svc.list_dashboards().await?;
                Ok(serde_json::to_value(res)?)
            }
            "dashboards_get" => {
                let id_or_slug = args
                    .get("id_or_slug")
                    .or_else(|| args.get("id"))
                    .or_else(|| args.get("slug"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("tactical-ops");
                let res = svc.get_dashboard(id_or_slug).await?;
                Ok(serde_json::to_value(res)?)
            }
            "dashboards_get_life_score" => {
                let res = svc.compute_life_score().await?;
                Ok(serde_json::to_value(res)?)
            }
            // Todos READ
            "todos_list_tasks" => {
                let filter: TaskListFilter =
                    serde_json::from_value(args.clone()).unwrap_or_default();
                let res = svc.list_tasks(filter).await?;
                Ok(serde_json::to_value(res)?)
            }
            "todos_get_task" => {
                let id = parse_uuid_arg(args, &["task_id", "id"])?;
                let res = svc.get_task(id).await?;
                Ok(serde_json::to_value(res)?)
            }
            "todos_list_projects" => {
                let res = svc.list_projects().await?;
                Ok(serde_json::to_value(res)?)
            }
            "todos_get_active_timer" => {
                let res = svc.get_active_timer().await?;
                Ok(serde_json::to_value(res)?)
            }
            // Routines READ
            "routines_list" => {
                let day_profile = args
                    .get("day_profile")
                    .and_then(|v| serde_json::from_value::<DayProfile>(v.clone()).ok());
                let log_date = parse_opt_date_arg(args, "log_date")?;
                let res = svc.list_routines(day_profile, log_date).await?;
                Ok(serde_json::to_value(res)?)
            }
            "routines_get_today" => {
                let day_profile = args
                    .get("day_profile")
                    .and_then(|v| serde_json::from_value::<DayProfile>(v.clone()).ok());
                let res = svc
                    .list_routines(day_profile, Some(Utc::now().date_naive()))
                    .await?;
                Ok(serde_json::to_value(res)?)
            }
            "routines_get_streaks" => {
                let res = svc.get_routines_analytics().await?;
                Ok(serde_json::to_value(res)?)
            }
            "routines_get_checkin" => {
                let date = parse_opt_date_arg(args, "log_date")?
                    .or_else(|| parse_opt_date_arg(args, "date").ok().flatten())
                    .unwrap_or_else(|| Utc::now().date_naive());
                let res = svc.get_checkin(date).await?;
                Ok(serde_json::to_value(res)?)
            }
            // Goals READ
            "goals_list" => {
                let year = args.get("year").and_then(|v| v.as_i64()).map(|y| y as i32);
                let pillar = args
                    .get("pillar")
                    .and_then(|v| serde_json::from_value::<GoalPillar>(v.clone()).ok());
                let status = args
                    .get("status")
                    .and_then(|v| serde_json::from_value::<GoalStatus>(v.clone()).ok());
                let res = svc.list_goals(year, pillar, status).await?;
                Ok(serde_json::to_value(res)?)
            }
            "goals_get_blueprint" => {
                let year = args
                    .get("year")
                    .and_then(|v| v.as_i64())
                    .map(|y| y as i32)
                    .unwrap_or(2026);
                let res = svc.get_goal_blueprint(year).await?;
                Ok(serde_json::to_value(res)?)
            }
            "goals_get_pace_drift" => {
                let year = args.get("year").and_then(|v| v.as_i64()).map(|y| y as i32);
                let res = svc.get_goals_pace_drift(year).await?;
                Ok(serde_json::to_value(res)?)
            }
            // Courses READ
            "courses_list" => {
                let status = args
                    .get("status")
                    .and_then(|v| serde_json::from_value::<CourseStatus>(v.clone()).ok());
                let provider = args
                    .get("provider")
                    .and_then(|v| serde_json::from_value::<CourseProvider>(v.clone()).ok());
                let goal_id = parse_opt_uuid_arg(args, &["goal_id"])?;
                let res = svc.list_courses(status, provider, goal_id).await?;
                Ok(serde_json::to_value(res)?)
            }
            "courses_get_syllabus" => {
                let id = parse_uuid_arg(args, &["course_id", "id"])?;
                let res = svc.get_course(id).await?;
                Ok(serde_json::to_value(res)?)
            }
            "courses_list_youtube_playlists" => {
                let res = svc.list_youtube_playlists().await?;
                Ok(serde_json::to_value(res)?)
            }
            "courses_get_due_reviews" => {
                let res = svc.list_due_spaced_reviews().await?;
                Ok(serde_json::to_value(res)?)
            }
            // Finance READ
            "finance_get_portfolio" => {
                let asset_class = args
                    .get("asset_class")
                    .and_then(|v| serde_json::from_value::<AssetClass>(v.clone()).ok());
                let currency = args
                    .get("currency")
                    .and_then(|v| serde_json::from_value::<CurrencyCode>(v.clone()).ok());
                let res = svc
                    .list_assets(AssetListFilter {
                        in_portfolio: Some(true),
                        is_watchlist: None,
                        asset_class,
                        currency,
                    })
                    .await?;
                Ok(serde_json::to_value(res)?)
            }
            "finance_get_watchlist" => {
                let asset_class = args
                    .get("asset_class")
                    .and_then(|v| serde_json::from_value::<AssetClass>(v.clone()).ok());
                let currency = args
                    .get("currency")
                    .and_then(|v| serde_json::from_value::<CurrencyCode>(v.clone()).ok());
                let res = svc
                    .list_assets(AssetListFilter {
                        in_portfolio: Some(false),
                        is_watchlist: Some(true),
                        asset_class,
                        currency,
                    })
                    .await?;
                Ok(serde_json::to_value(res)?)
            }
            "finance_get_rebalance_plan" => {
                let base_currency = args
                    .get("base_currency")
                    .and_then(|v| serde_json::from_value::<CurrencyCode>(v.clone()).ok());
                let new_contribution_cents = args
                    .get("new_contribution_cents")
                    .or_else(|| args.get("contribution_cents"))
                    .and_then(|v| v.as_i64());
                let res = svc
                    .get_portfolio_allocation(base_currency, new_contribution_cents)
                    .await?;
                Ok(serde_json::to_value(res)?)
            }
            "finance_get_fire_projection" => {
                let req: FireSimulationRequest =
                    serde_json::from_value(args.clone()).unwrap_or_default();
                let res = svc.simulate_retirement(req).await?;
                Ok(serde_json::to_value(res)?)
            }
            "finance_get_positions" => {
                let currency = args
                    .get("currency")
                    .or_else(|| args.get("base_currency"))
                    .and_then(|v| serde_json::from_value::<CurrencyCode>(v.clone()).ok());
                let res = svc.get_portfolio_positions(currency).await?;
                Ok(serde_json::to_value(res)?)
            }
            "finance_get_market_candles" => {
                let symbol = parse_str_arg(args, &["symbol", "ticker"])?;
                let interval = args.get("interval").and_then(|v| v.as_str());
                let range = args.get("range").and_then(|v| v.as_str()).unwrap_or("1M");
                let mut res = svc.get_market_candles(symbol, interval, range).await?;
                // Keep tool results small: the most recent candles only.
                if res.candles.len() > MCP_MAX_CANDLES {
                    res.candles.drain(..res.candles.len() - MCP_MAX_CANDLES);
                }
                if let Some(first) = res.candles.first().map(|c| c.t) {
                    res.events.retain(|e| e.t >= first);
                }
                Ok(serde_json::to_value(res)?)
            }
            "finance_get_monthly_plan" => {
                if let Some(month) = args
                    .get("month")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                {
                    let res = svc.get_monthly_plan(month.trim()).await?;
                    Ok(serde_json::to_value(res)?)
                } else {
                    let plans = svc.list_monthly_plans(Some(1)).await?;
                    if let Some(first) = plans.into_iter().next() {
                        Ok(serde_json::to_value(first)?)
                    } else {
                        let current_month = Utc::now().format("%Y-%m").to_string();
                        let res = svc.get_monthly_plan(&current_month).await?;
                        Ok(serde_json::to_value(res)?)
                    }
                }
            }
            // Servers READ
            "servers_list" => {
                let res = svc.list_servers().await?;
                Ok(serde_json::to_value(res)?)
            }
            "servers_get_summary" => {
                let res = svc.get_servers_summary().await?;
                Ok(serde_json::to_value(res)?)
            }
            "servers_probe_now" => {
                if let Some(server_id) = parse_opt_uuid_arg(args, &["server_id", "id"])? {
                    let res = svc.check_server(server_id).await?;
                    Ok(serde_json::to_value(res)?)
                } else {
                    let res = svc.check_all_servers().await?;
                    Ok(serde_json::to_value(res)?)
                }
            }
            other => Err(ApiError::not_found(format!(
                "Tool '{other}' is not a READ tool"
            ))),
        }
    }

    async fn execute_mutating_tool_with_snapshot(
        &self,
        tool_name: &str,
        args: &Value,
    ) -> Result<MutationRecord, ApiError> {
        let svc = self;

        match tool_name {
            // =================================================================
            // 1. dashboards mutations
            // =================================================================
            "dashboards_create" => {
                let req: CreateDashboardRequest = serde_json::from_value(args.clone())?;
                let created = svc.create_dashboard(req).await?;
                let id = created.dashboard.id;
                Ok(MutationRecord {
                    entity_table: Some("dashboards".to_string()),
                    entity_id: Some(id.to_string()),
                    undo_kind: "delete_created_dashboard".to_string(),
                    undo_payload: json!({ "dashboard_id": id }),
                    result: serde_json::to_value(created)?,
                })
            }
            "dashboards_switch_deck" => {
                let id_or_slug =
                    parse_str_arg(args, &["id_or_slug", "dashboard_id", "id", "slug"])?;
                let all_before = svc.list_dashboards().await?;
                let prev_ids: Vec<Uuid> = all_before.iter().map(|d| d.dashboard.id).collect();
                let target = svc.get_dashboard(id_or_slug).await?;
                let target_id = target.dashboard.id;

                let mut new_order = vec![target_id];
                for id in &prev_ids {
                    if *id != target_id {
                        new_order.push(*id);
                    }
                }
                if !target.dashboard.in_rotation {
                    svc.update_dashboard(
                        target_id,
                        UpdateDashboardRequest {
                            in_rotation: Some(true),
                            ..Default::default()
                        },
                    )
                    .await?;
                }
                let reordered = svc
                    .reorder_dashboards(ReorderDashboardsRequest {
                        dashboard_ids: new_order,
                    })
                    .await?;
                Ok(MutationRecord {
                    entity_table: Some("dashboards".to_string()),
                    entity_id: Some(target_id.to_string()),
                    undo_kind: "restore_dashboard_order".to_string(),
                    undo_payload: json!({
                        "previous_order": prev_ids,
                        "target_id": target_id,
                        "previous_in_rotation": target.dashboard.in_rotation
                    }),
                    result: serde_json::to_value(reordered)?,
                })
            }
            "dashboards_add_widget" => {
                let dashboard_id = parse_uuid_arg(args, &["dashboard_id", "id"])?;
                let title = args
                    .get("title")
                    .and_then(|v| v.as_str())
                    .unwrap_or("New Widget")
                    .to_string();
                let source_kind = args
                    .get("source_kind")
                    .and_then(|v| serde_json::from_value::<WidgetSourceKind>(v.clone()).ok())
                    .unwrap_or(WidgetSourceKind::Builtin);
                let renderer_kind = args
                    .get("renderer_kind")
                    .and_then(|v| serde_json::from_value::<WidgetRendererKind>(v.clone()).ok())
                    .unwrap_or(WidgetRendererKind::Kpi);
                let grid_rect = args
                    .get("grid_rect")
                    .and_then(|v| serde_json::from_value::<GridRect>(v.clone()).ok())
                    .unwrap_or_default();
                let source_config = args
                    .get("source_config")
                    .cloned()
                    .unwrap_or_else(|| json!({"builtin_key": "life_score"}));
                let refresh_interval_seconds = args
                    .get("refresh_interval_seconds")
                    .and_then(|v| v.as_i64())
                    .map(|n| n as i32)
                    .unwrap_or(60);

                let widget = svc
                    .create_widget(
                        dashboard_id,
                        CreateWidgetRequest {
                            title,
                            source_kind,
                            renderer_kind,
                            grid_rect,
                            source_config,
                            refresh_interval_seconds,
                            sort_order: None,
                        },
                    )
                    .await?;
                Ok(MutationRecord {
                    entity_table: Some("dashboard_widgets".to_string()),
                    entity_id: Some(widget.id.to_string()),
                    undo_kind: "delete_created_widget".to_string(),
                    undo_payload: json!({
                        "dashboard_id": widget.dashboard_id,
                        "widget_id": widget.id
                    }),
                    result: serde_json::to_value(widget)?,
                })
            }
            "dashboards_update_layout" => {
                let dashboard_id = parse_uuid_arg(args, &["dashboard_id", "id"])?;
                let snapshot = svc.get_dashboard(&dashboard_id.to_string()).await?;

                let upd_req = UpdateDashboardRequest {
                    slug: args
                        .get("slug")
                        .and_then(|v| v.as_str())
                        .map(str::to_string),
                    title: args
                        .get("title")
                        .and_then(|v| v.as_str())
                        .map(str::to_string),
                    cycle_seconds: args
                        .get("cycle_seconds")
                        .and_then(|v| v.as_i64())
                        .map(|n| n as i32),
                    in_rotation: args.get("in_rotation").and_then(|v| v.as_bool()),
                    sort_order: args
                        .get("sort_order")
                        .and_then(|v| v.as_i64())
                        .map(|n| n as i32),
                    layout_cols: args
                        .get("layout_cols")
                        .and_then(|v| v.as_i64())
                        .map(|n| n as i32),
                    layout_rows: args
                        .get("layout_rows")
                        .and_then(|v| v.as_i64())
                        .map(|n| n as i32),
                };
                if upd_req != UpdateDashboardRequest::default() {
                    svc.update_dashboard(dashboard_id, upd_req).await?;
                }

                if let Some(widget_id) = parse_opt_uuid_arg(args, &["widget_id"])? {
                    let grid_rect = args
                        .get("grid_rect")
                        .and_then(|v| serde_json::from_value::<GridRect>(v.clone()).ok());
                    svc.update_widget(
                        dashboard_id,
                        widget_id,
                        UpdateWidgetRequest {
                            grid_rect,
                            ..Default::default()
                        },
                    )
                    .await?;
                }

                let updated = svc.get_dashboard(&dashboard_id.to_string()).await?;
                Ok(MutationRecord {
                    entity_table: Some("dashboards".to_string()),
                    entity_id: Some(dashboard_id.to_string()),
                    undo_kind: "restore_dashboard_snapshot".to_string(),
                    undo_payload: serde_json::to_value(&snapshot)?,
                    result: serde_json::to_value(updated)?,
                })
            }
            "dashboards_delete" => {
                let dashboard_id = parse_uuid_arg(args, &["dashboard_id", "id"])?;
                let snapshot = svc.get_dashboard(&dashboard_id.to_string()).await?;
                svc.delete_dashboard(dashboard_id).await?;
                Ok(MutationRecord {
                    entity_table: Some("dashboards".to_string()),
                    entity_id: Some(dashboard_id.to_string()),
                    undo_kind: "restore_deleted_dashboard".to_string(),
                    undo_payload: serde_json::to_value(&snapshot)?,
                    result: json!({ "deleted": true, "dashboard_id": dashboard_id }),
                })
            }
            "dashboards_configure_command_widget" => {
                let dashboard_id = parse_uuid_arg(args, &["dashboard_id", "id"])?;
                let command = parse_str_arg(args, &["command", "cmd"])?.to_string();
                let title = args
                    .get("title")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Command Telemetry")
                    .to_string();
                let grid_rect = args
                    .get("grid_rect")
                    .and_then(|v| serde_json::from_value::<GridRect>(v.clone()).ok())
                    .unwrap_or_default();
                let refresh_interval_seconds = args
                    .get("refresh_interval_seconds")
                    .and_then(|v| v.as_i64())
                    .map(|n| n as i32)
                    .unwrap_or(60);

                if let Some(widget_id) = parse_opt_uuid_arg(args, &["widget_id"])? {
                    let deck = svc.get_dashboard(&dashboard_id.to_string()).await?;
                    let prev_widget = deck
                        .widgets
                        .into_iter()
                        .find(|w| w.id == widget_id)
                        .ok_or_else(|| ApiError::not_found("Widget not found on dashboard"))?;
                    let updated = svc
                        .update_widget(
                            dashboard_id,
                            widget_id,
                            UpdateWidgetRequest {
                                title: Some(title),
                                source_kind: Some(WidgetSourceKind::Command),
                                renderer_kind: Some(WidgetRendererKind::Terminal),
                                grid_rect: Some(grid_rect),
                                source_config: Some(json!({ "command": command })),
                                refresh_interval_seconds: Some(refresh_interval_seconds),
                                sort_order: None,
                            },
                        )
                        .await?;
                    Ok(MutationRecord {
                        entity_table: Some("dashboard_widgets".to_string()),
                        entity_id: Some(widget_id.to_string()),
                        undo_kind: "restore_widget_snapshot".to_string(),
                        undo_payload: serde_json::to_value(&prev_widget)?,
                        result: serde_json::to_value(updated)?,
                    })
                } else {
                    let created = svc
                        .create_widget(
                            dashboard_id,
                            CreateWidgetRequest {
                                title,
                                source_kind: WidgetSourceKind::Command,
                                renderer_kind: WidgetRendererKind::Terminal,
                                grid_rect,
                                source_config: json!({ "command": command }),
                                refresh_interval_seconds,
                                sort_order: None,
                            },
                        )
                        .await?;
                    Ok(MutationRecord {
                        entity_table: Some("dashboard_widgets".to_string()),
                        entity_id: Some(created.id.to_string()),
                        undo_kind: "delete_created_widget".to_string(),
                        undo_payload: json!({
                            "dashboard_id": created.dashboard_id,
                            "widget_id": created.id
                        }),
                        result: serde_json::to_value(created)?,
                    })
                }
            }
            "dashboards_configure_sql_widget" => {
                let dashboard_id = parse_uuid_arg(args, &["dashboard_id", "id"])?;
                let query = parse_str_arg(args, &["query", "sql_query", "sql", "statement"])?;
                let validated_sql = validate_custom_sql_query(query)?;
                let title = args
                    .get("title")
                    .and_then(|v| v.as_str())
                    .unwrap_or("SQL Telemetry")
                    .to_string();
                let grid_rect = args
                    .get("grid_rect")
                    .and_then(|v| serde_json::from_value::<GridRect>(v.clone()).ok())
                    .unwrap_or_default();
                let refresh_interval_seconds = args
                    .get("refresh_interval_seconds")
                    .and_then(|v| v.as_i64())
                    .map(|n| n as i32)
                    .unwrap_or(60);

                if let Some(widget_id) = parse_opt_uuid_arg(args, &["widget_id"])? {
                    let deck = svc.get_dashboard(&dashboard_id.to_string()).await?;
                    let prev_widget = deck
                        .widgets
                        .into_iter()
                        .find(|w| w.id == widget_id)
                        .ok_or_else(|| ApiError::not_found("Widget not found on dashboard"))?;
                    let updated = svc
                        .update_widget(
                            dashboard_id,
                            widget_id,
                            UpdateWidgetRequest {
                                title: Some(title),
                                source_kind: Some(WidgetSourceKind::Sql),
                                renderer_kind: Some(WidgetRendererKind::Table),
                                grid_rect: Some(grid_rect),
                                source_config: Some(json!({ "query": validated_sql })),
                                refresh_interval_seconds: Some(refresh_interval_seconds),
                                sort_order: None,
                            },
                        )
                        .await?;
                    Ok(MutationRecord {
                        entity_table: Some("dashboard_widgets".to_string()),
                        entity_id: Some(widget_id.to_string()),
                        undo_kind: "restore_widget_snapshot".to_string(),
                        undo_payload: serde_json::to_value(&prev_widget)?,
                        result: serde_json::to_value(updated)?,
                    })
                } else {
                    let created = svc
                        .create_widget(
                            dashboard_id,
                            CreateWidgetRequest {
                                title,
                                source_kind: WidgetSourceKind::Sql,
                                renderer_kind: WidgetRendererKind::Table,
                                grid_rect,
                                source_config: json!({ "query": validated_sql }),
                                refresh_interval_seconds,
                                sort_order: None,
                            },
                        )
                        .await?;
                    Ok(MutationRecord {
                        entity_table: Some("dashboard_widgets".to_string()),
                        entity_id: Some(created.id.to_string()),
                        undo_kind: "delete_created_widget".to_string(),
                        undo_payload: json!({
                            "dashboard_id": created.dashboard_id,
                            "widget_id": created.id
                        }),
                        result: serde_json::to_value(created)?,
                    })
                }
            }

            // =================================================================
            // 2. todos mutations
            // =================================================================
            "todos_create_task" => {
                let req: CreateTaskRequest = serde_json::from_value(args.clone())?;
                let task = svc.create_task(req).await?;
                Ok(MutationRecord {
                    entity_table: Some("tasks".to_string()),
                    entity_id: Some(task.id.to_string()),
                    undo_kind: "delete_created_task".to_string(),
                    undo_payload: json!({ "task_id": task.id }),
                    result: serde_json::to_value(task)?,
                })
            }
            "todos_complete_task" => {
                let task_id = parse_uuid_arg(args, &["task_id", "id"])?;
                let prev = svc.get_task(task_id).await?;
                let completed = svc.complete_task(task_id).await?;
                Ok(MutationRecord {
                    entity_table: Some("tasks".to_string()),
                    entity_id: Some(task_id.to_string()),
                    undo_kind: "restore_task_snapshot".to_string(),
                    undo_payload: serde_json::to_value(&prev)?,
                    result: serde_json::to_value(completed)?,
                })
            }
            "todos_update_task" => {
                let task_id = parse_uuid_arg(args, &["task_id", "id"])?;
                let prev = svc.get_task(task_id).await?;
                let req: UpdateTaskRequest = serde_json::from_value(args.clone())?;
                let updated = svc.update_task(task_id, req).await?;
                Ok(MutationRecord {
                    entity_table: Some("tasks".to_string()),
                    entity_id: Some(task_id.to_string()),
                    undo_kind: "restore_task_snapshot".to_string(),
                    undo_payload: serde_json::to_value(&prev)?,
                    result: serde_json::to_value(updated)?,
                })
            }
            "todos_start_timer" => {
                let prev_active = svc.get_active_timer().await?;
                let req: StartTimerRequest =
                    serde_json::from_value(args.clone()).unwrap_or_default();
                let started = svc.start_timer(req).await?;
                let started_id = started.session.as_ref().map(|s| s.id);
                Ok(MutationRecord {
                    entity_table: Some("time_sessions".to_string()),
                    entity_id: started_id.map(|id| id.to_string()),
                    undo_kind: "discard_started_timer".to_string(),
                    undo_payload: json!({
                        "started_session_id": started_id,
                        "prev_active_session": prev_active.session
                    }),
                    result: serde_json::to_value(started)?,
                })
            }
            "todos_stop_timer" => {
                let req: StopTimerRequest =
                    serde_json::from_value(args.clone()).unwrap_or_default();
                let stopped = svc.stop_timer(req).await?;
                Ok(MutationRecord {
                    entity_table: Some("time_sessions".to_string()),
                    entity_id: Some(stopped.id.to_string()),
                    undo_kind: "reopen_stopped_timer".to_string(),
                    undo_payload: serde_json::to_value(&stopped)?,
                    result: serde_json::to_value(stopped)?,
                })
            }
            "todos_delete_task" => {
                let task_id = parse_uuid_arg(args, &["task_id", "id"])?;
                let prev = svc.get_task(task_id).await?;
                svc.delete_task(task_id).await?;
                Ok(MutationRecord {
                    entity_table: Some("tasks".to_string()),
                    entity_id: Some(task_id.to_string()),
                    undo_kind: "restore_task_snapshot".to_string(),
                    undo_payload: serde_json::to_value(&prev)?,
                    result: json!({ "deleted": true, "task_id": task_id }),
                })
            }
            "todos_bulk_update_tasks" => {
                let req: BulkUpdateTasksRequest = serde_json::from_value(args.clone())?;
                let mut prev_tasks = Vec::new();
                for tid in &req.task_ids {
                    if let Ok(t) = svc.get_task(*tid).await {
                        prev_tasks.push(t);
                    }
                }
                let updated = svc.bulk_update_tasks(req).await?;
                Ok(MutationRecord {
                    entity_table: Some("tasks".to_string()),
                    entity_id: Some("bulk".to_string()),
                    undo_kind: "restore_tasks_bulk".to_string(),
                    undo_payload: serde_json::to_value(&prev_tasks)?,
                    result: serde_json::to_value(updated)?,
                })
            }
            "todos_delete_project" => {
                let project_id = parse_uuid_arg(args, &["project_id", "id"])?;
                let prev_project = svc.get_project(project_id).await?;
                let linked_task_ids: Vec<Uuid> = sqlx::query_scalar(
                    "SELECT id FROM tasks WHERE project_id = $1 AND deleted_at IS NULL",
                )
                .bind(project_id)
                .fetch_all(&self.pool)
                .await?;
                svc.delete_project(project_id).await?;
                Ok(MutationRecord {
                    entity_table: Some("projects".to_string()),
                    entity_id: Some(project_id.to_string()),
                    undo_kind: "restore_deleted_project".to_string(),
                    undo_payload: json!({
                        "project": prev_project,
                        "task_ids": linked_task_ids
                    }),
                    result: json!({ "deleted": true, "project_id": project_id }),
                })
            }

            // =================================================================
            // 3. routines mutations
            // =================================================================
            "routines_log_item" => {
                let routine_item_id = parse_uuid_arg(args, &["routine_item_id", "item_id", "id"])?;
                let log_date = parse_opt_date_arg(args, "log_date")?
                    .unwrap_or_else(|| Utc::now().date_naive());
                let status = args
                    .get("status")
                    .and_then(|v| {
                        serde_json::from_value::<hermes_domain::routines::RoutineLogStatus>(
                            v.clone(),
                        )
                        .ok()
                    })
                    .unwrap_or(hermes_domain::routines::RoutineLogStatus::Completed);
                let numeric_value = args
                    .get("numeric_value")
                    .and_then(|v| serde_json::from_value::<Decimal>(v.clone()).ok());
                let notes = args
                    .get("notes")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .to_string();

                let existing_log: Option<RoutineLog> = sqlx::query_as(
                    "SELECT * FROM routine_logs WHERE routine_item_id = $1 AND log_date = $2 AND deleted_at IS NULL",
                )
                .bind(routine_item_id)
                .bind(log_date)
                .fetch_optional(&self.pool)
                .await?;

                let logged = svc
                    .log_routine_item(LogRoutineItemRequest {
                        routine_item_id,
                        log_date: Some(log_date),
                        status,
                        numeric_value,
                        notes,
                    })
                    .await?;

                Ok(MutationRecord {
                    entity_table: Some("routine_logs".to_string()),
                    entity_id: Some(logged.id.to_string()),
                    undo_kind: "restore_routine_log".to_string(),
                    undo_payload: json!({
                        "log_id": logged.id,
                        "previous_log": existing_log
                    }),
                    result: serde_json::to_value(logged)?,
                })
            }
            "routines_upsert_checkin" => {
                let log_date = parse_opt_date_arg(args, "log_date")?
                    .or_else(|| parse_opt_date_arg(args, "date").ok().flatten())
                    .unwrap_or_else(|| Utc::now().date_naive());
                let existing: Option<DailyCheckin> = sqlx::query_as(
                    "SELECT * FROM daily_checkins WHERE log_date = $1 AND deleted_at IS NULL",
                )
                .bind(log_date)
                .fetch_optional(&self.pool)
                .await?;

                let req: UpsertDailyCheckinRequest = serde_json::from_value(args.clone())?;
                let checkin = svc.upsert_checkin(log_date, req).await?;
                Ok(MutationRecord {
                    entity_table: Some("daily_checkins".to_string()),
                    entity_id: Some(log_date.to_string()),
                    undo_kind: "restore_daily_checkin".to_string(),
                    undo_payload: json!({
                        "log_date": log_date,
                        "previous": existing
                    }),
                    result: serde_json::to_value(checkin)?,
                })
            }
            "routines_set_day_profile" => {
                let log_date = parse_opt_date_arg(args, "log_date")?
                    .or_else(|| parse_opt_date_arg(args, "date").ok().flatten())
                    .unwrap_or_else(|| Utc::now().date_naive());
                let day_profile: DayProfile = serde_json::from_value(
                    args.get("day_profile")
                        .cloned()
                        .unwrap_or_else(|| Value::String("workday".to_string())),
                )?;
                let existing: Option<DailyCheckin> = sqlx::query_as(
                    "SELECT * FROM daily_checkins WHERE log_date = $1 AND deleted_at IS NULL",
                )
                .bind(log_date)
                .fetch_optional(&self.pool)
                .await?;

                let checkin = svc.set_day_profile(log_date, day_profile).await?;
                Ok(MutationRecord {
                    entity_table: Some("daily_checkins".to_string()),
                    entity_id: Some(log_date.to_string()),
                    undo_kind: "restore_daily_checkin".to_string(),
                    undo_payload: json!({
                        "log_date": log_date,
                        "previous": existing
                    }),
                    result: serde_json::to_value(checkin)?,
                })
            }
            "routines_save_template" => {
                let name = parse_str_arg(args, &["name", "title"])?.to_string();
                let time_slot = args
                    .get("time_slot")
                    .and_then(|v| serde_json::from_value::<RoutineTimeSlot>(v.clone()).ok())
                    .unwrap_or_default();
                let day_profile = args
                    .get("day_profile")
                    .and_then(|v| serde_json::from_value::<DayProfile>(v.clone()).ok())
                    .unwrap_or_default();

                if let Some(routine_id) = parse_opt_uuid_arg(args, &["routine_id", "id"])? {
                    let prev = svc.get_routine(routine_id, None).await?;
                    let updated = svc
                        .update_routine(
                            routine_id,
                            hermes_domain::routines::UpdateRoutineRequest {
                                name: Some(name),
                                time_slot: Some(time_slot),
                                day_profile: Some(day_profile),
                                ..Default::default()
                            },
                        )
                        .await?;
                    Ok(MutationRecord {
                        entity_table: Some("routines".to_string()),
                        entity_id: Some(routine_id.to_string()),
                        undo_kind: "restore_routine_template".to_string(),
                        undo_payload: json!({
                            "created": false,
                            "routine_id": routine_id,
                            "previous": prev
                        }),
                        result: serde_json::to_value(updated)?,
                    })
                } else {
                    let created = svc
                        .create_routine(CreateRoutineRequest {
                            name,
                            time_slot,
                            day_profile,
                            target_start_time: None,
                            sort_order: None,
                            active: true,
                        })
                        .await?;
                    if let Some(items) = args.get("items").and_then(|v| v.as_array()) {
                        for item_val in items {
                            if let Ok(item_req) =
                                serde_json::from_value::<CreateRoutineItemRequest>(item_val.clone())
                            {
                                let _ = svc.create_routine_item(created.routine.id, item_req).await;
                            }
                        }
                    }
                    let full = svc.get_routine(created.routine.id, None).await?;
                    Ok(MutationRecord {
                        entity_table: Some("routines".to_string()),
                        entity_id: Some(created.routine.id.to_string()),
                        undo_kind: "restore_routine_template".to_string(),
                        undo_payload: json!({
                            "created": true,
                            "routine_id": created.routine.id
                        }),
                        result: serde_json::to_value(full)?,
                    })
                }
            }
            "routines_delete" => {
                let routine_id = parse_uuid_arg(args, &["routine_id", "id"])?;
                let prev = svc.get_routine(routine_id, None).await?;
                svc.delete_routine(routine_id).await?;
                Ok(MutationRecord {
                    entity_table: Some("routines".to_string()),
                    entity_id: Some(routine_id.to_string()),
                    undo_kind: "restore_deleted_routine".to_string(),
                    undo_payload: serde_json::to_value(&prev)?,
                    result: json!({ "deleted": true, "routine_id": routine_id }),
                })
            }

            // =================================================================
            // 4. goals mutations
            // =================================================================
            "goals_log_checkin" => {
                let goal_id = parse_uuid_arg(args, &["goal_id", "id"])?;
                let prev_goal = svc.get_goal(goal_id).await?;
                let confidence_score = args
                    .get("confidence_score")
                    .and_then(|v| v.as_i64())
                    .map(|n| n as i16)
                    .unwrap_or(prev_goal.goal.confidence_score);
                let progress_snapshot = args
                    .get("progress_snapshot")
                    .and_then(|v| serde_json::from_value::<Decimal>(v.clone()).ok());
                let checkin = svc
                    .create_goal_checkin(
                        goal_id,
                        CreateGoalCheckinRequest {
                            checkin_date: parse_opt_date_arg(args, "checkin_date")?,
                            progress_snapshot,
                            confidence_score,
                            wins_md: args
                                .get("wins_md")
                                .and_then(|v| v.as_str())
                                .unwrap_or_default()
                                .to_string(),
                            blockers_md: args
                                .get("blockers_md")
                                .and_then(|v| v.as_str())
                                .unwrap_or_default()
                                .to_string(),
                            next_steps_md: args
                                .get("next_steps_md")
                                .and_then(|v| v.as_str())
                                .unwrap_or_default()
                                .to_string(),
                            kr_id: parse_opt_uuid_arg(args, &["kr_id"])?,
                            kr_current_value: args
                                .get("kr_current_value")
                                .or_else(|| args.get("current_value"))
                                .and_then(|v| serde_json::from_value::<Decimal>(v.clone()).ok()),
                        },
                    )
                    .await?;
                Ok(MutationRecord {
                    entity_table: Some("goal_checkins".to_string()),
                    entity_id: Some(checkin.id.to_string()),
                    undo_kind: "undo_goal_checkin".to_string(),
                    undo_payload: json!({
                        "checkin_id": checkin.id,
                        "previous_goal": prev_goal
                    }),
                    result: serde_json::to_value(checkin)?,
                })
            }
            "goals_update_kr_progress" => {
                let kr_id = parse_uuid_arg(args, &["kr_id", "id"])?;
                let prev_kr: GoalKeyResult =
                    sqlx::query_as("SELECT * FROM goal_key_results WHERE id = $1")
                        .bind(kr_id)
                        .fetch_one(&self.pool)
                        .await?;
                let current_value = args
                    .get("current_value")
                    .and_then(|v| serde_json::from_value::<Decimal>(v.clone()).ok());
                let milestones_json = args.get("milestones_json").cloned();
                let updated = svc
                    .update_key_result(
                        kr_id,
                        UpdateKeyResultRequest {
                            current_value,
                            milestones_json,
                            ..Default::default()
                        },
                    )
                    .await?;
                Ok(MutationRecord {
                    entity_table: Some("goal_key_results".to_string()),
                    entity_id: Some(kr_id.to_string()),
                    undo_kind: "restore_kr_snapshot".to_string(),
                    undo_payload: serde_json::to_value(&prev_kr)?,
                    result: serde_json::to_value(updated)?,
                })
            }
            "goals_create_or_update" => {
                if let Some(goal_id) = parse_opt_uuid_arg(args, &["goal_id", "id"])? {
                    let prev = svc.get_goal(goal_id).await?;
                    let req: UpdateGoalRequest = serde_json::from_value(args.clone())?;
                    let updated = svc.update_goal(goal_id, req).await?;
                    Ok(MutationRecord {
                        entity_table: Some("goals".to_string()),
                        entity_id: Some(goal_id.to_string()),
                        undo_kind: "restore_goal_snapshot".to_string(),
                        undo_payload: serde_json::to_value(&prev)?,
                        result: serde_json::to_value(updated)?,
                    })
                } else {
                    let title = parse_str_arg(args, &["title", "name"])?.to_string();
                    let pillar = args
                        .get("pillar")
                        .and_then(|v| serde_json::from_value::<GoalPillar>(v.clone()).ok())
                        .unwrap_or(GoalPillar::Systems);
                    let year = args
                        .get("year")
                        .and_then(|v| v.as_i64())
                        .map(|y| y as i32)
                        .unwrap_or(2026);
                    let status = args
                        .get("status")
                        .and_then(|v| serde_json::from_value::<GoalStatus>(v.clone()).ok())
                        .unwrap_or(GoalStatus::InProgress);
                    let created = svc
                        .create_goal(CreateGoalRequest {
                            year,
                            pillar,
                            code: args
                                .get("code")
                                .and_then(|v| v.as_str())
                                .map(str::to_string),
                            title,
                            why_motivation_md: args
                                .get("why_motivation_md")
                                .and_then(|v| v.as_str())
                                .unwrap_or_default()
                                .to_string(),
                            status,
                            priority_rank: args
                                .get("priority_rank")
                                .and_then(|v| v.as_i64())
                                .map(|n| n as i32),
                            target_date: parse_opt_date_arg(args, "target_date")?,
                            confidence_score: args
                                .get("confidence_score")
                                .and_then(|v| v.as_i64())
                                .map(|n| n as i16),
                            blueprint_pos: None,
                        })
                        .await?;
                    Ok(MutationRecord {
                        entity_table: Some("goals".to_string()),
                        entity_id: Some(created.goal.id.to_string()),
                        undo_kind: "delete_created_goal".to_string(),
                        undo_payload: json!({ "goal_id": created.goal.id }),
                        result: serde_json::to_value(created)?,
                    })
                }
            }
            "goals_delete" => {
                let goal_id = parse_uuid_arg(args, &["goal_id", "id"])?;
                let prev = svc.get_goal(goal_id).await?;
                svc.delete_goal(goal_id).await?;
                Ok(MutationRecord {
                    entity_table: Some("goals".to_string()),
                    entity_id: Some(goal_id.to_string()),
                    undo_kind: "restore_deleted_goal".to_string(),
                    undo_payload: serde_json::to_value(&prev)?,
                    result: json!({ "deleted": true, "goal_id": goal_id }),
                })
            }

            // =================================================================
            // 5. courses mutations
            // =================================================================
            "courses_update_lesson_status" => {
                let lesson_id = parse_uuid_arg(args, &["lesson_id", "id"])?;
                let prev_lesson: CourseLesson =
                    sqlx::query_as("SELECT * FROM course_lessons WHERE id = $1")
                        .bind(lesson_id)
                        .fetch_one(&self.pool)
                        .await?;
                let status: LessonStatus = serde_json::from_value(
                    args.get("status")
                        .cloned()
                        .unwrap_or_else(|| Value::String("completed".to_string())),
                )?;
                let key_summary_md = args
                    .get("key_summary_md")
                    .and_then(|v| v.as_str())
                    .map(str::to_string);
                let updated = svc
                    .patch_course_lesson_status(
                        lesson_id,
                        UpdateLessonStatusRequest {
                            status,
                            key_summary_md,
                        },
                    )
                    .await?;
                Ok(MutationRecord {
                    entity_table: Some("course_lessons".to_string()),
                    entity_id: Some(lesson_id.to_string()),
                    undo_kind: "restore_lesson_snapshot".to_string(),
                    undo_payload: serde_json::to_value(&prev_lesson)?,
                    result: serde_json::to_value(updated)?,
                })
            }
            "courses_complete_review" => {
                let lesson_id = parse_uuid_arg(args, &["lesson_id", "id"])?;
                let prev_lesson: CourseLesson =
                    sqlx::query_as("SELECT * FROM course_lessons WHERE id = $1")
                        .bind(lesson_id)
                        .fetch_one(&self.pool)
                        .await?;
                let action = args
                    .get("action")
                    .and_then(|v| serde_json::from_value::<SpacedReviewAction>(v.clone()).ok())
                    .unwrap_or(SpacedReviewAction::Complete);
                let req = ReviewLessonRequest {
                    action,
                    rating: args
                        .get("rating")
                        .and_then(|v| v.as_str())
                        .map(str::to_string),
                    snooze_days: args.get("snooze_days").and_then(|v| v.as_i64()),
                };
                let updated = svc.complete_lesson_review(lesson_id, req).await?;
                Ok(MutationRecord {
                    entity_table: Some("course_lessons".to_string()),
                    entity_id: Some(lesson_id.to_string()),
                    undo_kind: "restore_lesson_snapshot".to_string(),
                    undo_payload: serde_json::to_value(&prev_lesson)?,
                    result: serde_json::to_value(updated)?,
                })
            }
            "courses_spawn_lab_todo" => {
                let course_id = parse_uuid_arg(args, &["course_id", "id"])?;
                let title = parse_str_arg(args, &["title"])?.to_string();
                let lesson_id = parse_opt_uuid_arg(args, &["lesson_id"])?;
                let scheduled_date = parse_opt_date_arg(args, "scheduled_date")?;
                let task = svc
                    .spawn_course_todo(
                        course_id,
                        SpawnCourseTodoRequest {
                            title,
                            lesson_id,
                            scheduled_date,
                        },
                    )
                    .await?;
                Ok(MutationRecord {
                    entity_table: Some("tasks".to_string()),
                    entity_id: Some(task.id.to_string()),
                    undo_kind: "delete_created_task".to_string(),
                    undo_payload: json!({ "task_id": task.id }),
                    result: serde_json::to_value(task)?,
                })
            }
            "courses_import_youtube_playlist" => {
                let playlist_id = parse_str_arg(args, &["playlist_id", "id"])?.to_string();
                let existed: Option<Uuid> = sqlx::query_scalar(
                    "SELECT id FROM courses WHERE youtube_playlist_id = $1 LIMIT 1",
                )
                .bind(&playlist_id)
                .fetch_optional(&self.pool)
                .await?;
                let req = ImportYoutubePlaylistRequest {
                    playlist_id,
                    goal_id: parse_opt_uuid_arg(args, &["goal_id"])?,
                    title_override: args
                        .get("title_override")
                        .and_then(|v| v.as_str())
                        .map(str::to_string),
                };
                let res = svc.import_youtube_playlist(req).await?;
                Ok(MutationRecord {
                    entity_table: Some("courses".to_string()),
                    entity_id: Some(res.course.id.to_string()),
                    undo_kind: "delete_created_course".to_string(),
                    undo_payload: json!({
                        "course_id": res.course.id,
                        "existed_before": existed.is_some()
                    }),
                    result: serde_json::to_value(res)?,
                })
            }
            "courses_delete" => {
                let course_id = parse_uuid_arg(args, &["course_id", "id"])?;
                let prev = svc.get_course(course_id).await?;
                svc.delete_course(course_id).await?;
                Ok(MutationRecord {
                    entity_table: Some("courses".to_string()),
                    entity_id: Some(course_id.to_string()),
                    undo_kind: "restore_deleted_course".to_string(),
                    undo_payload: serde_json::to_value(&prev)?,
                    result: json!({ "deleted": true, "course_id": course_id }),
                })
            }

            // =================================================================
            // 6. finance mutations (executed after human approval!)
            // =================================================================
            "finance_upsert_asset" => {
                let req: CreatePortfolioAssetRequest = serde_json::from_value(args.clone())?;
                let prev_asset: Option<PortfolioAsset> = if let Some(id) = req.id {
                    svc.get_asset(id).await.ok()
                } else {
                    sqlx::query_as(
                        "SELECT * FROM portfolio_assets WHERE UPPER(symbol) = UPPER($1) LIMIT 1",
                    )
                    .bind(req.symbol.trim())
                    .fetch_optional(&self.pool)
                    .await?
                };
                let asset = svc.upsert_asset(req).await?;
                Ok(MutationRecord {
                    entity_table: Some("portfolio_assets".to_string()),
                    entity_id: Some(asset.id.to_string()),
                    undo_kind: "restore_asset_snapshot".to_string(),
                    undo_payload: json!({
                        "asset_id": asset.id,
                        "previous_asset": prev_asset
                    }),
                    result: serde_json::to_value(asset)?,
                })
            }
            "finance_delete_asset" => {
                let asset_id = parse_uuid_arg(args, &["asset_id", "id"])?;
                let prev = svc.get_asset(asset_id).await?;
                svc.delete_asset(asset_id).await?;
                Ok(MutationRecord {
                    entity_table: Some("portfolio_assets".to_string()),
                    entity_id: Some(asset_id.to_string()),
                    undo_kind: "restore_deleted_asset".to_string(),
                    undo_payload: serde_json::to_value(&prev)?,
                    result: json!({ "deleted": true, "asset_id": asset_id }),
                })
            }
            "finance_upsert_monthly_plan" => {
                let month = parse_str_arg(args, &["month"])?.to_string();
                let existing: Option<hermes_domain::finance::MonthlyInvestmentPlan> =
                    sqlx::query_as("SELECT * FROM monthly_investment_plans WHERE month = $1")
                        .bind(&month)
                        .fetch_optional(&self.pool)
                        .await?;
                let req: UpsertMonthlyInvestmentPlanRequest = serde_json::from_value(args.clone())?;
                let plan = svc.upsert_monthly_plan(&month, req).await?;
                Ok(MutationRecord {
                    entity_table: Some("monthly_investment_plans".to_string()),
                    entity_id: Some(month.clone()),
                    undo_kind: "restore_monthly_plan".to_string(),
                    undo_payload: json!({
                        "month": month,
                        "previous": existing
                    }),
                    result: serde_json::to_value(plan)?,
                })
            }
            "finance_update_retirement_config" => {
                let prev = svc.get_retirement_config().await?;
                let req: UpdateRetirementConfigRequest = serde_json::from_value(args.clone())?;
                let updated = svc.update_retirement_config(req).await?;
                Ok(MutationRecord {
                    entity_table: Some("retirement_config".to_string()),
                    entity_id: Some("1".to_string()),
                    undo_kind: "restore_retirement_config".to_string(),
                    undo_payload: serde_json::to_value(&prev)?,
                    result: serde_json::to_value(updated)?,
                })
            }

            // =================================================================
            // 7. servers mutations
            // =================================================================
            "servers_create_or_update" => {
                if let Some(server_id) = parse_opt_uuid_arg(args, &["server_id", "id"])? {
                    let prev = svc.get_server(server_id).await?;
                    let req: UpdateServerRequest = serde_json::from_value(args.clone())?;
                    let updated = svc.update_server(server_id, req).await?;
                    Ok(MutationRecord {
                        entity_table: Some("server_nodes".to_string()),
                        entity_id: Some(server_id.to_string()),
                        undo_kind: "restore_server_snapshot".to_string(),
                        undo_payload: json!({
                            "server_id": server_id,
                            "previous": prev
                        }),
                        result: serde_json::to_value(updated)?,
                    })
                } else {
                    let req: CreateServerRequest = serde_json::from_value(args.clone())?;
                    let created = svc.create_server(req).await?;
                    Ok(MutationRecord {
                        entity_table: Some("server_nodes".to_string()),
                        entity_id: Some(created.id.to_string()),
                        undo_kind: "restore_server_snapshot".to_string(),
                        undo_payload: json!({
                            "server_id": created.id,
                            "previous": Value::Null
                        }),
                        result: serde_json::to_value(created)?,
                    })
                }
            }
            "servers_delete" => {
                let server_id = parse_uuid_arg(args, &["server_id", "id"])?;
                let prev = svc.get_server(server_id).await?;
                svc.delete_server(server_id).await?;
                Ok(MutationRecord {
                    entity_table: Some("server_nodes".to_string()),
                    entity_id: Some(server_id.to_string()),
                    undo_kind: "restore_deleted_server".to_string(),
                    undo_payload: serde_json::to_value(&prev)?,
                    result: json!({ "deleted": true, "server_id": server_id }),
                })
            }
            other => Err(ApiError::not_found(format!(
                "Unknown mutating MCP tool '{other}'"
            ))),
        }
    }
}
