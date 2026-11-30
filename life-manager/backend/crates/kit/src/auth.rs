//! Feature F06/F07 request authentication, shared by every process: credential extraction
//! (`Authorization`, the `hermes_session` cookie, `?token=`), PAT / web-session verification against
//! `api_tokens` / `web_sessions`, and the middleware in front of `/api/*` and `/mcp`.

use axum::{
    extract::{Request, State},
    http::{HeaderMap, Method, Uri, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use chrono::Utc;
use hermes_domain::{auth::AuthVerifyResponse, error::ApiError};
use sha2::{Digest, Sha256};
use sqlx::{PgPool, Row};
use uuid::Uuid;

use crate::{
    error::ServerError,
    internal::{SERVICE_TOKEN_PREFIX, ServiceToken},
};

/// Prefix of the MCP tokens Hermes presents on `/mcp`: the shared identity's (`PLM_MCP_TOKEN`, the
/// main Hermes profile) and each champion knight's own. The `/mcp` handler authenticates them (it
/// knows the shared token and the champions' hashes), so [`auth_middleware`] lets them through on
/// `/mcp` only; anywhere else they are malformed credentials.
pub const MCP_TOKEN_PREFIX: &str = "plm_mcp_";

/// Whether `path` is the MCP endpoint (`/mcp`).
pub fn is_mcp_path(path: &str) -> bool {
    path == "/mcp" || path.starts_with("/mcp/")
}

/// Compute lowercase 64-character SHA-256 hex digest of an input string.
pub fn sha256_hex(input: &str) -> String {
    let digest = Sha256::digest(input.as_bytes());
    hex::encode(digest)
}

/// `Bearer <token>` / `bearer <token>` / `<token>` -> `<token>` (trimmed).
pub fn strip_bearer(raw: &str) -> &str {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("Bearer ") {
        rest.trim()
    } else if let Some(rest) = trimmed.strip_prefix("bearer ") {
        rest.trim()
    } else {
        trimmed
    }
}

/// The request's credential and whether it was supplied explicitly (`Authorization` header or
/// `?token=` / `?pat=`) rather than by the `hermes_session` / `plm_token` cookie.
pub fn extract_bearer_or_cookie_or_query_token(
    headers: &HeaderMap,
    uri: &Uri,
) -> (Option<String>, bool) {
    if let Some(auth_val) = headers.get(header::AUTHORIZATION) {
        let raw = auth_val.to_str().unwrap_or("").trim();
        if let Some(rest) = raw
            .strip_prefix("Bearer ")
            .or_else(|| raw.strip_prefix("bearer "))
        {
            return (Some(rest.trim().to_string()), true);
        }
        return (Some(raw.to_string()), true);
    }

    if let Some(cookie_val) = headers.get(header::COOKIE).and_then(|v| v.to_str().ok()) {
        for part in cookie_val.split(';') {
            let trimmed = part.trim();
            if let Some(tok) = trimmed
                .strip_prefix("hermes_session=")
                .or_else(|| trimmed.strip_prefix("plm_token="))
            {
                let t = tok.trim();
                if !t.is_empty() {
                    return (Some(t.to_string()), false);
                }
            }
        }
    }

    if let Some(q) = uri.query() {
        for pair in q.split('&') {
            if let Some(tok) = pair
                .strip_prefix("token=")
                .or_else(|| pair.strip_prefix("pat="))
            {
                let t = tok.trim();
                if !t.is_empty() {
                    return (Some(t.to_string()), true);
                }
            }
        }
    }

    (None, false)
}

/// Highest `sync_change_log.server_seq` (0 when empty), reported to clients on verification.
pub async fn latest_server_seq(pool: &PgPool) -> Result<i64, ApiError> {
    let seq: i64 = sqlx::query_scalar("SELECT COALESCE(MAX(server_seq), 0) FROM sync_change_log")
        .fetch_one(pool)
        .await?;
    Ok(seq)
}

/// Strictly verify a Bearer PAT (`plm_pat_...`) or web session token (`hermes_sess_...`).
/// Missing, empty, malformed, unknown, expired, or revoked credentials ALWAYS return `Err(ApiError::Unauthorized)`.
pub async fn verify_credential(
    pool: &PgPool,
    raw_credential: Option<&str>,
) -> Result<AuthVerifyResponse, ApiError> {
    let Some(raw) = raw_credential else {
        return Err(ApiError::unauthorized("Missing authentication credentials"));
    };
    let token = strip_bearer(raw);
    if token.is_empty() {
        return Err(ApiError::unauthorized("Empty authentication credentials"));
    }

    let hash = sha256_hex(token);

    if token.starts_with("plm_pat_") {
        // Must be `plm_pat_` + at least 8 hex chars
        if token.len() < 16 {
            return Err(ApiError::unauthorized("Malformed Personal Access Token"));
        }

        let row = sqlx::query(
            "SELECT id, name, scopes FROM api_tokens \
             WHERE token_sha256 = $1 AND revoked_at IS NULL",
        )
        .bind(&hash)
        .fetch_optional(pool)
        .await?;

        let Some(row) = row else {
            return Err(ApiError::unauthorized(
                "Invalid or revoked Personal Access Token",
            ));
        };

        let id: Uuid = row.try_get("id")?;
        let name: String = row.try_get("name")?;
        let scopes: Vec<String> = row.try_get("scopes")?;

        sqlx::query("UPDATE api_tokens SET last_used_at = NOW(), updated_at = NOW() WHERE id = $1")
            .bind(id)
            .execute(pool)
            .await?;

        let latest_server_seq = latest_server_seq(pool).await?;

        return Ok(AuthVerifyResponse {
            authenticated: true,
            auth_type: "pat".to_string(),
            token_name: Some(name),
            scopes,
            server_time: Utc::now(),
            latest_server_seq,
        });
    }

    if token.starts_with("hermes_sess_") {
        let row = sqlx::query(
            "SELECT s.id, u.username \
             FROM web_sessions s \
             JOIN users u ON u.id = s.user_id \
             WHERE s.session_token_sha256 = $1 \
               AND s.revoked_at IS NULL \
               AND s.expires_at > NOW()",
        )
        .bind(&hash)
        .fetch_optional(pool)
        .await?;

        let Some(row) = row else {
            return Err(ApiError::unauthorized(
                "Invalid, expired, or revoked session",
            ));
        };

        let session_id: Uuid = row.try_get("id")?;
        let username: String = row.try_get("username")?;

        sqlx::query("UPDATE web_sessions SET last_used_at = NOW() WHERE id = $1")
            .bind(session_id)
            .execute(pool)
            .await?;

        let latest_server_seq = latest_server_seq(pool).await?;

        return Ok(AuthVerifyResponse {
            authenticated: true,
            auth_type: "session".to_string(),
            token_name: Some(username),
            scopes: vec!["*".to_string()],
            server_time: Utc::now(),
            latest_server_seq,
        });
    }

    Err(ApiError::unauthorized("Malformed authentication token"))
}

/// What [`auth_middleware`] needs: the pool holding `api_tokens` / `web_sessions`, whether
/// `REQUIRE_WEB_LOGIN` is on, and the service token other services authenticate with.
#[derive(Clone)]
pub struct AuthState {
    pub pool: PgPool,
    pub require_web_login: bool,
    pub service_token: Option<ServiceToken>,
}

/// The identity a request carrying the service token gets on `/api/*`.
pub fn service_identity() -> AuthVerifyResponse {
    AuthVerifyResponse {
        authenticated: true,
        auth_type: "service".to_string(),
        token_name: Some("internal-service".to_string()),
        scopes: vec!["*".to_string()],
        server_time: Utc::now(),
        latest_server_seq: 0,
    }
}

/// [`verify_credential`], plus the service token (`plm_svc_...`, constant-time comparison).
pub async fn verify_request_credential(
    auth: &AuthState,
    raw_credential: &str,
) -> Result<AuthVerifyResponse, ApiError> {
    let token = strip_bearer(raw_credential);
    if token.starts_with(SERVICE_TOKEN_PREFIX) {
        return match &auth.service_token {
            Some(st) if st.verify(token).await => {
                let mut identity = service_identity();
                identity.latest_server_seq = latest_server_seq(&auth.pool).await.unwrap_or(0);
                Ok(identity)
            }
            _ => Err(ApiError::unauthorized("Invalid service token")),
        };
    }
    verify_credential(&auth.pool, Some(token)).await
}

pub async fn auth_middleware(
    State(auth): State<AuthState>,
    mut req: Request,
    next: Next,
) -> Response {
    if req.method() == Method::OPTIONS {
        return next.run(req).await;
    }

    let path = req.uri().path().to_string();

    // 1. `/api/health` is ALWAYS publicly accessible without credentials
    if path == "/api/health" {
        return next.run(req).await;
    }

    let (token_opt, explicit_auth_supplied) =
        extract_bearer_or_cookie_or_query_token(req.headers(), req.uri());

    // 1b. An MCP token on `/mcp`: the MCP handler verifies it (and answers 401 when it is unknown).
    if is_mcp_path(&path)
        && token_opt
            .as_deref()
            .is_some_and(|t| strip_bearer(t).starts_with(MCP_TOKEN_PREFIX))
    {
        return next.run(req).await;
    }

    // 2. If an explicit `Authorization: Bearer ...` or `?token=...` was supplied on ANY `/api/*` or `/mcp`
    // route, verify it immediately and reject invalid/malformed/revoked tokens with `401 Unauthorized`.
    if let Some(ref raw_token) = token_opt {
        match verify_request_credential(&auth, raw_token.as_str()).await {
            Ok(verified) => {
                req.extensions_mut().insert(verified);
                return next.run(req).await;
            }
            Err(err) => {
                if explicit_auth_supplied
                    || path == "/api/auth/verify"
                    || path.starts_with("/api/sync/")
                {
                    return ServerError(err).into_response();
                }
            }
        }
    }

    // 3. `/api/auth/verify` and `/api/sync/*` ALWAYS require a valid PAT or session token
    if path == "/api/auth/verify" || path.starts_with("/api/sync/") {
        return ServerError(ApiError::unauthorized(
            "Missing or invalid Personal Access Token (`Authorization: Bearer plm_pat_...`)",
        ))
        .into_response();
    }

    // 4. `/api/openapi.json` and `/api/auth/login` are public when no invalid Bearer header is attached
    if path == "/api/openapi.json" || path == "/api/auth/login" {
        return next.run(req).await;
    }

    // 5. When `REQUIRE_WEB_LOGIN=true`, all remaining `/api/*` and `/mcp` routes require auth
    if auth.require_web_login {
        return ServerError(ApiError::unauthorized(
            "Authentication required (`REQUIRE_WEB_LOGIN=true`)",
        ))
        .into_response();
    }

    next.run(req).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn credential_extraction_prefers_header_then_cookie_then_query() {
        let uri: Uri = "/api/tasks?token=plm_pat_query".parse().unwrap();
        let mut headers = HeaderMap::new();
        assert_eq!(
            extract_bearer_or_cookie_or_query_token(&headers, &uri),
            (Some("plm_pat_query".to_string()), true)
        );
        headers.insert(
            header::COOKIE,
            HeaderValue::from_static("a=b; hermes_session=hermes_sess_cookie"),
        );
        assert_eq!(
            extract_bearer_or_cookie_or_query_token(&headers, &uri),
            (Some("hermes_sess_cookie".to_string()), false)
        );
        headers.insert(
            header::AUTHORIZATION,
            HeaderValue::from_static("Bearer plm_pat_header"),
        );
        assert_eq!(
            extract_bearer_or_cookie_or_query_token(&headers, &uri),
            (Some("plm_pat_header".to_string()), true)
        );
        assert_eq!(strip_bearer("  bearer  abc "), "abc");
        assert_eq!(sha256_hex("").len(), 64);
    }
}
