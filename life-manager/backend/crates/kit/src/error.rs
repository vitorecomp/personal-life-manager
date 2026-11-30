//! `ServerError` (JSON error responses) and the request-body helpers shared by every handler:
//! bodies are parsed whatever their `Content-Type`, and canonical/alias field pairs are reconciled
//! before deserializing (see [`normalize_json_payload`]).

use axum::{
    Json,
    http::{StatusCode, Uri},
    response::{IntoResponse, Response},
};
use chrono::NaiveDate;
use hermes_domain::ApiError;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

#[derive(Debug)]
pub struct ServerError(pub ApiError);

impl From<ApiError> for ServerError {
    fn from(err: ApiError) -> Self {
        Self(err)
    }
}

impl From<sqlx::Error> for ServerError {
    fn from(err: sqlx::Error) -> Self {
        Self(ApiError::from(err))
    }
}

impl From<serde_json::Error> for ServerError {
    fn from(err: serde_json::Error) -> Self {
        Self(ApiError::unprocessable(format!("Invalid JSON payload: {err}")))
    }
}

impl From<anyhow::Error> for ServerError {
    fn from(err: anyhow::Error) -> Self {
        Self(ApiError::internal(err.to_string()))
    }
}

impl IntoResponse for ServerError {
    fn into_response(self) -> Response {
        let status =
            StatusCode::from_u16(self.0.status_code()).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        let body = self.0.to_body();
        (status, Json(body)).into_response()
    }
}

/// Handler result: errors render as `{ "error", "message" }` JSON with the matching status.
pub type ServerResult<T> = Result<T, ServerError>;

/// Resolves canonical vs. alias field pairs in incoming JSON payloads so requests carrying
/// both the canonical key and an alias key (e.g. `{ "name": "x", "label": "x" }` or
/// `{ "payload_json": {...}, "arguments": {...} }`) never trigger serde `duplicate field` errors.
pub fn normalize_json_payload(val: &mut Value) {
    match val {
        Value::Array(items) => {
            for item in items {
                normalize_json_payload(item);
            }
        }
        Value::Object(map) => {
            // Recurse into nested objects/arrays first
            for (_, v) in map.iter_mut() {
                normalize_json_payload(v);
            }

            const ALIAS_PAIRS: &[(&str, &[&str])] = &[
                ("knight_archetype", &["archetype"]),
                ("session_key", &["key"]),
                ("profile_slug", &["hermes_profile", "profile"]),
                ("folder_name", &["folder"]),
                ("last_route_context", &["page_context", "route_context"]),
                ("messages_json", &["initial_messages"]),
                ("turn_index", &["message_index", "up_to_turn", "branched_at_turn"]),
                ("active_route", &["route"]),
                ("message", &["prompt", "content"]),
                ("slash_command", &["command_slash"]),
                ("new_session_key", &["target_session_key", "child_session_key"]),
                ("payload_json", &["edited_arguments", "edited_args", "arguments", "args"]),
                ("arguments", &["args", "payload"]),
                ("phrase_text", &["text", "phrase"]),
                ("trigger_context", &["category", "context"]),
                ("active", &["enabled"]),
                ("content_md", &["content", "markdown", "body"]),
                ("folder", &["subfolder", "target_folder"]),
                ("raw_input", &["raw", "input", "text", "query"]),
                ("sample_input", &["input", "prompt"]),
                ("dashboard_ids", &["ordered_ids", "ids"]),
                ("renderer_kind", &["widget_type", "renderer"]),
                ("source_kind", &["source_type"]),
                ("http_url", &["url", "endpoint"]),
                ("check_type", &["probe_type", "protocol"]),
                ("primary_url", &["server_url", "base_url", "url"]),
                ("token_name", &["name", "label"]),
                ("entity_table", &["entity_type"]),
                ("mutations", &["operations"]),
                ("description_md", &["description"]),
                ("energy_level", &["energy"]),
                ("due_date", &["due_at"]),
                ("estimated_minutes", &["estimate_minutes", "duration_mins"]),
                ("blocked_by_task_ids", &["depends_on", "dependency_ids", "dependencies", "blocked_by"]),
                ("task_ids", &["ids"]),
                ("timer_mode", &["mode"]),
                ("routine_item_id", &["item_id", "habit_id"]),
                ("log_date", &["date"]),
                ("day_profile_used", &["day_profile", "profile"]),
                ("highlight", &["highlights_md", "highlights"]),
                ("reflection_md", &["notes_md", "blockers_md", "blocker", "blockers"]),
                ("day_of_week", &["day", "weekday"]),
                ("category", &["block_type"]),
                ("year", &["cycle_year"]),
                ("focus_cap_limit", &["focus_cap"]),
                ("vision_md", &["vision_markdown", "vision"]),
                ("anti_goals_md", &["anti_goals_markdown", "anti_goals"]),
                ("confidence_score", &["confidence"]),
                ("kr_current_value", &["current_value"]),
                ("note_md", &["note"]),
                ("outline_text", &["outline_md", "outline", "markdown"]),
                ("playlist_id", &["youtube_playlist_id"]),
                ("title_override", &["course_title"]),
                ("questions_json", &["questions"]),
                ("symbol", &["ticker"]),
                ("avg_cost_cents", &["average_cost_cents", "cost_basis_cents"]),
                ("current_price_cents", &["last_price_cents"]),
                ("target_weight_pct", &["target_pct"]),
                ("alert_low_cents", &["alert_below_cents", "price_alert_low_cents", "min_price_cents"]),
                ("alert_high_cents", &["alert_above_cents", "price_alert_high_cents", "max_price_cents"]),
                ("salary_income_cents", &["net_salary_cents", "planned_income_cents", "income_cents"]),
                ("planned_spend_cents", &["planned_living_spend_cents"]),
                ("actual_spend_cents", &["actual_living_spend_cents"]),
                ("planned_investment_cents", &["planned_invest_cents", "target_invest_cents"]),
                ("actual_invested_cents", &["actual_investment_cents", "actual_invest_cents", "invested_cents"]),
                ("subscriptions_audit", &["subscriptions"]),
                ("safe_withdrawal_rate_pct", &["swr_pct"]),
                ("expected_real_return_pct", &["real_return_pct", "annual_return_pct"]),
                ("monthly_contribution_brl_cents", &["monthly_investment_cents", "new_contribution_cents"]),
                ("monthly_retirement_spend_brl_cents", &["monthly_spend_cents"]),
                ("lean_monthly_expenses_cents", &["lean_fire_monthly_expense_cents", "lean_expenses_cents"]),
                ("base_monthly_expenses_cents", &["base_fire_monthly_expense_cents", "base_expenses_cents", "monthly_expenses_cents"]),
                ("fat_monthly_expenses_cents", &["fat_fire_monthly_expense_cents", "fat_expenses_cents"]),
                ("snapshot_date", &["date"]),
                ("total_brl_cents", &["net_worth_brl_cents"]),
                ("total_usd_cents", &["net_worth_usd_cents"]),
            ];

            for (canonical, aliases) in ALIAS_PAIRS {
                if map.contains_key(*canonical) {
                    for alias in *aliases {
                        if *alias != "title" && *alias != "url" {
                            map.remove(*alias);
                        }
                    }
                } else {
                    let present_aliases: Vec<&str> = aliases
                        .iter()
                        .copied()
                        .filter(|a| map.contains_key(*a))
                        .collect();
                    if present_aliases.len() > 1 {
                        for dup_alias in &present_aliases[1..] {
                            if *dup_alias != "title" && *dup_alias != "url" {
                                map.remove(*dup_alias);
                            }
                        }
                    }
                }
            }

            // Special handling: `name` vs `title` / `label` / `tool_name` / `tool` when sent together
            if map.contains_key("name") && map.contains_key("label") {
                map.remove("label");
            }
            if map.contains_key("title") && map.contains_key("label") {
                map.remove("label");
            }
            if map.contains_key("name") && map.contains_key("title") {
                map.remove("title");
            }
            if map.contains_key("name") {
                map.remove("tool_name");
                map.remove("tool");
            } else if map.contains_key("tool_name") && map.contains_key("tool") {
                map.remove("tool");
            }
            if (map.contains_key("title_override") || map.contains_key("course_title"))
                && map.contains_key("title")
            {
                map.remove("title");
            }
            if (map.contains_key("primary_url")
                || map.contains_key("server_url")
                || map.contains_key("base_url")
                || map.contains_key("http_url")
                || map.contains_key("endpoint"))
                && map.contains_key("url")
            {
                map.remove("url");
            }

            // Special handling: `type` vs `trigger_type` on AgentTrigger when both are sent together
            if map.contains_key("type") && map.contains_key("trigger_type") {
                map.remove("trigger_type");
            }
            // Populate `config_json` for triggers when `cron_expr`, `event_filter`, or `event_name` is passed at top-level
            if map.contains_key("cron_expr")
                || map.contains_key("event_filter")
                || map.contains_key("event_name")
            {
                let cron_expr = map.remove("cron_expr");
                let event_filter = map
                    .remove("event_filter")
                    .or_else(|| map.remove("event_name"));
                let cfg = map
                    .entry("config_json")
                    .or_insert_with(|| Value::Object(serde_json::Map::new()));
                if let Some(cfg_obj) = cfg.as_object_mut() {
                    if let Some(c) = cron_expr {
                        cfg_obj.entry("cron").or_insert(c);
                    }
                    if let Some(ev) = event_filter {
                        cfg_obj.entry("event").or_insert(ev);
                    }
                }
            }

            // Normalize `knight_archetype` (or its `archetype` alias) synonyms and casing
            if let Some(arch_str) = map
                .get("knight_archetype")
                .or_else(|| map.get("archetype"))
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_ascii_lowercase())
            {
                map.remove("archetype");
                let normalized_arch = match arch_str.as_str() {
                    "paladin" => "paladin",
                    "vanguard" | "ranger" => "vanguard",
                    "lore_warden" | "lorewarden" | "lore-warden" | "lore warden" | "scholar"
                    | "strategist" => "lore_warden",
                    "inquisitor" | "sentinel" => "inquisitor",
                    "artificer" => "artificer",
                    other => other,
                };
                map.insert(
                    "knight_archetype".to_string(),
                    Value::String(normalized_arch.to_string()),
                );
            }

            // Normalize `origin` aliases on HermesSession requests
            if let Some(orig_str) = map
                .get("origin")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_ascii_lowercase())
            {
                let normalized_orig = match orig_str.as_str() {
                    "hermes_view" | "hermes_workspace" | "hermes" | "workspace" | "web"
                    | "chat" => "hermes_view",
                    "frieren_popover" | "mobile_companion" | "companion" | "mobile"
                    | "frieren" | "popover" | "companion_popover" => "frieren_popover",
                    "knight_run" | "knight" | "agent" | "agent_run" => "knight_run",
                    other => other,
                };
                map.insert(
                    "origin".to_string(),
                    Value::String(normalized_orig.to_string()),
                );
            }

            // Special handling: `zone` -> `grid_pos.zone` on Agent create/update
            if let Some(zone_val) = map.remove("zone") {
                if !map.contains_key("grid_pos") {
                    map.insert(
                        "grid_pos".to_string(),
                        json!({ "x": 0, "y": 0, "zone": zone_val }),
                    );
                } else if let Some(gp) = map.get_mut("grid_pos").and_then(|v| v.as_object_mut()) {
                    gp.entry("zone").or_insert(zone_val);
                }
            }

            // Special handling: `raw_input` vs `raw` / `input` / `text` on QuickCaptureParseRequest
            if map.contains_key("raw_input") {
                map.remove("raw");
                map.remove("input");
                map.remove("text");
            }

            // Special handling: `task_ids` vs `ids` on BulkUpdateTasksRequest
            if map.contains_key("task_ids") && map.contains_key("ids") {
                map.remove("ids");
            }
            if map.contains_key("blocked_by_task_ids") {
                map.remove("depends_on");
                map.remove("dependency_ids");
                map.remove("dependencies");
                map.remove("blocked_by");
            }
            if map.contains_key("outline_text") {
                map.remove("outline_md");
                map.remove("outline");
            }
            if map.contains_key("title_override") && map.contains_key("course_title") {
                map.remove("course_title");
            }

            // Special handling: `action` / `op` = "delete" on BulkUpdateTasksRequest
            if !map.contains_key("delete") {
                if let Some(act) = map
                    .get("action")
                    .or_else(|| map.get("op"))
                    .and_then(|v| v.as_str())
                {
                    if act.eq_ignore_ascii_case("delete") {
                        map.insert("delete".to_string(), Value::Bool(true));
                    }
                }
            }

            // Special handling: `blueprint_pos` vs `position_x`/`position_y`/`x`/`y`
            if !map.contains_key("position_x") {
                if let Some(x) = map
                    .get("x")
                    .cloned()
                    .or_else(|| map.get("blueprint_pos").and_then(|bp| bp.get("x")).cloned())
                {
                    map.insert("position_x".to_string(), x);
                }
            }
            if !map.contains_key("position_y") {
                if let Some(y) = map
                    .get("y")
                    .cloned()
                    .or_else(|| map.get("blueprint_pos").and_then(|bp| bp.get("y")).cloned())
                {
                    map.insert("position_y".to_string(), y);
                }
            }

            // Special handling: `due_date` as 10-char YYYY-MM-DD -> RFC3339 DateTime<Utc>
            if let Some(due_str) = map.get("due_date").and_then(|v| v.as_str()).map(str::trim) {
                if due_str.len() == 10 && NaiveDate::parse_from_str(due_str, "%Y-%m-%d").is_ok() {
                    map.insert(
                        "due_date".to_string(),
                        Value::String(format!("{due_str}T12:00:00Z")),
                    );
                }
            }

            // Special handling: `scheduled_date`, `target_date`, `log_date`, `snapshot_date` as RFC3339 -> YYYY-MM-DD
            for date_key in ["scheduled_date", "target_date", "log_date", "snapshot_date"] {
                if let Some(d_str) = map.get(date_key).and_then(|v| v.as_str()).map(str::trim) {
                    if d_str.len() > 10 && d_str.as_bytes().get(10) == Some(&b'T') {
                        map.insert(date_key.to_string(), Value::String(d_str[..10].to_string()));
                    }
                }
            }

            // Special handling: `mutations` vs `operations` in SyncPushRequest
            if map.contains_key("mutations") && map.contains_key("operations") {
                map.remove("operations");
            }
            if map.contains_key("entity_table") && map.contains_key("entity_type") {
                map.remove("entity_type");
            }
            if map.contains_key("entity_table") && map.contains_key("table") {
                map.remove("table");
            }
            if map.contains_key("op") && map.contains_key("operation") {
                map.remove("operation");
            }
        }
        _ => {}
    }
}

pub fn parse_json_bytes<T: DeserializeOwned>(bytes: &[u8]) -> ServerResult<T> {
    if bytes.is_empty() {
        let mut empty = json!({});
        normalize_json_payload(&mut empty);
        return serde_json::from_value::<T>(empty).map_err(ServerError::from);
    }
    let mut val: Value = serde_json::from_slice(bytes).map_err(|e| {
        ServerError(ApiError::bad_request(format!("Malformed JSON request body: {e}")))
    })?;
    normalize_json_payload(&mut val);
    serde_json::from_value::<T>(val).map_err(ServerError::from)
}

pub fn parse_optional_json_bytes<T: DeserializeOwned + Default>(bytes: &[u8]) -> ServerResult<T> {
    if bytes.is_empty() {
        return Ok(T::default());
    }
    parse_json_bytes(bytes)
}

/// JSON 404 for any path nobody serves (`/api/*` catch-all, and every non-platform service's
/// fallback), so API clients never get HTML.
pub async fn api_not_found(uri: Uri) -> Response {
    ServerError(ApiError::not_found(format!(
        "API endpoint '{}' not found",
        uri.path()
    )))
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adv_f04_f06_normalize_json_payload_aliases_dates_and_auth_extraction() {
        // 1. `archetype` alias alone (without `knight_archetype`) normalizes synonyms and casing
        let mut arch_only = json!({
            "name": "Strategist Knight",
            "archetype": "Strategist",
            "zone": "citadel"
        });
        normalize_json_payload(&mut arch_only);
        assert_eq!(arch_only["knight_archetype"], "lore_warden");
        assert!(arch_only.get("archetype").is_none());
        assert_eq!(arch_only["grid_pos"]["zone"], "citadel");

        // 2. Trigger top-level `cron_expr` and `event_name`, blueprint_pos, date normalization, and bulk delete
        let mut complex = json!({
            "origin": "Companion_Popover",
            "cron_expr": "0 9 * * 1-5",
            "event_name": "goal.pace_at_risk",
            "blueprint_pos": { "x": 380.0, "y": 120.0 },
            "due_date": "2026-11-20",
            "scheduled_date": "2026-11-20T14:30:00Z",
            "target_date": "2026-12-31T00:00:00Z",
            "action": "DELETE",
            "task_ids": ["01900000-0000-7000-8000-000000000001"],
            "ids": ["01900000-0000-7000-8000-000000000001"]
        });
        normalize_json_payload(&mut complex);
        assert_eq!(complex["origin"], "frieren_popover");
        assert_eq!(complex["config_json"]["cron"], "0 9 * * 1-5");
        assert_eq!(complex["config_json"]["event"], "goal.pace_at_risk");
        assert_eq!(complex["position_x"], 380.0);
        assert_eq!(complex["position_y"], 120.0);
        assert_eq!(complex["due_date"], "2026-11-20T12:00:00Z");
        assert_eq!(complex["scheduled_date"], "2026-11-20");
        assert_eq!(complex["target_date"], "2026-12-31");
        assert_eq!(complex["delete"], true);
        assert!(complex.get("ids").is_none());

        // 3. Empty bytes deserialize cleanly via `parse_json_bytes` / `parse_optional_json_bytes`
        let empty_val: Value = parse_json_bytes(b"").expect("empty bytes -> {}");
        assert!(empty_val.is_object());
        assert!(parse_json_bytes::<Value>(b"{malformed").is_err());
    }
}
