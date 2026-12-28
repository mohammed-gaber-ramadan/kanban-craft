//! v0.6.0 upgrade (v0.5.0 → v0.6.0): a database at migration 15 keeps its
//! checklists and dependencies as they were, and the upgrade tells nobody about
//! work that was already overdue.

use tc_store::testing::TestDb;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn upgrade_from_v050_keeps_checklists_and_stays_quiet() {
    let t = TestDb::at_migration(15).await;
    let user = t.first_user("owner@example.com", "Owner").await;
    let ws =
        t.db.create_workspace(user, "Northwind", "")
            .await
            .unwrap()
            .id;
    let mut tx = t.db.begin_workspace(user, ws).await.unwrap();
    let board = tx.create_board("Roadmap", "", "graphite").await.unwrap().id;
    let list = Uuid::now_v7();
    sqlx::query("insert into lists (id, workspace_id, board_id, title, position, created_by) values ($1, $2, $3, 'Todo', 'V', $4)")
        .bind(list).bind(ws).bind(board).bind(user)
        .execute(&mut *tx.tx).await.unwrap();
    let cards = [Uuid::now_v7(), Uuid::now_v7()];
    for (n, card) in cards.iter().enumerate() {
        sqlx::query("insert into cards (id, workspace_id, board_id, list_id, title, position, created_by) values ($1, $2, $3, $4, $5, $6, $7)")
            .bind(card).bind(ws).bind(board).bind(list)
            .bind(format!("Card {n}")).bind(["V", "k"][n]).bind(user)
            .execute(&mut *tx.tx).await.unwrap();
    }
    let checklist = Uuid::now_v7();
    sqlx::query("insert into checklists (id, workspace_id, card_id, title, position) values ($1, $2, $3, 'Steps', 'V')")
        .bind(checklist).bind(ws).bind(cards[0])
        .execute(&mut *tx.tx).await.unwrap();
    let now = OffsetDateTime::now_utc();
    // Overdue a month, an hour, and due tomorrow; one of them done.
    for (n, (due, done)) in [
        (now - Duration::days(30), false),
        (now - Duration::hours(1), false),
        (now + Duration::days(1), true),
    ]
    .into_iter()
    .enumerate()
    {
        sqlx::query("insert into checklist_items (id, workspace_id, checklist_id, card_id, text, position, assignee_id, due_at, done) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)")
            .bind(Uuid::now_v7()).bind(ws).bind(checklist).bind(cards[0])
            .bind(format!("Item {n}")).bind(["A", "V", "k"][n]).bind(user).bind(due).bind(done)
            .execute(&mut *tx.tx).await.unwrap();
    }
    sqlx::query(
        "insert into card_dependencies (workspace_id, card_id, blocker_id) values ($1, $2, $3)",
    )
    .bind(ws)
    .bind(cards[0])
    .bind(cards[1])
    .execute(&mut *tx.tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();

    t.migrate_all().await;

    assert!(
        t.db.send_checklist_notices(now, 500)
            .await
            .unwrap()
            .is_empty(),
        "what was overdue before the upgrade stays quiet"
    );
    assert!(t.db.checklist_notices(user).await.unwrap(), "on by default");
    let mut tx = t.db.begin_workspace(user, ws).await.unwrap();
    let items: Vec<(String, bool, Option<i32>, Option<Uuid>)> = sqlx::query_as(
        "select text, done, reminder_minutes, linked_card_id from checklist_items order by position",
    )
    .fetch_all(&mut *tx.tx)
    .await
    .unwrap();
    assert_eq!(
        items,
        [
            ("Item 0".into(), false, None, None),
            ("Item 1".into(), false, None, None),
            ("Item 2".into(), true, None, None)
        ]
    );
    let more = tx.card_more(board, cards[0]).await.unwrap();
    assert_eq!(more.blocked_by.len(), 1);
    assert!(more.links.related.is_empty() && more.links.duplicate_of.is_none());
    tx.commit().await.unwrap();
    // A deadline that passes from now on is told.
    assert_eq!(
        t.db.send_checklist_notices(now + Duration::days(1), 500)
            .await
            .unwrap(),
        Vec::<Uuid>::new(),
        "the only later deadline is done"
    );
    t.cleanup().await;
}
