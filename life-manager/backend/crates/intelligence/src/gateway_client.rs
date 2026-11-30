//! Typed client for the Hermes Agent gateway (`hermes gateway`, Nous Research): the session store
//! (`/api/sessions*`) and asynchronous runs (`/v1/runs*`).
//!
//! `HERMES_GATEWAY_URL` ends in `/v1` (the OpenAI-compatible routes); the session routes live at
//! the root, so the client keeps the root (the URL without its trailing `/v1`) and builds both
//! from it. A champion knight's own profile is reached under `/p/<profile>/...` with that profile's
//! key ([`GatewayTarget`]). Auth is `Authorization: Bearer <key>` (`HERMES_GATEWAY_API_KEY`, else
//! `HERMES_API_KEY`).
//!
//! A 429 (the gateway's `max_concurrent_runs` is reached) is [`GatewayError::Capacity`], distinct
//! from other refusals, so the quest dispatcher can keep the quest queued and retry later.

use std::time::Duration;

use axum::body::Bytes;
use eventsource_stream::Eventsource;
use futures::{Stream, StreamExt};
use hermes_domain::ApiError;
use reqwest::{Method, RequestBuilder, Response, StatusCode, header};
use serde::Serialize;
use serde_json::{Value, json};

/// Connect timeout for every gateway request.
pub const GATEWAY_CONNECT_TIMEOUT_SECS: u64 = 5;
/// Overall timeout of a JSON request (run admission, session reads, run controls).
pub const GATEWAY_JSON_TIMEOUT_SECS: u64 = 30;
/// Longest silence tolerated on an SSE stream (the gateway sends a keepalive every 10 s).
pub const GATEWAY_STREAM_READ_TIMEOUT_SECS: u64 = 90;
/// Overall timeout of a one-shot chat completion (council deliverables, recruit drafts): a Hermes
/// turn, even a short one, goes through the agent loop.
pub const GATEWAY_COMPLETION_TIMEOUT_SECS: u64 = 240;
/// The `model` of the gateway's OpenAI-compatible API (it serves the profile's own model).
pub const GATEWAY_MODEL_ID: &str = "hermes-agent";

/// A gateway call that didn't produce what was asked.
#[derive(Debug, Clone, PartialEq)]
pub enum GatewayError {
    /// `HERMES_GATEWAY_URL` is empty or `offline` / `mock`.
    Offline,
    /// Connection refused, DNS, timeout, reset.
    Unreachable(String),
    /// 429: the gateway runs `max_concurrent_runs` already.
    Capacity {
        retry_after: Option<Duration>,
        message: String,
    },
    /// Any other non-2xx answer.
    Status {
        status: u16,
        code: Option<String>,
        message: String,
    },
    /// A 2xx answer that isn't what the gateway documents.
    Decode(String),
}

impl std::fmt::Display for GatewayError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Offline => f.write_str("Hermes gateway is not configured (HERMES_GATEWAY_URL)"),
            Self::Unreachable(m) => write!(f, "Hermes gateway unreachable: {m}"),
            Self::Capacity { message, .. } => write!(f, "Hermes gateway at capacity: {message}"),
            Self::Status {
                status, message, ..
            } => write!(f, "Hermes gateway answered {status}: {message}"),
            Self::Decode(m) => write!(f, "unexpected Hermes gateway answer: {m}"),
        }
    }
}

impl std::error::Error for GatewayError {}

impl GatewayError {
    pub fn status(&self) -> Option<u16> {
        match self {
            Self::Capacity { .. } => Some(429),
            Self::Status { status, .. } => Some(*status),
            _ => None,
        }
    }

    pub fn is_not_found(&self) -> bool {
        self.status() == Some(404)
    }

    /// Worth trying again later unchanged: the gateway is down, busy, failing, or refuses our key
    /// (a configuration fix brings it back), or doesn't know a champion's profile yet (it rescans
    /// the profiles folder every 30 s: `404 profile_unknown` right after a promotion).
    pub fn is_transient(&self) -> bool {
        match self {
            Self::Offline | Self::Unreachable(_) | Self::Capacity { .. } => true,
            Self::Status { status, code, .. } => {
                *status >= 500
                    || *status == 401
                    || *status == 403
                    || (*status == 404 && code.as_deref() == Some("profile_unknown"))
            }
            Self::Decode(_) => false,
        }
    }

    /// The REST error the app answers with when a proxied call fails.
    pub fn to_api_error(&self) -> ApiError {
        match self {
            Self::Status { status, message, .. } => match status {
                400 => ApiError::bad_request(format!("Hermes gateway: {message}")),
                404 => ApiError::not_found(format!("Hermes gateway: {message}")),
                409 => ApiError::conflict(format!("Hermes gateway: {message}")),
                422 => ApiError::unprocessable(format!("Hermes gateway: {message}")),
                _ => ApiError::bad_gateway(self.to_string()),
            },
            Self::Capacity { .. } => ApiError::conflict(self.to_string()),
            _ => ApiError::bad_gateway(self.to_string()),
        }
    }
}

/// Which Hermes profile a call goes to: the main one (default) or a champion's own
/// (`/p/<profile>/...`, with that profile's `API_SERVER_KEY`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct GatewayTarget {
    pub profile: Option<String>,
    pub api_key: Option<String>,
}

impl GatewayTarget {
    pub fn main() -> Self {
        Self::default()
    }

    pub fn profile(profile: impl Into<String>, api_key: Option<String>) -> Self {
        Self {
            profile: Some(profile.into()),
            api_key,
        }
    }
}

/// `POST /v1/runs` body.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct CreateRunRequest {
    pub input: String,
    /// System prompt for this run (the knight's rendered SOUL).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub instructions: Option<String>,
    /// Continue this transcript.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_options: Option<Value>,
}

/// The admission answer of `POST /v1/runs` (202 `{run_id, status, replayed}`).
#[derive(Debug, Clone, PartialEq)]
pub struct RunAccepted {
    pub run_id: String,
    pub status: String,
    pub replayed: bool,
    /// The whole body (some gateways answer with the finished run right away).
    pub body: Value,
}

/// One event of `GET /v1/runs/{id}/events`: `data: {"event": "tool.started", "run_id", "timestamp",
/// ..., "seq": N}` with `id: N`.
#[derive(Debug, Clone, PartialEq)]
pub struct RunEvent {
    pub seq: Option<i64>,
    pub name: String,
    pub data: Value,
}

/// `GET /api/sessions` query.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SessionListParams {
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub source: Option<String>,
    pub include_children: bool,
    pub title: Option<String>,
}

/// One page of `GET /api/sessions` (`{object, data, limit, offset, has_more}`).
#[derive(Debug, Clone, PartialEq)]
pub struct GatewaySessionPage {
    pub data: Vec<Value>,
    pub has_more: bool,
}

/// Client for one gateway (cheap to clone).
#[derive(Clone)]
pub struct GatewayClient {
    root: Option<String>,
    api_key: Option<String>,
    http: reqwest::Client,
    stream_http: reqwest::Client,
}

impl std::fmt::Debug for GatewayClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("GatewayClient")
            .field("root", &self.root)
            .field("api_key", &self.api_key.as_ref().map(|_| "<set>"))
            .finish()
    }
}

/// The gateway root for `HERMES_GATEWAY_URL` (`http://h:8642/v1` -> `http://h:8642`), or `None`
/// when the URL turns the gateway off (empty, `offline`, `mock`, `offline_mock`).
pub fn gateway_root_from_url(url: &str) -> Option<String> {
    let trimmed = url.trim().trim_end_matches('/');
    if trimmed.is_empty()
        || ["offline", "mock", "offline_mock"]
            .iter()
            .any(|w| trimmed.eq_ignore_ascii_case(w))
    {
        return None;
    }
    let root = trimmed
        .strip_suffix("/v1")
        .unwrap_or(trimmed)
        .trim_end_matches('/');
    Some(root.to_string())
}

fn encode_segment(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for b in raw.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn retry_after(resp: &Response) -> Option<Duration> {
    resp.headers()
        .get(header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.trim().parse::<u64>().ok())
        .map(Duration::from_secs)
}

/// The message / code of a gateway error body (`{"error": {"message", "code"}}`,
/// `{"error": "...", "message": "..."}` or plain text).
fn error_details(body: &str) -> (Option<String>, String) {
    let fallback = || {
        let t = body.trim();
        if t.is_empty() {
            "no details".to_string()
        } else {
            t.chars().take(300).collect()
        }
    };
    let Ok(val) = serde_json::from_str::<Value>(body) else {
        return (None, fallback());
    };
    let err = val.get("error");
    let message = err
        .and_then(|e| e.get("message"))
        .and_then(Value::as_str)
        .or_else(|| val.get("message").and_then(Value::as_str))
        .or_else(|| err.and_then(Value::as_str))
        .map(str::to_string)
        .unwrap_or_else(fallback);
    let code_of = |c: &Value| {
        c.as_str()
            .map(str::to_string)
            .or_else(|| c.as_i64().map(|n| n.to_string()))
    };
    let code = err
        .and_then(|e| e.get("code"))
        .and_then(code_of)
        // `{"error": "Unknown or unconfigured profile", "code": "profile_unknown"}`
        .or_else(|| val.get("code").and_then(code_of))
        .or_else(|| err.and_then(Value::as_str).map(str::to_string));
    (code, message)
}

async fn error_from_response(resp: Response) -> GatewayError {
    let status = resp.status();
    let after = retry_after(&resp);
    let body = resp.text().await.unwrap_or_default();
    let (code, message) = error_details(&body);
    if status == StatusCode::TOO_MANY_REQUESTS {
        GatewayError::Capacity {
            retry_after: after,
            message,
        }
    } else {
        GatewayError::Status {
            status: status.as_u16(),
            code,
            message,
        }
    }
}

fn send_error(err: reqwest::Error) -> GatewayError {
    GatewayError::Unreachable(err.to_string())
}

impl GatewayClient {
    pub fn new(gateway_url: &str, api_key: Option<String>) -> Self {
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(GATEWAY_CONNECT_TIMEOUT_SECS))
            .timeout(Duration::from_secs(GATEWAY_JSON_TIMEOUT_SECS))
            .build()
            .unwrap_or_default();
        let stream_http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(GATEWAY_CONNECT_TIMEOUT_SECS))
            .read_timeout(Duration::from_secs(GATEWAY_STREAM_READ_TIMEOUT_SECS))
            .build()
            .unwrap_or_default();
        Self {
            root: gateway_root_from_url(gateway_url),
            api_key: api_key
                .map(|k| k.trim().to_string())
                .filter(|k| !k.is_empty()),
            http,
            stream_http,
        }
    }

    pub fn is_configured(&self) -> bool {
        self.root.is_some()
    }

    /// The gateway root (no trailing `/v1`), if configured.
    pub fn root(&self) -> Option<&str> {
        self.root.as_deref()
    }

    /// Absolute URL of `path` (starting with `/`) on `target`.
    pub fn url(&self, target: &GatewayTarget, path: &str) -> Result<String, GatewayError> {
        let root = self.root.as_deref().ok_or(GatewayError::Offline)?;
        Ok(match target.profile.as_deref().filter(|p| !p.is_empty()) {
            Some(profile) => format!("{root}/p/{}{path}", encode_segment(profile)),
            None => format!("{root}{path}"),
        })
    }

    fn request(
        &self,
        client: &reqwest::Client,
        method: Method,
        target: &GatewayTarget,
        path: &str,
    ) -> Result<RequestBuilder, GatewayError> {
        let url = self.url(target, path)?;
        let mut req = client.request(method, url);
        if let Some(key) = target.api_key.as_ref().or(self.api_key.as_ref()) {
            req = req.bearer_auth(key);
        }
        Ok(req)
    }

    async fn send(req: RequestBuilder) -> Result<Response, GatewayError> {
        let resp = req.send().await.map_err(send_error)?;
        if resp.status().is_success() {
            Ok(resp)
        } else {
            Err(error_from_response(resp).await)
        }
    }

    async fn send_json(req: RequestBuilder) -> Result<Value, GatewayError> {
        let resp = Self::send(req).await?;
        let text = resp.text().await.map_err(send_error)?;
        if text.trim().is_empty() {
            return Ok(Value::Null);
        }
        serde_json::from_str(&text).map_err(|e| GatewayError::Decode(e.to_string()))
    }

    async fn json_call(
        &self,
        method: Method,
        target: &GatewayTarget,
        path: &str,
        body: Option<&Value>,
    ) -> Result<Value, GatewayError> {
        let mut req = self.request(&self.http, method, target, path)?;
        if let Some(b) = body {
            req = req.json(b);
        }
        Self::send_json(req).await
    }

    // ---------------------------------------------------------------- sessions

    /// `GET /api/sessions` (newest activity first). A champion's sessions live in its own
    /// profile's store: list them with its [`GatewayTarget`].
    pub async fn list_sessions(
        &self,
        target: &GatewayTarget,
        params: &SessionListParams,
    ) -> Result<GatewaySessionPage, GatewayError> {
        let mut query: Vec<(&str, String)> = Vec::new();
        if let Some(limit) = params.limit {
            query.push(("limit", limit.clamp(1, 200).to_string()));
        }
        if let Some(offset) = params.offset {
            query.push(("offset", offset.max(0).to_string()));
        }
        if let Some(source) = params.source.as_deref().filter(|s| !s.trim().is_empty()) {
            query.push(("source", source.trim().to_string()));
        }
        if params.include_children {
            query.push(("include_children", "true".to_string()));
        }
        if let Some(title) = params.title.as_deref().filter(|s| !s.trim().is_empty()) {
            query.push(("title", title.trim().to_string()));
        }
        let req = self
            .request(&self.http, Method::GET, target, "/api/sessions")?
            .query(&query);
        let body = Self::send_json(req).await?;
        let data = body
            .get("data")
            .and_then(Value::as_array)
            .cloned()
            .or_else(|| body.as_array().cloned())
            .ok_or_else(|| GatewayError::Decode("session list without `data`".to_string()))?;
        let has_more = body
            .get("has_more")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        Ok(GatewaySessionPage { data, has_more })
    }

    /// `GET /api/sessions/{id}` -> the session row.
    pub async fn get_session(
        &self,
        target: &GatewayTarget,
        session_id: &str,
    ) -> Result<Value, GatewayError> {
        let body = self
            .json_call(
                Method::GET,
                target,
                &format!("/api/sessions/{}", encode_segment(session_id)),
                None,
            )
            .await?;
        Ok(body.get("session").cloned().unwrap_or(body))
    }

    /// `POST /api/sessions` -> the new session row.
    pub async fn create_session(
        &self,
        target: &GatewayTarget,
        body: &Value,
    ) -> Result<Value, GatewayError> {
        let resp = self
            .json_call(Method::POST, target, "/api/sessions", Some(body))
            .await?;
        Ok(resp.get("session").cloned().unwrap_or(resp))
    }

    /// `PATCH /api/sessions/{id}` (`title`, `pinned`, `archived`, ...) -> the session row.
    pub async fn patch_session(
        &self,
        target: &GatewayTarget,
        session_id: &str,
        body: &Value,
    ) -> Result<Value, GatewayError> {
        let resp = self
            .json_call(
                Method::PATCH,
                target,
                &format!("/api/sessions/{}", encode_segment(session_id)),
                Some(body),
            )
            .await?;
        Ok(resp.get("session").cloned().unwrap_or(resp))
    }

    /// `DELETE /api/sessions/{id}`.
    pub async fn delete_session(
        &self,
        target: &GatewayTarget,
        session_id: &str,
    ) -> Result<Value, GatewayError> {
        self.json_call(
            Method::DELETE,
            target,
            &format!("/api/sessions/{}", encode_segment(session_id)),
            None,
        )
        .await
    }

    /// `GET /api/sessions/{id}/messages` (the gateway's page as is).
    pub async fn session_messages(
        &self,
        target: &GatewayTarget,
        session_id: &str,
        limit: Option<i64>,
        offset: Option<i64>,
        order: Option<&str>,
    ) -> Result<Value, GatewayError> {
        let mut query: Vec<(&str, String)> = Vec::new();
        if let Some(l) = limit {
            query.push(("limit", l.clamp(0, 500).to_string()));
        }
        if let Some(o) = offset {
            query.push(("offset", o.max(0).to_string()));
        }
        if let Some(o) = order.filter(|o| matches!(*o, "oldest" | "latest")) {
            query.push(("order", o.to_string()));
        }
        let req = self
            .request(
                &self.http,
                Method::GET,
                target,
                &format!("/api/sessions/{}/messages", encode_segment(session_id)),
            )?
            .query(&query);
        Self::send_json(req).await
    }

    /// `POST /api/sessions/{id}/fork` -> the fork's session row.
    pub async fn fork_session(
        &self,
        target: &GatewayTarget,
        session_id: &str,
        body: &Value,
    ) -> Result<Value, GatewayError> {
        let resp = self
            .json_call(
                Method::POST,
                target,
                &format!("/api/sessions/{}/fork", encode_segment(session_id)),
                Some(body),
            )
            .await?;
        Ok(resp.get("session").cloned().unwrap_or(resp))
    }

    /// `POST /api/sessions/{id}/chat/stream`: the open SSE response (`assistant.delta`,
    /// `tool.*`, `approval.request`, `assistant.completed`, `run.completed`, `done`), to pass
    /// through as is. `body` is forwarded untouched (`{"message": ...}`).
    pub async fn session_chat_stream(
        &self,
        target: &GatewayTarget,
        session_id: &str,
        body: Bytes,
        session_key: Option<&str>,
    ) -> Result<Response, GatewayError> {
        let mut req = self
            .request(
                &self.stream_http,
                Method::POST,
                target,
                &format!("/api/sessions/{}/chat/stream", encode_segment(session_id)),
            )?
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::ACCEPT, "text/event-stream")
            .body(body);
        if let Some(key) = session_key.map(str::trim).filter(|k| !k.is_empty()) {
            req = req.header("X-Hermes-Session-Key", key);
        }
        Self::send(req).await
    }

    // ------------------------------------------------------------ completions

    /// `POST /v1/chat/completions` (not streamed) with `messages`: the assistant's text. One
    /// stateless turn for small jobs (council deliverables, recruit drafts), not a knight run.
    pub async fn chat_completion(
        &self,
        target: &GatewayTarget,
        messages: &[Value],
        session_key: Option<&str>,
    ) -> Result<String, GatewayError> {
        let body = json!({ "model": GATEWAY_MODEL_ID, "messages": messages, "stream": false });
        let mut req = self
            .request(&self.stream_http, Method::POST, target, "/v1/chat/completions")?
            .timeout(Duration::from_secs(GATEWAY_COMPLETION_TIMEOUT_SECS))
            .json(&body);
        if let Some(key) = session_key.map(str::trim).filter(|k| !k.is_empty()) {
            req = req.header("X-Hermes-Session-Key", key);
        }
        let value = Self::send_json(req).await?;
        completion_text(&value)
            .ok_or_else(|| GatewayError::Decode("chat completion without text".to_string()))
    }

    // -------------------------------------------------------------------- runs

    /// `POST /v1/runs`: admits a run (202 `{run_id, status, replayed}`); 429 is
    /// [`GatewayError::Capacity`]. `session_key` scopes memory / resumes the key's live session;
    /// `idempotency_key` makes a retry of the same admission return the same run.
    pub async fn create_run(
        &self,
        target: &GatewayTarget,
        body: &CreateRunRequest,
        session_key: Option<&str>,
        idempotency_key: Option<&str>,
    ) -> Result<RunAccepted, GatewayError> {
        let mut req = self
            .request(&self.http, Method::POST, target, "/v1/runs")?
            .json(body);
        if let Some(key) = session_key.map(str::trim).filter(|k| !k.is_empty()) {
            req = req.header("X-Hermes-Session-Key", key);
        }
        if let Some(key) = idempotency_key.map(str::trim).filter(|k| !k.is_empty()) {
            req = req.header("Idempotency-Key", key);
        }
        let resp = req.send().await.map_err(send_error)?;
        if !resp.status().is_success() {
            return Err(error_from_response(resp).await);
        }
        let replayed_header = resp
            .headers()
            .get("Idempotency-Replayed")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.eq_ignore_ascii_case("true"));
        let text = resp.text().await.map_err(send_error)?;
        let body: Value =
            serde_json::from_str(&text).map_err(|e| GatewayError::Decode(e.to_string()))?;
        let run_id = body
            .get("run_id")
            .or_else(|| body.get("id"))
            .and_then(Value::as_str)
            .map(str::to_string)
            .ok_or_else(|| GatewayError::Decode("run admission without `run_id`".to_string()))?;
        let status = body
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("queued")
            .to_string();
        let replayed = replayed_header
            || body
                .get("replayed")
                .and_then(Value::as_bool)
                .unwrap_or(false);
        Ok(RunAccepted {
            run_id,
            status,
            replayed,
            body,
        })
    }

    /// `GET /v1/runs/{id}` -> `{status, session_id, output, usage, error, approval, ...}`.
    pub async fn get_run(&self, target: &GatewayTarget, run_id: &str) -> Result<Value, GatewayError> {
        self.json_call(
            Method::GET,
            target,
            &format!("/v1/runs/{}", encode_segment(run_id)),
            None,
        )
        .await
    }

    /// `GET /v1/runs/{id}/events`, resumed after `last_seq` (`Last-Event-ID` + `?last_seq=`): the
    /// open SSE response. [`parse_run_events`] turns it into [`RunEvent`]s; the browser proxy
    /// passes the bytes through.
    pub async fn run_events(
        &self,
        target: &GatewayTarget,
        run_id: &str,
        last_seq: Option<i64>,
    ) -> Result<Response, GatewayError> {
        let mut req = self
            .request(
                &self.stream_http,
                Method::GET,
                target,
                &format!("/v1/runs/{}/events", encode_segment(run_id)),
            )?
            .header(header::ACCEPT, "text/event-stream");
        if let Some(seq) = last_seq {
            req = req
                .header("Last-Event-ID", seq.to_string())
                .query(&[("last_seq", seq.to_string())]);
        }
        Self::send(req).await
    }

    async fn run_control(
        &self,
        target: &GatewayTarget,
        run_id: &str,
        action: &str,
        body: &Value,
    ) -> Result<Value, GatewayError> {
        self.json_call(
            Method::POST,
            target,
            &format!("/v1/runs/{}/{action}", encode_segment(run_id)),
            Some(body),
        )
        .await
    }

    /// `POST /v1/runs/{id}/stop` (-> `stopping`, then `run.cancelled`).
    pub async fn stop_run(&self, target: &GatewayTarget, run_id: &str) -> Result<Value, GatewayError> {
        self.run_control(target, run_id, "stop", &json!({})).await
    }

    /// `POST /v1/runs/{id}/steer` `{message}`.
    pub async fn steer_run(
        &self,
        target: &GatewayTarget,
        run_id: &str,
        message: &str,
    ) -> Result<Value, GatewayError> {
        self.run_control(target, run_id, "steer", &json!({ "message": message }))
            .await
    }

    /// `POST /v1/runs/{id}/approval` `{choice: once|session|always|deny, request_id?, all?}`.
    pub async fn approve_run(
        &self,
        target: &GatewayTarget,
        run_id: &str,
        choice: &str,
        request_id: Option<&str>,
        all: bool,
    ) -> Result<Value, GatewayError> {
        let mut body = json!({ "choice": choice });
        if let Some(id) = request_id.filter(|s| !s.trim().is_empty()) {
            body["request_id"] = json!(id);
        }
        if all {
            body["all"] = json!(true);
        }
        self.run_control(target, run_id, "approval", &body).await
    }

    /// `POST /v1/runs/{id}/clarify` `{answer, request_id?}`.
    pub async fn clarify_run(
        &self,
        target: &GatewayTarget,
        run_id: &str,
        answer: &str,
        request_id: Option<&str>,
    ) -> Result<Value, GatewayError> {
        let mut body = json!({ "answer": answer });
        if let Some(id) = request_id.filter(|s| !s.trim().is_empty()) {
            body["request_id"] = json!(id);
        }
        self.run_control(target, run_id, "clarify", &body).await
    }
}

/// The assistant text of a chat completion (`choices[0].message.content`, a string or text parts).
pub fn completion_text(body: &Value) -> Option<String> {
    let content = body.pointer("/choices/0/message/content")?;
    let text = match content {
        Value::String(s) => s.clone(),
        Value::Array(parts) => parts
            .iter()
            .filter_map(|p| p.get("text").and_then(Value::as_str).or_else(|| p.as_str()))
            .collect::<Vec<_>>()
            .join(""),
        _ => return None,
    };
    (!text.trim().is_empty()).then_some(text)
}

/// Parses one SSE event of a run stream; `None` for comments, `[DONE]` and non-object data.
pub fn parse_run_event(event_name: &str, id: &str, data: &str) -> Option<RunEvent> {
    let trimmed = data.trim();
    if trimmed.is_empty() || trimmed == "[DONE]" {
        return None;
    }
    let data: Value = serde_json::from_str(trimmed).ok()?;
    if !data.is_object() {
        return None;
    }
    let name = data
        .get("event")
        .and_then(Value::as_str)
        .map(str::to_string)
        .filter(|n| !n.is_empty())
        .or_else(|| {
            let n = event_name.trim();
            (!n.is_empty() && n != "message").then(|| n.to_string())
        })
        .or_else(|| data.get("type").and_then(Value::as_str).map(str::to_string))
        .unwrap_or_else(|| "message".to_string());
    let seq = data
        .get("seq")
        .and_then(Value::as_i64)
        .or_else(|| id.trim().parse::<i64>().ok());
    Some(RunEvent { seq, name, data })
}

/// The [`RunEvent`]s of an open `/v1/runs/{id}/events` response; ends when the gateway closes the
/// stream (after the run's terminal event).
pub fn parse_run_events(
    resp: Response,
) -> impl Stream<Item = Result<RunEvent, GatewayError>> + Send + 'static {
    resp.bytes_stream()
        .eventsource()
        .filter_map(|item| async move {
            match item {
                Ok(ev) => parse_run_event(&ev.event, &ev.id, &ev.data).map(Ok),
                Err(e) => Some(Err(GatewayError::Unreachable(e.to_string()))),
            }
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn root_strips_v1_and_turns_off_for_offline_words() {
        assert_eq!(
            gateway_root_from_url("http://127.0.0.1:18642/v1").as_deref(),
            Some("http://127.0.0.1:18642")
        );
        assert_eq!(
            gateway_root_from_url("http://h:8642/v1/").as_deref(),
            Some("http://h:8642")
        );
        assert_eq!(
            gateway_root_from_url("http://h:8642").as_deref(),
            Some("http://h:8642")
        );
        for off in ["", "  ", "offline", "MOCK", "offline_mock"] {
            assert_eq!(gateway_root_from_url(off), None, "{off:?}");
        }
    }

    #[test]
    fn urls_for_main_and_champion_profiles() {
        let client = GatewayClient::new("http://gw:8642/v1", Some("k".into()));
        assert_eq!(
            client.url(&GatewayTarget::main(), "/v1/runs").unwrap(),
            "http://gw:8642/v1/runs"
        );
        assert_eq!(
            client
                .url(&GatewayTarget::profile("knight-sir chronos", None), "/v1/runs")
                .unwrap(),
            "http://gw:8642/p/knight-sir%20chronos/v1/runs"
        );
        let off = GatewayClient::new("offline", None);
        assert!(!off.is_configured());
        assert_eq!(
            off.url(&GatewayTarget::main(), "/v1/runs"),
            Err(GatewayError::Offline)
        );
    }

    #[test]
    fn run_event_parsing_reads_name_and_seq_from_the_payload() {
        let ev = parse_run_event(
            "",
            "7",
            r#"{"event":"tool.started","run_id":"run_1","tool":"read_file","preview":"notes.md","seq":7}"#,
        )
        .unwrap();
        assert_eq!(ev.name, "tool.started");
        assert_eq!(ev.seq, Some(7));
        assert_eq!(ev.data["tool"], "read_file");

        // Name from the SSE `event:` line, seq from `id:`.
        let ev = parse_run_event("run.completed", "12", r#"{"output":"done"}"#).unwrap();
        assert_eq!(ev.name, "run.completed");
        assert_eq!(ev.seq, Some(12));

        assert!(parse_run_event("", "", "[DONE]").is_none());
        assert!(parse_run_event("", "", "not json").is_none());
        assert!(parse_run_event("", "", "42").is_none());
    }

    #[test]
    fn error_bodies_and_transience() {
        let (code, msg) = error_details(
            r#"{"error":{"message":"Too many concurrent runs (max 2)","type":"rate_limit_error","code":"rate_limit_exceeded"}}"#,
        );
        assert_eq!(code.as_deref(), Some("rate_limit_exceeded"));
        assert_eq!(msg, "Too many concurrent runs (max 2)");
        let (_, msg) = error_details("plain failure");
        assert_eq!(msg, "plain failure");
        let (code, msg) =
            error_details(r#"{"error": "Unknown or unconfigured profile", "code": "profile_unknown"}"#);
        assert_eq!(code.as_deref(), Some("profile_unknown"));
        assert_eq!(msg, "Unknown or unconfigured profile");
        let unknown_profile = GatewayError::Status { status: 404, code: code.clone(), message: msg };
        assert!(unknown_profile.is_transient(), "a fresh champion profile appears within 30 s");
        assert!(
            !GatewayError::Status { status: 404, code: Some("run_not_found".into()), message: "x".into() }
                .is_transient()
        );

        assert!(GatewayError::Unreachable("x".into()).is_transient());
        assert!(
            GatewayError::Capacity {
                retry_after: None,
                message: "full".into()
            }
            .is_transient()
        );
        let bad = GatewayError::Status {
            status: 400,
            code: None,
            message: "Invalid JSON".into(),
        };
        assert!(!bad.is_transient());
        assert_eq!(bad.to_api_error().status_code(), 400);
        let gone = GatewayError::Status {
            status: 404,
            code: Some("run_not_found".into()),
            message: "Run not found".into(),
        };
        assert!(gone.is_not_found());
        assert_eq!(gone.to_api_error().status_code(), 404);
        assert_eq!(
            GatewayError::Unreachable("refused".into())
                .to_api_error()
                .status_code(),
            502
        );
    }
}
