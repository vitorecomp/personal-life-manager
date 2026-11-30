//! A scriptable stand-in for the Hermes gateway, for tests (here and in `hermes-server`), like
//! `hermes_life_ops::test_support`. It speaks the subset of the gateway API the app uses, with the
//! real wire shapes (Hermes 0.23.5): `POST /v1/runs` (202 `{run_id, status, replayed}`,
//! `Idempotency-Key` replays, 429 when [`MockGatewayState::capacity_full`]), `GET /v1/runs/{id}`,
//! `GET /v1/runs/{id}/events` (SSE `id: N` + `data: {"event", "run_id", "timestamp", ..., "seq"}`,
//! resumable with `Last-Event-ID` / `?last_seq=`), the run controls, and the session store.
//!
//! A run's script depends on its input: `[approval]` stops on an `approval.request` until
//! `POST /approval`; `[hold]` keeps running until `POST /stop`; anything else completes with a
//! tool call and usage. Scripts start when the first event stream connects, so a follower sees
//! every status change. Every request is recorded ([`MockGateway::requests`]).
//!
//! Champion profiles: every route is also served under `/p/<profile>/...` (recorded with the full
//! path); [`MockGateway::require_profile_key`] makes a profile accept only its own key, like the
//! gateway. `POST /v1/chat/completions` answers with the texts queued by
//! [`MockGateway::push_completion`] (then `OK`).

use std::{
    collections::{HashMap, VecDeque},
    convert::Infallible,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    time::Duration,
};

use axum::{
    Json, Router,
    body::{Body, Bytes},
    extract::{Path, Query, Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, Uri, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde_json::{Value, json};
use tokio::sync::watch;

/// One request the mock received.
#[derive(Debug, Clone)]
pub struct RecordedRequest {
    pub method: String,
    pub path: String,
    pub query: String,
    pub headers: HashMap<String, String>,
    pub body: Value,
}

impl RecordedRequest {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .get(&name.to_ascii_lowercase())
            .map(String::as_str)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Scenario {
    Complete,
    Approval,
    Hold,
    Scripted,
}

#[derive(Debug)]
struct MockRun {
    status: String,
    session_id: String,
    events: Vec<Value>,
    finished: bool,
    started: bool,
    scenario: Scenario,
    connections: usize,
    final_fields: Value,
}

/// Shared state of a [`MockGateway`].
pub struct MockGatewayState {
    requests: Mutex<Vec<RecordedRequest>>,
    runs: Mutex<HashMap<String, MockRun>>,
    sessions: Mutex<Vec<Value>>,
    idempotency: Mutex<HashMap<String, String>>,
    counter: AtomicUsize,
    changed: watch::Sender<u64>,
    /// Answer `POST /v1/runs` with 429 while set.
    pub capacity_full: AtomicBool,
    /// End the first event stream of each run after this many events (a dropped connection).
    pub drop_first_stream_after: Mutex<Option<usize>>,
    /// Gap between scripted events.
    pub event_gap: Mutex<Duration>,
    /// Profile name -> the only key its `/p/<profile>/` routes accept.
    profile_keys: Mutex<HashMap<String, String>>,
    /// Replies of `POST /v1/chat/completions`, in order.
    completions: Mutex<VecDeque<String>>,
}

/// A running mock gateway on `127.0.0.1:<random port>`.
pub struct MockGateway {
    /// `http://127.0.0.1:<port>/v1` (what `HERMES_GATEWAY_URL` looks like).
    pub url: String,
    pub state: Arc<MockGatewayState>,
}

fn now_secs() -> f64 {
    chrono::Utc::now().timestamp_millis() as f64 / 1000.0
}

fn error_json(status: StatusCode, message: &str, code: &str) -> Response {
    (
        status,
        Json(json!({ "error": { "message": message, "type": "invalid_request_error", "code": code } })),
    )
        .into_response()
}

impl MockGateway {
    pub async fn start() -> Self {
        let (changed, _) = watch::channel(0u64);
        let state = Arc::new(MockGatewayState {
            requests: Mutex::new(Vec::new()),
            runs: Mutex::new(HashMap::new()),
            sessions: Mutex::new(Vec::new()),
            idempotency: Mutex::new(HashMap::new()),
            counter: AtomicUsize::new(0),
            changed,
            capacity_full: AtomicBool::new(false),
            drop_first_stream_after: Mutex::new(None),
            event_gap: Mutex::new(Duration::from_millis(15)),
            profile_keys: Mutex::new(HashMap::new()),
            completions: Mutex::new(VecDeque::new()),
        });
        let routes = Router::new()
            .route("/v1/chat/completions", post(chat_completions))
            .route("/v1/runs", post(create_run))
            .route("/v1/runs/{id}", get(get_run))
            .route("/v1/runs/{id}/events", get(run_events))
            .route("/v1/runs/{id}/{action}", post(run_control))
            .route("/api/sessions", get(list_sessions).post(create_session))
            .route(
                "/api/sessions/{id}",
                get(get_session).patch(patch_session).delete(delete_session),
            )
            .route("/api/sessions/{id}/messages", get(session_messages))
            .route("/api/sessions/{id}/fork", post(fork_session))
            .route("/api/sessions/{id}/chat/stream", post(chat_stream))
            .with_state(state.clone());
        // `/p/<profile>/...` is served by the same routes (see `profile_prefix`).
        let app = Router::new()
            .fallback_service(routes)
            .layer(middleware::from_fn_with_state(state.clone(), profile_prefix));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock gateway");
        let addr = listener.local_addr().expect("mock gateway addr");
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        Self {
            url: format!("http://{addr}/v1"),
            state,
        }
    }

    /// Every request so far.
    pub fn requests(&self) -> Vec<RecordedRequest> {
        self.state.requests.lock().unwrap().clone()
    }

    /// Makes `/p/<profile>/...` answer 401 unless the request carries `Bearer <key>`.
    pub fn require_profile_key(&self, profile: &str, key: &str) {
        self.state
            .profile_keys
            .lock()
            .unwrap()
            .insert(profile.to_string(), key.to_string());
    }

    /// Queues the text of the next `POST /v1/chat/completions` answer.
    pub fn push_completion(&self, text: impl Into<String>) {
        self.state.completions.lock().unwrap().push_back(text.into());
    }

    /// Requests with this method whose path ends with `suffix`.
    pub fn requests_to(&self, method: &str, suffix: &str) -> Vec<RecordedRequest> {
        self.requests()
            .into_iter()
            .filter(|r| r.method == method && r.path.ends_with(suffix))
            .collect()
    }

    /// Adds a session row to the store (`id`, `source`, `title`, `last_active`, ...).
    pub fn add_session(&self, row: Value) {
        self.state.sessions.lock().unwrap().push(row);
    }

    /// Sets a session's `estimated_cost_usd`.
    pub fn set_session_cost(&self, session_id: &str, cost: f64) {
        let mut sessions = self.state.sessions.lock().unwrap();
        if let Some(row) = sessions
            .iter_mut()
            .find(|r| r["id"].as_str() == Some(session_id))
        {
            row["estimated_cost_usd"] = json!(cost);
        }
    }

    /// Registers a run the gateway already knows (`events`: `(name, fields)`; `finished`: the last
    /// one is terminal and the stream closes after it).
    pub fn add_run(&self, run_id: &str, session_id: &str, events: Vec<(&str, Value)>, finished: bool) {
        let mut run = MockRun {
            status: "running".to_string(),
            session_id: session_id.to_string(),
            events: Vec::new(),
            finished: false,
            started: true,
            scenario: Scenario::Scripted,
            connections: 0,
            final_fields: json!({}),
        };
        for (name, fields) in events {
            push_into(&mut run, run_id, name, fields);
        }
        run.finished = finished;
        self.state.runs.lock().unwrap().insert(run_id.to_string(), run);
    }

    /// Appends an event to a run (a terminal `run.*` event finishes it).
    pub fn push_event(&self, run_id: &str, name: &str, fields: Value) {
        push_event(&self.state, run_id, name, fields);
    }

    /// The gateway status of a run.
    pub fn run_status(&self, run_id: &str) -> Option<String> {
        self.state
            .runs
            .lock()
            .unwrap()
            .get(run_id)
            .map(|r| r.status.clone())
    }

    /// The `Last-Event-ID` of every event stream request for a run (`None`: from the start).
    pub fn event_stream_resume_points(&self, run_id: &str) -> Vec<Option<String>> {
        self.requests_to("GET", &format!("/v1/runs/{run_id}/events"))
            .into_iter()
            .map(|r| r.header("last-event-id").map(str::to_string))
            .collect()
    }
}

/// Serves `/p/<profile>/<path>` with the routes of `/<path>`: checks the profile's key (when one
/// is required) and keeps the full path for [`record`].
async fn profile_prefix(
    State(state): State<Arc<MockGatewayState>>,
    mut req: Request,
    next: Next,
) -> Response {
    let path = req.uri().path().to_string();
    if let Some((profile, tail)) = path.strip_prefix("/p/").and_then(|r| r.split_once('/')) {
        let wanted = state.profile_keys.lock().unwrap().get(profile).cloned();
        if let Some(key) = wanted {
            let presented = req
                .headers()
                .get(header::AUTHORIZATION)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("");
            if presented != format!("Bearer {key}") {
                return error_json(
                    StatusCode::UNAUTHORIZED,
                    "Invalid gateway API key (API_SERVER_KEY)",
                    "gateway_auth_failed",
                );
            }
        }
        let rewritten = match req.uri().query() {
            Some(q) => format!("/{tail}?{q}"),
            None => format!("/{tail}"),
        };
        if let (Ok(uri), Ok(original)) = (rewritten.parse::<Uri>(), HeaderValue::from_str(&path)) {
            req.headers_mut().insert("x-mock-original-path", original);
            *req.uri_mut() = uri;
        }
    }
    next.run(req).await
}

fn record(state: &MockGatewayState, method: &Method, uri: &Uri, headers: &HeaderMap, body: &[u8]) {
    let path = headers
        .get("x-mock-original-path")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string)
        .unwrap_or_else(|| uri.path().to_string());
    let headers = headers
        .iter()
        .filter_map(|(k, v)| Some((k.as_str().to_ascii_lowercase(), v.to_str().ok()?.to_string())))
        .collect();
    let body = serde_json::from_slice(body).unwrap_or_else(|_| {
        let text = String::from_utf8_lossy(body).to_string();
        if text.is_empty() {
            Value::Null
        } else {
            Value::String(text)
        }
    });
    state.requests.lock().unwrap().push(RecordedRequest {
        method: method.to_string(),
        path,
        query: uri.query().unwrap_or("").to_string(),
        headers,
        body,
    });
}

const TERMINAL: [&str; 4] = ["run.completed", "run.failed", "run.cancelled", "run.interrupted"];

fn push_into(run: &mut MockRun, run_id: &str, name: &str, fields: Value) {
    let seq = run.events.len() as i64;
    let mut ev = json!({ "event": name, "run_id": run_id, "timestamp": now_secs() });
    if let (Some(obj), Some(extra)) = (ev.as_object_mut(), fields.as_object()) {
        for (k, v) in extra {
            obj.insert(k.clone(), v.clone());
        }
    }
    ev["seq"] = json!(seq);
    run.events.push(ev);
    match name {
        "approval.request" => run.status = "waiting_for_approval".to_string(),
        "approval.responded" | "run.steered" => {
            if run.status == "waiting_for_approval" {
                run.status = "running".to_string();
            }
        }
        n if TERMINAL.contains(&n) => {
            run.status = n.trim_start_matches("run.").to_string();
            run.final_fields = fields.clone();
            run.finished = true;
        }
        _ => {
            if run.status == "queued" {
                run.status = "running".to_string();
            }
        }
    }
}

fn push_event(state: &MockGatewayState, run_id: &str, name: &str, fields: Value) {
    let completed_session = {
        let mut runs = state.runs.lock().unwrap();
        let Some(run) = runs.get_mut(run_id) else {
            return;
        };
        push_into(run, run_id, name, fields);
        (name == "run.completed").then(|| run.session_id.clone())
    };
    // A finished turn costs the session 5 cents.
    if let Some(session_id) = completed_session {
        let mut sessions = state.sessions.lock().unwrap();
        if let Some(row) = sessions
            .iter_mut()
            .find(|r| r["id"].as_str() == Some(session_id.as_str()))
        {
            let cost = row["estimated_cost_usd"].as_f64().unwrap_or(0.0);
            row["estimated_cost_usd"] = json!(((cost + 0.05) * 1e6).round() / 1e6);
            row["last_active"] = json!(now_secs());
        }
    }
    state.changed.send_modify(|n| *n += 1);
}

/// Pushes `events` one by one with the configured gap.
fn play(state: Arc<MockGatewayState>, run_id: String, events: Vec<(&'static str, Value)>) {
    tokio::spawn(async move {
        let gap = *state.event_gap.lock().unwrap();
        for (name, fields) in events {
            tokio::time::sleep(gap).await;
            push_event(&state, &run_id, name, fields);
        }
    });
}

fn start_script(state: &Arc<MockGatewayState>, run_id: &str) {
    let scenario = {
        let mut runs = state.runs.lock().unwrap();
        let Some(run) = runs.get_mut(run_id) else {
            return;
        };
        if run.started {
            return;
        }
        run.started = true;
        run.scenario
    };
    let events: Vec<(&'static str, Value)> = match scenario {
        Scenario::Complete => vec![
            ("message.delta", json!({ "delta": "Pulse " })),
            (
                "tool.started",
                json!({ "tool": "mcp__plm__todos_list_tasks", "preview": "todos_list_tasks {}", "tool_call_id": "call_1" }),
            ),
            (
                "tool.completed",
                json!({ "tool": "mcp__plm__todos_list_tasks", "duration": 0.21, "error": false, "tool_call_id": "call_1", "preview": "3 open tasks" }),
            ),
            ("message.interim", json!({ "text": "Checked the todo list.", "already_streamed": false })),
            ("message.delta", json!({ "delta": "ready." })),
            (
                "run.completed",
                json!({
                    "completed": true, "partial": false, "interrupted": false,
                    "output": "Pulse ready.",
                    "usage": { "input_tokens": 1200, "output_tokens": 300, "total_tokens": 1500,
                               "cache_read_tokens": 0, "cache_write_tokens": 0 },
                    "runtime": { "provider": "gemini", "model": "gemini-2.5-flash", "route_source": "global" }
                }),
            ),
        ],
        Scenario::Approval => vec![
            (
                "tool.started",
                json!({ "tool": "terminal", "preview": "rm -rf build", "tool_call_id": "call_9" }),
            ),
            (
                "approval.request",
                json!({ "command": "rm -rf build", "description": "Dangerous command: recursive delete",
                        "choices": ["once", "session", "always", "deny"] }),
            ),
        ],
        Scenario::Hold => vec![
            ("message.delta", json!({ "delta": "Searching" })),
            (
                "tool.started",
                json!({ "tool": "web_search", "preview": "weather in Lisbon", "tool_call_id": "call_5" }),
            ),
        ],
        Scenario::Scripted => Vec::new(),
    };
    play(state.clone(), run_id.to_string(), events);
}

async fn chat_completions(
    State(state): State<Arc<MockGatewayState>>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    record(&state, &method, &uri, &headers, &body);
    let reply = state
        .completions
        .lock()
        .unwrap()
        .pop_front()
        .unwrap_or_else(|| "OK".to_string());
    Json(json!({
        "id": "chatcmpl-mock", "object": "chat.completion", "created": now_secs() as i64,
        "model": "hermes-agent",
        "choices": [{ "index": 0, "message": { "role": "assistant", "content": reply }, "finish_reason": "stop" }],
        "usage": { "prompt_tokens": 100, "completion_tokens": 20, "total_tokens": 120 }
    }))
    .into_response()
}

async fn create_run(
    State(state): State<Arc<MockGatewayState>>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    record(&state, &method, &uri, &headers, &body);
    let Ok(body) = serde_json::from_slice::<Value>(&body) else {
        return error_json(StatusCode::BAD_REQUEST, "Invalid JSON", "invalid_json");
    };
    let key = headers
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    if let Some(ref key) = key
        && let Some(run_id) = state.idempotency.lock().unwrap().get(key).cloned()
    {
        let status = state
            .runs
            .lock()
            .unwrap()
            .get(&run_id)
            .map(|r| r.status.clone())
            .unwrap_or_else(|| "queued".to_string());
        return (
            StatusCode::ACCEPTED,
            [("Idempotency-Replayed", "true")],
            Json(json!({ "run_id": run_id, "status": status, "replayed": true })),
        )
            .into_response();
    }
    if state.capacity_full.load(Ordering::SeqCst) {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            [(header::RETRY_AFTER, "1")],
            Json(json!({ "error": { "message": "Too many concurrent runs (max 1)",
                                    "type": "rate_limit_error", "code": "rate_limit_exceeded" } })),
        )
            .into_response();
    }
    let input = body["input"].as_str().unwrap_or("").to_string();
    if input.trim().is_empty() {
        return error_json(StatusCode::BAD_REQUEST, "Missing 'input'", "missing_input");
    }
    let n = state.counter.fetch_add(1, Ordering::SeqCst);
    let run_id = format!("run_{n:032x}");
    let session_id = body["session_id"]
        .as_str()
        .map(str::to_string)
        .unwrap_or_else(|| format!("api_1764500000_{n:08x}"));
    {
        let mut sessions = state.sessions.lock().unwrap();
        if !sessions.iter().any(|r| r["id"].as_str() == Some(session_id.as_str())) {
            sessions.push(json!({
                "id": session_id, "source": "api_server", "title": null, "preview": input,
                "started_at": now_secs(), "last_active": now_secs(), "ended_at": null,
                "message_count": 0, "estimated_cost_usd": 0.10, "pinned": false,
            }));
        }
    }
    let scenario = if input.contains("[approval]") {
        Scenario::Approval
    } else if input.contains("[hold]") {
        Scenario::Hold
    } else {
        Scenario::Complete
    };
    state.runs.lock().unwrap().insert(
        run_id.clone(),
        MockRun {
            status: "queued".to_string(),
            session_id,
            events: Vec::new(),
            finished: false,
            started: false,
            scenario,
            connections: 0,
            final_fields: json!({}),
        },
    );
    if let Some(key) = key {
        state.idempotency.lock().unwrap().insert(key, run_id.clone());
    }
    (
        StatusCode::ACCEPTED,
        Json(json!({ "run_id": run_id, "status": "started", "replayed": false })),
    )
        .into_response()
}

async fn get_run(
    State(state): State<Arc<MockGatewayState>>,
    Path(id): Path<String>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
) -> Response {
    record(&state, &method, &uri, &headers, &[]);
    let runs = state.runs.lock().unwrap();
    let Some(run) = runs.get(&id) else {
        return error_json(StatusCode::NOT_FOUND, &format!("Run not found: {id}"), "run_not_found");
    };
    let mut body = json!({
        "object": "hermes.run", "run_id": id, "status": run.status, "session_id": run.session_id,
        "updated_at": now_secs(),
    });
    if let (Some(obj), Some(extra)) = (body.as_object_mut(), run.final_fields.as_object()) {
        for (k, v) in extra {
            obj.insert(k.clone(), v.clone());
        }
    }
    if run.status == "waiting_for_approval"
        && let Some(ev) = run.events.iter().rev().find(|e| e["event"] == "approval.request")
    {
        body["approval"] = ev.clone();
    }
    Json(body).into_response()
}

async fn run_events(
    State(state): State<Arc<MockGatewayState>>,
    Path(id): Path<String>,
    Query(params): Query<HashMap<String, String>>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
) -> Response {
    record(&state, &method, &uri, &headers, &[]);
    let last_seq = headers
        .get("last-event-id")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string)
        .or_else(|| params.get("last_seq").cloned())
        .and_then(|v| v.trim().parse::<i64>().ok())
        .unwrap_or(-1);
    let drop_after = {
        let mut runs = state.runs.lock().unwrap();
        let Some(run) = runs.get_mut(&id) else {
            return error_json(StatusCode::NOT_FOUND, &format!("Run not found: {id}"), "run_not_found");
        };
        run.connections += 1;
        if run.connections == 1 {
            *state.drop_first_stream_after.lock().unwrap()
        } else {
            None
        }
    };
    start_script(&state, &id);

    struct Cursor {
        state: Arc<MockGatewayState>,
        id: String,
        next: usize,
        sent: usize,
        drop_after: Option<usize>,
        opened: bool,
        rx: watch::Receiver<u64>,
        done: bool,
    }
    let cursor = Cursor {
        rx: state.changed.subscribe(),
        state: state.clone(),
        id,
        next: (last_seq + 1).max(0) as usize,
        sent: 0,
        drop_after,
        opened: false,
        done: false,
    };
    let stream = futures::stream::unfold(cursor, |mut c| async move {
        if c.done {
            return None;
        }
        if !c.opened {
            c.opened = true;
            return Some((Ok::<Bytes, Infallible>(Bytes::from_static(b": open\n\n")), c));
        }
        loop {
            if c.drop_after.is_some_and(|n| c.sent >= n) {
                return None;
            }
            let (event, finished) = {
                let runs = c.state.runs.lock().unwrap();
                let run = runs.get(&c.id)?;
                (run.events.get(c.next).cloned(), run.finished)
            };
            if let Some(ev) = event {
                c.next += 1;
                c.sent += 1;
                let frame = format!("id: {}\ndata: {}\n\n", ev["seq"], ev);
                return Some((Ok(Bytes::from(frame)), c));
            }
            if finished {
                c.done = true;
                return Some((Ok(Bytes::from_static(b": stream closed\n\n")), c));
            }
            if c.rx.changed().await.is_err() {
                return None;
            }
        }
    });
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/event-stream")
        .body(Body::from_stream(stream))
        .unwrap()
}

async fn run_control(
    State(state): State<Arc<MockGatewayState>>,
    Path((id, action)): Path<(String, String)>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    record(&state, &method, &uri, &headers, &body);
    let body: Value = serde_json::from_slice(&body).unwrap_or(json!({}));
    let (status, scenario, finished) = {
        let runs = state.runs.lock().unwrap();
        let Some(run) = runs.get(&id) else {
            return error_json(StatusCode::NOT_FOUND, &format!("Run not found: {id}"), "run_not_found");
        };
        (run.status.clone(), run.scenario, run.finished)
    };
    match action.as_str() {
        "stop" => {
            if finished {
                return Json(json!({ "run_id": id, "status": status })).into_response();
            }
            if let Some(run) = state.runs.lock().unwrap().get_mut(&id) {
                run.status = "stopping".to_string();
            }
            play(
                state.clone(),
                id.clone(),
                vec![("run.cancelled", json!({ "completed": false, "partial": false, "interrupted": true }))],
            );
            Json(json!({ "run_id": id, "status": "stopping" })).into_response()
        }
        "steer" => {
            if status != "running" {
                return error_json(
                    StatusCode::CONFLICT,
                    &format!("Run is not currently accepting steer input: {id}"),
                    "run_not_accepting_steer",
                );
            }
            push_event(&state, &id, "run.steered", json!({ "accepted": true }));
            Json(json!({ "object": "hermes.run.steer", "run_id": id, "accepted": true })).into_response()
        }
        "approval" => {
            if status != "waiting_for_approval" {
                return error_json(
                    StatusCode::CONFLICT,
                    &format!("Run has no pending approval: {id}"),
                    "approval_not_pending",
                );
            }
            let choice = body["choice"].as_str().unwrap_or("").to_string();
            push_event(&state, &id, "approval.responded", json!({ "choice": choice, "resolved": 1 }));
            if scenario == Scenario::Approval {
                let tail = if choice == "deny" {
                    vec![(
                        "run.failed",
                        json!({ "completed": false, "partial": false, "interrupted": false, "error": "Command denied" }),
                    )]
                } else {
                    vec![
                        (
                            "tool.completed",
                            json!({ "tool": "terminal", "duration": 0.05, "error": false, "tool_call_id": "call_9", "preview": "removed" }),
                        ),
                        (
                            "run.completed",
                            json!({ "completed": true, "partial": false, "interrupted": false, "output": "Cleaned.",
                                    "usage": { "input_tokens": 500, "output_tokens": 100, "total_tokens": 600 } }),
                        ),
                    ]
                };
                play(state.clone(), id.clone(), tail);
            }
            Json(json!({ "object": "hermes.run.approval_response", "run_id": id, "choice": choice, "resolved": 1 }))
                .into_response()
        }
        "clarify" => {
            Json(json!({ "run_id": id, "answered": true, "answer": body["answer"] })).into_response()
        }
        _ => error_json(StatusCode::NOT_FOUND, "Unknown run action", "not_found"),
    }
}

async fn list_sessions(
    State(state): State<Arc<MockGatewayState>>,
    Query(params): Query<HashMap<String, String>>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
) -> Response {
    record(&state, &method, &uri, &headers, &[]);
    let limit = params
        .get("limit")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(50);
    let offset = params
        .get("offset")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(0);
    let source = params.get("source").cloned();
    let mut rows: Vec<Value> = state
        .sessions
        .lock()
        .unwrap()
        .iter()
        .filter(|r| source.as_deref().is_none_or(|s| r["source"].as_str() == Some(s)))
        .cloned()
        .collect();
    rows.sort_by(|a, b| {
        b["last_active"]
            .as_f64()
            .unwrap_or(0.0)
            .total_cmp(&a["last_active"].as_f64().unwrap_or(0.0))
    });
    let total = rows.len();
    let page: Vec<Value> = rows.into_iter().skip(offset).take(limit).collect();
    Json(json!({
        "object": "list", "data": page, "limit": limit, "offset": offset,
        "has_more": offset + limit < total,
    }))
    .into_response()
}

fn find_session(state: &MockGatewayState, id: &str) -> Option<Value> {
    state
        .sessions
        .lock()
        .unwrap()
        .iter()
        .find(|r| r["id"].as_str() == Some(id))
        .cloned()
}

async fn get_session(
    State(state): State<Arc<MockGatewayState>>,
    Path(id): Path<String>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
) -> Response {
    record(&state, &method, &uri, &headers, &[]);
    match find_session(&state, &id) {
        Some(row) => Json(json!({ "object": "hermes.session", "session": row })).into_response(),
        None => error_json(StatusCode::NOT_FOUND, &format!("Session not found: {id}"), "session_not_found"),
    }
}

async fn create_session(
    State(state): State<Arc<MockGatewayState>>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    record(&state, &method, &uri, &headers, &body);
    let body: Value = serde_json::from_slice(&body).unwrap_or(json!({}));
    let n = state.counter.fetch_add(1, Ordering::SeqCst);
    let id = body["id"]
        .as_str()
        .map(str::to_string)
        .unwrap_or_else(|| format!("api_1764500000_{n:08x}"));
    if find_session(&state, &id).is_some() {
        return error_json(StatusCode::CONFLICT, &format!("Session exists: {id}"), "session_exists");
    }
    let row = json!({
        "id": id, "source": body["source"].as_str().unwrap_or("api_server"), "title": body["title"],
        "started_at": now_secs(), "last_active": now_secs(), "message_count": 0,
        "estimated_cost_usd": 0.0, "pinned": false,
    });
    state.sessions.lock().unwrap().push(row.clone());
    (
        StatusCode::CREATED,
        Json(json!({ "object": "hermes.session", "session": row })),
    )
        .into_response()
}

async fn patch_session(
    State(state): State<Arc<MockGatewayState>>,
    Path(id): Path<String>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    record(&state, &method, &uri, &headers, &body);
    let body: Value = serde_json::from_slice(&body).unwrap_or(json!({}));
    let mut sessions = state.sessions.lock().unwrap();
    let Some(row) = sessions.iter_mut().find(|r| r["id"].as_str() == Some(id.as_str())) else {
        return error_json(StatusCode::NOT_FOUND, &format!("Session not found: {id}"), "session_not_found");
    };
    if let Some(title) = body.get("title") {
        row["title"] = title.clone();
    }
    Json(json!({ "object": "hermes.session", "session": row.clone() })).into_response()
}

async fn delete_session(
    State(state): State<Arc<MockGatewayState>>,
    Path(id): Path<String>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
) -> Response {
    record(&state, &method, &uri, &headers, &[]);
    let mut sessions = state.sessions.lock().unwrap();
    let before = sessions.len();
    sessions.retain(|r| r["id"].as_str() != Some(id.as_str()));
    if sessions.len() == before {
        return error_json(StatusCode::NOT_FOUND, &format!("Session not found: {id}"), "session_not_found");
    }
    Json(json!({ "object": "hermes.session.deleted", "id": id, "deleted": true })).into_response()
}

async fn session_messages(
    State(state): State<Arc<MockGatewayState>>,
    Path(id): Path<String>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
) -> Response {
    record(&state, &method, &uri, &headers, &[]);
    if find_session(&state, &id).is_none() {
        return error_json(StatusCode::NOT_FOUND, &format!("Session not found: {id}"), "session_not_found");
    }
    Json(json!({
        "object": "list", "session_id": id,
        "data": [
            { "id": 1, "session_id": id, "role": "user", "content": "Hello there", "timestamp": now_secs() },
            { "id": 2, "session_id": id, "role": "assistant", "content": "General Kenobi.", "timestamp": now_secs() }
        ],
        "pagination": { "limit": 500, "offset": 0, "order": "latest", "returned": 2 }
    }))
    .into_response()
}

async fn fork_session(
    State(state): State<Arc<MockGatewayState>>,
    Path(id): Path<String>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    record(&state, &method, &uri, &headers, &body);
    let body: Value = serde_json::from_slice(&body).unwrap_or(json!({}));
    let Some(source) = find_session(&state, &id) else {
        return error_json(StatusCode::NOT_FOUND, &format!("Session not found: {id}"), "session_not_found");
    };
    let fork_id = body["id"]
        .as_str()
        .map(str::to_string)
        .unwrap_or_else(|| format!("{id}_fork"));
    let row = json!({
        "id": fork_id, "source": "api_server", "parent_session_id": id,
        "title": body["title"].as_str().map(str::to_string)
            .unwrap_or_else(|| format!("{} fork", source["title"].as_str().unwrap_or("session"))),
        "started_at": now_secs(), "last_active": now_secs(), "message_count": 2,
        "estimated_cost_usd": 0.0,
    });
    state.sessions.lock().unwrap().push(row.clone());
    (
        StatusCode::CREATED,
        Json(json!({ "object": "hermes.session", "session": row })),
    )
        .into_response()
}

async fn chat_stream(
    State(state): State<Arc<MockGatewayState>>,
    Path(id): Path<String>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    record(&state, &method, &uri, &headers, &body);
    if find_session(&state, &id).is_none() {
        return error_json(StatusCode::NOT_FOUND, &format!("Session not found: {id}"), "session_not_found");
    }
    let body: Value = serde_json::from_slice(&body).unwrap_or(json!({}));
    let message = body["message"].as_str().unwrap_or("").to_string();
    let frames = vec![
        ("run.started", json!({ "session_id": id, "run_id": "run_chat", "user_message": { "role": "user", "content": message } })),
        ("message.started", json!({ "session_id": id, "message": { "id": "msg_1", "role": "assistant" } })),
        ("assistant.delta", json!({ "session_id": id, "message_id": "msg_1", "delta": "Hello " })),
        ("assistant.delta", json!({ "session_id": id, "message_id": "msg_1", "delta": "from the gateway." })),
        ("assistant.completed", json!({ "session_id": id, "message_id": "msg_1", "content": "Hello from the gateway.", "completed": true })),
        ("run.completed", json!({ "session_id": id, "message_id": "msg_1", "completed": true, "usage": { "input_tokens": 10, "output_tokens": 5 } })),
        ("done", json!({})),
    ];
    let stream = futures::stream::iter(frames.into_iter().map(|(name, data)| {
        Ok::<Bytes, Infallible>(Bytes::from(format!("event: {name}\ndata: {data}\n\n")))
    }));
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/event-stream")
        .body(Body::from_stream(stream))
        .unwrap()
}
