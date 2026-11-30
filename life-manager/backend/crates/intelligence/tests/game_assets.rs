//! Game assets (`game_assets`, owned by the intelligence service): the repository functions, the
//! startup seeding of the built-in monsters (idempotent, never overwriting edits) and the
//! per-service role enforcement (only `svc_intelligence` writes the table, everybody reads it).

use base64::Engine;
use hermes_domain::{
    CreateGameAssetRequest, GameAnimationPatch, GameAnimationsPatch, GameAssetEnergy,
    GameAssetKind, GameAssetTier, UpdateGameAssetRequest,
};
use hermes_intelligence::{IntelligenceService, game::BUILTIN_MONSTERS};
use hermes_life_ops::{LifeOpsConfig, LifeOpsService, test_support::TestDb};
use uuid::Uuid;

fn b64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

fn slime_png() -> &'static [u8] {
    BUILTIN_MONSTERS[0].png
}

fn create_req(name: &str) -> CreateGameAssetRequest {
    CreateGameAssetRequest {
        kind: GameAssetKind::Monster,
        name: name.to_string(),
        energy: GameAssetEnergy::Deep,
        tier: GameAssetTier::Elite,
        enabled: None,
        animations: None,
        sheet_png_base64: b64(slime_png()),
    }
}

fn sqlstate(err: &sqlx::Error) -> String {
    err.as_database_error()
        .and_then(|e| e.code())
        .map(|c| c.into_owned())
        .unwrap_or_default()
}

#[tokio::test]
async fn seeding_is_idempotent_and_never_overwrites_edits() {
    let test_db = TestDb::new().await;
    let svc = IntelligenceService::from_test_db(&test_db);

    assert!(svc.list_game_assets(None).await.unwrap().is_empty());
    assert_eq!(svc.seed_builtin_game_assets().await.unwrap(), 4);

    let assets = svc
        .list_game_assets(Some(GameAssetKind::Monster))
        .await
        .unwrap();
    assert_eq!(assets.len(), 4);
    // Built-ins first, then by name.
    let names: Vec<&str> = assets.iter().map(|a| a.name.as_str()).collect();
    assert_eq!(names, ["Crowned Brute", "Golem", "Imp", "Slime"]);
    let brute = &assets[0];
    assert_eq!(brute.key.as_deref(), Some("crowned_brute"));
    assert_eq!(brute.energy, GameAssetEnergy::Any);
    assert_eq!(brute.tier, GameAssetTier::Boss);
    for asset in &assets {
        assert!(asset.built_in && asset.placeholder && asset.enabled);
        assert_eq!((asset.frame_width, asset.frame_height), (32, 32));
        assert_eq!((asset.sheet_width, asset.sheet_height), (128, 96));
        assert_eq!(asset.animations, Default::default());
    }
    let by_key = |key: &str| {
        assets
            .iter()
            .find(|a| a.key.as_deref() == Some(key))
            .unwrap()
    };
    assert_eq!(by_key("slime").energy, GameAssetEnergy::Quick);
    assert_eq!(by_key("imp").energy, GameAssetEnergy::Shallow);
    assert_eq!(by_key("golem").energy, GameAssetEnergy::Deep);

    // The operator edits a built-in: disables the imp and gives the slime new art and a name.
    let imp = by_key("imp").clone();
    let slime = by_key("slime").clone();
    svc.update_game_asset(
        imp.id,
        UpdateGameAssetRequest {
            enabled: Some(false),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let new_art = BUILTIN_MONSTERS[2].png;
    let edited = svc
        .update_game_asset(
            slime.id,
            UpdateGameAssetRequest {
                name: Some("Gel Cube".into()),
                sheet_png_base64: Some(b64(new_art)),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert!(!edited.placeholder && edited.built_in);

    // A restart (and a concurrent one) inserts nothing and keeps the edits.
    assert_eq!(svc.seed_builtin_game_assets().await.unwrap(), 0);
    let (a, b) = tokio::join!(
        svc.seed_builtin_game_assets(),
        svc.seed_builtin_game_assets()
    );
    assert_eq!(a.unwrap() + b.unwrap(), 0);
    let after = svc.list_game_assets(None).await.unwrap();
    assert_eq!(after.len(), 4);
    let imp_after = svc.get_game_asset(imp.id).await.unwrap();
    assert!(!imp_after.enabled);
    let slime_after = svc.get_game_asset(slime.id).await.unwrap();
    assert_eq!(slime_after.name, "Gel Cube");
    assert!(!slime_after.placeholder);
    assert_eq!(svc.game_asset_sheet(slime.id).await.unwrap().png, new_art);

    // A missing built-in comes back on the next start; the others stay as they are.
    sqlx::query("DELETE FROM game_assets WHERE key = 'golem'")
        .execute(&test_db.pool)
        .await
        .unwrap();
    assert_eq!(svc.seed_builtin_game_assets().await.unwrap(), 1);
    assert_eq!(svc.list_game_assets(None).await.unwrap().len(), 4);

    test_db.teardown().await;
}

#[tokio::test]
async fn repository_creates_updates_and_deletes_user_assets() {
    let test_db = TestDb::new().await;
    let svc = IntelligenceService::from_test_db(&test_db);
    svc.seed_builtin_game_assets().await.unwrap();

    let created = svc
        .create_game_asset(create_req("  Abyss Watcher "))
        .await
        .unwrap();
    assert_eq!(created.name, "Abyss Watcher");
    assert_eq!(created.key, None);
    assert!(!created.built_in && !created.placeholder && created.enabled);
    assert_eq!(created.kind, GameAssetKind::Monster);
    assert_eq!(created.animations, Default::default());
    assert_eq!(
        created.sheet_url,
        format!(
            "/api/game/assets/{}/sheet.png?v={}",
            created.id,
            created.updated_at.timestamp_millis()
        )
    );
    let sheet = svc.game_asset_sheet(created.id).await.unwrap();
    assert_eq!(sheet.png, slime_png());
    assert_eq!(
        sheet.etag(),
        format!("\"{}\"", created.updated_at.timestamp_micros())
    );

    // User assets come after the built-ins, by name.
    let mut req = create_req("aardvark");
    req.enabled = Some(false);
    svc.create_game_asset(req).await.unwrap();
    let names: Vec<String> = svc
        .list_game_assets(None)
        .await
        .unwrap()
        .into_iter()
        .map(|a| a.name)
        .collect();
    assert_eq!(
        names,
        [
            "Crowned Brute",
            "Golem",
            "Imp",
            "Slime",
            "aardvark",
            "Abyss Watcher"
        ]
    );

    // Partial animation patch merged over the current animations; the sheet stays.
    let updated = svc
        .update_game_asset(
            created.id,
            UpdateGameAssetRequest {
                tier: Some(GameAssetTier::Boss),
                animations: Some(GameAnimationsPatch {
                    idle: Some(GameAnimationPatch {
                        fps: Some(12),
                        ..Default::default()
                    }),
                    ..Default::default()
                }),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(updated.tier, GameAssetTier::Boss);
    assert_eq!(updated.energy, GameAssetEnergy::Deep);
    assert_eq!(updated.animations.idle.fps, 12);
    assert_eq!(updated.animations.idle.frames, 4);
    assert_eq!(updated.animations.hurt, created.animations.hurt);
    assert!(updated.updated_at > created.updated_at);
    assert_eq!(
        svc.game_asset_sheet(created.id).await.unwrap().png,
        slime_png()
    );

    // Invalid updates change nothing.
    let err = svc
        .update_game_asset(
            created.id,
            UpdateGameAssetRequest {
                name: Some(String::new()),
                ..Default::default()
            },
        )
        .await
        .unwrap_err();
    assert_eq!(err.status_code(), 400);
    assert_eq!(svc.get_game_asset(created.id).await.unwrap(), updated);

    // Built-ins can't be deleted; user assets can; unknown ids are 404.
    let builtin = svc.list_game_assets(None).await.unwrap()[0].clone();
    assert_eq!(
        svc.delete_game_asset(builtin.id)
            .await
            .unwrap_err()
            .status_code(),
        409
    );
    svc.delete_game_asset(created.id).await.unwrap();
    assert_eq!(
        svc.get_game_asset(created.id)
            .await
            .unwrap_err()
            .status_code(),
        404
    );
    assert_eq!(
        svc.delete_game_asset(created.id)
            .await
            .unwrap_err()
            .status_code(),
        404
    );
    assert_eq!(
        svc.game_asset_sheet(Uuid::now_v7())
            .await
            .unwrap_err()
            .status_code(),
        404
    );
    assert_eq!(
        svc.update_game_asset(Uuid::now_v7(), UpdateGameAssetRequest::default())
            .await
            .unwrap_err()
            .status_code(),
        404
    );

    test_db.teardown().await;
}

/// `svc_intelligence` (what the intelligence service runs as) writes `game_assets`, through the
/// real code; another service's role reads it but can't write it.
#[tokio::test]
async fn only_the_intelligence_role_writes_game_assets() {
    let test_db = TestDb::new().await;
    let config = LifeOpsConfig::from_test_db(&test_db);

    let intel_pool = test_db.pool_as("svc_intelligence").await;
    let intel = IntelligenceService::from_life_ops(LifeOpsService::new(
        intel_pool.clone(),
        None,
        config.clone(),
    ));
    assert_eq!(intel.seed_builtin_game_assets().await.unwrap(), 4);
    let created = intel
        .create_game_asset(create_req("Role Check"))
        .await
        .unwrap();
    intel
        .update_game_asset(
            created.id,
            UpdateGameAssetRequest {
                sheet_png_base64: Some(b64(BUILTIN_MONSTERS[1].png)),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    intel.delete_game_asset(created.id).await.unwrap();

    let todos_pool = test_db.pool_as("svc_todos").await;
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM game_assets")
        .fetch_one(&todos_pool)
        .await
        .unwrap();
    assert_eq!(count, 4, "every service reads game_assets");
    let err = sqlx::query("UPDATE game_assets SET enabled = FALSE")
        .execute(&todos_pool)
        .await
        .expect_err("todos must not write game_assets");
    assert_eq!(sqlstate(&err), "42501", "{err}");
    let err = sqlx::query("DELETE FROM game_assets")
        .execute(&todos_pool)
        .await
        .expect_err("todos must not delete game_assets");
    assert_eq!(sqlstate(&err), "42501", "{err}");

    // The intelligence code on another role is stopped by the database too.
    let todos_as_intel =
        IntelligenceService::from_life_ops(LifeOpsService::new(todos_pool.clone(), None, config));
    let err = todos_as_intel
        .create_game_asset(create_req("Smuggled"))
        .await
        .expect_err("a todos process can't create game assets");
    assert!(err.to_string().contains("permission denied"), "{err}");

    for pool in [intel_pool, todos_pool] {
        pool.close().await;
    }
    test_db.teardown().await;
}
