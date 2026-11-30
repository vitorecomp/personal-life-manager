//! Character gallery (`/api/gallery*`, `POST /api/agents/{id}/look`): the looks of guild knights
//! and visitors, their review, credits and the AI generation jobs. Owned by the `intelligence`
//! service (`crate::topology::Service`); the logic lives in `hermes_intelligence::gallery`.
//!
//! - `GET /api/gallery[?kind&status&archetype&look&gender]` → looks (AI first, newest first).
//! - `GET|PATCH|DELETE /api/gallery/{id}` (PATCH `{name?, tags?}`; DELETE: AI looks nobody wears).
//! - `GET /api/gallery/{id}/portrait.png`, `GET /api/gallery/{id}/sources/{role}.png` (the sheet
//!   is `GET /api/game/assets/{id}/sheet.png`).
//! - `POST /api/gallery/{id}/approve | reject | retire`.
//! - `POST /api/gallery/{id}/poses/{pose}/regenerate` `{notes?}` (pose: `portrait`, `walk_se`,
//!   `walk_ne`, `work`, `kneel`, `sleep`, `victory`), synchronous → the look.
//! - `POST /api/gallery/{id}/repixelate` `{params?, dry_run?}`.
//! - `GET /api/gallery/credits`, `POST /api/gallery/credits {add}`.
//! - `GET /api/gallery/jobs[?status]`, `POST /api/gallery/jobs` (402 when credits are short, 503
//!   without `NANOBANANA_API`), `GET|DELETE /api/gallery/jobs/{id}` (DELETE: queued only).
//! - `POST /api/agents/{id}/look {asset_id}`.

use hermes_intelligence::gallery::{GalleryError, GalleryFilter, RegenerateTarget};

use super::{
    game::{generate_error_response, if_none_match_hits, parse_body_as},
    prelude::*,
};

pub fn routes() -> Routes {
    Routes::new()
        .route("/api/gallery", get(handle_list_gallery))
        .route(
            "/api/gallery/credits",
            get(handle_gallery_credits).post(handle_add_gallery_credits),
        )
        .route(
            "/api/gallery/jobs",
            get(handle_list_gallery_jobs).post(handle_create_gallery_jobs),
        )
        .route(
            "/api/gallery/jobs/{id}",
            get(handle_get_gallery_job).delete(handle_cancel_gallery_job),
        )
        .route(
            "/api/gallery/{id}",
            get(handle_get_gallery_asset)
                .patch(handle_update_gallery_asset)
                .delete(handle_delete_gallery_asset),
        )
        .route(
            "/api/gallery/{id}/portrait.png",
            get(handle_gallery_portrait),
        )
        .route(
            "/api/gallery/{id}/sources/{file}",
            get(handle_gallery_source),
        )
        .route(
            "/api/gallery/{id}/approve",
            post(handle_approve_gallery_asset),
        )
        .route(
            "/api/gallery/{id}/reject",
            post(handle_reject_gallery_asset),
        )
        .route(
            "/api/gallery/{id}/retire",
            post(handle_retire_gallery_asset),
        )
        .route(
            "/api/gallery/{id}/poses/{pose}/regenerate",
            post(handle_regenerate_gallery_pose),
        )
        .route(
            "/api/gallery/{id}/repixelate",
            post(handle_repixelate_gallery_asset),
        )
        .route("/api/agents/{id}/look", post(handle_set_agent_look))
}

fn gallery_error_response(err: GalleryError) -> Response {
    match err {
        GalleryError::Api(e) => ServerError(e).into_response(),
        GalleryError::Generate(e) => generate_error_response(&e),
    }
}

/// A query value as one of an enum's names, or a 400 listing them.
fn query_enum<T: serde::de::DeserializeOwned>(
    params: &HashMap<String, String>,
    key: &str,
    expected: &str,
) -> ServerResult<Option<T>> {
    match params.get(key).map(|v| v.trim()).filter(|v| !v.is_empty()) {
        None => Ok(None),
        Some(raw) => serde_json::from_value::<T>(Value::String(raw.to_ascii_lowercase()))
            .map(Some)
            .map_err(|_| {
                ServerError(ApiError::bad_request(format!(
                    "unknown {key} '{raw}' (expected: {expected})"
                )))
            }),
    }
}

async fn handle_list_gallery(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<Vec<GalleryAsset>>> {
    let filter = GalleryFilter {
        kind: query_enum(&params, "kind", "knight, visitor")?,
        status: query_enum(&params, "status", "pending, approved, rejected, retired")?,
        archetype: query_enum(
            &params,
            "archetype",
            "paladin, vanguard, lore_warden, inquisitor, artificer",
        )?,
        look: query_enum(&params, "look", "traveler, courier, scribe, pilgrim")?,
        gender: query_enum(&params, "gender", "male, female")?,
    };
    Ok(Json(state.intelligence.list_gallery_assets(filter).await?))
}

async fn handle_get_gallery_asset(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<GalleryAssetDetail>> {
    Ok(Json(state.intelligence.get_gallery_asset(id).await?))
}

async fn handle_update_gallery_asset(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<Json<GalleryAssetDetail>> {
    let req: UpdateGalleryAssetRequest = parse_body_as(&body, None, "gallery update")?;
    Ok(Json(
        state.intelligence.update_gallery_asset(id, req).await?,
    ))
}

async fn handle_delete_gallery_asset(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<StatusCode> {
    state.intelligence.delete_gallery_asset(id).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// PNG bytes revalidated on every use against an ETag (`If-None-Match` → 304).
fn png_response(headers: &HeaderMap, png: Vec<u8>, mime: &str, etag: String) -> Response {
    let cache_headers = [
        (header::CACHE_CONTROL, "no-cache".to_string()),
        (header::ETAG, etag.clone()),
    ];
    if if_none_match_hits(headers, &etag) {
        return (StatusCode::NOT_MODIFIED, cache_headers).into_response();
    }
    (
        StatusCode::OK,
        cache_headers,
        [
            (header::CONTENT_TYPE, mime.to_string()),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
        ],
        png,
    )
        .into_response()
}

async fn handle_gallery_portrait(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
    headers: HeaderMap,
) -> ServerResult<Response> {
    let (png, updated_at) = state.intelligence.gallery_portrait(id).await?;
    let etag = format!("\"p{}\"", updated_at.timestamp_micros());
    Ok(png_response(&headers, png, "image/png", etag))
}

/// `{role}.png`, role `reference`, `portrait` or `pose:<name>`.
async fn handle_gallery_source(
    State(state): State<AppState>,
    AxumPath((id, file)): AxumPath<(Uuid, String)>,
    headers: HeaderMap,
) -> ServerResult<Response> {
    let role = file.strip_suffix(".png").unwrap_or(&file);
    let known = role == "reference"
        || role == "portrait"
        || role
            .strip_prefix("pose:")
            .is_some_and(|p| GalleryPose::parse(p).is_some());
    if !known {
        return Err(ServerError(ApiError::not_found(format!(
            "unknown source '{file}' (expected reference.png, portrait.png or pose:<name>.png)"
        ))));
    }
    let (png, mime, created_at) = state.intelligence.gallery_source(id, role).await?;
    let mime = if mime.starts_with("image/") {
        mime
    } else {
        "image/png".to_string()
    };
    let etag = format!("\"s{}\"", created_at.timestamp_micros());
    Ok(png_response(&headers, png, &mime, etag))
}

async fn review(
    state: &AppState,
    id: Uuid,
    status: GalleryReviewStatus,
) -> ServerResult<Json<GalleryAssetDetail>> {
    Ok(Json(
        state
            .intelligence
            .set_gallery_review_status(id, status)
            .await?,
    ))
}

async fn handle_approve_gallery_asset(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<GalleryAssetDetail>> {
    review(&state, id, GalleryReviewStatus::Approved).await
}

async fn handle_reject_gallery_asset(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<GalleryAssetDetail>> {
    review(&state, id, GalleryReviewStatus::Rejected).await
}

async fn handle_retire_gallery_asset(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<GalleryAssetDetail>> {
    review(&state, id, GalleryReviewStatus::Retired).await
}

async fn handle_regenerate_gallery_pose(
    State(state): State<AppState>,
    AxumPath((id, pose)): AxumPath<(Uuid, String)>,
    body: Bytes,
) -> Response {
    let Some(target) = RegenerateTarget::parse(&pose) else {
        return ServerError(ApiError::bad_request(format!(
            "unknown pose '{pose}' (expected: portrait, walk_se, walk_ne, work, kneel, sleep, \
             victory; idle comes from the base and slump from kneel)"
        )))
        .into_response();
    };
    let req: RegenerateGalleryPoseRequest = match parse_body_as(
        &body,
        Some(RegenerateGalleryPoseRequest::default()),
        "regenerate request",
    ) {
        Ok(req) => req,
        Err(e) => return e.into_response(),
    };
    match state
        .intelligence
        .regenerate_gallery_image(id, target, req)
        .await
    {
        Ok(asset) => Json(asset).into_response(),
        Err(e) => gallery_error_response(e),
    }
}

async fn handle_repixelate_gallery_asset(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<Json<RepixelateGalleryResponse>> {
    let req: RepixelateGalleryRequest = parse_body_as(
        &body,
        Some(RepixelateGalleryRequest::default()),
        "repixelate request",
    )?;
    Ok(Json(
        state.intelligence.repixelate_gallery_asset(id, req).await?,
    ))
}

async fn handle_gallery_credits(
    State(state): State<AppState>,
) -> ServerResult<Json<GalleryCredits>> {
    Ok(Json(state.intelligence.gallery_credits().await?))
}

async fn handle_add_gallery_credits(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<Json<GalleryCredits>> {
    let req: AddGalleryCreditsRequest = parse_body_as(&body, None, "credits request")?;
    Ok(Json(state.intelligence.add_gallery_credits(req).await?))
}

async fn handle_list_gallery_jobs(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<Vec<GalleryJob>>> {
    let status = query_enum(
        &params,
        "status",
        "queued, running, done, failed, cancelled",
    )?;
    Ok(Json(state.intelligence.list_gallery_jobs(status).await?))
}

async fn handle_create_gallery_jobs(State(state): State<AppState>, body: Bytes) -> Response {
    let req: CreateGalleryJobsRequest = match parse_body_as(&body, None, "gallery jobs request") {
        Ok(req) => req,
        Err(e) => return e.into_response(),
    };
    match state.intelligence.create_gallery_jobs(req).await {
        Ok(created) => (StatusCode::CREATED, Json(created)).into_response(),
        Err(e) => gallery_error_response(e),
    }
}

async fn handle_get_gallery_job(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<GalleryJob>> {
    Ok(Json(state.intelligence.get_gallery_job(id).await?))
}

async fn handle_cancel_gallery_job(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<GalleryJob>> {
    Ok(Json(state.intelligence.cancel_gallery_job(id).await?))
}

/// `{id}` is the knight's id or slug (like the other `/api/agents/{id}` routes).
async fn handle_set_agent_look(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    body: Bytes,
) -> ServerResult<Json<AgentWithTelemetry>> {
    let req: SetAgentLookRequest = parse_body_as(&body, None, "look request")?;
    let agent = state.intelligence.get_agent(id.as_str()).await?;
    Ok(Json(
        state
            .intelligence
            .set_agent_look(agent.agent.id, req)
            .await?,
    ))
}
