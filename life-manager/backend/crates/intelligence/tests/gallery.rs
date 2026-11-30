//! Character gallery (`hermes_intelligence::gallery`): the seeded placeholder looks, credits and
//! their log, the job queue (reserve / refund / cancel), the worker drawing a character from a mock
//! image provider (no network) and pixelating it with node, resuming after the daily limit,
//! failures, review and assignment, regeneration past the pose allowance and re-pixelation.
//!
//! The worker tests need `node` on PATH (the pixelator); they are skipped without it.

use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
    time::Duration,
};

use axum::{
    Router,
    body::Bytes,
    extract::State,
    http::{StatusCode, Uri},
};
use base64::Engine;
use hermes_domain::{
    AddGalleryCreditsRequest, ApiError, CreateAgentRequest, CreateGalleryJobsRequest,
    GalleryCreditReason, GalleryGenderChoice, GalleryJobStatus, GalleryKind,
    GalleryPixelParamsPatch, GalleryPose, GalleryReviewStatus, KnightArchetype, KnightGender,
    KnightGridPos, RegenerateGalleryPoseRequest, RepixelateGalleryRequest, SetAgentLookRequest,
    SystemEvent, UpdateGalleryAssetRequest, VisitorLook,
};
use hermes_intelligence::{
    IntelligenceService,
    gallery::{
        BUILTIN_CHARACTERS, GalleryError, GalleryFilter, GalleryTuning, RegenerateTarget, rgba_png,
    },
    game_ai::{GenerateError, MonsterGenConfig},
};
use hermes_life_ops::test_support::TestDb;
use serde_json::{Value, json};
use tokio::net::TcpListener;
use uuid::Uuid;

fn node_available() -> bool {
    std::process::Command::new("node")
        .arg("--version")
        .output()
        .is_ok_and(|o| o.status.success())
}

/// A figure on the magenta chroma-key, like the image model's answers.
fn figure_png(w: u32, h: u32, tint: u8) -> Vec<u8> {
    rgba_png(w, h, |x, y| {
        let inside = x > w / 3 && x < 2 * w / 3 && y > h / 6 && y < h - h / 12;
        if !inside {
            [255, 0, 255, 255]
        } else if x == w / 3 + 1 || x == 2 * w / 3 - 1 || y == h / 6 + 1 || y == h - h / 12 - 1 {
            [20, 20, 30, 255]
        } else if y < h / 3 {
            [230, 190, 150, 255]
        } else {
            [60, tint, 160, 255]
        }
    })
}

fn image_reply(png: &[u8]) -> String {
    json!({ "candidates": [{ "content": { "parts": [
        { "inlineData": { "mimeType": "image/png",
                          "data": base64::engine::general_purpose::STANDARD.encode(png) } }
    ]}, "finishReason": "STOP" }] })
    .to_string()
}

/// A Gemini-like provider: answers queued replies in order, then a figure for every call.
#[derive(Clone, Default)]
struct Mock {
    calls: Arc<Mutex<Vec<Value>>>,
    replies: Arc<Mutex<VecDeque<(StatusCode, String)>>>,
    fail_all: Arc<Mutex<bool>>,
}

impl Mock {
    fn calls(&self) -> usize {
        self.calls.lock().unwrap().len()
    }

    fn prompt(&self, i: usize) -> String {
        self.calls.lock().unwrap()[i]["contents"][0]["parts"][0]["text"]
            .as_str()
            .unwrap_or_default()
            .to_string()
    }

    fn has_image(&self, i: usize) -> bool {
        self.calls.lock().unwrap()[i]["contents"][0]["parts"]
            .as_array()
            .is_some_and(|p| p.len() == 2)
    }
}

async fn mock_provider(mock: Mock) -> String {
    async fn handle(State(mock): State<Mock>, _uri: Uri, body: Bytes) -> (StatusCode, String) {
        let body: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
        mock.calls.lock().unwrap().push(body);
        if *mock.fail_all.lock().unwrap() {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({ "error": { "code": 500, "status": "INTERNAL", "message": "boom" } })
                    .to_string(),
            );
        }
        if let Some(reply) = mock.replies.lock().unwrap().pop_front() {
            return reply;
        }
        let n = mock.calls.lock().unwrap().len() % 16;
        (
            StatusCode::OK,
            image_reply(&figure_png(160, 200, 80 + n as u8 * 10)),
        )
    }
    let app = Router::new().fallback(handle).with_state(mock);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    format!("http://{addr}/v1beta/models/{{model}}:generateContent")
}

fn gen_config(endpoint: &str, limit: u32) -> MonsterGenConfig {
    MonsterGenConfig {
        api_key: Some("AQ.gallery-test-key".to_string()),
        model: "test-image-model".to_string(),
        endpoint: Some(endpoint.to_string()),
        daily_limit: limit,
    }
}

fn fast() -> GalleryTuning {
    GalleryTuning {
        tick: Duration::from_millis(50),
        retry_delay: Duration::from_millis(1),
        image_attempts: 2,
    }
}

fn jobs_req(kind: GalleryKind, count: i64) -> CreateGalleryJobsRequest {
    CreateGalleryJobsRequest {
        count: Some(count),
        kind,
        archetype: None,
        look: None,
        gender: None,
        style_notes: None,
        crest_color: None,
        assign_to_agent_id: None,
        pixelation: None,
    }
}

fn api(err: GalleryError) -> ApiError {
    match err {
        GalleryError::Api(e) => e,
        other => panic!("expected an API error, got {other:?}"),
    }
}

async fn add_credits(svc: &IntelligenceService, n: i32) -> i32 {
    svc.add_gallery_credits(AddGalleryCreditsRequest { add: n })
        .await
        .unwrap()
        .balance
}

async fn create_knight(svc: &IntelligenceService, slug: &str) -> Uuid {
    svc.create_agent(CreateAgentRequest {
        slug: Some(slug.to_string()),
        name: format!("Sir {slug}"),
        knight_archetype: KnightArchetype::Inquisitor,
        crest_color: "#22AA44".to_string(),
        sprite_sheet_id: None,
        grid_pos: KnightGridPos::default(),
        hermes_profile: None,
        system_prompt: "You guard the gallery.".to_string(),
        model_config: Value::Null,
        tools_policy: Value::Null,
        monthly_budget_cents: 500,
        is_mastermind_member: false,
        enabled: true,
        gender: Some(KnightGender::Female),
        briefing: None,
        portrait_asset_id: None,
        sprite_asset_id: None,
        is_champion: None,
    })
    .await
    .unwrap()
    .agent
    .id
}

#[tokio::test]
async fn builtin_looks_are_seeded_once_and_listed_apart_from_monsters() {
    let test_db = TestDb::new().await;
    let svc = IntelligenceService::from_test_db(&test_db);

    assert_eq!(svc.seed_builtin_gallery_assets().await.unwrap(), 18);
    assert_eq!(svc.seed_builtin_gallery_assets().await.unwrap(), 0);
    assert_eq!(svc.seed_builtin_game_assets().await.unwrap(), 4);
    // The monster API never sees character rows.
    assert_eq!(svc.list_game_assets(None).await.unwrap().len(), 4);

    let all = svc
        .list_gallery_assets(GalleryFilter::default())
        .await
        .unwrap();
    assert_eq!(all.len(), BUILTIN_CHARACTERS.len());
    assert!(all.iter().all(|a| a.built_in
        && a.placeholder
        && a.status == GalleryReviewStatus::Approved
        && a.origin == "placeholder"
        && a.poses_left == 0
        && a.portrait_url.is_some()
        && (a.sheet_width, a.sheet_height, a.frame_width) == (288, 384, 48)));

    let knights = svc
        .list_gallery_assets(GalleryFilter {
            kind: Some(GalleryKind::Knight),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(knights.len(), 10);
    let warden = svc
        .list_gallery_assets(GalleryFilter {
            archetype: Some(KnightArchetype::LoreWarden),
            gender: Some(KnightGender::Female),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(warden.len(), 1);
    assert_eq!(warden[0].key.as_deref(), Some("knight-lore-warden-female"));
    assert_eq!(warden[0].name, "Lore Warden (female)");
    let scribes = svc
        .list_gallery_assets(GalleryFilter {
            look: Some(VisitorLook::Scribe),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(scribes.len(), 2);

    // Edits survive a new seeding; the sheet route serves the character sheet, the portrait too.
    let id = warden[0].id;
    let edited = svc
        .update_gallery_asset(
            id,
            UpdateGalleryAssetRequest {
                name: Some("  Sage  ".into()),
                tags: Some(vec!["Wise".into(), " wise ".into(), "hood".into()]),
            },
        )
        .await
        .unwrap();
    assert_eq!(edited.asset.name, "Sage");
    assert_eq!(edited.asset.tags, ["wise", "hood"]);
    assert!(edited.sources.is_empty());
    assert_eq!(svc.seed_builtin_gallery_assets().await.unwrap(), 0);
    assert_eq!(svc.get_gallery_asset(id).await.unwrap().asset.name, "Sage");
    let sheet = svc.game_asset_sheet(id).await.unwrap();
    assert_eq!(&sheet.png[1..4], b"PNG");
    let (portrait, _) = svc.gallery_portrait(id).await.unwrap();
    assert_eq!(&portrait[1..4], b"PNG");
    // Not a monster: the monster routes 404 it.
    assert_eq!(svc.get_game_asset(id).await.unwrap_err().status_code(), 404);

    // Built-ins: no deletion, no regeneration, no re-pixelation.
    assert_eq!(
        svc.delete_gallery_asset(id)
            .await
            .unwrap_err()
            .status_code(),
        409
    );
    let err = api(svc
        .regenerate_gallery_image(
            id,
            RegenerateTarget::Pose(GalleryPose::Work),
            Default::default(),
        )
        .await
        .unwrap_err());
    assert_eq!(err.status_code(), 409);
    assert_eq!(
        svc.repixelate_gallery_asset(id, Default::default())
            .await
            .unwrap_err()
            .status_code(),
        409
    );
    test_db.teardown().await;
}

#[tokio::test]
async fn credits_reserve_refund_and_the_queue_rules() {
    let test_db = TestDb::new().await;
    let unconfigured = IntelligenceService::from_test_db(&test_db)
        .with_monster_gen_config(MonsterGenConfig::default());
    add_credits(&unconfigured, 1).await;
    assert!(matches!(
        unconfigured
            .create_gallery_jobs(jobs_req(GalleryKind::Knight, 1))
            .await,
        Err(GalleryError::Generate(GenerateError::NotConfigured))
    ));

    let svc = IntelligenceService::from_test_db(&test_db)
        .with_monster_gen_config(gen_config("http://127.0.0.1:9/{model}", 10));
    let credits = svc.gallery_credits().await.unwrap();
    assert_eq!(credits.balance, 1);
    assert!(credits.generator_configured);
    assert_eq!((credits.daily_limit, credits.poses_per_credit), (10, 16));

    // Short of credits: 402, nothing queued.
    let err = api(svc
        .create_gallery_jobs(jobs_req(GalleryKind::Visitor, 3))
        .await
        .unwrap_err());
    assert_eq!(err.status_code(), 402);
    assert!(
        err.message().contains("3 needed") && err.message().contains("1 left"),
        "{err}"
    );
    assert!(svc.list_gallery_jobs(None).await.unwrap().is_empty());

    // Validation.
    for bad in [
        CreateGalleryJobsRequest {
            count: Some(0),
            ..jobs_req(GalleryKind::Knight, 1)
        },
        CreateGalleryJobsRequest {
            count: Some(21),
            ..jobs_req(GalleryKind::Knight, 1)
        },
        CreateGalleryJobsRequest {
            look: Some(VisitorLook::Scribe),
            ..jobs_req(GalleryKind::Knight, 1)
        },
        CreateGalleryJobsRequest {
            archetype: Some(KnightArchetype::Paladin),
            ..jobs_req(GalleryKind::Visitor, 1)
        },
        CreateGalleryJobsRequest {
            crest_color: Some("red".into()),
            ..jobs_req(GalleryKind::Knight, 1)
        },
        CreateGalleryJobsRequest {
            style_notes: Some("x".repeat(501)),
            ..jobs_req(GalleryKind::Knight, 1)
        },
    ] {
        assert_eq!(
            api(svc.create_gallery_jobs(bad).await.unwrap_err()).status_code(),
            400
        );
    }
    assert_eq!(
        api(svc
            .create_gallery_jobs(CreateGalleryJobsRequest {
                assign_to_agent_id: Some(Uuid::now_v7()),
                ..jobs_req(GalleryKind::Knight, 1)
            })
            .await
            .unwrap_err())
        .status_code(),
        404
    );

    // Four mixed visitors: four credits, genders alternate, looks cycle.
    assert_eq!(add_credits(&svc, 4).await, 5);
    let mut events = svc.subscribe_events();
    let created = svc
        .create_gallery_jobs(CreateGalleryJobsRequest {
            gender: Some(GalleryGenderChoice::Mixed),
            style_notes: Some("  cosy autumn colours ".into()),
            ..jobs_req(GalleryKind::Visitor, 4)
        })
        .await
        .unwrap();
    assert_eq!(created.balance, 1);
    assert_eq!(created.jobs.len(), 4);
    let females = created
        .jobs
        .iter()
        .filter(|j| j.params.gender == KnightGender::Female)
        .count();
    assert_eq!(females, 2);
    let mut looks: Vec<String> = created
        .jobs
        .iter()
        .map(|j| format!("{:?}", j.params.look))
        .collect();
    looks.sort();
    looks.dedup();
    assert_eq!(looks.len(), 4);
    assert!(
        created
            .jobs
            .iter()
            .all(|j| j.status == GalleryJobStatus::Queued
                && j.params.style_notes.as_deref() == Some("cosy autumn colours")
                && j.progress.total == 9
                && j.params.archetype.is_none())
    );
    let ev = events.try_recv().unwrap();
    assert!(
        matches!(&ev, SystemEvent::GalleryJobUpdated { status, .. } if status == "queued"),
        "{ev:?}"
    );

    // Cancel a queued job: refunded; twice: 409.
    let job = created.jobs[0].id;
    let cancelled = svc.cancel_gallery_job(job).await.unwrap();
    assert_eq!(cancelled.status, GalleryJobStatus::Cancelled);
    assert_eq!(cancelled.progress.step, "cancelled");
    assert_eq!(svc.gallery_credits().await.unwrap().balance, 2);
    assert_eq!(
        svc.cancel_gallery_job(job).await.unwrap_err().status_code(),
        409
    );
    assert_eq!(
        svc.cancel_gallery_job(Uuid::now_v7())
            .await
            .unwrap_err()
            .status_code(),
        404
    );

    let log = svc.gallery_credits().await.unwrap().log;
    let reasons: Vec<GalleryCreditReason> = log.iter().map(|e| e.reason).collect();
    assert_eq!(reasons[0], GalleryCreditReason::JobRefund);
    assert_eq!(log[0].job_id, Some(job));
    assert_eq!(log[0].balance_after, 2);
    assert_eq!(
        reasons
            .iter()
            .filter(|r| **r == GalleryCreditReason::JobReserved)
            .count(),
        4
    );
    assert_eq!(
        reasons
            .iter()
            .filter(|r| **r == GalleryCreditReason::Added)
            .count(),
        2
    );
    assert!(
        svc.add_gallery_credits(AddGalleryCreditsRequest { add: 0 })
            .await
            .is_err()
    );
    assert!(
        svc.add_gallery_credits(AddGalleryCreditsRequest { add: 1001 })
            .await
            .is_err()
    );

    // A knight job made for a knight takes its archetype, gender and crest.
    let agent = create_knight(&svc, "gallery-owner").await;
    let made = svc
        .create_gallery_jobs(CreateGalleryJobsRequest {
            assign_to_agent_id: Some(agent),
            ..jobs_req(GalleryKind::Knight, 1)
        })
        .await
        .unwrap();
    let params = &made.jobs[0].params;
    assert_eq!(params.archetype, Some(KnightArchetype::Inquisitor));
    assert_eq!(params.gender, KnightGender::Female);
    assert_eq!(params.crest_color.as_deref(), Some("#22AA44"));
    assert_eq!(params.assign_to_agent_id, Some(agent));
    test_db.teardown().await;
}

#[tokio::test]
async fn the_worker_draws_a_character_which_is_reviewed_assigned_and_regenerated() {
    if !node_available() {
        eprintln!("SKIPPED: node is not on PATH");
        return;
    }
    let test_db = TestDb::new().await;
    let mock = Mock::default();
    let endpoint = mock_provider(mock.clone()).await;
    let svc = IntelligenceService::from_test_db(&test_db)
        .with_monster_gen_config(gen_config(&endpoint, 100))
        .with_gallery_tuning(fast());
    svc.seed_builtin_gallery_assets().await.unwrap();
    let agent = create_knight(&svc, "lyra").await;
    add_credits(&svc, 1).await;
    let mut events = svc.subscribe_events();

    let job = svc
        .create_gallery_jobs(CreateGalleryJobsRequest {
            assign_to_agent_id: Some(agent),
            style_notes: Some("silver hair".into()),
            ..jobs_req(GalleryKind::Knight, 1)
        })
        .await
        .unwrap()
        .jobs
        .remove(0);
    assert_eq!(svc.run_next_gallery_job().await.unwrap(), Some(job.id));
    assert_eq!(svc.run_next_gallery_job().await.unwrap(), None);

    let done = svc.get_gallery_job(job.id).await.unwrap();
    assert_eq!(done.status, GalleryJobStatus::Done, "{done:?}");
    assert_eq!(
        (done.progress.step.as_str(), done.progress.done),
        ("done", 9)
    );
    // reference, portrait, 6 poses: the poses and portrait attach the reference.
    assert_eq!(mock.calls(), 8);
    assert!(!mock.has_image(0) && mock.prompt(0).contains("facing south-east"));
    assert!(mock.prompt(0).contains("inquisitor") && mock.prompt(0).contains("silver hair"));
    assert!((1..8).all(|i| mock.has_image(i)));
    assert!(mock.prompt(1).contains("bust portrait"));
    assert!(
        mock.prompt(3).contains("facing north-east"),
        "{}",
        mock.prompt(3)
    );

    let asset_id = done.asset_id.unwrap();
    let detail = svc.get_gallery_asset(asset_id).await.unwrap();
    let a = &detail.asset;
    assert_eq!(a.status, GalleryReviewStatus::Pending);
    assert_eq!(a.origin, "ai");
    assert!(!a.built_in && !a.generating);
    assert_eq!(a.job_id, Some(job.id));
    assert_eq!(
        (a.pose_generations_used, a.pose_allowance, a.poses_left),
        (6, 16, 10)
    );
    assert_eq!(a.archetype, Some(KnightArchetype::Inquisitor));
    assert_eq!(a.name, "Inquisitor (female)");
    assert!(a.portrait_url.is_some());
    let roles: Vec<&str> = detail.sources.iter().map(|s| s.role.as_str()).collect();
    assert_eq!(roles[..2], ["reference", "portrait"]);
    assert_eq!(roles.len(), 8);
    assert!(
        detail.sources[0]
            .url
            .starts_with(&format!("/api/gallery/{asset_id}/sources/reference.png?v="))
    );
    let sheet = svc.game_asset_sheet(asset_id).await.unwrap().png;
    assert_eq!(
        hermes_intelligence::game::png_dimensions(&sheet).unwrap(),
        (288, 384)
    );
    let (portrait, _) = svc.gallery_portrait(asset_id).await.unwrap();
    assert_eq!(
        hermes_intelligence::game::png_dimensions(&portrait).unwrap(),
        (96, 96)
    );
    // The credit stays spent.
    assert_eq!(svc.gallery_credits().await.unwrap().balance, 0);

    // Events: queued, progress steps, done.
    let mut steps = Vec::new();
    while let Ok(ev) = events.try_recv() {
        if let SystemEvent::GalleryJobUpdated {
            job_id,
            status,
            progress,
            ..
        } = ev
        {
            assert_eq!(job_id, job.id);
            steps.push(format!("{status}:{}", progress.step));
        }
    }
    assert_eq!(steps.first().map(String::as_str), Some("queued:queued"));
    assert!(
        steps.contains(&"running:pose:victory".to_string()),
        "{steps:?}"
    );
    assert_eq!(steps.last().map(String::as_str), Some("done:done"));

    // Pending looks can't be worn; approving dresses the knight it was made for.
    assert_eq!(
        svc.set_agent_look(
            agent,
            SetAgentLookRequest {
                asset_id: Some(asset_id)
            }
        )
        .await
        .unwrap_err()
        .status_code(),
        409
    );
    let state = svc.guild_state().await.unwrap();
    let k = state.knights.iter().find(|k| k.id == agent).unwrap();
    assert_eq!(k.sprite_url, None);
    assert_eq!(k.placeholder_key, "knight-inquisitor-female");
    let approved = svc
        .set_gallery_review_status(asset_id, GalleryReviewStatus::Approved)
        .await
        .unwrap();
    assert_eq!(approved.asset.used_by.len(), 1);
    assert_eq!(approved.asset.used_by[0].id, agent);
    let knight = svc.get_agent(agent).await.unwrap().agent;
    assert_eq!(knight.sprite_asset_id, Some(asset_id));
    assert_eq!(knight.portrait_asset_id, Some(asset_id));
    let state = svc.guild_state().await.unwrap();
    let k = state.knights.iter().find(|k| k.id == agent).unwrap();
    assert_eq!(k.look_asset_id, Some(asset_id));
    assert!(
        k.sprite_url
            .as_deref()
            .unwrap()
            .starts_with(&format!("/api/game/assets/{asset_id}/sheet.png?v="))
    );
    assert!(
        k.portrait_url
            .as_deref()
            .unwrap()
            .starts_with(&format!("/api/gallery/{asset_id}/portrait.png?v="))
    );
    // Worn: no deletion. Retired: the knight falls back to its placeholder.
    assert_eq!(
        svc.delete_gallery_asset(asset_id)
            .await
            .unwrap_err()
            .status_code(),
        409
    );
    svc.set_gallery_review_status(asset_id, GalleryReviewStatus::Retired)
        .await
        .unwrap();
    let state = svc.guild_state().await.unwrap();
    assert_eq!(
        state
            .knights
            .iter()
            .find(|k| k.id == agent)
            .unwrap()
            .sprite_url,
        None
    );
    svc.set_gallery_review_status(asset_id, GalleryReviewStatus::Approved)
        .await
        .unwrap();

    // Visitor looks can't dress knights; null restores the placeholder.
    let visitor_look = svc
        .list_gallery_assets(GalleryFilter {
            kind: Some(GalleryKind::Visitor),
            ..Default::default()
        })
        .await
        .unwrap()[0]
        .id;
    assert_eq!(
        svc.set_agent_look(
            agent,
            SetAgentLookRequest {
                asset_id: Some(visitor_look)
            }
        )
        .await
        .unwrap_err()
        .status_code(),
        400
    );

    // Regenerate a pose: one generation used, the source replaced, the sheet redrawn.
    let before = svc.get_gallery_asset(asset_id).await.unwrap();
    let regenerated = svc
        .regenerate_gallery_image(
            asset_id,
            RegenerateTarget::Pose(GalleryPose::Victory),
            RegenerateGalleryPoseRequest {
                notes: Some("raise the lantern".into()),
            },
        )
        .await
        .unwrap();
    assert_eq!(regenerated.asset.pose_generations_used, 7);
    assert_eq!(regenerated.asset.poses_left, 9);
    assert!(mock.prompt(8).contains("Also: raise the lantern."));
    assert!(regenerated.asset.updated_at > before.asset.updated_at);

    // Past the allowance a regeneration needs a credit, which buys 16 more.
    sqlx::query("UPDATE game_assets SET pose_generations_used = 16 WHERE id = $1")
        .bind(asset_id)
        .execute(&test_db.pool)
        .await
        .unwrap();
    let err = api(svc
        .regenerate_gallery_image(asset_id, RegenerateTarget::Portrait, Default::default())
        .await
        .unwrap_err());
    assert_eq!(err.status_code(), 402);
    add_credits(&svc, 1).await;
    // A provider failure gives the generation and the credit back.
    *mock.fail_all.lock().unwrap() = true;
    let err = svc
        .regenerate_gallery_image(asset_id, RegenerateTarget::Portrait, Default::default())
        .await
        .unwrap_err();
    assert!(
        matches!(err, GalleryError::Generate(GenerateError::Upstream(_))),
        "{err:?}"
    );
    assert_eq!(err.status_code(), 502);
    let after_fail = svc.get_gallery_asset(asset_id).await.unwrap().asset;
    assert_eq!(
        (after_fail.pose_generations_used, after_fail.pose_allowance),
        (16, 16)
    );
    let credits = svc.gallery_credits().await.unwrap();
    assert_eq!(credits.balance, 1);
    assert_eq!(credits.log[0].reason, GalleryCreditReason::PoseRefund);
    *mock.fail_all.lock().unwrap() = false;
    let extended = svc
        .regenerate_gallery_image(asset_id, RegenerateTarget::Portrait, Default::default())
        .await
        .unwrap();
    assert_eq!(
        (
            extended.asset.pose_generations_used,
            extended.asset.pose_allowance,
            extended.asset.poses_left
        ),
        (17, 32, 15)
    );
    let credits = svc.gallery_credits().await.unwrap();
    assert_eq!(credits.balance, 0);
    assert_eq!(credits.log[0].reason, GalleryCreditReason::PoseExtension);
    assert_eq!(credits.log[0].asset_id, Some(asset_id));

    // Re-pixelate: a dry run saves nothing; a save keeps the new settings.
    let stamp = svc
        .get_gallery_asset(asset_id)
        .await
        .unwrap()
        .asset
        .updated_at;
    let preview = svc
        .repixelate_gallery_asset(
            asset_id,
            RepixelateGalleryRequest {
                params: Some(GalleryPixelParamsPatch {
                    colors: Some(6),
                    outline: Some(true),
                    ..Default::default()
                }),
                dry_run: true,
            },
        )
        .await
        .unwrap();
    assert!(preview.sheet_data_url.starts_with("data:image/png;base64,"));
    assert!(
        preview
            .portrait_data_url
            .starts_with("data:image/png;base64,")
    );
    assert_eq!((preview.params.colors, preview.params.outline), (6, true));
    assert!(preview.asset.is_none());
    let unchanged = svc.get_gallery_asset(asset_id).await.unwrap().asset;
    assert_eq!(unchanged.updated_at, stamp);
    assert_eq!(unchanged.pixelation.colors, 16);
    let saved = svc
        .repixelate_gallery_asset(
            asset_id,
            RepixelateGalleryRequest {
                params: Some(GalleryPixelParamsPatch {
                    colors: Some(99),
                    ..Default::default()
                }),
                dry_run: false,
            },
        )
        .await
        .unwrap();
    assert_eq!(saved.params.colors, 24, "clamped");
    assert_eq!(saved.asset.unwrap().asset.pixelation.colors, 24);

    // Unworn AI looks can be deleted (their sources go too).
    svc.set_agent_look(agent, SetAgentLookRequest { asset_id: None })
        .await
        .unwrap();
    svc.delete_gallery_asset(asset_id).await.unwrap();
    let left: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM game_asset_sources WHERE asset_id = $1")
            .bind(asset_id)
            .fetch_one(&test_db.pool)
            .await
            .unwrap();
    assert_eq!(left, 0);
    test_db.teardown().await;
}

#[tokio::test]
async fn the_daily_limit_requeues_a_job_which_resumes_and_failures_refund() {
    if !node_available() {
        eprintln!("SKIPPED: node is not on PATH");
        return;
    }
    let test_db = TestDb::new().await;
    let mock = Mock::default();
    let endpoint = mock_provider(mock.clone()).await;
    // Two generations a day: reference and portrait, then the limit.
    let svc = IntelligenceService::from_test_db(&test_db)
        .with_monster_gen_config(gen_config(&endpoint, 2))
        .with_gallery_tuning(fast());
    add_credits(&svc, 2).await;
    let job = svc
        .create_gallery_jobs(CreateGalleryJobsRequest {
            look: Some(VisitorLook::Pilgrim),
            gender: Some(GalleryGenderChoice::Male),
            ..jobs_req(GalleryKind::Visitor, 1)
        })
        .await
        .unwrap()
        .jobs
        .remove(0);
    svc.run_next_gallery_job().await.unwrap();
    let waiting = svc.get_gallery_job(job.id).await.unwrap();
    assert_eq!(waiting.status, GalleryJobStatus::Queued, "{waiting:?}");
    assert_eq!(waiting.progress.step, "waiting_daily_limit");
    assert!(waiting.next_attempt_at.unwrap() > chrono::Utc::now());
    assert!(waiting.error.as_deref().unwrap().contains("daily limit"));
    assert_eq!(mock.calls(), 2);
    let asset_id = waiting.asset_id.unwrap();
    // The partial look exists and can't be reviewed yet.
    let partial = svc.get_gallery_asset(asset_id).await.unwrap();
    assert!(partial.asset.generating);
    assert_eq!(partial.sources.len(), 2);
    assert_eq!(
        svc.set_gallery_review_status(asset_id, GalleryReviewStatus::Approved)
            .await
            .unwrap_err()
            .status_code(),
        409
    );
    // Not due yet: nothing to do.
    assert_eq!(svc.run_next_gallery_job().await.unwrap(), None);

    // A new day (a fresh count): only the six poses are drawn.
    let next_day = IntelligenceService::from_test_db(&test_db)
        .with_monster_gen_config(gen_config(&endpoint, 100))
        .with_gallery_tuning(fast());
    sqlx::query("UPDATE gallery_jobs SET next_attempt_at = NOW() WHERE id = $1")
        .bind(job.id)
        .execute(&test_db.pool)
        .await
        .unwrap();
    assert_eq!(next_day.run_next_gallery_job().await.unwrap(), Some(job.id));
    let done = next_day.get_gallery_job(job.id).await.unwrap();
    assert_eq!(done.status, GalleryJobStatus::Done, "{done:?}");
    assert_eq!(done.error, None);
    assert_eq!(mock.calls(), 8);
    assert_eq!(done.asset_id, Some(asset_id));
    let look = next_day.get_gallery_asset(asset_id).await.unwrap().asset;
    assert_eq!(look.look, Some(VisitorLook::Pilgrim));
    assert_eq!(look.gender, KnightGender::Male);
    assert_eq!(look.pose_generations_used, 6);

    // An approved visitor look is picked for matching visitors (by look and gender).
    next_day
        .set_gallery_review_status(asset_id, GalleryReviewStatus::Approved)
        .await
        .unwrap();
    let choices = next_day.approved_visitor_looks().await.unwrap();
    let picked = hermes_intelligence::gallery::pick_visitor_look(
        &choices,
        VisitorLook::Pilgrim,
        KnightGender::Male,
        12345,
    )
    .unwrap();
    assert_eq!(picked.id, asset_id);

    // A provider that keeps failing: the job fails after its attempts, the credit comes back and
    // the unfinished look is deleted.
    *mock.fail_all.lock().unwrap() = true;
    let balance = next_day.gallery_credits().await.unwrap().balance;
    let failing = next_day
        .create_gallery_jobs(jobs_req(GalleryKind::Knight, 1))
        .await
        .unwrap()
        .jobs
        .remove(0);
    next_day.run_next_gallery_job().await.unwrap();
    let failed = next_day.get_gallery_job(failing.id).await.unwrap();
    assert_eq!(failed.status, GalleryJobStatus::Failed, "{failed:?}");
    assert_eq!(failed.progress.step, "failed");
    assert_eq!(failed.attempts, 2);
    assert!(
        failed.error.as_deref().unwrap().starts_with("reference: "),
        "{failed:?}"
    );
    assert_eq!(failed.asset_id, None, "the unfinished look is deleted");
    let credits = next_day.gallery_credits().await.unwrap();
    assert_eq!(credits.balance, balance);
    assert_eq!(credits.log[0].reason, GalleryCreditReason::JobRefund);

    // The worker loop picks queued jobs up by itself.
    *mock.fail_all.lock().unwrap() = false;
    let worker = next_day.spawn_gallery_worker();
    let queued = next_day
        .create_gallery_jobs(jobs_req(GalleryKind::Knight, 1))
        .await
        .unwrap()
        .jobs
        .remove(0);
    let mut status = GalleryJobStatus::Queued;
    for _ in 0..200 {
        status = next_day.get_gallery_job(queued.id).await.unwrap().status;
        if status == GalleryJobStatus::Done {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    worker.abort();
    assert_eq!(status, GalleryJobStatus::Done);
    test_db.teardown().await;
}
