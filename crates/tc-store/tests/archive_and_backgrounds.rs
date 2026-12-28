//! Phase 1B update: archive/restore rules and board backgrounds, against real
//! PostgreSQL with the restricted `tc_app` role on throwaway databases.

use std::collections::HashSet;
use tc_core::validation::{BOARD_BACKGROUNDS, DEFAULT_BOARD_BACKGROUND};
use tc_store::boards::BoardChanges;
use tc_store::identity::NewUser;
use tc_store::testing::TestDb;
use tc_store::{Db, StoreError};
use uuid::Uuid;

struct Fixture {
    user: Uuid,
    ws: Uuid,
    board: Uuid,
}

async fn user(db: &Db, email: &str) -> Uuid {
    let state = db.instance_state().await.unwrap();
    if state.initialized && !state.open_registration {
        db.set_open_registration(true).await.unwrap();
    }
    db.register_user(NewUser {
        email,
        display_name: "Tester",
        password_hash: "$argon2id$x",
    })
    .await
    .unwrap()
    .id
}

async fn fixture(db: &Db, email: &str, background: &str) -> Fixture {
    let user = user(db, email).await;
    let ws = db.create_workspace(user, "Studio", "").await.unwrap().id;
    let mut tx = db.begin_workspace(user, ws).await.unwrap();
    let board = tx.create_board("Launch", "", background).await.unwrap().id;
    tx.commit().await.unwrap();
    Fixture { user, ws, board }
}

macro_rules! in_ws {
    ($db:expr, $f:expr, |$tx:ident| $body:expr) => {{
        let mut $tx = $db.begin_workspace($f.user, $f.ws).await.unwrap();
        let out = $body;
        $tx.commit().await.unwrap();
        out
    }};
}

fn sqlstate(err: &sqlx::Error) -> Option<String> {
    match err {
        sqlx::Error::Database(e) => e.code().map(|c| c.to_string()),
        _ => None,
    }
}

async fn visible_cards(db: &Db, f: &Fixture, list: Uuid) -> Vec<String> {
    in_ws!(db, f, |tx| tx.board_detail(f.board).await.unwrap())
        .cards
        .into_iter()
        .filter(|c| c.list_id == list)
        .map(|c| c.title)
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn list_restore_brings_back_its_cards_but_not_individually_archived_ones() {
    let t = TestDb::new().await;
    let f = fixture(&t.db, "a@example.com", "indigo").await;
    let doing = in_ws!(t.db, f, |tx| tx
        .create_list(f.board, "Doing")
        .await
        .unwrap()
        .id);
    let done = in_ws!(t.db, f, |tx| tx
        .create_list(f.board, "Done")
        .await
        .unwrap()
        .id);
    let mut ids = Vec::new();
    for title in ["one", "two", "three", "four"] {
        ids.push(in_ws!(t.db, f, |tx| tx
            .create_card(f.board, doing, title)
            .await
            .unwrap()
            .id));
    }
    // "two" is archived on its own before the list is archived.
    in_ws!(t.db, f, |tx| tx
        .archive_card(f.board, ids[1])
        .await
        .unwrap());
    in_ws!(t.db, f, |tx| tx
        .set_list_archived(f.board, doing, true)
        .await
        .unwrap());

    // Archived items: the list (with its 3 active cards) and the card, separately.
    let archived = in_ws!(t.db, f, |tx| tx.archived_items(f.board).await.unwrap());
    assert_eq!(archived.lists.len(), 1);
    assert_eq!(
        (archived.lists[0].id, archived.lists[0].card_count),
        (doing, 3)
    );
    assert_eq!(archived.cards.len(), 1);
    assert_eq!(archived.cards[0].id, ids[1]);
    assert!(archived.cards[0].list_archived);
    assert_eq!(archived.cards[0].list_title, "Doing");
    // Cards of the archived list are hidden from the board, not archived themselves.
    assert!(visible_cards(&t.db, &f, doing).await.is_empty());

    // Restore the list: its cards return in order; "two" stays archived.
    in_ws!(t.db, f, |tx| tx
        .set_list_archived(f.board, doing, false)
        .await
        .unwrap());
    assert_eq!(
        visible_cards(&t.db, &f, doing).await,
        ["one", "three", "four"]
    );
    let archived = in_ws!(t.db, f, |tx| tx.archived_items(f.board).await.unwrap());
    assert!(archived.lists.is_empty());
    assert_eq!(
        archived.cards.iter().map(|c| c.id).collect::<Vec<_>>(),
        vec![ids[1]]
    );
    assert!(!archived.cards[0].list_archived);

    // A second restore of the same list is refused, nothing changes.
    let mut tx = t.db.begin_workspace(f.user, f.ws).await.unwrap();
    assert!(matches!(
        tx.set_list_archived(f.board, doing, false).await,
        Err(StoreError::Conflict("not_archived"))
    ));
    drop(tx);

    // Restoring "two" puts it back in its original slot.
    in_ws!(t.db, f, |tx| tx
        .restore_card(f.board, ids[1], None)
        .await
        .unwrap());
    assert_eq!(
        visible_cards(&t.db, &f, doing).await,
        ["one", "two", "three", "four"]
    );
    let mut tx = t.db.begin_workspace(f.user, f.ws).await.unwrap();
    assert!(matches!(
        tx.restore_card(f.board, ids[1], None).await,
        Err(StoreError::Conflict("not_archived"))
    ));
    drop(tx);

    // Card whose list is archived: restore into a chosen active list (its end).
    in_ws!(t.db, f, |tx| tx
        .archive_card(f.board, ids[0])
        .await
        .unwrap());
    in_ws!(t.db, f, |tx| tx
        .set_list_archived(f.board, doing, true)
        .await
        .unwrap());
    let mut tx = t.db.begin_workspace(f.user, f.ws).await.unwrap();
    // The archived list itself is not a valid destination.
    assert!(matches!(
        tx.restore_card(f.board, ids[0], Some(doing)).await,
        Err(StoreError::NotFound)
    ));
    drop(tx);
    let restored = in_ws!(t.db, f, |tx| tx
        .restore_card(f.board, ids[0], Some(done))
        .await
        .unwrap());
    assert_eq!(restored.list_id, done);
    assert_eq!(visible_cards(&t.db, &f, done).await, ["one"]);
    // The list's other cards stayed with it.
    let archived = in_ws!(t.db, f, |tx| tx.archived_items(f.board).await.unwrap());
    assert_eq!(archived.lists[0].card_count, 3);
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn restore_destinations_are_limited_to_the_same_board_and_tenant() {
    let t = TestDb::new().await;
    let f = fixture(&t.db, "a@example.com", "indigo").await;
    let list = in_ws!(t.db, f, |tx| tx
        .create_list(f.board, "To do")
        .await
        .unwrap()
        .id);
    let card = in_ws!(t.db, f, |tx| tx
        .create_card(f.board, list, "A")
        .await
        .unwrap()
        .id);
    let other_board = in_ws!(t.db, f, |tx| tx
        .create_board("Other", "", "linen")
        .await
        .unwrap()
        .id);
    let foreign_list = in_ws!(t.db, f, |tx| tx
        .create_list(other_board, "Elsewhere")
        .await
        .unwrap()
        .id);
    in_ws!(t.db, f, |tx| tx.archive_card(f.board, card).await.unwrap());
    in_ws!(t.db, f, |tx| tx
        .set_list_archived(f.board, list, true)
        .await
        .unwrap());

    let mut tx = t.db.begin_workspace(f.user, f.ws).await.unwrap();
    assert!(matches!(
        tx.restore_card(f.board, card, Some(foreign_list)).await,
        Err(StoreError::NotFound)
    ));
    // No active list on the board: a clear refusal, not data loss.
    assert!(matches!(
        tx.restore_card(f.board, card, None).await,
        Err(StoreError::Conflict("no_active_list"))
    ));
    drop(tx);

    // Another tenant can neither see nor restore these archived items.
    let g = fixture(&t.db, "b@example.com", "indigo").await;
    assert!(t.db.begin_workspace(g.user, f.ws).await.is_err());
    let mut tx = t.db.begin_workspace(g.user, g.ws).await.unwrap();
    assert!(matches!(
        tx.archived_items(f.board).await,
        Err(StoreError::NotFound)
    ));
    assert!(tx.set_list_archived(f.board, list, false).await.is_err());
    assert!(tx.restore_card(f.board, card, None).await.is_err());
    drop(tx);
    let archived = in_ws!(t.db, f, |tx| tx.archived_items(f.board).await.unwrap());
    assert_eq!((archived.lists.len(), archived.cards.len()), (1, 1));
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn every_background_is_accepted_boards_are_independent_and_unknown_ones_rejected() {
    let t = TestDb::new().await;
    let f = fixture(&t.db, "a@example.com", "indigo").await;
    let second = in_ws!(t.db, f, |tx| tx
        .create_board("Second", "", "soft-ivory")
        .await
        .unwrap());
    let mut version = in_ws!(t.db, f, |tx| tx.board(f.board).await.unwrap()).version;
    for bg in BOARD_BACKGROUNDS {
        let b = in_ws!(t.db, f, |tx| tx
            .update_board(
                f.board,
                BoardChanges {
                    background: Some((*bg).to_string()),
                    ..Default::default()
                },
                version
            )
            .await
            .unwrap());
        assert_eq!(b.background, *bg);
        version = b.version;
    }
    // Changing one board never touches another.
    let untouched = in_ws!(t.db, f, |tx| tx.board(second.id).await.unwrap());
    assert_eq!(untouched.background, "soft-ivory");
    assert_eq!(untouched.version, second.version);

    // The database refuses anything outside the list, even bypassing the app.
    let mut tx = t.db.pool.begin().await.unwrap();
    for (k, v) in [("app.user_id", f.user), ("app.workspace_id", f.ws)] {
        sqlx::query("select set_config($1, $2, true)")
            .bind(k)
            .bind(v.to_string())
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    let err = sqlx::query("update boards set background = 'neon' where id = $1")
        .bind(f.board)
        .execute(&mut *tx)
        .await
        .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("23514"));
    drop(tx);
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn upgrade_from_phase_1b_keeps_saved_backgrounds() {
    let t = TestDb::at_migration(2).await;
    // Boards written exactly as the Phase 1B code wrote them (no board members yet).
    let user = t.first_user("owner@example.com", "Tester").await;
    let ws = t.db.create_workspace(user, "Studio", "").await.unwrap().id;
    let (board, classic) = (Uuid::now_v7(), Uuid::now_v7());
    let mut tx = t.db.pool.begin().await.unwrap();
    for (k, v) in [("app.user_id", user), ("app.workspace_id", ws)] {
        sqlx::query("select set_config($1, $2, true)")
            .bind(k)
            .bind(v.to_string())
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    for (id, title, bg) in [(board, "Launch", "plum"), (classic, "Classic", "sky")] {
        sqlx::query(
            "insert into boards (id, workspace_id, title, background, created_by) values ($1, $2, $3, $4, $5)",
        )
        .bind(id)
        .bind(ws)
        .bind(title)
        .bind(bg)
        .bind(user)
        .execute(&mut *tx)
        .await
        .unwrap();
    }
    tx.commit().await.unwrap();
    let f = Fixture { user, ws, board };

    t.migrate_all().await;

    // Saved Phase 1B values are untouched and still editable.
    let launch = in_ws!(t.db, f, |tx| tx.board(f.board).await.unwrap());
    assert_eq!(launch.background, "plum");
    // Phase 1C upgrade: boards stay workspace-visible and their creator becomes
    // their board admin, so who can do what is unchanged.
    assert_eq!(launch.visibility, "workspace");
    assert_eq!(launch.board_role.as_deref(), Some("admin"));
    let after = in_ws!(t.db, f, |tx| tx.board(classic).await.unwrap());
    assert_eq!((after.background.as_str(), after.version), ("sky", 1));
    let members = in_ws!(t.db, f, |tx| tx.board_members(classic).await.unwrap());
    assert_eq!(members.len(), 1);
    assert_eq!(
        (members[0].user_id, members[0].role.as_str()),
        (user, "admin")
    );
    let classic = after.clone();
    let b = in_ws!(t.db, f, |tx| tx
        .update_board(
            classic.id,
            BoardChanges {
                background: Some("quiet-geometry".into()),
                ..Default::default()
            },
            after.version
        )
        .await
        .unwrap());
    assert_eq!(b.background, "quiet-geometry");

    // A board inserted without a background gets the new default.
    let mut tx = t.db.pool.begin().await.unwrap();
    for (k, v) in [("app.user_id", f.user), ("app.workspace_id", f.ws)] {
        sqlx::query("select set_config($1, $2, true)")
            .bind(k)
            .bind(v.to_string())
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    let bg: String = sqlx::query_scalar(
        "insert into boards (id, workspace_id, title, created_by) values ($1, $2, 'Plain', $3) returning background",
    )
    .bind(Uuid::now_v7())
    .bind(f.ws)
    .bind(f.user)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();
    assert_eq!(bg, DEFAULT_BOARD_BACKGROUND);
    t.cleanup().await;
}

/// The database check constraint (migration 0003) and the domain list agree.
#[test]
fn migration_background_list_matches_the_domain_list() {
    let sql = include_str!("../../../migrations/20261222000003_board_backgrounds.sql");
    let check = sql
        .split("check (background in (")
        .nth(1)
        .and_then(|s| s.split("))").next())
        .expect("check constraint");
    let in_sql: HashSet<&str> = check
        .lines()
        .filter(|l| !l.trim_start().starts_with("--"))
        .flat_map(|l| l.split(','))
        .map(|v| v.trim().trim_matches('\''))
        .filter(|v| !v.is_empty())
        .collect();
    let in_domain: HashSet<&str> = BOARD_BACKGROUNDS.iter().copied().collect();
    assert_eq!(in_sql, in_domain);
    assert!(sql.contains(&format!("set default '{DEFAULT_BOARD_BACKGROUND}'")));
}
