//! `/api/game/assets` over HTTP: the JSON shapes, the sheet PNG (content type, ETag, 304), create /
//! patch / delete (409 for built-ins), the validation errors, the startup seeding role, and the
//! routing (intelligence service and monolith serve it, other services 404 it).

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{HeaderMap, Method, Request, StatusCode, header},
};
use base64::Engine;
use hermes_intelligence::game::BUILTIN_MONSTERS;
use hermes_life_ops::test_support::TestDb;
use hermes_server::{AppState, Role, RunMode, Service, build_router, build_service_router};
use serde_json::{Value, json};
use tower::ServiceExt;
use uuid::Uuid;

struct Reply {
    status: StatusCode,
    headers: HeaderMap,
    bytes: Vec<u8>,
}

impl Reply {
    fn json(&self) -> Value {
        serde_json::from_slice(&self.bytes)
            .unwrap_or_else(|_| json!({ "_raw": String::from_utf8_lossy(&self.bytes).to_string() }))
    }

    fn header(&self, name: header::HeaderName) -> &str {
        self.headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
    }

    /// The error message of a 400.
    fn bad_request(&self) -> String {
        let body = self.json();
        assert_eq!(self.status, StatusCode::BAD_REQUEST, "{body}");
        assert_eq!(body["error"], "bad_request");
        body["message"].as_str().unwrap_or_default().to_string()
    }
}

async fn send(
    app: &Router,
    method: Method,
    uri: &str,
    headers: &[(&str, &str)],
    body: Option<Value>,
) -> Reply {
    let mut builder = Request::builder().method(method).uri(uri);
    for (k, v) in headers {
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
    Reply {
        status,
        headers,
        bytes,
    }
}

fn b64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &byte in data {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

/// A real PNG of `width`×`height`: 1-bit greyscale, stored deflate, optional `tEXt` padding.
fn png(width: u32, height: u32, pad: usize) -> Vec<u8> {
    fn chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
        out.extend((data.len() as u32).to_be_bytes());
        let start = out.len();
        out.extend(kind);
        out.extend(data);
        let crc = crc32(&out[start..]);
        out.extend(crc.to_be_bytes());
    }
    let raw = vec![0u8; (1 + width.div_ceil(8) as usize) * height as usize];
    let mut z = vec![0x78, 0x01];
    let blocks: Vec<&[u8]> = raw.chunks(65_535).collect();
    for (i, block) in blocks.iter().enumerate() {
        z.push(u8::from(i + 1 == blocks.len()));
        let len = block.len() as u16;
        z.extend(len.to_le_bytes());
        z.extend((!len).to_le_bytes());
        z.extend(*block);
    }
    let (mut a, mut b) = (1u32, 0u32);
    for &x in &raw {
        a = (a + u32::from(x)) % 65_521;
        b = (b + a) % 65_521;
    }
    z.extend(((b << 16) | a).to_be_bytes());
    let mut out = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    let mut ihdr = width.to_be_bytes().to_vec();
    ihdr.extend(height.to_be_bytes());
    ihdr.extend([1, 0, 0, 0, 0]);
    chunk(&mut out, b"IHDR", &ihdr);
    if pad > 0 {
        chunk(&mut out, b"tEXt", &vec![b'x'; pad]);
    }
    chunk(&mut out, b"IDAT", &z);
    chunk(&mut out, b"IEND", &[]);
    out
}

const ASSET_KEYS: [&str; 17] = [
    "id",
    "kind",
    "key",
    "name",
    "built_in",
    "placeholder",
    "enabled",
    "energy",
    "tier",
    "frame_width",
    "frame_height",
    "animations",
    "sheet_url",
    "sheet_width",
    "sheet_height",
    "created_at",
    "updated_at",
];

fn assert_asset_shape(asset: &Value) {
    let mut keys: Vec<&str> = asset
        .as_object()
        .unwrap_or_else(|| panic!("not an object: {asset}"))
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    let mut expected = ASSET_KEYS.to_vec();
    expected.sort_unstable();
    assert_eq!(keys, expected, "{asset}");
    let id = asset["id"].as_str().unwrap();
    let updated: chrono::DateTime<chrono::Utc> =
        asset["updated_at"].as_str().unwrap().parse().unwrap();
    assert_eq!(
        asset["sheet_url"],
        format!(
            "/api/game/assets/{id}/sheet.png?v={}",
            updated.timestamp_millis()
        )
    );
    for anim in ["idle", "hurt", "death"] {
        let a = &asset["animations"][anim];
        for field in ["row", "frames", "fps", "loop"] {
            assert!(!a[field].is_null(), "{anim}.{field} missing: {asset}");
        }
    }
}

fn path_of(sheet_url: &Value) -> String {
    sheet_url
        .as_str()
        .unwrap()
        .split('?')
        .next()
        .unwrap()
        .to_string()
}

fn new_monster(name: &str, sheet: &[u8]) -> Value {
    json!({
        "kind": "monster",
        "name": name,
        "energy": "shallow",
        "tier": "elite",
        "sheet_png_base64": b64(sheet),
    })
}

#[tokio::test]
async fn game_asset_api_end_to_end() {
    let test_db = TestDb::new().await;
    let state = AppState::from_test_db(&test_db);
    // The startup role (intelligence service / monolith), twice: a restart inserts nothing.
    state
        .start_background(&[Role::GameAssetSeed])
        .await
        .unwrap();
    state
        .start_background(&[Role::GameAssetSeed])
        .await
        .unwrap();
    let app = build_router(state.clone());

    // --- list / get ---
    let list = send(
        &app,
        Method::GET,
        "/api/game/assets?kind=monster",
        &[],
        None,
    )
    .await;
    assert_eq!(list.status, StatusCode::OK);
    let assets = list.json().as_array().cloned().unwrap();
    assert_eq!(assets.len(), 4);
    for asset in &assets {
        assert_asset_shape(asset);
        assert_eq!(asset["built_in"], true);
        assert_eq!(asset["placeholder"], true);
        assert_eq!(asset["enabled"], true);
        assert_eq!(asset["kind"], "monster");
        assert_eq!(asset["frame_width"], 32);
        assert_eq!(asset["sheet_height"], 96);
    }
    let brute = assets[0].clone();
    assert_eq!(brute["key"], "crowned_brute");
    assert_eq!(brute["name"], "Crowned Brute");
    assert_eq!(brute["energy"], "any");
    assert_eq!(brute["tier"], "boss");
    assert_eq!(
        brute["animations"],
        json!({
            "idle": { "row": 0, "frames": 4, "fps": 6, "loop": true },
            "hurt": { "row": 1, "frames": 2, "fps": 8, "loop": false },
            "death": { "row": 2, "frames": 4, "fps": 8, "loop": false }
        })
    );
    let all = send(&app, Method::GET, "/api/game/assets", &[], None).await;
    assert_eq!(all.json().as_array().map(Vec::len), Some(4));
    let msg = send(&app, Method::GET, "/api/game/assets?kind=party", &[], None)
        .await
        .bad_request();
    assert!(msg.contains("unknown kind"), "{msg}");

    let slime = assets
        .iter()
        .find(|a| a["key"] == "slime")
        .cloned()
        .unwrap();
    let slime_id = slime["id"].as_str().unwrap().to_string();
    let got = send(
        &app,
        Method::GET,
        &format!("/api/game/assets/{slime_id}"),
        &[],
        None,
    )
    .await;
    assert_eq!(got.status, StatusCode::OK);
    assert_eq!(got.json(), slime);
    let missing = send(
        &app,
        Method::GET,
        &format!("/api/game/assets/{}", Uuid::now_v7()),
        &[],
        None,
    )
    .await;
    assert_eq!(missing.status, StatusCode::NOT_FOUND);
    assert_eq!(missing.json()["error"], "not_found");

    // --- sheet.png: bytes, content type, ETag revalidation ---
    let sheet = send(
        &app,
        Method::GET,
        slime["sheet_url"].as_str().unwrap(),
        &[],
        None,
    )
    .await;
    assert_eq!(sheet.status, StatusCode::OK);
    assert_eq!(sheet.header(header::CONTENT_TYPE), "image/png");
    assert_eq!(sheet.header(header::CACHE_CONTROL), "no-cache");
    assert_eq!(sheet.header(header::X_CONTENT_TYPE_OPTIONS), "nosniff");
    assert_eq!(sheet.bytes, BUILTIN_MONSTERS[0].png);
    let etag = sheet.header(header::ETAG).to_string();
    assert!(etag.starts_with('"') && etag.ends_with('"'), "{etag}");
    let sheet_path = path_of(&slime["sheet_url"]);
    for candidate in [
        etag.clone(),
        format!("W/{etag}"),
        format!("\"x\", {etag}"),
        "*".into(),
    ] {
        let cached = send(
            &app,
            Method::GET,
            &sheet_path,
            &[("if-none-match", candidate.as_str())],
            None,
        )
        .await;
        assert_eq!(cached.status, StatusCode::NOT_MODIFIED, "{candidate}");
        assert!(cached.bytes.is_empty());
        assert_eq!(cached.header(header::ETAG), etag);
    }
    let stale = send(
        &app,
        Method::GET,
        &sheet_path,
        &[("if-none-match", "\"1\"")],
        None,
    )
    .await;
    assert_eq!(stale.status, StatusCode::OK);
    let missing_sheet = send(
        &app,
        Method::GET,
        &format!("/api/game/assets/{}/sheet.png", Uuid::now_v7()),
        &[],
        None,
    )
    .await;
    assert_eq!(missing_sheet.status, StatusCode::NOT_FOUND);

    // --- create ---
    let user_sheet = png(192, 96, 0);
    let created = send(
        &app,
        Method::POST,
        "/api/game/assets",
        &[],
        Some(new_monster("Mimic", &user_sheet)),
    )
    .await;
    assert_eq!(created.status, StatusCode::CREATED, "{}", created.json());
    let mimic = created.json();
    assert_asset_shape(&mimic);
    assert_eq!(mimic["key"], Value::Null);
    assert_eq!(mimic["built_in"], false);
    assert_eq!(mimic["placeholder"], false);
    assert_eq!(mimic["enabled"], true);
    assert_eq!(mimic["energy"], "shallow");
    assert_eq!(mimic["tier"], "elite");
    assert_eq!(mimic["sheet_width"], 192);
    assert_eq!(mimic["animations"], brute["animations"]);
    let mimic_id = mimic["id"].as_str().unwrap().to_string();
    let mimic_sheet = send(
        &app,
        Method::GET,
        mimic["sheet_url"].as_str().unwrap(),
        &[],
        None,
    )
    .await;
    assert_eq!(mimic_sheet.bytes, user_sheet);

    // Explicit animations (partial: missing fields come from the defaults) and enabled, a data URL.
    let mut body = new_monster("Wisp", &user_sheet);
    body["enabled"] = json!(false);
    body["animations"] = json!({ "idle": { "frames": 6, "fps": 12 }, "death": { "frames": 5 } });
    body["sheet_png_base64"] = json!(format!("data:image/png;base64,{}", b64(&user_sheet)));
    let wisp = send(&app, Method::POST, "/api/game/assets", &[], Some(body)).await;
    assert_eq!(wisp.status, StatusCode::CREATED, "{}", wisp.json());
    let wisp = wisp.json();
    assert_eq!(wisp["enabled"], false);
    assert_eq!(
        wisp["animations"],
        json!({
            "idle": { "row": 0, "frames": 6, "fps": 12, "loop": true },
            "hurt": { "row": 1, "frames": 2, "fps": 8, "loop": false },
            "death": { "row": 2, "frames": 5, "fps": 8, "loop": false }
        })
    );

    // Built-ins first, then by name (user assets included).
    let names: Vec<Value> = send(&app, Method::GET, "/api/game/assets", &[], None)
        .await
        .json()
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["name"].clone())
        .collect();
    assert_eq!(
        names,
        ["Crowned Brute", "Golem", "Imp", "Slime", "Mimic", "Wisp"].map(Value::from)
    );

    // --- validation failures (400 with a clear message) ---
    let post = |body: Value| {
        let app = app.clone();
        async move { send(&app, Method::POST, "/api/game/assets", &[], Some(body)).await }
    };
    let mut bad_signature = png(128, 96, 0);
    bad_signature[0] = 0x00;
    let msg = post(new_monster("Bad", &bad_signature)).await.bad_request();
    assert!(msg.contains("not a PNG"), "{msg}");
    let msg = post(new_monster("Bad", b"GIF89a....")).await.bad_request();
    assert!(msg.contains("signature"), "{msg}");
    let msg = post(new_monster("Bad", &png(128, 64, 0)))
        .await
        .bad_request();
    assert!(msg.contains("96 px tall"), "{msg}");
    let msg = post(new_monster("Bad", &png(130, 96, 0)))
        .await
        .bad_request();
    assert!(msg.contains("multiple of 32"), "{msg}");
    let msg = post(new_monster("Bad", &png(128, 96, 300 * 1024)))
        .await
        .bad_request();
    assert!(msg.contains("limit is 256 KB"), "{msg}");
    let just_over = 256 * 1024 + 1 - png(128, 96, 0).len() - 12;
    let msg = post(new_monster("Bad", &png(128, 96, just_over)))
        .await
        .bad_request();
    assert!(msg.contains("limit is 256 KB"), "{msg}");
    // Default idle/death animations have 4 frames: a 64 px (2 frame) sheet is too narrow.
    let msg = post(new_monster("Bad", &png(64, 96, 0)))
        .await
        .bad_request();
    assert!(
        msg.contains("'idle' has 4 frames") && msg.contains("2 frames"),
        "{msg}"
    );
    let mut body = new_monster("Bad", &png(128, 96, 0));
    body["animations"] = json!({ "hurt": { "frames": 5 } });
    let msg = post(body).await.bad_request();
    assert!(msg.contains("'hurt' has 5 frames"), "{msg}");
    let mut body = new_monster("Bad", &png(128, 96, 0));
    body["animations"] = json!({ "idle": { "fps": 0 } });
    assert!(
        post(body)
            .await
            .bad_request()
            .contains("fps must be 1 to 30")
    );
    let mut body = new_monster("Bad", &png(128, 96, 0));
    body["animations"] = json!({ "idle": { "fps": 31 } });
    assert!(
        post(body)
            .await
            .bad_request()
            .contains("fps must be 1 to 30")
    );
    let mut body = new_monster("Bad", &png(128, 96, 0));
    body["animations"] = json!({ "idle": { "frames": 0 } });
    assert!(post(body).await.bad_request().contains("at least 1 frame"));
    let mut body = new_monster("Bad", &png(128, 96, 0));
    body["animations"] = json!({ "walk": { "frames": 2 } });
    assert!(
        post(body)
            .await
            .bad_request()
            .contains("unknown field `walk`")
    );
    for name in ["", "   ", "x".repeat(61).as_str()] {
        let msg = post(new_monster(name, &png(128, 96, 0)))
            .await
            .bad_request();
        assert!(msg.contains("name must be 1 to 60 characters"), "{msg}");
    }
    let mut body = new_monster("Bad", &png(128, 96, 0));
    body["sheet_png_base64"] = json!("@@not base64@@");
    assert!(post(body).await.bad_request().contains("not valid base64"));
    let mut body = new_monster("Bad", &png(128, 96, 0));
    body["kind"] = json!("building");
    assert!(post(body).await.bad_request().contains("unknown variant"));
    let mut body = new_monster("Bad", &png(128, 96, 0));
    body["energy"] = json!("medium");
    assert!(
        post(body)
            .await
            .bad_request()
            .contains("invalid game asset request")
    );
    let mut body = new_monster("Bad", &png(128, 96, 0));
    body.as_object_mut().unwrap().remove("sheet_png_base64");
    assert!(post(body).await.bad_request().contains("sheet_png_base64"));
    let empty = send(&app, Method::POST, "/api/game/assets", &[], None).await;
    assert!(
        empty
            .bad_request()
            .contains("JSON request body is required")
    );
    let count = send(&app, Method::GET, "/api/game/assets", &[], None).await;
    assert_eq!(
        count.json().as_array().map(Vec::len),
        Some(6),
        "nothing invalid was stored"
    );

    // --- patch ---
    let patch = |id: String, body: Value| {
        let app = app.clone();
        async move {
            send(
                &app,
                Method::PATCH,
                &format!("/api/game/assets/{id}"),
                &[],
                Some(body),
            )
            .await
        }
    };
    let renamed = patch(
        mimic_id.clone(),
        json!({ "name": "Greater Mimic", "energy": "deep", "tier": "boss", "enabled": false,
                "animations": { "hurt": { "fps": 10, "loop": true } } }),
    )
    .await;
    assert_eq!(renamed.status, StatusCode::OK, "{}", renamed.json());
    let renamed = renamed.json();
    assert_asset_shape(&renamed);
    assert_eq!(renamed["name"], "Greater Mimic");
    assert_eq!(renamed["energy"], "deep");
    assert_eq!(renamed["tier"], "boss");
    assert_eq!(renamed["enabled"], false);
    assert_eq!(
        renamed["animations"]["hurt"],
        json!({ "row": 1, "frames": 2, "fps": 10, "loop": true })
    );
    assert_eq!(renamed["animations"]["idle"], mimic["animations"]["idle"]);
    assert_eq!(renamed["sheet_width"], 192);
    assert_eq!(renamed["created_at"], mimic["created_at"]);
    assert_ne!(renamed["updated_at"], mimic["updated_at"]);
    // An empty patch is fine.
    let untouched = send(
        &app,
        Method::PATCH,
        &format!("/api/game/assets/{mimic_id}"),
        &[],
        None,
    )
    .await;
    assert_eq!(untouched.status, StatusCode::OK);
    assert_eq!(untouched.json()["name"], "Greater Mimic");

    // Replacing a built-in's art clears `placeholder`, changes sheet_url and the ETag.
    let new_art = png(256, 96, 0);
    let replaced = patch(
        slime_id.clone(),
        json!({ "sheet_png_base64": b64(&new_art), "animations": { "idle": { "frames": 8 } } }),
    )
    .await;
    assert_eq!(replaced.status, StatusCode::OK, "{}", replaced.json());
    let replaced = replaced.json();
    assert_eq!(replaced["placeholder"], false);
    assert_eq!(replaced["built_in"], true);
    assert_eq!(replaced["key"], "slime");
    assert_eq!(replaced["sheet_width"], 256);
    assert_eq!(replaced["animations"]["idle"]["frames"], 8);
    assert_ne!(replaced["sheet_url"], slime["sheet_url"]);
    let new_sheet = send(
        &app,
        Method::GET,
        &sheet_path,
        &[("if-none-match", etag.as_str())],
        None,
    )
    .await;
    assert_eq!(
        new_sheet.status,
        StatusCode::OK,
        "the old ETag no longer matches"
    );
    assert_eq!(new_sheet.bytes, new_art);
    assert_ne!(new_sheet.header(header::ETAG), etag);

    // The animations must fit the (new or current) sheet; a failed patch changes nothing.
    let msg = patch(
        slime_id.clone(),
        json!({ "sheet_png_base64": b64(&png(128, 96, 0)) }),
    )
    .await
    .bad_request();
    assert!(msg.contains("'idle' has 8 frames"), "{msg}");
    let msg = patch(
        slime_id.clone(),
        json!({ "animations": { "death": { "frames": 9 } } }),
    )
    .await
    .bad_request();
    assert!(msg.contains("'death' has 9 frames"), "{msg}");
    let msg = patch(
        slime_id.clone(),
        json!({ "sheet_png_base64": b64(&png(256, 32, 0)) }),
    )
    .await
    .bad_request();
    assert!(msg.contains("96 px tall"), "{msg}");
    let msg = patch(slime_id.clone(), json!({ "name": "" }))
        .await
        .bad_request();
    assert!(msg.contains("name"), "{msg}");
    let still = send(
        &app,
        Method::GET,
        &format!("/api/game/assets/{slime_id}"),
        &[],
        None,
    )
    .await;
    assert_eq!(still.json(), replaced);
    let unknown = patch(Uuid::now_v7().to_string(), json!({ "enabled": false })).await;
    assert_eq!(unknown.status, StatusCode::NOT_FOUND);

    // A built-in can be disabled.
    let disabled = patch(slime_id.clone(), json!({ "enabled": false })).await;
    assert_eq!(disabled.json()["enabled"], false);

    // --- delete ---
    let conflict = send(
        &app,
        Method::DELETE,
        &format!("/api/game/assets/{slime_id}"),
        &[],
        None,
    )
    .await;
    assert_eq!(conflict.status, StatusCode::CONFLICT);
    assert_eq!(conflict.json()["error"], "conflict");
    assert!(
        conflict.json()["message"]
            .as_str()
            .unwrap()
            .contains("built-in")
    );
    let deleted = send(
        &app,
        Method::DELETE,
        &format!("/api/game/assets/{mimic_id}"),
        &[],
        None,
    )
    .await;
    assert_eq!(deleted.status, StatusCode::NO_CONTENT);
    assert!(deleted.bytes.is_empty());
    let again = send(
        &app,
        Method::DELETE,
        &format!("/api/game/assets/{mimic_id}"),
        &[],
        None,
    )
    .await;
    assert_eq!(again.status, StatusCode::NOT_FOUND);
    let gone = send(
        &app,
        Method::GET,
        &format!("/api/game/assets/{mimic_id}/sheet.png"),
        &[],
        None,
    )
    .await;
    assert_eq!(gone.status, StatusCode::NOT_FOUND);

    // A restart keeps the edited built-in as it is.
    state
        .start_background(&[Role::GameAssetSeed])
        .await
        .unwrap();
    let after = send(
        &app,
        Method::GET,
        &format!("/api/game/assets/{slime_id}"),
        &[],
        None,
    )
    .await;
    assert_eq!(after.json()["placeholder"], false);
    assert_eq!(after.json()["enabled"], false);
    assert_eq!(
        send(&app, Method::GET, "/api/game/assets", &[], None)
            .await
            .json()
            .as_array()
            .map(Vec::len),
        Some(5)
    );

    // --- routing: the intelligence service serves /api/game, the others 404 it ---
    let intel = build_service_router(
        Service::Intelligence,
        state
            .clone()
            .with_mode(RunMode::Service(Service::Intelligence)),
    );
    let reply = send(&intel, Method::GET, "/api/game/assets", &[], None).await;
    assert_eq!(reply.status, StatusCode::OK);
    let reply = send(&intel, Method::GET, &sheet_path, &[], None).await;
    assert_eq!(reply.header(header::CONTENT_TYPE), "image/png");
    for other in [Service::Platform, Service::Todos] {
        let app = build_service_router(other, state.clone().with_mode(RunMode::Service(other)));
        let reply = send(&app, Method::GET, "/api/game/assets", &[], None).await;
        assert_eq!(reply.status, StatusCode::NOT_FOUND, "{other}");
    }

    drop(state);
    test_db.teardown().await;
}
