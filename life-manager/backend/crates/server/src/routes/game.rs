//! Top-bar idle game (`/api/game/*`): monster sprite sheets and their animations, read by the web
//! game and edited on the config page, and the AI monster generator. Owned by the `intelligence`
//! service (`crate::topology::Service`); the storage and validation live in
//! `hermes_intelligence::game`, the generator in `hermes_intelligence::game_ai`.

use axum::extract::{DefaultBodyLimit, rejection::BytesRejection};
use hermes_intelligence::game_ai::GenerateError;

use super::prelude::*;

/// Largest `/api/game/generate` body: a 4 MB image is about 5.6 MB of base64.
const GENERATE_BODY_MAX_BYTES: usize = 6 * 1024 * 1024;

pub fn routes() -> Routes {
    Routes::new()
        .route(
            "/api/game/assets",
            get(handle_list_game_assets).post(handle_create_game_asset),
        )
        .route(
            "/api/game/assets/{id}",
            get(handle_get_game_asset)
                .patch(handle_update_game_asset)
                .delete(handle_delete_game_asset),
        )
        .route(
            "/api/game/assets/{id}/sheet.png",
            get(handle_get_game_asset_sheet),
        )
        .route(
            "/api/game/generate",
            post(handle_generate_game_image).layer(DefaultBodyLimit::max(GENERATE_BODY_MAX_BYTES)),
        )
}

/// A JSON body as `T`, with a 400 naming what was wrong (no alias rewriting: these bodies use
/// the field names of the contract only).
fn parse_body<T: serde::de::DeserializeOwned>(body: &[u8], empty: Option<T>) -> ServerResult<T> {
    parse_body_as(body, empty, "game asset request")
}

pub(super) fn parse_body_as<T: serde::de::DeserializeOwned>(
    body: &[u8],
    empty: Option<T>,
    what: &str,
) -> ServerResult<T> {
    if body.iter().all(u8::is_ascii_whitespace) {
        return empty
            .ok_or_else(|| ServerError(ApiError::bad_request("a JSON request body is required")));
    }
    serde_json::from_slice(body)
        .map_err(|e| ServerError(ApiError::bad_request(format!("invalid {what}: {e}"))))
}

async fn handle_list_game_assets(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<Vec<GameAsset>>> {
    let kind = match params
        .get("kind")
        .map(|k| k.trim())
        .filter(|k| !k.is_empty())
    {
        Some(raw) => Some(
            serde_json::from_value::<GameAssetKind>(Value::String(raw.to_string())).map_err(
                |_| {
                    ServerError(ApiError::bad_request(format!(
                        "unknown kind '{raw}' (expected: monster)"
                    )))
                },
            )?,
        ),
        None => None,
    };
    Ok(Json(state.intelligence.list_game_assets(kind).await?))
}

async fn handle_get_game_asset(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<GameAsset>> {
    Ok(Json(state.intelligence.get_game_asset(id).await?))
}

async fn handle_create_game_asset(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<GameAsset>)> {
    let req: CreateGameAssetRequest = parse_body(&body, None)?;
    let created = state.intelligence.create_game_asset(req).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn handle_update_game_asset(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<Json<GameAsset>> {
    let req: UpdateGameAssetRequest = parse_body(&body, Some(UpdateGameAssetRequest::default()))?;
    Ok(Json(state.intelligence.update_game_asset(id, req).await?))
}

async fn handle_delete_game_asset(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<StatusCode> {
    state.intelligence.delete_game_asset(id).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The sheet's PNG, revalidated on every use (`Cache-Control: no-cache`) against an ETag derived
/// from `updated_at`; a matching `If-None-Match` gets a bodiless 304.
async fn handle_get_game_asset_sheet(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
    headers: HeaderMap,
) -> ServerResult<Response> {
    let sheet = state.intelligence.game_asset_sheet(id).await?;
    let etag = sheet.etag();
    let cache_headers = [
        (header::CACHE_CONTROL, "no-cache".to_string()),
        (header::ETAG, etag.clone()),
    ];
    if if_none_match_hits(&headers, &etag) {
        return Ok((StatusCode::NOT_MODIFIED, cache_headers).into_response());
    }
    Ok((
        StatusCode::OK,
        cache_headers,
        [
            (header::CONTENT_TYPE, "image/png"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        sheet.png,
    )
        .into_response())
}

/// Whether `If-None-Match` lists `etag` (weak comparison, as RFC 9110 asks for GET) or is `*`.
pub(super) fn if_none_match_hits(headers: &HeaderMap, etag: &str) -> bool {
    headers
        .get_all(header::IF_NONE_MATCH)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .map(str::trim)
        .any(|candidate| candidate == "*" || candidate.trim_start_matches("W/") == etag)
}

/// One AI-generated image (the reference creature or a pose of the approved base). Errors:
/// 400 `bad_request`, 503 `not_configured`, 429 `daily_limit` (with `Retry-After`), 502 `upstream`.
async fn handle_generate_game_image(
    State(state): State<AppState>,
    body: Result<Bytes, BytesRejection>,
) -> Response {
    let body = match body {
        Ok(body) => body,
        Err(rejection) => {
            let message = if rejection.status() == StatusCode::PAYLOAD_TOO_LARGE {
                format!(
                    "the request body is larger than {} MB (images are limited to {} MB)",
                    GENERATE_BODY_MAX_BYTES / (1024 * 1024),
                    GAME_GENERATE_IMAGE_MAX_BYTES / (1024 * 1024)
                )
            } else {
                format!("the request body could not be read: {rejection}")
            };
            return ServerError(ApiError::bad_request(message)).into_response();
        }
    };
    let req: GenerateGameImageRequest = match parse_body_as(&body, None, "generate request") {
        Ok(req) => req,
        Err(err) => return err.into_response(),
    };
    match state.intelligence.generate_game_image(&req).await {
        Ok(image) => Json(image).into_response(),
        Err(err) => generate_error_response(&err),
    }
}

pub(super) fn generate_error_response(err: &GenerateError) -> Response {
    let status = StatusCode::from_u16(err.status_code()).unwrap_or(StatusCode::BAD_GATEWAY);
    let body = Json(json!({ "error": err.code(), "message": err.message() }));
    match err {
        GenerateError::DailyLimit {
            retry_after_secs, ..
        } => (
            status,
            [(header::RETRY_AFTER, retry_after_secs.to_string())],
            body,
        )
            .into_response(),
        _ => (status, body).into_response(),
    }
}
