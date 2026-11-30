//! Character gallery over HTTP (`/api/gallery*`, `POST /api/agents/{id}/look`): routing (the
//! intelligence service and the monolith serve it, other services 404 it), listing and filters,
//! the portrait / source PNG routes with ETags, review, credits, the job queue's 402 / 503 / 409
//! answers, knight looks and the guild state's look fields, and the quest reorder field. No image
//! provider is called (jobs are only queued here; the worker runs in the intelligence crate tests).

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{HeaderMap, Method, Request, StatusCode, header},
};
use hermes_intelligence::game_ai::MonsterGenConfig;
use hermes_life_ops::test_support::TestDb;
use hermes_server::{AppState, RunMode, Service, build_router, build_service_router, topology};
use serde_json::{Value, json};
use tower::ServiceExt;

struct Reply {
    status: StatusCode,
    headers: HeaderMap,
    body: Value,
    bytes: Vec<u8>,
}

async fn send(
    app: &Router,
    method: Method,
    uri: &str,
    body: Option<Value>,
    extra: &[(&str, &str)],
) -> Reply {
    let mut builder = Request::builder().method(method).uri(uri);
    for (k, v) in extra {
        builder = builder.header(*k, *v);
    }
    let req = match body {
        Some(b) => builder
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(serde_json::to_vec(&b).unwrap()))
            .unwrap(),
        None => builder.body(Body::empty()).unwrap(),
    };
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let headers = resp.headers().clone();
    let bytes = to_bytes(resp.into_body(), usize::MAX)
        .await
        .unwrap()
        .to_vec();
    let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    Reply {
        status,
        headers,
        body,
        bytes,
    }
}

async fn get(app: &Router, uri: &str) -> Reply {
    send(app, Method::GET, uri, None, &[]).await
}

async fn post(app: &Router, uri: &str, body: Value) -> Reply {
    send(app, Method::POST, uri, Some(body), &[]).await
}

fn configured(state: &AppState) -> AppState {
    let mut state = state.clone();
    state.intelligence = state
        .intelligence
        .clone()
        .with_monster_gen_config(MonsterGenConfig {
            api_key: Some("AQ.gallery-api-test".into()),
            model: "test-image-model".into(),
            // Never called: jobs are only queued (no worker runs in this test).
            endpoint: Some("http://127.0.0.1:9/{model}".into()),
            daily_limit: 5,
        });
    state
}

#[test]
fn the_intelligence_service_owns_the_gallery() {
    for path in [
        "/api/gallery",
        "/api/gallery/credits",
        "/api/gallery/jobs/x",
        "/api/gallery/x/portrait.png",
        "/api/agents/x/look",
    ] {
        assert_eq!(
            topology::owners_of(path),
            vec![Service::Intelligence],
            "{path}"
        );
    }
    assert!(topology::caddyfile().contains("/api/gallery /api/gallery/*"));
}

#[tokio::test]
async fn gallery_api_end_to_end() {
    let test_db = TestDb::new().await;
    let base = AppState::from_test_db(&test_db);
    base.intelligence
        .seed_builtin_gallery_assets()
        .await
        .unwrap();
    let app = build_router(configured(&base));

    // Routing: the intelligence process serves it, another service answers JSON 404.
    let intel = build_service_router(
        Service::Intelligence,
        configured(&base).with_mode(RunMode::Service(Service::Intelligence)),
    );
    assert_eq!(get(&intel, "/api/gallery").await.status, StatusCode::OK);
    let todos = build_service_router(
        Service::Todos,
        base.clone().with_mode(RunMode::Service(Service::Todos)),
    );
    assert_eq!(
        get(&todos, "/api/gallery").await.status,
        StatusCode::NOT_FOUND
    );

    // List + filters.
    let all = get(&app, "/api/gallery").await;
    assert_eq!(all.status, StatusCode::OK, "{}", all.body);
    assert_eq!(all.body.as_array().unwrap().len(), 18);
    let knights = get(
        &app,
        "/api/gallery?kind=knight&status=approved&gender=female",
    )
    .await;
    assert_eq!(knights.body.as_array().unwrap().len(), 5);
    let paladin = get(&app, "/api/gallery?archetype=paladin&gender=male").await;
    let look = &paladin.body[0];
    assert_eq!(look["key"], "knight-paladin-male");
    for field in [
        "id",
        "kind",
        "name",
        "tags",
        "status",
        "built_in",
        "placeholder",
        "origin",
        "archetype",
        "look",
        "gender",
        "portrait_url",
        "sheet_url",
        "frame_width",
        "sheet_width",
        "poses_left",
        "used_by",
        "generating",
        "job_id",
        "pixelation",
    ] {
        assert!(look.get(field).is_some(), "missing {field}: {look}");
    }
    assert_eq!(look["status"], "approved");
    assert_eq!(look["origin"], "placeholder");
    let id = look["id"].as_str().unwrap().to_string();
    let bad = get(&app, "/api/gallery?kind=dragon").await;
    assert_eq!(bad.status, StatusCode::BAD_REQUEST);
    assert!(
        bad.body["message"]
            .as_str()
            .unwrap()
            .contains("knight, visitor")
    );

    // Detail, portrait (ETag / 304), sheet through the game route, sources.
    let detail = get(&app, &format!("/api/gallery/{id}")).await;
    assert_eq!(detail.status, StatusCode::OK);
    assert_eq!(detail.body["sources"], json!([]));
    let portrait_url = look["portrait_url"].as_str().unwrap().to_string();
    let portrait = get(&app, &portrait_url).await;
    assert_eq!(portrait.status, StatusCode::OK);
    assert_eq!(portrait.headers[header::CONTENT_TYPE], "image/png");
    assert_eq!(&portrait.bytes[1..4], b"PNG");
    let etag = portrait.headers[header::ETAG].to_str().unwrap().to_string();
    let again = send(
        &app,
        Method::GET,
        &portrait_url,
        None,
        &[("if-none-match", &etag)],
    )
    .await;
    assert_eq!(again.status, StatusCode::NOT_MODIFIED);
    let sheet = get(&app, look["sheet_url"].as_str().unwrap()).await;
    assert_eq!(sheet.status, StatusCode::OK);
    assert_eq!(sheet.headers[header::CONTENT_TYPE], "image/png");
    assert_eq!(
        get(&app, &format!("/api/gallery/{id}/sources/reference.png"))
            .await
            .status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        get(&app, &format!("/api/gallery/{id}/sources/secrets.txt"))
            .await
            .status,
        StatusCode::NOT_FOUND
    );
    // A character is not a monster.
    assert_eq!(
        get(&app, &format!("/api/game/assets/{id}")).await.status,
        StatusCode::NOT_FOUND
    );

    // PATCH, review, delete rules.
    let renamed = send(
        &app,
        Method::PATCH,
        &format!("/api/gallery/{id}"),
        Some(json!({ "name": "Sir Placeholder", "tags": ["Classic"] })),
        &[],
    )
    .await;
    assert_eq!(renamed.status, StatusCode::OK, "{}", renamed.body);
    assert_eq!(renamed.body["name"], "Sir Placeholder");
    assert_eq!(renamed.body["tags"], json!(["classic"]));
    let unknown_field = send(
        &app,
        Method::PATCH,
        &format!("/api/gallery/{id}"),
        Some(json!({ "status": "approved" })),
        &[],
    )
    .await;
    assert_eq!(unknown_field.status, StatusCode::BAD_REQUEST);
    let retired = post(&app, &format!("/api/gallery/{id}/retire"), json!({})).await;
    assert_eq!(retired.body["status"], "retired");
    let approved = post(&app, &format!("/api/gallery/{id}/approve"), json!({})).await;
    assert_eq!(approved.body["status"], "approved");
    let deleted = send(
        &app,
        Method::DELETE,
        &format!("/api/gallery/{id}"),
        None,
        &[],
    )
    .await;
    assert_eq!(deleted.status, StatusCode::CONFLICT);
    let regen = post(
        &app,
        &format!("/api/gallery/{id}/poses/idle/regenerate"),
        json!({}),
    )
    .await;
    assert_eq!(regen.status, StatusCode::BAD_REQUEST);
    assert!(
        regen.body["message"]
            .as_str()
            .unwrap()
            .contains("idle comes from the base")
    );
    let regen = post(
        &app,
        &format!("/api/gallery/{id}/poses/work/regenerate"),
        json!({}),
    )
    .await;
    assert_eq!(regen.status, StatusCode::CONFLICT, "{}", regen.body);

    // Credits and jobs.
    let credits = get(&app, "/api/gallery/credits").await;
    assert_eq!(credits.body["balance"], 0);
    assert_eq!(credits.body["poses_per_credit"], 16);
    assert_eq!(credits.body["generator_configured"], true);
    let short = post(
        &app,
        "/api/gallery/jobs",
        json!({ "kind": "knight", "count": 2 }),
    )
    .await;
    assert_eq!(short.status, StatusCode::PAYMENT_REQUIRED, "{}", short.body);
    assert_eq!(short.body["error"], "insufficient_credits");
    let added = post(&app, "/api/gallery/credits", json!({ "add": 3 })).await;
    assert_eq!(added.body["balance"], 3);
    assert_eq!(added.body["log"][0]["reason"], "added");
    assert_eq!(
        post(&app, "/api/gallery/credits", json!({ "add": -1 }))
            .await
            .status,
        StatusCode::BAD_REQUEST
    );
    let created = post(
        &app,
        "/api/gallery/jobs",
        json!({ "kind": "visitor", "count": 2, "look": "courier", "gender": "mixed" }),
    )
    .await;
    assert_eq!(created.status, StatusCode::CREATED, "{}", created.body);
    assert_eq!(created.body["balance"], 1);
    let job = created.body["jobs"][0].clone();
    assert_eq!(job["status"], "queued");
    assert_eq!(job["params"]["look"], "courier");
    assert_eq!(job["progress"]["total"], 9);
    let job_id = job["id"].as_str().unwrap();
    let listed = get(&app, "/api/gallery/jobs?status=queued").await;
    assert_eq!(listed.body.as_array().unwrap().len(), 2);
    assert_eq!(
        get(&app, "/api/gallery/jobs?status=nope").await.status,
        StatusCode::BAD_REQUEST
    );
    let cancelled = send(
        &app,
        Method::DELETE,
        &format!("/api/gallery/jobs/{job_id}"),
        None,
        &[],
    )
    .await;
    assert_eq!(cancelled.status, StatusCode::OK);
    assert_eq!(cancelled.body["status"], "cancelled");
    assert_eq!(
        send(
            &app,
            Method::DELETE,
            &format!("/api/gallery/jobs/{job_id}"),
            None,
            &[]
        )
        .await
        .status,
        StatusCode::CONFLICT
    );
    assert_eq!(get(&app, "/api/gallery/credits").await.body["balance"], 2);
    let mixed = post(
        &app,
        "/api/gallery/jobs",
        json!({ "kind": "visitor", "archetype": "paladin" }),
    )
    .await;
    assert_eq!(mixed.status, StatusCode::BAD_REQUEST);
    let unconfigured = build_router(base.clone().tap_unconfigured());
    let off = post(
        &unconfigured,
        "/api/gallery/jobs",
        json!({ "kind": "knight" }),
    )
    .await;
    assert_eq!(off.status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(off.body["error"], "not_configured");

    // Knight looks: by slug; visitor looks refused; null restores the placeholder.
    let knight_look = get(
        &app,
        "/api/gallery?kind=knight&archetype=vanguard&gender=male",
    )
    .await
    .body[0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let worn = post(
        &app,
        "/api/agents/vanguard-aurum/look",
        json!({ "asset_id": knight_look }),
    )
    .await;
    assert_eq!(worn.status, StatusCode::OK, "{}", worn.body);
    assert_eq!(worn.body["sprite_asset_id"], knight_look);
    assert_eq!(worn.body["portrait_asset_id"], knight_look);
    let visitor_look = get(&app, "/api/gallery?kind=visitor").await.body[0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(
        post(
            &app,
            "/api/agents/vanguard-aurum/look",
            json!({ "asset_id": visitor_look })
        )
        .await
        .status,
        StatusCode::BAD_REQUEST
    );
    let state = get(&app, "/api/guild/state").await;
    assert_eq!(state.status, StatusCode::OK, "{}", state.body);
    let knight = state.body["knights"]
        .as_array()
        .unwrap()
        .iter()
        .find(|k| k["slug"] == "vanguard-aurum")
        .unwrap()
        .clone();
    assert_eq!(knight["look_asset_id"], knight_look);
    assert!(
        knight["sprite_url"]
            .as_str()
            .unwrap()
            .starts_with(&format!("/api/game/assets/{knight_look}/sheet.png"))
    );
    assert!(
        knight["portrait_url"]
            .as_str()
            .unwrap()
            .starts_with(&format!("/api/gallery/{knight_look}/portrait.png"))
    );
    assert_eq!(
        knight["look_builtin"], true,
        "a built-in look keeps the crest tint"
    );
    let used = get(&app, &format!("/api/gallery/{knight_look}")).await;
    assert_eq!(used.body["used_by"][0]["slug"], "vanguard-aurum");
    assert_eq!(
        send(
            &app,
            Method::DELETE,
            &format!("/api/gallery/{knight_look}"),
            None,
            &[]
        )
        .await
        .status,
        StatusCode::CONFLICT
    );
    let cleared = post(
        &app,
        "/api/agents/vanguard-aurum/look",
        json!({ "asset_id": null }),
    )
    .await;
    assert_eq!(cleared.body["sprite_asset_id"], Value::Null);
    let state = get(&app, "/api/guild/state").await;
    for k in state.body["knights"].as_array().unwrap() {
        assert!(
            k["placeholder_key"]
                .as_str()
                .unwrap()
                .starts_with("knight-"),
            "{k}"
        );
        assert_eq!(k["look_builtin"], true);
        assert_eq!(k["sprite_url"], Value::Null);
    }

    // Quest reorder by anchor over HTTP: a stale anchor is a 409.
    let quests: Vec<String> = {
        let mut ids = Vec::new();
        for i in 0..3 {
            let id = uuid::Uuid::now_v7();
            sqlx::query(
                "INSERT INTO agent_quests (id, agent_id, title, input, position, status, source) \
                 VALUES ($1, '01932a00-0000-7000-8000-000000000301', $2, $2, $3, 'queued', 'manual')",
            )
            .bind(id)
            .bind(format!("q{i}"))
            .bind(i as i64)
            .execute(&test_db.pool)
            .await
            .unwrap();
            ids.push(id.to_string());
        }
        ids
    };
    let moved = send(
        &app,
        Method::PATCH,
        &format!("/api/quests/{}", quests[2]),
        Some(json!({ "before_quest_id": quests[0] })),
        &[],
    )
    .await;
    assert_eq!(moved.status, StatusCode::OK, "{}", moved.body);
    assert_eq!(moved.body["position"], 0);
    let to_end = send(
        &app,
        Method::PATCH,
        &format!("/api/quests/{}", quests[2]),
        Some(json!({ "before_quest_id": null })),
        &[],
    )
    .await;
    assert_eq!(to_end.body["position"], 2);
    let stale = send(
        &app,
        Method::PATCH,
        &format!("/api/quests/{}", quests[2]),
        Some(json!({ "before_quest_id": uuid::Uuid::now_v7() })),
        &[],
    )
    .await;
    assert_eq!(stale.status, StatusCode::CONFLICT);
    let by_index = send(
        &app,
        Method::PATCH,
        &format!("/api/quests/{}", quests[2]),
        Some(json!({ "position": 1 })),
        &[],
    )
    .await;
    assert_eq!(by_index.body["position"], 1);

    test_db.teardown().await;
}

trait Unconfigured {
    fn tap_unconfigured(self) -> Self;
}

impl Unconfigured for AppState {
    fn tap_unconfigured(mut self) -> Self {
        self.intelligence = self
            .intelligence
            .clone()
            .with_monster_gen_config(MonsterGenConfig::default());
        self
    }
}
