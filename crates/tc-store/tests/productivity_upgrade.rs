//! Phase 1E upgrade (v0.1.0 → v0.2.0): cards written before migration 7 keep
//! everything, get "no priority", become searchable, and no history is invented.

use tc_store::identity::NewUser;
use tc_store::testing::TestDb;
use uuid::Uuid;

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn upgrade_from_v010_keeps_cards_and_makes_them_searchable() {
    let t = TestDb::at_migration(6).await;
    let user =
        t.db.register_user(NewUser {
            email: "owner@example.com",
            display_name: "Owner",
            password_hash: "$argon2id$x",
        })
        .await
        .unwrap()
        .id;
    let ws =
        t.db.create_workspace(user, "Northwind", "")
            .await
            .unwrap()
            .id;
    // A board, list and card exactly as v0.1.0 wrote them.
    let mut tx = t.db.begin_workspace(user, ws).await.unwrap();
    let board = tx.create_board("Roadmap", "", "indigo").await.unwrap().id;
    let (list, card) = (Uuid::now_v7(), Uuid::now_v7());
    sqlx::query("insert into lists (id, workspace_id, board_id, title, position, created_by) values ($1, $2, $3, 'Todo', 'V', $4)")
        .bind(list)
        .bind(ws)
        .bind(board)
        .bind(user)
        .execute(&mut *tx.tx)
        .await
        .unwrap();
    sqlx::query("insert into cards (id, workspace_id, board_id, list_id, title, description, position, created_by, due_at) values ($1, $2, $3, $4, 'Quarterly plan', 'Budget **approval** needed', 'V', $5, '2030-01-01T00:00:00Z')")
        .bind(card)
        .bind(ws)
        .bind(board)
        .bind(list)
        .bind(user)
        .execute(&mut *tx.tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();

    t.migrate_all().await;

    let mut tx = t.db.begin_workspace(user, ws).await.unwrap();
    let detail = tx.board_detail(board).await.unwrap();
    let c = &detail.cards[0];
    assert_eq!(
        (c.title.as_str(), c.position.as_str(), c.version, c.priority),
        ("Quarterly plan", "V", 1, 0),
        "everything kept; existing cards have no priority"
    );
    assert!(c.due_at.is_some() && c.has_description);
    // Existing titles and descriptions are searchable straight away.
    assert_eq!(
        tx.board_search(board, "approval").await.unwrap(),
        vec![card]
    );
    assert_eq!(tx.board_search(board, "quarter").await.unwrap(), vec![card]);
    // No history appears for anything that happened before the upgrade.
    assert!(tx
        .board_activity(board, None, &[], 50)
        .await
        .unwrap()
        .is_empty());
    assert!(tx.saved_filters(board).await.unwrap().is_empty());
    tx.commit().await.unwrap();
    t.cleanup().await;
}
