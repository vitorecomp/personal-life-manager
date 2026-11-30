//! Routines: habit stacks, ideal week, check-ins and the weekly review.
//!
//! Routes owned by the `routines` service (`crate::topology::Service`); the handlers moved here
//! unchanged from the single `build_router`.

use super::prelude::*;

pub fn routes() -> Routes {
    Routes::new()
        // 9. Routines, Habit Engine, Ideal Week & Weekly Review (F14)
        .route(
            "/api/routines",
            get(handle_list_routines).post(handle_create_routine),
        )
        .route("/api/routines/analytics", get(handle_routines_analytics))
        .route(
            "/api/routines/ideal-week",
            get(handle_get_ideal_week)
                .put(handle_replace_ideal_week)
                .post(handle_replace_ideal_week),
        )
        .route(
            "/api/ideal-week",
            get(handle_get_ideal_week)
                .put(handle_replace_ideal_week)
                .post(handle_replace_ideal_week),
        )
        .route(
            "/api/routines/day-profile",
            post(handle_set_day_profile).put(handle_set_day_profile),
        )
        .route(
            "/api/routines/logs",
            get(handle_list_routine_logs).post(handle_log_routine_item),
        )
        .route(
            "/api/routine-logs",
            get(handle_list_routine_logs).post(handle_log_routine_item),
        )
        .route(
            "/api/routines/checkins/{date}",
            get(handle_get_checkin)
                .put(handle_upsert_checkin)
                .post(handle_upsert_checkin),
        )
        .route(
            "/api/checkins/{date}",
            get(handle_get_checkin)
                .put(handle_upsert_checkin)
                .post(handle_upsert_checkin),
        )
        .route(
            "/api/routines/weekly-review",
            get(handle_weekly_review).post(handle_weekly_review),
        )
        .route(
            "/api/routines/weekly-review/summary",
            get(handle_weekly_review).post(handle_weekly_review),
        )
        .route(
            "/api/routines/weekly-review/export",
            post(handle_weekly_review).get(handle_weekly_review),
        )
        .route(
            "/api/weekly-review",
            get(handle_weekly_review).post(handle_weekly_review),
        )
        .route(
            "/api/weekly-review/summary",
            get(handle_weekly_review).post(handle_weekly_review),
        )
        .route(
            "/api/weekly-review/export",
            post(handle_weekly_review).get(handle_weekly_review),
        )
        .route(
            "/api/reviews/weekly",
            get(handle_weekly_review).post(handle_weekly_review),
        )
        .route(
            "/api/reviews/weekly/export",
            post(handle_weekly_review).get(handle_weekly_review),
        )
        .route(
            "/api/reviews/{week_key}",
            get(handle_get_weekly_review_by_key)
                .put(handle_upsert_weekly_review_by_key)
                .post(handle_upsert_weekly_review_by_key),
        )
        .route(
            "/api/routines/reviews/{week_key}",
            get(handle_get_weekly_review_by_key)
                .put(handle_upsert_weekly_review_by_key)
                .post(handle_upsert_weekly_review_by_key),
        )
        .route(
            "/api/reviews/{week_key}/export",
            post(handle_export_weekly_review_by_key).get(handle_get_weekly_review_by_key),
        )
        .route(
            "/api/routines/reviews/{week_key}/export",
            post(handle_export_weekly_review_by_key).get(handle_get_weekly_review_by_key),
        )
        .route(
            "/api/routines/{id}",
            get(handle_get_routine)
                .put(handle_update_routine)
                .patch(handle_update_routine)
                .delete(handle_delete_routine),
        )
        .route("/api/routines/{id}/items", post(handle_create_routine_item))
        .route(
            "/api/routines/items/{item_id}",
            put(handle_update_routine_item)
                .patch(handle_update_routine_item)
                .delete(handle_delete_routine_item),
        )
        .route(
            "/api/routine-items/{item_id}",
            put(handle_update_routine_item)
                .patch(handle_update_routine_item)
                .delete(handle_delete_routine_item),
        )
        .route(
            "/api/routines/items/{item_id}/logs",
            post(handle_log_routine_item_by_path),
        )
        .route(
            "/api/routine-items/{item_id}/logs",
            post(handle_log_routine_item_by_path),
        )
}

// =============================================================================
// 13. Domain 8 — Routines, Habit Engine, Ideal Week & Weekly Review (F14)
// =============================================================================

async fn handle_list_routines(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<Vec<RoutineStackWithItems>>> {
    let day_profile = params
        .get("day_profile")
        .or_else(|| params.get("profile"))
        .and_then(|s| serde_json::from_value::<DayProfile>(Value::String(s.clone())).ok());
    let log_date = params
        .get("date")
        .or_else(|| params.get("log_date"))
        .and_then(|s| NaiveDate::parse_from_str(s.trim(), "%Y-%m-%d").ok());
    let stacks = state.life_ops.list_routines(day_profile, log_date).await?;
    Ok(Json(stacks))
}

async fn handle_create_routine(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<RoutineStackWithItems>)> {
    let req: CreateRoutineRequest = parse_json_bytes(&body)?;
    let created = state.life_ops.create_routine(req).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn handle_routines_analytics(
    State(state): State<AppState>,
) -> ServerResult<Json<RoutineAnalyticsResponse>> {
    let analytics = state.life_ops.get_routines_analytics().await?;
    Ok(Json(analytics))
}

async fn handle_get_ideal_week(
    State(state): State<AppState>,
) -> ServerResult<Json<IdealWeekResponse>> {
    let ideal = state.life_ops.get_ideal_week().await?;
    Ok(Json(ideal))
}

async fn handle_replace_ideal_week(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<Json<IdealWeekResponse>> {
    let req: UpsertIdealWeekRequest = parse_json_bytes(&body)?;
    let updated = state.life_ops.replace_ideal_week(req).await?;
    Ok(Json(updated))
}

async fn handle_set_day_profile(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<Json<DailyCheckin>> {
    let val: Value = parse_json_bytes(&body)?;
    let profile_str = val
        .get("day_profile")
        .or_else(|| val.get("profile"))
        .or_else(|| val.get("day_profile_used"))
        .and_then(|v| v.as_str())
        .ok_or_else(|| ApiError::bad_request("Missing 'day_profile'"))?;
    let day_profile: DayProfile =
        serde_json::from_value(Value::String(profile_str.to_string()))
            .map_err(|e| ApiError::bad_request(format!("Invalid day_profile '{profile_str}': {e}")))?;
    let date = val
        .get("date")
        .or_else(|| val.get("log_date"))
        .and_then(|v| v.as_str())
        .and_then(|s| NaiveDate::parse_from_str(s.trim(), "%Y-%m-%d").ok())
        .unwrap_or_else(|| Utc::now().date_naive());
    let checkin = state.life_ops.set_day_profile(date, day_profile).await?;
    Ok(Json(checkin))
}

async fn handle_list_routine_logs(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<Vec<RoutineLog>>> {
    let log_date = params
        .get("date")
        .or_else(|| params.get("log_date"))
        .and_then(|s| NaiveDate::parse_from_str(s.trim(), "%Y-%m-%d").ok())
        .or_else(|| Some(Utc::now().date_naive()));
    let routines = state.life_ops.list_routines(None, log_date).await?;
    let logs: Vec<RoutineLog> = routines
        .into_iter()
        .flat_map(|r| r.today_logs)
        .collect();
    Ok(Json(logs))
}

async fn handle_log_routine_item(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<Json<RoutineLog>> {
    let req: LogRoutineItemRequest = parse_json_bytes(&body)?;
    let logged = state.life_ops.log_routine_item(req).await?;
    Ok(Json(logged))
}

async fn handle_log_routine_item_by_path(
    State(state): State<AppState>,
    AxumPath(item_id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<Json<RoutineLog>> {
    let mut val: Value = if body.is_empty() {
        json!({})
    } else {
        serde_json::from_slice(&body)
            .map_err(|e| ServerError(ApiError::bad_request(format!("Malformed JSON: {e}"))))?
    };
    normalize_json_payload(&mut val);
    if let Some(obj) = val.as_object_mut() {
        obj.insert(
            "routine_item_id".to_string(),
            Value::String(item_id.to_string()),
        );
    }
    let req: LogRoutineItemRequest = serde_json::from_value(val)?;
    let logged = state.life_ops.log_routine_item(req).await?;
    Ok(Json(logged))
}

async fn handle_get_checkin(
    State(state): State<AppState>,
    AxumPath(date_str): AxumPath<String>,
) -> ServerResult<Json<DailyCheckin>> {
    let date = NaiveDate::parse_from_str(date_str.trim(), "%Y-%m-%d").map_err(|_| {
        ApiError::bad_request(format!("Invalid YYYY-MM-DD date '{}'", date_str.trim()))
    })?;
    let checkin = state.life_ops.get_checkin(date).await?;
    Ok(Json(checkin))
}

async fn handle_upsert_checkin(
    State(state): State<AppState>,
    AxumPath(date_str): AxumPath<String>,
    body: Bytes,
) -> ServerResult<Json<DailyCheckin>> {
    let date = NaiveDate::parse_from_str(date_str.trim(), "%Y-%m-%d").map_err(|_| {
        ApiError::bad_request(format!("Invalid YYYY-MM-DD date '{}'", date_str.trim()))
    })?;
    let req: UpsertDailyCheckinRequest = parse_json_bytes(&body)?;
    let checkin = state.life_ops.upsert_checkin(date, req).await?;
    Ok(Json(checkin))
}

async fn handle_weekly_review(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<WeeklyReviewSummaryResponse>> {
    let week_or_date = params
        .get("week")
        .or_else(|| params.get("date"))
        .map(String::as_str);
    let summary = state
        .life_ops
        .get_weekly_review_summary(week_or_date)
        .await?;
    Ok(Json(summary))
}

fn build_weekly_review_by_key_json(
    summary: &WeeklyReviewSummaryResponse,
    review_json: Option<&Value>,
) -> Value {
    let mut base = serde_json::to_value(summary).unwrap_or_else(|_| json!({}));
    if let Some(obj) = base.as_object_mut() {
        obj.insert("week_key".to_string(), Value::String(summary.iso_week.clone()));
        if let Some(ref vp) = summary.vault_export_path {
            obj.insert("vault_note_path".to_string(), Value::String(vp.clone()));
            obj.insert("export_path".to_string(), Value::String(vp.clone()));
        }
        if let Some(Value::Object(extra)) = review_json {
            for (k, v) in extra {
                obj.insert(k.clone(), v.clone());
            }
        }
    }
    base
}

async fn handle_get_weekly_review_by_key(
    State(state): State<AppState>,
    AxumPath(week_key): AxumPath<String>,
) -> ServerResult<Json<Value>> {
    let (summary, stored) = state
        .life_ops
        .get_weekly_review_json(Some(&week_key))
        .await?;
    Ok(Json(build_weekly_review_by_key_json(&summary, stored.as_ref())))
}

async fn handle_upsert_weekly_review_by_key(
    State(state): State<AppState>,
    AxumPath(week_key): AxumPath<String>,
    body: Bytes,
) -> ServerResult<Json<Value>> {
    let payload: Value = if body.is_empty() {
        json!({})
    } else {
        let mut val: Value = serde_json::from_slice(&body)
            .map_err(|e| ServerError(ApiError::bad_request(format!("Malformed JSON: {e}"))))?;
        normalize_json_payload(&mut val);
        val
    };
    let (summary, saved_json) = state
        .life_ops
        .upsert_weekly_review_by_key(&week_key, Some(payload))
        .await?;
    Ok(Json(build_weekly_review_by_key_json(&summary, Some(&saved_json))))
}

async fn handle_export_weekly_review_by_key(
    State(state): State<AppState>,
    AxumPath(week_key): AxumPath<String>,
    body: Bytes,
) -> ServerResult<Json<Value>> {
    let payload: Option<Value> = if body.is_empty() {
        None
    } else {
        let mut val: Value = serde_json::from_slice(&body)
            .map_err(|e| ServerError(ApiError::bad_request(format!("Malformed JSON: {e}"))))?;
        normalize_json_payload(&mut val);
        Some(val)
    };
    let (summary, saved_json) = state
        .life_ops
        .upsert_weekly_review_by_key(&week_key, payload)
        .await?;
    let mut out = build_weekly_review_by_key_json(&summary, Some(&saved_json));
    if let Some(obj) = out.as_object_mut() {
        obj.insert("status".to_string(), Value::String("exported".to_string()));
    }
    Ok(Json(out))
}

async fn handle_get_routine(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<RoutineStackWithItems>> {
    let log_date = params
        .get("date")
        .or_else(|| params.get("log_date"))
        .and_then(|s| NaiveDate::parse_from_str(s.trim(), "%Y-%m-%d").ok());
    let stack = state.life_ops.get_routine(id, log_date).await?;
    Ok(Json(stack))
}

async fn handle_update_routine(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<Json<RoutineStackWithItems>> {
    let req: UpdateRoutineRequest = parse_json_bytes(&body)?;
    let updated = state.life_ops.update_routine(id, req).await?;
    Ok(Json(updated))
}

async fn handle_delete_routine(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<Value>> {
    state.life_ops.delete_routine(id).await?;
    Ok(Json(json!({ "id": id, "deleted": true })))
}

async fn handle_create_routine_item(
    State(state): State<AppState>,
    AxumPath(routine_id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<RoutineItem>)> {
    let req: CreateRoutineItemRequest = parse_json_bytes(&body)?;
    let created = state.life_ops.create_routine_item(routine_id, req).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn handle_update_routine_item(
    State(state): State<AppState>,
    AxumPath(item_id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<Json<RoutineItem>> {
    let req: UpdateRoutineItemRequest = parse_json_bytes(&body)?;
    let updated = state.life_ops.update_routine_item(item_id, req).await?;
    Ok(Json(updated))
}

async fn handle_delete_routine_item(
    State(state): State<AppState>,
    AxumPath(item_id): AxumPath<Uuid>,
) -> ServerResult<Json<Value>> {
    state.life_ops.delete_routine_item(item_id).await?;
    Ok(Json(json!({ "id": item_id, "deleted": true })))
}
