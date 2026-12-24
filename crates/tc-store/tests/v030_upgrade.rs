//! v0.3.0 upgrade (v0.2.0 → v0.3.0): a database at migration 7 keeps every
//! card, position, priority, comment and history row; gains empty custom
//! fields, templates, extensions, branding and automations; and nothing runs
//! or is invented by the upgrade.

use tc_store::identity::NewUser;
use tc_store::testing::TestDb;
use uuid::Uuid;

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn upgrade_from_v020_keeps_everything_and_adds_empty_features() {
    let t = TestDb::at_migration(7).await;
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
    // Data as v0.2.0 wrote it, with its history.
    let mut tx = t.db.begin_workspace(user, ws).await.unwrap();
    let board = tx.create_board("Roadmap", "", "graphite").await.unwrap().id;
    let (list, card) = (Uuid::now_v7(), Uuid::now_v7());
    sqlx::query("insert into lists (id, workspace_id, board_id, title, position, created_by) values ($1, $2, $3, 'Todo', 'V', $4)")
        .bind(list)
        .bind(ws)
        .bind(board)
        .bind(user)
        .execute(&mut *tx.tx)
        .await
        .unwrap();
    sqlx::query(
        "insert into cards (id, workspace_id, board_id, list_id, title, description, position, created_by, priority)
         values ($1, $2, $3, $4, 'Quarterly plan', 'Budget approval', 'V', $5, 3)",
    )
    .bind(card)
    .bind(ws)
    .bind(board)
    .bind(list)
    .bind(user)
    .execute(&mut *tx.tx)
    .await
    .unwrap();
    sqlx::query(
        "insert into activities (id, workspace_id, board_id, card_id, list_id, actor_id, kind, data)
         values ($1, $2, $3, $4, $5, $6, 'card_created', '{\"list\": \"Todo\"}')",
    )
    .bind(Uuid::now_v7())
    .bind(ws)
    .bind(board)
    .bind(card)
    .bind(list)
    .bind(user)
    .execute(&mut *tx.tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();
    let count = |sql: &'static str| {
        let pool = t.owner.clone();
        async move {
            sqlx::query_scalar::<_, i64>(sql)
                .fetch_one(&pool)
                .await
                .unwrap()
        }
    };
    let activities_before = count("select count(*) from activities").await;

    t.migrate_all().await;

    let mut tx = t.db.begin_workspace(user, ws).await.unwrap();
    let detail = tx.board_detail(board).await.unwrap();
    let c = &detail.cards[0];
    assert_eq!(
        (c.title.as_str(), c.position.as_str(), c.version, c.priority),
        ("Quarterly plan", "V", 1, 3)
    );
    assert!(
        c.fields.is_none()
            && c.location_lat.is_none()
            && c.votes == 0
            && c.blockers == 0
            && !c.repeats
    );
    assert!(detail.fields.is_empty() && detail.extensions.is_empty() && detail.buttons.is_empty());
    assert!(detail.lists[0].wip_limit.is_none());
    assert!(tx.automations(board).await.unwrap().is_empty());
    assert!(tx.templates(None).await.unwrap().is_empty());
    assert_eq!(tx.workspace().await.unwrap().theme.0, serde_json::json!({}));
    let more = tx.card_more(board, card).await.unwrap();
    assert!(
        more.time_entries.is_empty()
            && more.recurrence.is_none()
            && more.estimate_minutes.is_none()
    );
    // Still searchable; history unchanged and not attributed to any automation.
    assert_eq!(
        tx.board_search(board, "approval").await.unwrap(),
        vec![card]
    );
    let feed = tx.board_activity(board, None, &[], 50).await.unwrap();
    assert_eq!(feed.len(), 1);
    assert!(feed[0].automation_id.is_none());
    tx.commit().await.unwrap();
    assert_eq!(
        count("select count(*) from activities").await,
        activities_before
    );
    assert_eq!(
        count("select count(*) from jobs").await,
        0,
        "the upgrade queues nothing"
    );
    assert_eq!(count("select count(*) from automation_runs").await, 0);
    t.cleanup().await;
}
