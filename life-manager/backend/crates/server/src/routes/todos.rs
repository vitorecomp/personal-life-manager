//! Todos: projects, tasks and the focus timer / time sessions.
//!
//! Routes owned by the `todos` service (`crate::topology::Service`); the handlers moved here
//! unchanged from the single `build_router`.

use super::prelude::*;

pub fn routes() -> Routes {
    Routes::new()
        // 8. Todos, Projects & Focus Timer (F13)
        .route(
            "/api/projects",
            get(handle_list_projects).post(handle_create_project),
        )
        .route(
            "/api/projects/{id}",
            get(handle_get_project)
                .put(handle_update_project)
                .patch(handle_update_project)
                .delete(handle_delete_project),
        )
        .route("/api/projects/{id}/flow", get(handle_project_flow_by_id))
        .route("/api/tasks", get(handle_list_tasks).post(handle_create_task))
        .route(
            "/api/tasks/perspectives/{perspective}",
            get(handle_list_tasks_by_perspective),
        )
        .route("/api/tasks/parse", post(handle_parse_task))
        .route("/api/tasks/quick-capture", post(handle_parse_task))
        .route("/api/tasks/bulk", post(handle_bulk_tasks))
        .route("/api/tasks/flow", get(handle_task_flow))
        .route("/api/tasks/capacity", get(handle_task_capacity))
        .route(
            "/api/tasks/{id}",
            get(handle_get_task)
                .put(handle_update_task)
                .patch(handle_update_task)
                .delete(handle_delete_task),
        )
        .route(
            "/api/tasks/{id}/status",
            patch(handle_patch_task_status).post(handle_patch_task_status),
        )
        .route("/api/tasks/{id}/complete", post(handle_complete_task))
        .route("/api/time/timer", get(handle_get_active_timer))
        .route("/api/timer/active", get(handle_get_active_timer))
        .route("/api/time-sessions/active", get(handle_get_active_timer))
        .route("/api/time/timer/start", post(handle_start_timer))
        .route("/api/timer/start", post(handle_start_timer))
        .route("/api/time-sessions/start", post(handle_start_timer))
        .route("/api/time/timer/stop", post(handle_stop_timer))
        .route("/api/timer/stop", post(handle_stop_timer))
        .route("/api/time-sessions/stop", post(handle_stop_timer))
        .route("/api/time/timer/discard", post(handle_discard_timer))
        .route("/api/timer/discard", post(handle_discard_timer))
        .route("/api/time-sessions/discard", post(handle_discard_timer))
        .route(
            "/api/time/sessions",
            get(handle_list_time_sessions).post(handle_create_time_session),
        )
        .route(
            "/api/time-sessions",
            get(handle_list_time_sessions).post(handle_create_time_session),
        )
        .route(
            "/api/time/sessions/{id}",
            delete(handle_delete_time_session),
        )
        .route(
            "/api/time-sessions/{id}",
            delete(handle_delete_time_session),
        )
        .route("/api/time/stats", get(handle_get_time_stats))
        .route("/api/time-sessions/stats", get(handle_get_time_stats))
}

// =============================================================================
// 12. Domain 7 — Todos, Projects & Focus Timer (F13)
// =============================================================================

async fn handle_list_projects(
    State(state): State<AppState>,
) -> ServerResult<Json<Vec<Project>>> {
    let projects = state.life_ops.list_projects().await?;
    Ok(Json(projects))
}

async fn handle_create_project(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<Project>)> {
    let req: CreateProjectRequest = parse_json_bytes(&body)?;
    let created = state.life_ops.create_project(req).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn handle_get_project(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<Project>> {
    let project = state.life_ops.get_project(id).await?;
    Ok(Json(project))
}

async fn handle_update_project(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<Json<Project>> {
    let req: UpdateProjectRequest = parse_json_bytes(&body)?;
    let updated = state.life_ops.update_project(id, req).await?;
    Ok(Json(updated))
}

async fn handle_delete_project(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<Value>> {
    state.life_ops.delete_project(id).await?;
    Ok(Json(json!({ "id": id, "deleted": true })))
}

async fn handle_list_tasks(
    State(state): State<AppState>,
    Query(filter): Query<TaskListFilter>,
) -> ServerResult<Json<Vec<Task>>> {
    let tasks = state.life_ops.list_tasks(filter).await?;
    Ok(Json(tasks))
}

async fn handle_list_tasks_by_perspective(
    State(state): State<AppState>,
    AxumPath(perspective): AxumPath<String>,
    Query(mut filter): Query<TaskListFilter>,
) -> ServerResult<Json<Vec<Task>>> {
    filter.perspective = Some(perspective);
    let tasks = state.life_ops.list_tasks(filter).await?;
    Ok(Json(tasks))
}

async fn handle_project_flow_by_id(
    State(state): State<AppState>,
    AxumPath(project_id): AxumPath<Uuid>,
) -> ServerResult<Json<ProjectFlowTopologyResponse>> {
    let flow = state.life_ops.get_task_flow(Some(project_id)).await?;
    Ok(Json(flow))
}

async fn handle_create_task(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<Task>)> {
    let req: CreateTaskRequest = parse_json_bytes(&body)?;
    let created = state.life_ops.create_task(req).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn handle_parse_task(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<Json<QuickCaptureParsed>> {
    let req: QuickCaptureParseRequest = parse_json_bytes(&body)?;
    let parsed = state.life_ops.parse_quick_capture(&req.raw_input)?;
    Ok(Json(parsed))
}

async fn handle_bulk_tasks(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<Json<Vec<Task>>> {
    let req: BulkUpdateTasksRequest = parse_json_bytes(&body)?;
    let tasks = state.life_ops.bulk_update_tasks(req).await?;
    Ok(Json(tasks))
}

async fn handle_task_flow(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<ProjectFlowTopologyResponse>> {
    let project_id = params
        .get("project_id")
        .and_then(|s| Uuid::parse_str(s.trim()).ok());
    let flow = state.life_ops.get_task_flow(project_id).await?;
    Ok(Json(flow))
}

async fn handle_task_capacity(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<TodayCapacityMeter>> {
    let cap_minutes = params
        .get("cap_minutes")
        .or_else(|| params.get("capacity_minutes"))
        .and_then(|s| s.parse::<i32>().ok());
    let cap = state.life_ops.get_today_capacity(cap_minutes).await?;
    Ok(Json(cap))
}

async fn handle_get_task(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<Task>> {
    let task = state.life_ops.get_task(id).await?;
    Ok(Json(task))
}

async fn handle_update_task(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<Json<Task>> {
    let req: UpdateTaskRequest = parse_json_bytes(&body)?;
    let updated = state.life_ops.update_task(id, req).await?;
    Ok(Json(updated))
}

async fn handle_delete_task(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<Value>> {
    state.life_ops.delete_task(id).await?;
    Ok(Json(json!({ "id": id, "deleted": true })))
}

async fn handle_patch_task_status(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<Json<Task>> {
    let req: UpdateTaskStatusRequest = parse_json_bytes(&body)?;
    let updated = state.life_ops.patch_task_status(id, req.status).await?;
    Ok(Json(updated))
}

async fn handle_complete_task(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<Task>> {
    let completed = state.life_ops.complete_task(id).await?;
    Ok(Json(completed))
}

async fn handle_get_active_timer(
    State(state): State<AppState>,
) -> ServerResult<Json<ActiveTimerResponse>> {
    let active = state.life_ops.get_active_timer().await?;
    Ok(Json(active))
}

async fn handle_start_timer(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<Json<ActiveTimerResponse>> {
    let req: StartTimerRequest = parse_optional_json_bytes(&body)?;
    let started = state.life_ops.start_timer(req).await?;
    Ok(Json(started))
}

async fn handle_stop_timer(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<Json<TimeSession>> {
    let req: StopTimerRequest = parse_optional_json_bytes(&body)?;
    let stopped = state.life_ops.stop_timer(req).await?;
    Ok(Json(stopped))
}

async fn handle_discard_timer(
    State(state): State<AppState>,
) -> ServerResult<Json<ActiveTimerResponse>> {
    let discarded = state.life_ops.discard_timer().await?;
    Ok(Json(discarded))
}

async fn handle_list_time_sessions(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<Vec<TimeSession>>> {
    let task_id = params
        .get("task_id")
        .and_then(|s| Uuid::parse_str(s.trim()).ok());
    let limit = params.get("limit").and_then(|s| s.parse::<i64>().ok());
    let sessions = state.life_ops.list_time_sessions(task_id, limit).await?;
    Ok(Json(sessions))
}

async fn handle_create_time_session(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<TimeSession>)> {
    let req: CreateTimeSessionRequest = parse_json_bytes(&body)?;
    let created = state.life_ops.create_time_session(req).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn handle_delete_time_session(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<Value>> {
    state.life_ops.delete_time_session(id).await?;
    Ok(Json(json!({ "id": id, "deleted": true })))
}

async fn handle_get_time_stats(
    State(state): State<AppState>,
) -> ServerResult<Json<TimeStatsResponse>> {
    let stats = state.life_ops.get_time_stats().await?;
    Ok(Json(stats))
}
