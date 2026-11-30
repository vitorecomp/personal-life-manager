//! Courses: syllabus, read-only YouTube playlist import, spaced reviews and quizzes.
//!
//! Routes owned by the `courses` service (`crate::topology::Service`); the handlers moved here
//! unchanged from the single `build_router`.

use super::prelude::*;

pub fn routes() -> Routes {
    Routes::new()
        // 11. Courses, Syllabus, Read-Only YouTube Import & Spaced Repetition (F16)
        .route(
            "/api/courses",
            get(handle_list_courses).post(handle_create_course),
        )
        .route(
            "/api/courses/youtube-playlists",
            get(handle_list_youtube_playlists),
        )
        .route(
            "/api/courses/youtube/playlists",
            get(handle_list_youtube_playlists),
        )
        .route("/api/youtube/playlists", get(handle_list_youtube_playlists))
        .route(
            "/api/courses/import-youtube",
            post(handle_import_youtube_playlist),
        )
        .route(
            "/api/courses/youtube/import",
            post(handle_import_youtube_playlist),
        )
        .route(
            "/api/youtube/import",
            post(handle_import_youtube_playlist),
        )
        .route("/api/courses/reviews/due", get(handle_list_due_reviews))
        .route(
            "/api/courses/spaced-reviews/due",
            get(handle_list_due_reviews),
        )
        .route(
            "/api/courses/lessons/{lesson_id}/review",
            post(handle_complete_lesson_review),
        )
        .route(
            "/api/courses/lessons/{lesson_id}/review/complete",
            post(handle_complete_lesson_review),
        )
        .route(
            "/api/courses/reviews/{lesson_id}/complete",
            post(handle_complete_lesson_review),
        )
        .route(
            "/api/course-lessons/{lesson_id}/review",
            post(handle_complete_lesson_review),
        )
        .route(
            "/api/courses/{id}",
            get(handle_get_course)
                .put(handle_update_course)
                .patch(handle_update_course)
                .delete(handle_delete_course),
        )
        .route(
            "/api/courses/{id}/sync-youtube",
            post(handle_sync_youtube_course),
        )
        .route(
            "/api/courses/{id}/youtube/sync",
            post(handle_sync_youtube_course),
        )
        .route(
            "/api/courses/{id}/import-outline",
            post(handle_import_course_outline),
        )
        .route(
            "/api/courses/{id}/outline",
            post(handle_import_course_outline),
        )
        .route(
            "/api/courses/{id}/modules",
            post(handle_create_course_module),
        )
        .route(
            "/api/courses/modules/{module_id}",
            put(handle_update_course_module)
                .patch(handle_update_course_module)
                .delete(handle_delete_course_module),
        )
        .route(
            "/api/course-modules/{module_id}",
            put(handle_update_course_module)
                .patch(handle_update_course_module)
                .delete(handle_delete_course_module),
        )
        .route(
            "/api/courses/modules/{module_id}/lessons",
            post(handle_create_course_lesson),
        )
        .route(
            "/api/course-modules/{module_id}/lessons",
            post(handle_create_course_lesson),
        )
        .route(
            "/api/courses/lessons/{lesson_id}",
            put(handle_update_course_lesson)
                .patch(handle_update_course_lesson)
                .delete(handle_delete_course_lesson),
        )
        .route(
            "/api/course-lessons/{lesson_id}",
            put(handle_update_course_lesson)
                .patch(handle_update_course_lesson)
                .delete(handle_delete_course_lesson),
        )
        .route(
            "/api/courses/lessons/{lesson_id}/status",
            patch(handle_patch_course_lesson_status).put(handle_patch_course_lesson_status),
        )
        .route(
            "/api/course-lessons/{lesson_id}/status",
            patch(handle_patch_course_lesson_status).put(handle_patch_course_lesson_status),
        )
        .route(
            "/api/courses/{id}/quizzes",
            get(handle_list_course_quizzes).post(handle_create_course_quiz),
        )
        .route("/api/courses/{id}/quiz", post(handle_create_course_quiz))
        .route(
            "/api/courses/{id}/spawn-todo",
            post(handle_spawn_course_todo),
        )
}

// =============================================================================
// 15. Domain 10 — Courses, Syllabus, Read-Only YouTube Import & Reviews (F16)
// =============================================================================

async fn handle_list_courses(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<Vec<Course>>> {
    let status = params
        .get("status")
        .and_then(|s| serde_json::from_value::<CourseStatus>(Value::String(s.clone())).ok());
    let provider = params
        .get("provider")
        .and_then(|s| serde_json::from_value::<CourseProvider>(Value::String(s.clone())).ok());
    let goal_id = params
        .get("goal_id")
        .and_then(|s| Uuid::parse_str(s.trim()).ok());
    let courses = state
        .life_ops
        .list_courses(status, provider, goal_id)
        .await?;
    Ok(Json(courses))
}

async fn handle_create_course(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<CourseSyllabusResponse>)> {
    let req: CreateCourseRequest = parse_json_bytes(&body)?;
    let created = state.life_ops.create_course(req).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn handle_list_youtube_playlists(
    State(state): State<AppState>,
) -> ServerResult<Json<YoutubePlaylistsResponse>> {
    let playlists = state.life_ops.list_youtube_playlists().await?;
    Ok(Json(playlists))
}

async fn handle_import_youtube_playlist(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<CourseSyllabusResponse>)> {
    let req: ImportYoutubePlaylistRequest = parse_json_bytes(&body)?;
    let imported = state.life_ops.import_youtube_playlist(req).await?;
    Ok((StatusCode::CREATED, Json(imported)))
}

async fn handle_list_due_reviews(
    State(state): State<AppState>,
) -> ServerResult<Json<Vec<SpacedReviewDueItem>>> {
    let due = state.life_ops.list_due_spaced_reviews().await?;
    Ok(Json(due))
}

async fn handle_complete_lesson_review(
    State(state): State<AppState>,
    AxumPath(lesson_id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<Json<CourseLesson>> {
    let req: ReviewLessonRequest = parse_optional_json_bytes(&body)?;
    let lesson = state.life_ops.complete_lesson_review(lesson_id, req).await?;
    Ok(Json(lesson))
}

async fn handle_get_course(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<CourseSyllabusResponse>> {
    let course = state.life_ops.get_course(id).await?;
    Ok(Json(course))
}

async fn handle_update_course(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<Json<CourseSyllabusResponse>> {
    let req: UpdateCourseRequest = parse_json_bytes(&body)?;
    let updated = state.life_ops.update_course(id, req).await?;
    Ok(Json(updated))
}

async fn handle_delete_course(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<Value>> {
    state.life_ops.delete_course(id).await?;
    Ok(Json(json!({ "id": id, "deleted": true })))
}

async fn handle_sync_youtube_course(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<CourseSyllabusResponse>> {
    let synced = state.life_ops.sync_youtube_course(id).await?;
    Ok(Json(synced))
}

async fn handle_import_course_outline(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<Json<CourseSyllabusResponse>> {
    let req: ImportOutlineRequest = parse_json_bytes(&body)?;
    let updated = state.life_ops.import_course_outline(id, req).await?;
    Ok(Json(updated))
}

async fn handle_create_course_module(
    State(state): State<AppState>,
    AxumPath(course_id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<CourseModule>)> {
    let req: CreateCourseModuleRequest = parse_json_bytes(&body)?;
    let created = state.life_ops.create_course_module(course_id, req).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn handle_update_course_module(
    State(state): State<AppState>,
    AxumPath(module_id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<Json<CourseModule>> {
    let req: UpdateCourseModuleRequest = parse_json_bytes(&body)?;
    let updated = state.life_ops.update_course_module(module_id, req).await?;
    Ok(Json(updated))
}

async fn handle_delete_course_module(
    State(state): State<AppState>,
    AxumPath(module_id): AxumPath<Uuid>,
) -> ServerResult<Json<Value>> {
    state.life_ops.delete_course_module(module_id).await?;
    Ok(Json(json!({ "id": module_id, "deleted": true })))
}

async fn handle_create_course_lesson(
    State(state): State<AppState>,
    AxumPath(module_id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<CourseLesson>)> {
    let req: CreateCourseLessonRequest = parse_json_bytes(&body)?;
    let created = state.life_ops.create_course_lesson(module_id, req).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn handle_update_course_lesson(
    State(state): State<AppState>,
    AxumPath(lesson_id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<Json<CourseLesson>> {
    let req: UpdateCourseLessonRequest = parse_json_bytes(&body)?;
    let updated = state.life_ops.update_course_lesson(lesson_id, req).await?;
    Ok(Json(updated))
}

async fn handle_patch_course_lesson_status(
    State(state): State<AppState>,
    AxumPath(lesson_id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<Json<CourseLesson>> {
    let req: UpdateLessonStatusRequest = parse_json_bytes(&body)?;
    let updated = state
        .life_ops
        .patch_course_lesson_status(lesson_id, req)
        .await?;
    Ok(Json(updated))
}

async fn handle_delete_course_lesson(
    State(state): State<AppState>,
    AxumPath(lesson_id): AxumPath<Uuid>,
) -> ServerResult<Json<Value>> {
    state.life_ops.delete_course_lesson(lesson_id).await?;
    Ok(Json(json!({ "id": lesson_id, "deleted": true })))
}

async fn handle_list_course_quizzes(
    State(state): State<AppState>,
    AxumPath(course_id): AxumPath<Uuid>,
) -> ServerResult<Json<Vec<CourseQuizResponse>>> {
    let quizzes = state.life_ops.list_course_quizzes(course_id).await?;
    Ok(Json(quizzes))
}

async fn handle_create_course_quiz(
    State(state): State<AppState>,
    AxumPath(course_id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<CourseQuizResponse>)> {
    let req: CourseQuizRequest = parse_optional_json_bytes(&body)?;
    // The quiz is a Hermes session, created by the intelligence domain.
    let (session, created) = state.life_ops.prepare_course_quiz(course_id, req).await?;
    state.intelligence_port().create_session(session).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn handle_spawn_course_todo(
    State(state): State<AppState>,
    AxumPath(course_id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<Task>)> {
    let req: SpawnCourseTodoRequest = parse_json_bytes(&body)?;
    let task = state.life_ops.spawn_course_todo(course_id, req).await?;
    Ok((StatusCode::CREATED, Json(task)))
}
