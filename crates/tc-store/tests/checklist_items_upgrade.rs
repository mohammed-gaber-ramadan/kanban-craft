//! Card Details V2 upgrade (migration 9 → 10): checklists written before keep
//! every item, tick and position, start without assignee or due time, and
//! repeating cards move their items' deadlines on.

use sqlx::postgres::PgPoolOptions;
use tc_store::collab::ItemChange;
use tc_store::identity::NewUser;
use tc_store::testing::TestDb;
use tc_store::Db;
use time::macros::datetime;
use uuid::Uuid;

type Row = (Uuid, Uuid, String, String, bool, Option<Uuid>);

async fn rows(t: &TestDb) -> Vec<Row> {
    sqlx::query_as(
        "select id, checklist_id, text, position, done, done_by from checklist_items order by id",
    )
    .fetch_all(&t.owner)
    .await
    .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn upgrading_keeps_every_item_and_starts_without_people_or_deadlines() {
    let mut t = TestDb::at_migration(9).await;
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
    let mut tx = t.db.begin_workspace(user, ws).await.unwrap();
    let board = tx.create_board("Roadmap", "", "graphite").await.unwrap().id;
    let list = tx.create_list(board, "Todo").await.unwrap().id;
    let card = tx.create_card(board, list, "Pricing").await.unwrap().id;
    let checklist = tx.add_checklist(board, card, "Review").await.unwrap();
    for text in ["One", "Two", "Three"] {
        tx.add_checklist_item(board, card, checklist, text)
            .await
            .unwrap();
    }
    // Ticked as v0.3.0 did it (this version's store already knows the new columns).
    sqlx::query(
        "update checklist_items set done = true, done_by = $1, done_at = now() where text = 'Two'",
    )
    .bind(user)
    .execute(&mut *tx.tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();
    // The owner role is subject to the policies too, unless it is a superuser;
    // read through whichever sees them and make sure there is something to compare.
    let before = rows_as(&t, user, ws).await;
    assert_eq!(before.len(), 3);

    t.migrate_all().await;
    // As after an upgrade: the server migrates before it serves anything.
    t.db.pool.close().await;
    t.db = Db::from_pool(
        PgPoolOptions::new()
            .max_connections(2)
            .connect_with(t.app_options.clone())
            .await
            .unwrap(),
    );
    assert_eq!(rows_as(&t, user, ws).await, before);

    let mut tx = t.db.begin_workspace(user, ws).await.unwrap();
    let lists = tx.card_extras(board, card).await.unwrap().checklists;
    let items = &lists[0].items;
    assert_eq!(
        items.iter().map(|i| i.text.as_str()).collect::<Vec<_>>(),
        ["One", "Two", "Three"]
    );
    assert!(items
        .iter()
        .all(|i| i.assignee_id.is_none() && i.due_at.is_none()));

    // A monthly card moves its items' deadlines on, unticked, person kept.
    let due = datetime!(2027-01-31 16:45 UTC);
    tx.update_checklist_item(
        board,
        card,
        items[1].id,
        ItemChange {
            assignee: Some(Some(user)),
            due_at: Some(Some(due)),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    sqlx::query("update cards set due_complete = true, recurrence = '{\"unit\": \"month\", \"every\": 1}' where id = $1")
        .bind(card)
        .execute(&mut *tx.tx)
        .await
        .unwrap();
    let next = tx.repeat_card(board, card).await.unwrap().unwrap();
    let copy = tx.card_extras(board, next).await.unwrap().checklists;
    let two = &copy[0].items[1];
    assert_eq!(
        (two.done, two.assignee_id, two.due_at),
        (false, Some(user), Some(datetime!(2027-02-28 16:45 UTC)))
    );
    // The finished card keeps its own.
    let old = tx.card_extras(board, card).await.unwrap().checklists;
    assert_eq!(old[0].items[1].due_at, Some(due));
    tx.commit().await.unwrap();
    t.cleanup().await;
}

/// The stored items, read as the person who owns them.
async fn rows_as(t: &TestDb, user: Uuid, ws: Uuid) -> Vec<Row> {
    let direct = rows(t).await;
    if !direct.is_empty() {
        return direct;
    }
    let mut tx = t.db.begin_workspace(user, ws).await.unwrap();
    let out = sqlx::query_as(
        "select id, checklist_id, text, position, done, done_by from checklist_items order by id",
    )
    .fetch_all(&mut *tx.tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();
    out
}
