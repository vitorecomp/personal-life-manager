//! Service-to-service calls: the shared service token and the HTTP client the services use to
//! reach each other.
//!
//! **Token.** One secret shared by every process of a deployment, `plm_svc_<hex>`:
//! `HERMES_INTERNAL_TOKEN` when set, else the value migration `0005_service_roles.sql` generated
//! once into `internal_service_secret` (readable by every service role). A request carrying it in
//! `Authorization: Bearer ...` authenticates as `auth_type = "service"` on `/api/*`, and it is the
//! only credential `/internal/*` accepts ([`internal_auth_middleware`]). The edge proxy answers
//! `/internal/*` with 404 itself, but a service still checks the token: its port is reachable from
//! the host.
//!
//! **Client.** [`ServiceClient`] sends JSON to another service's base URL
//! (`Service::internal_url()`), with the token, and turns error responses back into the same
//! [`ApiError`] (status and message), so a domain error crosses a service boundary unchanged.

use std::{sync::Arc, time::Duration};

use axum::{
    extract::{Request, State},
    http::header,
    middleware::Next,
    response::{IntoResponse, Response},
};
use hermes_domain::error::{ApiError, ApiErrorBody};
use serde::{Serialize, de::DeserializeOwned};
use sqlx::PgPool;
use tokio::sync::OnceCell;

use crate::{auth::strip_bearer, error::ServerError, service::Service};

/// Every service token starts with this.
pub const SERVICE_TOKEN_PREFIX: &str = "plm_svc_";
/// Minimum length of an `HERMES_INTERNAL_TOKEN` (prefix + 32 characters).
pub const MIN_SERVICE_TOKEN_LEN: usize = SERVICE_TOKEN_PREFIX.len() + 32;

/// Compares two byte strings in time that depends only on their lengths.
pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

enum TokenSource {
    Fixed,
    Database(PgPool),
}

struct TokenInner {
    source: TokenSource,
    value: OnceCell<String>,
}

/// The deployment's service token, loaded once (lazily, from the database unless
/// `HERMES_INTERNAL_TOKEN` is set). Cloning shares it.
#[derive(Clone)]
pub struct ServiceToken {
    inner: Arc<TokenInner>,
}

impl ServiceToken {
    /// A fixed token (must look like `plm_svc_` + at least 32 characters).
    pub fn fixed(token: impl Into<String>) -> Result<Self, String> {
        let token = token.into();
        validate_token(&token)?;
        Ok(Self {
            inner: Arc::new(TokenInner {
                source: TokenSource::Fixed,
                value: OnceCell::new_with(Some(token)),
            }),
        })
    }

    /// The secret in `internal_service_secret`, read on first use.
    pub fn from_database(pool: PgPool) -> Self {
        Self {
            inner: Arc::new(TokenInner {
                source: TokenSource::Database(pool),
                value: OnceCell::new(),
            }),
        }
    }

    /// `HERMES_INTERNAL_TOKEN` when set, else [`ServiceToken::from_database`].
    pub fn from_env_or_database(pool: PgPool) -> Result<Self, String> {
        match crate::config::env_trimmed("HERMES_INTERNAL_TOKEN") {
            Some(token) => Self::fixed(token).map_err(|e| format!("HERMES_INTERNAL_TOKEN: {e}")),
            None => Ok(Self::from_database(pool)),
        }
    }

    /// The token value.
    pub async fn get(&self) -> Result<&str, ApiError> {
        let value = self
            .inner
            .value
            .get_or_try_init(|| async {
                match &self.inner.source {
                    TokenSource::Fixed => Err(ApiError::internal("service token missing")),
                    TokenSource::Database(pool) => {
                        let token: Option<String> = sqlx::query_scalar(
                            "SELECT token FROM internal_service_secret WHERE id = 1",
                        )
                        .fetch_optional(pool)
                        .await?;
                        let token = token.ok_or_else(|| {
                            ApiError::internal(
                                "internal_service_secret is empty (run the migrations)",
                            )
                        })?;
                        validate_token(&token).map_err(ApiError::internal)?;
                        Ok(token)
                    }
                }
            })
            .await?;
        Ok(value.as_str())
    }

    /// Whether `presented` is the service token (constant-time comparison).
    pub async fn verify(&self, presented: &str) -> bool {
        match self.get().await {
            Ok(token) => constant_time_eq(token.as_bytes(), presented.as_bytes()),
            Err(e) => {
                tracing::warn!("cannot load the service token: {e}");
                false
            }
        }
    }
}

fn validate_token(token: &str) -> Result<(), String> {
    if !token.starts_with(SERVICE_TOKEN_PREFIX) || token.len() < MIN_SERVICE_TOKEN_LEN {
        return Err(format!(
            "a service token must start with `{SERVICE_TOKEN_PREFIX}` and be at least \
             {MIN_SERVICE_TOKEN_LEN} characters long"
        ));
    }
    if token.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("a service token must not contain whitespace".to_string());
    }
    Ok(())
}

/// In front of `/internal/*`: only `Authorization: Bearer <service token>` gets through.
/// Missing or wrong token -> 401; a user credential (PAT, web session, cookie) -> 403.
pub async fn internal_auth_middleware(
    State(token): State<ServiceToken>,
    req: Request,
    next: Next,
) -> Response {
    let presented = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .map(|v| strip_bearer(v).to_string());
    match presented.as_deref() {
        Some(t) if t.starts_with(SERVICE_TOKEN_PREFIX) => {
            if token.verify(t).await {
                next.run(req).await
            } else {
                ServerError(ApiError::unauthorized("Invalid service token")).into_response()
            }
        }
        Some(t) if !t.is_empty() => ServerError(ApiError::forbidden(
            "/internal/* endpoints accept only the service token",
        ))
        .into_response(),
        _ => {
            let has_cookie = req.headers().contains_key(header::COOKIE);
            let err = if has_cookie {
                ApiError::forbidden("/internal/* endpoints accept only the service token")
            } else {
                ApiError::unauthorized(
                    "Service token required (`Authorization: Bearer plm_svc_...`)",
                )
            };
            ServerError(err).into_response()
        }
    }
}

/// HTTP client for one other service (JSON in, JSON out, service token attached).
#[derive(Clone)]
pub struct ServiceClient {
    service: Service,
    base_url: Arc<str>,
    token: ServiceToken,
    http: reqwest::Client,
}

/// Builds the HTTP client the service clients share (short connect timeout: everything is local).
pub fn default_http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_secs(120))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

impl ServiceClient {
    pub fn new(
        service: Service,
        base_url: impl Into<String>,
        token: ServiceToken,
        http: reqwest::Client,
    ) -> Self {
        let base: String = base_url.into();
        Self {
            service,
            base_url: Arc::from(base.trim_end_matches('/')),
            token,
            http,
        }
    }

    /// A client for `service` at `Service::internal_url()`.
    pub fn for_service(service: Service, token: ServiceToken, http: reqwest::Client) -> Self {
        Self::new(service, service.internal_url(), token, http)
    }

    pub fn service(&self) -> Service {
        self.service
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    /// `GET <base><path_and_query>`.
    pub async fn get<T: DeserializeOwned>(&self, path_and_query: &str) -> Result<T, ApiError> {
        let url = format!("{}{}", self.base_url, path_and_query);
        self.send(self.http.get(url)).await
    }

    /// `POST <base><path>` with a JSON body.
    pub async fn post<B, T>(&self, path: &str, body: &B) -> Result<T, ApiError>
    where
        B: Serialize + ?Sized,
        T: DeserializeOwned,
    {
        let url = format!("{}{}", self.base_url, path);
        self.send(self.http.post(url).json(body)).await
    }

    async fn send<T: DeserializeOwned>(&self, req: reqwest::RequestBuilder) -> Result<T, ApiError> {
        let token = self.token.get().await?;
        let resp = req.bearer_auth(token).send().await.map_err(|e| {
            ApiError::bad_gateway(format!("{} service unreachable: {e}", self.service))
        })?;
        let status = resp.status();
        let bytes = resp.bytes().await.map_err(|e| {
            ApiError::bad_gateway(format!("{} service response failed: {e}", self.service))
        })?;
        if status.is_success() {
            return serde_json::from_slice(&bytes).map_err(|e| {
                ApiError::bad_gateway(format!(
                    "{} service returned an unexpected body: {e}",
                    self.service
                ))
            });
        }
        Err(api_error_from_response(
            status.as_u16(),
            &bytes,
            self.service,
        ))
    }
}

/// Rebuilds the [`ApiError`] a service rendered (`{ "error", "message" }` + status).
pub fn api_error_from_response(status: u16, body: &[u8], service: Service) -> ApiError {
    let parsed: Option<ApiErrorBody> = serde_json::from_slice(body).ok();
    let message = parsed
        .as_ref()
        .map(|b| b.message.clone())
        .unwrap_or_else(|| {
            format!(
                "{service} service answered {status}: {}",
                String::from_utf8_lossy(body)
                    .chars()
                    .take(200)
                    .collect::<String>()
            )
        });
    match parsed.as_ref().map(|b| b.error.as_str()) {
        Some("bad_request") => ApiError::BadRequest(message),
        Some("invalid_sync_table") => ApiError::InvalidSyncTable(message),
        Some("unauthorized") => ApiError::Unauthorized(message),
        Some("forbidden") => ApiError::Forbidden(message),
        Some("not_found") => ApiError::NotFound(message),
        Some("conflict") => ApiError::Conflict(message),
        Some("insufficient_credits") => ApiError::InsufficientCredits(message),
        Some("CYCLE_DETECTED") => ApiError::CycleDetected(message),
        Some("unprocessable_entity") => ApiError::UnprocessableEntity(message),
        Some("internal_error") => ApiError::Internal(message),
        Some("bad_gateway") => ApiError::BadGateway(message),
        _ => match status {
            400 => ApiError::BadRequest(message),
            401 => ApiError::Unauthorized(message),
            402 => ApiError::InsufficientCredits(message),
            403 => ApiError::Forbidden(message),
            404 => ApiError::NotFound(message),
            409 => ApiError::Conflict(message),
            422 => ApiError::UnprocessableEntity(message),
            502..=504 => ApiError::BadGateway(message),
            _ => ApiError::Internal(message),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_validation_and_constant_time_compare() {
        assert!(ServiceToken::fixed("plm_svc_short").is_err());
        assert!(ServiceToken::fixed(format!("plm_pat_{}", "a".repeat(40))).is_err());
        assert!(ServiceToken::fixed(format!("plm_svc_{}", "a".repeat(32))).is_ok());
        assert!(constant_time_eq(b"abc", b"abc"));
        assert!(!constant_time_eq(b"abc", b"abd"));
        assert!(!constant_time_eq(b"abc", b"abcd"));
    }

    #[test]
    fn error_responses_map_back_to_the_same_api_error() {
        for err in [
            ApiError::not_found("Task x not found"),
            ApiError::conflict("already undone"),
            ApiError::cycle_detected("cycle"),
            ApiError::bad_request("bad"),
            ApiError::forbidden("no"),
        ] {
            let body = serde_json::to_vec(&err.to_body()).unwrap();
            assert_eq!(
                api_error_from_response(err.status_code(), &body, Service::Todos),
                err
            );
        }
        assert!(matches!(
            api_error_from_response(503, b"upstream down", Service::Goals),
            ApiError::BadGateway(_)
        ));
    }

    #[tokio::test]
    async fn fixed_token_verifies() {
        let token = format!("plm_svc_{}", "b".repeat(40));
        let st = ServiceToken::fixed(token.clone()).unwrap();
        assert!(st.verify(&token).await);
        assert!(!st.verify("plm_svc_nope").await);
        assert_eq!(st.get().await.unwrap(), token);
    }
}
