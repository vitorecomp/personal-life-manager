//! Goals: yearly cycles, goals, key results and goal check-ins.
//!
//! Routes owned by the `goals` service (`crate::topology::Service`); the handlers moved here
//! unchanged from the single `build_router`.

use super::prelude::*;

pub fn routes() -> Routes {
    Routes::new()
        // 10. Goals, OKRs & Q1–Q4 Yearly Blueprint (F15)
        .route(
            "/api/goals/cycles",
            get(handle_list_yearly_cycles).post(handle_upsert_yearly_cycle),
        )
        .route(
            "/api/yearly-cycles",
            get(handle_list_yearly_cycles).post(handle_upsert_yearly_cycle),
        )
        .route(
            "/api/goals/cycles/{year}",
            get(handle_get_yearly_cycle)
                .put(handle_update_yearly_cycle)
                .patch(handle_update_yearly_cycle),
        )
        .route(
            "/api/yearly-cycles/{year}",
            get(handle_get_yearly_cycle)
                .put(handle_update_yearly_cycle)
                .patch(handle_update_yearly_cycle),
        )
        .route(
            "/api/goals/cycles/{year}/blueprint",
            get(handle_get_goal_blueprint_by_year),
        )
        .route(
            "/api/yearly-cycles/{year}/blueprint",
            get(handle_get_goal_blueprint_by_year),
        )
        .route("/api/goals", get(handle_list_goals).post(handle_create_goal))
        .route("/api/goals/blueprint", get(handle_get_goal_blueprint_query))
        .route("/api/goals/pace-drift", get(handle_get_goals_pace_drift))
        .route(
            "/api/goals/{id}",
            get(handle_get_goal)
                .put(handle_update_goal)
                .patch(handle_update_goal)
                .delete(handle_delete_goal),
        )
        .route(
            "/api/goals/{id}/blueprint-pos",
            patch(handle_update_goal_blueprint_pos)
                .put(handle_update_goal_blueprint_pos)
                .post(handle_update_goal_blueprint_pos),
        )
        .route(
            "/api/goals/{id}/position",
            patch(handle_update_goal_blueprint_pos)
                .put(handle_update_goal_blueprint_pos)
                .post(handle_update_goal_blueprint_pos),
        )
        .route(
            "/api/goals/{id}/key-results",
            post(handle_create_key_result),
        )
        .route(
            "/api/goals/key-results/{kr_id}",
            put(handle_update_key_result)
                .patch(handle_update_key_result)
                .delete(handle_delete_key_result),
        )
        .route(
            "/api/key-results/{kr_id}",
            put(handle_update_key_result)
                .patch(handle_update_key_result)
                .delete(handle_delete_key_result),
        )
        .route(
            "/api/goals/{id}/checkins",
            get(handle_list_goal_checkins).post(handle_create_goal_checkin),
        )
}

// =============================================================================
// 14. Domain 9 — Goals, OKRs & Q1–Q4 Yearly Blueprint (F15)
// =============================================================================

async fn handle_list_yearly_cycles(
    State(state): State<AppState>,
) -> ServerResult<Json<Vec<YearlyCycle>>> {
    let cycles = state.life_ops.list_yearly_cycles().await?;
    Ok(Json(cycles))
}

async fn handle_upsert_yearly_cycle(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<Json<YearlyCycle>> {
    let req: UpsertYearlyCycleRequest = parse_json_bytes(&body)?;
    let cycle = state.life_ops.create_yearly_cycle(req).await?;
    Ok(Json(cycle))
}

async fn handle_get_yearly_cycle(
    State(state): State<AppState>,
    AxumPath(year): AxumPath<i32>,
) -> ServerResult<Json<YearlyCycle>> {
    let cycle = state.life_ops.get_yearly_cycle(year).await?;
    Ok(Json(cycle))
}

async fn handle_update_yearly_cycle(
    State(state): State<AppState>,
    AxumPath(year): AxumPath<i32>,
    body: Bytes,
) -> ServerResult<Json<YearlyCycle>> {
    let req: UpdateYearlyCycleRequest = parse_json_bytes(&body)?;
    match state.life_ops.update_yearly_cycle(year, req.clone()).await {
        Ok(updated) => Ok(Json(updated)),
        Err(err) if err.status_code() == 404 => {
            let upserted = state
                .life_ops
                .upsert_yearly_cycle(
                    year,
                    UpsertYearlyCycleRequest {
                        year,
                        theme: req.theme.unwrap_or_else(|| format!("Year {year}")),
                        vision_md: req.vision_md.unwrap_or_default(),
                        anti_goals_md: req.anti_goals_md.unwrap_or_default(),
                        focus_cap_limit: req.focus_cap_limit.unwrap_or(6),
                        status: req.status.unwrap_or_default(),
                    },
                )
                .await?;
            Ok(Json(upserted))
        }
        Err(err) => Err(ServerError(err)),
    }
}

async fn handle_list_goals(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<Vec<GoalWithDetails>>> {
    let year = params.get("year").and_then(|s| s.parse::<i32>().ok());
    let pillar = params
        .get("pillar")
        .and_then(|s| serde_json::from_value::<GoalPillar>(Value::String(s.clone())).ok());
    let status = params
        .get("status")
        .and_then(|s| serde_json::from_value::<GoalStatus>(Value::String(s.clone())).ok());
    let goals = state.life_ops.list_goals(year, pillar, status).await?;
    Ok(Json(goals))
}

async fn handle_create_goal(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<GoalWithDetails>)> {
    let req: CreateGoalRequest = parse_json_bytes(&body)?;
    let created = state.life_ops.create_goal(req).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn handle_get_goal_blueprint_query(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<BlueprintLayoutResponse>> {
    let year = params
        .get("year")
        .and_then(|s| s.parse::<i32>().ok())
        .unwrap_or(2026);
    let bp = state.life_ops.get_goal_blueprint(year).await?;
    Ok(Json(bp))
}

async fn handle_get_goal_blueprint_by_year(
    State(state): State<AppState>,
    AxumPath(year): AxumPath<i32>,
) -> ServerResult<Json<BlueprintLayoutResponse>> {
    let bp = state.life_ops.get_goal_blueprint(year).await?;
    Ok(Json(bp))
}

async fn handle_get_goals_pace_drift(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<Vec<GoalWithDetails>>> {
    let year = params.get("year").and_then(|s| s.parse::<i32>().ok());
    let goals = state.life_ops.get_goals_pace_drift(year).await?;
    Ok(Json(goals))
}

async fn handle_get_goal(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<GoalWithDetails>> {
    let goal = state.life_ops.get_goal(id).await?;
    Ok(Json(goal))
}

async fn handle_update_goal(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<Json<GoalWithDetails>> {
    let req: UpdateGoalRequest = parse_json_bytes(&body)?;
    let updated = state.life_ops.update_goal(id, req).await?;
    Ok(Json(updated))
}

async fn handle_delete_goal(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<Value>> {
    state.life_ops.delete_goal(id).await?;
    Ok(Json(json!({ "id": id, "deleted": true })))
}

async fn handle_update_goal_blueprint_pos(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<Json<GoalWithDetails>> {
    let req: UpdateGoalBlueprintPosRequest = parse_json_bytes(&body)?;
    let updated = state.life_ops.update_goal_blueprint_pos(id, req).await?;
    Ok(Json(updated))
}

async fn handle_create_key_result(
    State(state): State<AppState>,
    AxumPath(goal_id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<GoalKeyResult>)> {
    let req: CreateKeyResultRequest = parse_json_bytes(&body)?;
    let created = state.life_ops.create_key_result(goal_id, req).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn handle_update_key_result(
    State(state): State<AppState>,
    AxumPath(kr_id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<Json<GoalKeyResult>> {
    let req: UpdateKeyResultRequest = parse_json_bytes(&body)?;
    let updated = state.life_ops.update_key_result(kr_id, req).await?;
    Ok(Json(updated))
}

async fn handle_delete_key_result(
    State(state): State<AppState>,
    AxumPath(kr_id): AxumPath<Uuid>,
) -> ServerResult<Json<Value>> {
    state.life_ops.delete_key_result(kr_id).await?;
    Ok(Json(json!({ "id": kr_id, "deleted": true })))
}

async fn handle_list_goal_checkins(
    State(state): State<AppState>,
    AxumPath(goal_id): AxumPath<Uuid>,
) -> ServerResult<Json<Vec<GoalCheckin>>> {
    let checkins = state.life_ops.list_goal_checkins(goal_id).await?;
    Ok(Json(checkins))
}

async fn handle_create_goal_checkin(
    State(state): State<AppState>,
    AxumPath(goal_id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<GoalCheckin>)> {
    let req: CreateGoalCheckinRequest = parse_json_bytes(&body)?;
    let created = state.life_ops.create_goal_checkin(goal_id, req).await?;
    Ok((StatusCode::CREATED, Json(created)))
}
