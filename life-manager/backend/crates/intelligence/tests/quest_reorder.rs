//! Reordering the quest board: `PATCH /api/quests/{id}` with `before_quest_id` (resolved against
//! the current board in one transaction, race-free) and with the legacy `position` index.

use hermes_domain::{QuestListQuery, QuestStatus, UpdateQuestRequest};
use hermes_intelligence::IntelligenceService;
use hermes_life_ops::test_support::TestDb;
use uuid::Uuid;

const KNIGHT: &str = "01932a00-0000-7000-8000-000000000301";

/// Five queued quests q0..q4 (in board order).
async fn board_of_five(test_db: &TestDb) -> Vec<Uuid> {
    let agent = Uuid::parse_str(KNIGHT).unwrap();
    let mut ids = Vec::new();
    for i in 0..5 {
        let id = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO agent_quests (id, agent_id, title, input, position, status, source) \
             VALUES ($1, $2, $3, $3, $4, 'queued', 'manual')",
        )
        .bind(id)
        .bind(agent)
        .bind(format!("q{i}"))
        .bind(i as i64)
        .execute(&test_db.pool)
        .await
        .unwrap();
        ids.push(id);
    }
    ids
}

async fn order(svc: &IntelligenceService, ids: &[Uuid]) -> Vec<usize> {
    svc.list_quests(QuestListQuery::default())
        .await
        .unwrap()
        .iter()
        .map(|q| ids.iter().position(|id| *id == q.id).unwrap())
        .collect()
}

fn before(id: Option<Uuid>) -> UpdateQuestRequest {
    UpdateQuestRequest {
        before_quest_id: Some(id),
        ..Default::default()
    }
}

#[tokio::test]
async fn quests_move_before_another_quest_or_to_an_index() {
    let test_db = TestDb::new().await;
    let svc = IntelligenceService::from_test_db(&test_db);
    let q = board_of_five(&test_db).await;
    assert_eq!(order(&svc, &q).await, [0, 1, 2, 3, 4]);

    // In front of another quest, wherever the board has it now.
    svc.update_quest(q[4], before(Some(q[1]))).await.unwrap();
    assert_eq!(order(&svc, &q).await, [0, 4, 1, 2, 3]);
    svc.update_quest(q[0], before(Some(q[3]))).await.unwrap();
    assert_eq!(order(&svc, &q).await, [4, 1, 2, 0, 3]);
    // `null`: to the end; in front of itself: unchanged.
    svc.update_quest(q[4], before(None)).await.unwrap();
    assert_eq!(order(&svc, &q).await, [1, 2, 0, 3, 4]);
    svc.update_quest(q[2], before(Some(q[2]))).await.unwrap();
    assert_eq!(order(&svc, &q).await, [1, 2, 0, 3, 4]);

    // A snapshot gone stale: the anchor was cancelled meanwhile -> 409, nothing moves.
    svc.update_quest(
        q[3],
        UpdateQuestRequest {
            status: Some(QuestStatus::Cancelled),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let err = svc
        .update_quest(q[4], before(Some(q[3])))
        .await
        .unwrap_err();
    assert_eq!(err.status_code(), 409, "{err}");
    assert_eq!(order(&svc, &q).await, [1, 2, 0, 4]);
    let err = svc
        .update_quest(q[4], before(Some(Uuid::now_v7())))
        .await
        .unwrap_err();
    assert_eq!(err.status_code(), 409);

    // The index form still works, and `before_quest_id` wins over it.
    svc.update_quest(
        q[4],
        UpdateQuestRequest {
            position: Some(0),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(order(&svc, &q).await, [4, 1, 2, 0]);
    svc.update_quest(
        q[4],
        UpdateQuestRequest {
            position: Some(0),
            before_quest_id: Some(Some(q[0])),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(order(&svc, &q).await, [1, 2, 4, 0]);
    let positions: Vec<i64> = svc
        .list_quests(QuestListQuery::default())
        .await
        .unwrap()
        .iter()
        .map(|q| q.position)
        .collect();
    assert_eq!(positions, [0, 1, 2, 3]);

    // The JSON forms: absent, null and a value are three different requests.
    let parse = |s: &str| serde_json::from_str::<UpdateQuestRequest>(s).unwrap();
    assert_eq!(parse("{}").before_quest_id, None);
    assert_eq!(
        parse(r#"{"before_quest_id": null}"#).before_quest_id,
        Some(None)
    );
    assert_eq!(
        parse(&format!(r#"{{"before_quest_id": "{}"}}"#, q[1])).before_quest_id,
        Some(Some(q[1]))
    );
    test_db.teardown().await;
}
