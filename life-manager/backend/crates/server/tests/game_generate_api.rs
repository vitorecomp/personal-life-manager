//! `POST /api/game/generate` over HTTP against a mock image provider (`NANOBANANA_ENDPOINT`
//! pointing at a local server, no network): the response shape, the validation 400s, 503 when no
//! key is set, 502 for provider failures (never echoing the key), 429 once the daily limit is
//! reached, and the routing (intelligence service and monolith serve it, other services 404 it).

use std::sync::{Arc, Mutex};

use axum::{
    Router,
    body::{Body, Bytes, to_bytes},
    extract::State,
    http::{HeaderMap, Method, Request, StatusCode, Uri, header},
};
use base64::Engine;
use hermes_intelligence::game_ai::MonsterGenConfig;
use hermes_life_ops::test_support::TestDb;
use hermes_server::{AppState, RunMode, Service, build_router, build_service_router};
use serde_json::{Value, json};
use tokio::net::TcpListener;
use tower::ServiceExt;

const KEY: &str = "AQ.fake-test-key-9876543210";

/// What the mock provider received: `(path and query, JSON body)` per call.
type Calls = Arc<Mutex<Vec<(String, Value)>>>;
const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];

struct Reply {
    status: StatusCode,
    headers: HeaderMap,
    body: Value,
}

async fn post_raw(app: &Router, uri: &str, body: Vec<u8>) -> Reply {
    let req = Request::builder()
        .method(Method::POST)
        .uri(uri)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body))
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let headers = resp.headers().clone();
    let bytes = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
    let body = serde_json::from_slice(&bytes)
        .unwrap_or_else(|_| json!({ "_raw": String::from_utf8_lossy(&bytes).to_string() }));
    Reply {
        status,
        headers,
        body,
    }
}

async fn generate(app: &Router, body: Value) -> Reply {
    post_raw(
        app,
        "/api/game/generate",
        serde_json::to_vec(&body).unwrap(),
    )
    .await
}

fn b64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

fn png_bytes() -> Vec<u8> {
    let mut bytes = PNG_SIGNATURE.to_vec();
    bytes.extend(b"a tiny fake png body");
    bytes
}

/// The 400 message of `reply`.
fn bad_request(reply: &Reply) -> String {
    assert_eq!(reply.status, StatusCode::BAD_REQUEST, "{}", reply.body);
    assert_eq!(reply.body["error"], "bad_request");
    reply.body["message"]
        .as_str()
        .unwrap_or_default()
        .to_string()
}

/// A Gemini-like provider: answers with an image, except for prompts containing `FAIL` (a 403
/// echoing the request URL, key included) or `NOIMAGE` (a refusal without an image).
async fn mock_provider(calls: Calls) -> String {
    async fn handle(State(calls): State<Calls>, uri: Uri, body: Bytes) -> (StatusCode, String) {
        let body: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
        let prompt = body["contents"][0]["parts"][0]["text"]
            .as_str()
            .unwrap_or_default()
            .to_string();
        calls.lock().unwrap().push((uri.to_string(), body));
        if prompt.contains("FAIL") {
            let error = json!({ "error": {
                "code": 403,
                "status": "PERMISSION_DENIED",
                "message": format!("Permission denied for {uri}")
            }});
            return (StatusCode::FORBIDDEN, error.to_string());
        }
        if prompt.contains("NOIMAGE") {
            let refusal = json!({ "candidates": [{
                "content": { "parts": [{ "text": "I can't help with that." }] },
                "finishReason": "IMAGE_SAFETY"
            }]});
            return (StatusCode::OK, refusal.to_string());
        }
        let image = json!({ "candidates": [{
            "content": { "role": "model", "parts": [
                { "text": "Here it is." },
                { "inlineData": { "mimeType": "image/png", "data": b64(b"\x89PNG generated") } }
            ]},
            "finishReason": "STOP"
        }]});
        (StatusCode::OK, image.to_string())
    }
    let app = Router::new().fallback(handle).with_state(calls);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    format!("http://{addr}/v1beta/models/{{model}}:generateContent")
}

fn with_generator(state: &AppState, config: MonsterGenConfig) -> AppState {
    let mut state = state.clone();
    state.intelligence = state.intelligence.clone().with_monster_gen_config(config);
    state
}

#[tokio::test]
async fn game_generate_api_end_to_end() {
    let test_db = TestDb::new().await;
    let base = AppState::from_test_db(&test_db);
    let calls: Calls = Arc::new(Mutex::new(Vec::new()));
    let endpoint = mock_provider(calls.clone()).await;
    let configured = MonsterGenConfig {
        api_key: Some(KEY.to_string()),
        model: "gemini-test-image".to_string(),
        endpoint: Some(endpoint),
        daily_limit: 3,
    };
    let app = build_router(with_generator(&base, configured.clone()));
    let reference =
        json!({ "step": "reference", "prompt": "a small round forest spirit made of moss" });

    // --- not configured: 503 not_configured (validation still answers 400 first) ---
    let unconfigured = build_router(with_generator(&base, MonsterGenConfig::default()));
    let reply = generate(&unconfigured, reference.clone()).await;
    assert_eq!(
        reply.status,
        StatusCode::SERVICE_UNAVAILABLE,
        "{}",
        reply.body
    );
    assert_eq!(reply.body["error"], "not_configured");
    assert!(
        reply.body["message"]
            .as_str()
            .unwrap()
            .contains("NANOBANANA_API")
    );
    let reply = generate(&unconfigured, json!({ "step": "reference" })).await;
    assert!(bad_request(&reply).contains("needs a prompt"));

    // --- reference: the response shape, the model in the URL, the key as a query parameter ---
    let reply = generate(&app, reference.clone()).await;
    assert_eq!(reply.status, StatusCode::OK, "{}", reply.body);
    let mut keys: Vec<&str> = reply
        .body
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        [
            "mime",
            "model",
            "png_base64",
            "pose",
            "remaining_today",
            "step"
        ]
    );
    assert_eq!(reply.body["mime"], "image/png");
    assert_eq!(reply.body["model"], "gemini-test-image");
    assert_eq!(reply.body["step"], "reference");
    assert_eq!(reply.body["pose"], Value::Null);
    assert_eq!(reply.body["remaining_today"], 2);
    assert_eq!(reply.body["png_base64"], b64(b"\x89PNG generated"));
    {
        let calls = calls.lock().unwrap();
        let (uri, body) = &calls[0];
        assert_eq!(
            uri,
            &format!("/v1beta/models/gemini-test-image:generateContent?key={KEY}")
        );
        let parts = body["contents"][0]["parts"].as_array().unwrap();
        assert_eq!(
            parts.len(),
            1,
            "no image attached for a text-only reference"
        );
        let text = parts[0]["text"].as_str().unwrap();
        assert!(
            text.contains("a small round forest spirit made of moss"),
            "{text}"
        );
        assert!(
            text.contains("facing LEFT") && text.contains("solid magenta (#FF00FF)"),
            "{text}"
        );
    }

    // --- pose: the base image goes along, the pose comes back ---
    let reply = generate(
        &app,
        json!({ "step": "pose", "pose": "hurt", "base_png_base64": format!("data:image/png;base64,{}", b64(&png_bytes())) }),
    )
    .await;
    assert_eq!(reply.status, StatusCode::OK, "{}", reply.body);
    assert_eq!(reply.body["step"], "pose");
    assert_eq!(reply.body["pose"], "hurt");
    assert_eq!(reply.body["remaining_today"], 1);
    {
        let calls = calls.lock().unwrap();
        let parts = calls[1].1["contents"][0]["parts"].as_array().unwrap();
        assert!(parts[0]["text"].as_str().unwrap().contains("SAME creature"));
        assert_eq!(parts[1]["inlineData"]["mimeType"], "image/png");
        assert_eq!(parts[1]["inlineData"]["data"], b64(&png_bytes()));
    }

    // --- validation: 400 with a clear message, nothing sent to the provider ---
    let sent = calls.lock().unwrap().len();
    let msg = bad_request(&generate(&app, json!({ "step": "sketch", "prompt": "x" })).await);
    assert!(
        msg.contains("invalid generate request") && msg.contains("unknown variant `sketch`"),
        "{msg}"
    );
    let msg = bad_request(
        &generate(
            &app,
            json!({ "step": "pose", "pose": "jump", "base_png_base64": b64(&png_bytes()) }),
        )
        .await,
    );
    assert!(msg.contains("unknown variant `jump`"), "{msg}");
    let msg = bad_request(
        &generate(
            &app,
            json!({ "step": "pose", "base_png_base64": b64(&png_bytes()) }),
        )
        .await,
    );
    assert!(msg.contains("needs a pose"), "{msg}");
    let msg = bad_request(&generate(&app, json!({ "step": "pose", "pose": "death_down" })).await);
    assert!(msg.contains("needs base_png_base64"), "{msg}");
    let msg = bad_request(
        &generate(&app, json!({ "step": "pose", "pose": "idle_alt", "base_png_base64": b64(b"GIF89a not a png") })).await,
    );
    assert!(msg.contains("must be a PNG or JPEG"), "{msg}");
    let mut oversized = png_bytes();
    oversized.resize(4 * 1024 * 1024 + 1, 0);
    let msg = bad_request(
        &generate(
            &app,
            json!({ "step": "pose", "pose": "idle_alt", "base_png_base64": b64(&oversized) }),
        )
        .await,
    );
    assert!(msg.contains("limit is 4 MB"), "{msg}");
    let mut reference_too_big = reference.clone();
    reference_too_big["reference_png_base64"] = json!(b64(&oversized));
    assert!(bad_request(&generate(&app, reference_too_big).await).contains("limit is 4 MB"));
    let msg = bad_request(
        &generate(
            &app,
            json!({ "step": "reference", "prompt": "x".repeat(1001) }),
        )
        .await,
    );
    assert!(msg.contains("limit is 1000"), "{msg}");
    let msg = bad_request(&post_raw(&app, "/api/game/generate", Vec::new()).await);
    assert!(msg.contains("JSON request body is required"), "{msg}");
    let msg = bad_request(&post_raw(&app, "/api/game/generate", vec![b'x'; 7 * 1024 * 1024]).await);
    assert!(msg.contains("larger than 6 MB"), "{msg}");
    assert_eq!(calls.lock().unwrap().len(), sent);

    // --- provider failures: 502 upstream, the key never echoed, the slot given back ---
    let reply = generate(
        &app,
        json!({ "step": "reference", "prompt": "FAIL on purpose" }),
    )
    .await;
    assert_eq!(reply.status, StatusCode::BAD_GATEWAY, "{}", reply.body);
    assert_eq!(reply.body["error"], "upstream");
    let message = reply.body["message"].as_str().unwrap();
    assert!(message.contains("HTTP 403 PERMISSION_DENIED"), "{message}");
    assert!(
        !message.contains(KEY) && !message.contains("fake-test-key"),
        "{message}"
    );
    let reply = generate(
        &app,
        json!({ "step": "reference", "prompt": "NOIMAGE please" }),
    )
    .await;
    assert_eq!(reply.status, StatusCode::BAD_GATEWAY);
    assert_eq!(reply.body["error"], "upstream");
    assert!(
        reply.body["message"]
            .as_str()
            .unwrap()
            .contains("no image (finish reason IMAGE_SAFETY)")
    );

    // --- the daily limit (3): one success left, then 429 with Retry-After ---
    let reply = generate(&app, reference.clone()).await;
    assert_eq!(reply.status, StatusCode::OK, "{}", reply.body);
    assert_eq!(reply.body["remaining_today"], 0);
    let sent = calls.lock().unwrap().len();
    let reply = generate(&app, reference.clone()).await;
    assert_eq!(
        reply.status,
        StatusCode::TOO_MANY_REQUESTS,
        "{}",
        reply.body
    );
    assert_eq!(reply.body["error"], "daily_limit");
    assert!(
        reply.body["message"]
            .as_str()
            .unwrap()
            .contains("limit of 3")
    );
    let retry_after: u64 = reply.headers[header::RETRY_AFTER]
        .to_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!((1..=86_400).contains(&retry_after));
    assert_eq!(
        calls.lock().unwrap().len(),
        sent,
        "the provider isn't called past the limit"
    );

    // --- routing: the intelligence service serves it, the other services 404 it ---
    let intelligence_state = with_generator(&base, MonsterGenConfig::default())
        .with_mode(RunMode::Service(Service::Intelligence));
    let intel = build_service_router(Service::Intelligence, intelligence_state);
    let reply = generate(&intel, reference.clone()).await;
    assert_eq!(
        reply.status,
        StatusCode::SERVICE_UNAVAILABLE,
        "{}",
        reply.body
    );
    for other in [Service::Platform, Service::Todos] {
        let app = build_service_router(other, base.clone().with_mode(RunMode::Service(other)));
        let reply = generate(&app, reference.clone()).await;
        assert_eq!(reply.status, StatusCode::NOT_FOUND, "{other}");
    }

    drop(app);
    drop(base);
    test_db.teardown().await;
}
