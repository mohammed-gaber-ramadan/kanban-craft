//! Phase 1D upgrade: data written by Phase 1C survives migration 5 unchanged,
//! and no activity history is invented for existing cards.

use tc_store::identity::NewUser;
use tc_store::testing::TestDb;
use uuid::Uuid;

/// The label colours of the database check constraint match the domain list.
#[test]
fn migration_label_colours_match_the_domain_list() {
    let sql = include_str!("../../../migrations/20261223000005_card_essentials_collaboration.sql");
    let check = sql
        .split("check (color in (")
        .nth(1)
        .and_then(|s| s.split("))").next())
        .expect("check constraint");
    let in_sql: Vec<&str> = check
        .split(',')
        .map(|v| v.trim().trim_matches('\''))
        .filter(|v| !v.is_empty())
        .collect();
    assert_eq!(in_sql, tc_core::validation::LABEL_COLORS);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn upgrade_keeps_cards_and_invents_no_history() {
    let t = TestDb::at_migration(4).await;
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
    // A board, list and card exactly as Phase 1C wrote them.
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
    sqlx::query("insert into cards (id, workspace_id, board_id, list_id, title, description, position, created_by) values ($1, $2, $3, $4, 'Sample', 'Keep **me**', 'V', $5)")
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
    assert_eq!(detail.cards.len(), 1);
    let c = &detail.cards[0];
    assert_eq!(
        (c.title.as_str(), c.position.as_str(), c.version),
        ("Sample", "V", 1)
    );
    assert!(c.labels.is_empty() && c.assignees.is_empty() && c.due_at.is_none() && !c.due_complete);
    assert!(c.has_description);
    assert!(!detail.lists[0].pinned);
    let full = tx.card_detail(board, card).await.unwrap();
    assert_eq!(full.description, "Keep **me**");
    let extras = tx.card_extras(board, card).await.unwrap();
    assert!(
        extras.activity.is_empty(),
        "no history is invented for existing cards"
    );
    assert!(
        extras.comments.is_empty() && extras.checklists.is_empty() && extras.attachments.is_empty()
    );
    // History starts with the first change after the upgrade.
    tx.set_card_watch(board, card, true).await.unwrap();
    tx.archive_card(board, card).await.unwrap();
    let extras = tx.card_extras(board, card).await.unwrap();
    assert_eq!(extras.activity.len(), 1);
    assert_eq!(extras.activity[0].kind, "card_archived");
    tx.commit().await.unwrap();
    t.cleanup().await;
}
