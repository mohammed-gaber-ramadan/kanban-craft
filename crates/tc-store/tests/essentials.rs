//! Phase 1B PostgreSQL integration tests (real `tc_app` role, throwaway
//! databases): upgrade from the Phase 1A schema, archiving and restoration,
//! archived-workspace read-only enforcement in the database, board deletion
//! rules, favourites isolation, version conflicts and list ordering.

use std::collections::HashSet;
use tc_store::boards::{BoardChanges, ListTarget};
use tc_store::cards::{CardChanges, MoveTarget};
use tc_store::identity::NewUser;
use tc_store::testing::TestDb;
use tc_store::workspaces::WorkspaceChanges;
use tc_store::{Db, StoreError};
use uuid::Uuid;

struct Fixture {
    user: Uuid,
    ws: Uuid,
    board: Uuid,
    list: Uuid,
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

async fn fixture(db: &Db, email: &str) -> Fixture {
    let user = user(db, email).await;
    let ws = db.create_workspace(user, "Studio", "").await.unwrap().id;
    let mut tx = db.begin_workspace(user, ws).await.unwrap();
    let board = tx.create_board("Launch", "", "indigo").await.unwrap().id;
    let list = tx.create_list(board, "To do").await.unwrap().id;
    tx.commit().await.unwrap();
    Fixture {
        user,
        ws,
        board,
        list,
    }
}

fn sqlstate(err: &sqlx::Error) -> Option<String> {
    match err {
        sqlx::Error::Database(e) => e.code().map(|c| c.to_string()),
        _ => None,
    }
}

macro_rules! in_ws {
    ($db:expr, $f:expr, |$tx:ident| $body:expr) => {{
        let mut $tx = $db.begin_workspace($f.user, $f.ws).await.unwrap();
        let out = $body;
        $tx.commit().await.unwrap();
        out
    }};
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn upgrade_from_phase_1a_schema_preserves_data() {
    let t = TestDb::at_migration(1).await;
    // Representative Phase 1A data, written with the Phase 1A columns only.
    let u = t.first_user("owner@example.com", "Tester").await;
    let (ws, board, l1, l2, c1, c2) = (
        Uuid::now_v7(),
        Uuid::now_v7(),
        Uuid::now_v7(),
        Uuid::now_v7(),
        Uuid::now_v7(),
        Uuid::now_v7(),
    );
    let mut tx = t.db.pool.begin().await.unwrap();
    for (k, v) in [("app.user_id", u), ("app.workspace_id", ws)] {
        sqlx::query("select set_config($1, $2, true)")
            .bind(k)
            .bind(v.to_string())
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    sqlx::query("insert into workspaces (id, name, created_by) values ($1, 'Northwind', $2)")
        .bind(ws)
        .bind(u)
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query(
        "insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner')",
    )
    .bind(ws)
    .bind(u)
    .execute(&mut *tx)
    .await
    .unwrap();
    sqlx::query(
        "insert into boards (id, workspace_id, title, created_by) values ($1, $2, 'Roadmap', $3)",
    )
    .bind(board)
    .bind(ws)
    .bind(u)
    .execute(&mut *tx)
    .await
    .unwrap();
    for (id, title, pos) in [(l1, "Product Backlog", "V"), (l2, "In Progress", "k")] {
        sqlx::query("insert into lists (id, workspace_id, board_id, title, position, created_by) values ($1,$2,$3,$4,$5,$6)")
            .bind(id).bind(ws).bind(board).bind(title).bind(pos).bind(u).execute(&mut *tx).await.unwrap();
    }
    for (id, title, pos) in [(c1, "[SAMPLE] First", "V"), (c2, "Second", "k")] {
        sqlx::query("insert into cards (id, workspace_id, board_id, list_id, title, position, created_by) values ($1,$2,$3,$4,$5,$6,$7)")
            .bind(id).bind(ws).bind(board).bind(l1).bind(title).bind(pos).bind(u).execute(&mut *tx).await.unwrap();
    }
    tx.commit().await.unwrap();

    t.migrate_all().await;

    // Everything is still there, unchanged, with defaults for the new columns.
    let f = Fixture {
        user: u,
        ws,
        board,
        list: l1,
    };
    let detail = in_ws!(t.db, f, |tx| tx.board_detail(board).await.unwrap());
    assert_eq!(detail.board.title, "Roadmap");
    assert_eq!(detail.board.description, "");
    assert_eq!(detail.board.background, "indigo");
    let lists: Vec<(Uuid, &str, &str)> = detail
        .lists
        .iter()
        .map(|l| (l.id, l.title.as_str(), l.position.as_str()))
        .collect();
    assert_eq!(
        lists,
        vec![(l1, "Product Backlog", "V"), (l2, "In Progress", "k")]
    );
    let cards: Vec<(Uuid, &str, &str)> = detail
        .cards
        .iter()
        .map(|c| (c.id, c.title.as_str(), c.position.as_str()))
        .collect();
    assert_eq!(
        cards,
        vec![(c1, "[SAMPLE] First", "V"), (c2, "Second", "k")]
    );
    let ws_row = t.db.list_workspaces(u).await.unwrap();
    assert_eq!(
        (
            ws_row[0].name.as_str(),
            ws_row[0].description.as_str(),
            ws_row[0].archived
        ),
        ("Northwind", "", false)
    );
    // New features work on upgraded rows.
    let card = in_ws!(t.db, f, |tx| tx
        .update_card(
            board,
            c1,
            CardChanges {
                description: Some("**Upgraded**".into()),
                ..Default::default()
            },
            1
        )
        .await
        .unwrap());
    assert_eq!(card.description, "**Upgraded**");
    in_ws!(t.db, f, |tx| tx.set_favorite(board, true).await.unwrap());
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn card_edit_version_conflicts_and_markdown_is_stored_verbatim() {
    let t = TestDb::new().await;
    let f = fixture(&t.db, "a@example.com").await;
    let c = in_ws!(t.db, f, |tx| tx
        .create_card(f.board, f.list, "Draft")
        .await
        .unwrap());
    let xss = "<script>alert(1)</script> [x](javascript:alert(1))";
    let updated = in_ws!(t.db, f, |tx| tx
        .update_card(
            f.board,
            c.id,
            CardChanges {
                title: Some("Final".into()),
                description: Some(xss.into())
            },
            c.version
        )
        .await
        .unwrap());
    assert_eq!(
        (
            updated.title.as_str(),
            updated.description.as_str(),
            updated.version
        ),
        ("Final", xss, 2)
    );
    // A second edit based on the stale version is refused, not silently applied.
    let mut tx = t.db.begin_workspace(f.user, f.ws).await.unwrap();
    let err = tx
        .update_card(
            f.board,
            c.id,
            CardChanges {
                title: Some("Lost update".into()),
                ..Default::default()
            },
            c.version,
        )
        .await;
    assert!(matches!(err, Err(StoreError::Conflict("version_conflict"))));
    drop(tx);
    let detail = in_ws!(t.db, f, |tx| tx.card_detail(f.board, c.id).await.unwrap());
    assert_eq!(detail.title, "Final");
    assert!(detail.updated_at >= detail.created_at);
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn duplicate_archive_and_restore_cards() {
    let t = TestDb::new().await;
    let f = fixture(&t.db, "a@example.com").await;
    let other = in_ws!(t.db, f, |tx| tx
        .create_list(f.board, "Done")
        .await
        .unwrap()
        .id);
    let a = in_ws!(t.db, f, |tx| tx
        .create_card(f.board, f.list, "A")
        .await
        .unwrap());
    let b = in_ws!(t.db, f, |tx| tx
        .create_card(f.board, f.list, "B")
        .await
        .unwrap());
    in_ws!(t.db, f, |tx| tx
        .update_card(
            f.board,
            a.id,
            CardChanges {
                description: Some("notes".into()),
                ..Default::default()
            },
            a.version
        )
        .await
        .unwrap());

    // Duplicate into the same list lands right below the original; independent id.
    let copy = in_ws!(t.db, f, |tx| tx
        .duplicate_card(f.board, a.id, f.list, "Copy of A")
        .await
        .unwrap());
    assert_ne!(copy.id, a.id);
    let order: Vec<String> = in_ws!(t.db, f, |tx| tx.board_detail(f.board).await.unwrap())
        .cards
        .into_iter()
        .filter(|c| c.list_id == f.list)
        .map(|c| c.title)
        .collect();
    assert_eq!(order, ["A", "Copy of A", "B"]);
    let copy_detail = in_ws!(t.db, f, |tx| tx
        .card_detail(f.board, copy.id)
        .await
        .unwrap());
    assert_eq!(copy_detail.description, "notes");
    // Editing the copy leaves the original alone.
    in_ws!(t.db, f, |tx| tx
        .update_card(
            f.board,
            copy.id,
            CardChanges {
                description: Some("changed".into()),
                ..Default::default()
            },
            copy.version
        )
        .await
        .unwrap());
    assert_eq!(
        in_ws!(t.db, f, |tx| tx.card_detail(f.board, a.id).await.unwrap()).description,
        "notes"
    );
    // Duplicate into another list goes to its end.
    let elsewhere = in_ws!(t.db, f, |tx| tx
        .duplicate_card(f.board, b.id, other, "Copy of B")
        .await
        .unwrap());
    assert_eq!(elsewhere.list_id, other);

    // Archive hides, restore brings it back to the same slot.
    in_ws!(t.db, f, |tx| tx.archive_card(f.board, a.id).await.unwrap());
    let visible: HashSet<Uuid> = in_ws!(t.db, f, |tx| tx.board_detail(f.board).await.unwrap())
        .cards
        .iter()
        .map(|c| c.id)
        .collect();
    assert!(!visible.contains(&a.id));
    let archived = in_ws!(t.db, f, |tx| tx.archived_items(f.board).await.unwrap());
    assert_eq!(
        archived.cards.iter().map(|c| c.id).collect::<Vec<_>>(),
        vec![a.id]
    );
    // Archived cards cannot be edited or moved.
    let mut tx = t.db.begin_workspace(f.user, f.ws).await.unwrap();
    assert!(tx
        .update_card(
            f.board,
            a.id,
            CardChanges {
                title: Some("x".into()),
                ..Default::default()
            },
            99
        )
        .await
        .is_err());
    assert!(matches!(
        tx.move_card(
            f.board,
            a.id,
            MoveTarget {
                to_list_id: other,
                prev_card_id: None,
                next_card_id: None
            }
        )
        .await,
        Err(StoreError::NotFound)
    ));
    drop(tx);
    let restored = in_ws!(t.db, f, |tx| tx
        .restore_card(f.board, a.id, None)
        .await
        .unwrap());
    assert_eq!(
        (restored.list_id, restored.position.clone()),
        (a.list_id, a.position.clone())
    );

    // Restoring into an archived list's place: the list is archived → first active list.
    in_ws!(t.db, f, |tx| tx.archive_card(f.board, b.id).await.unwrap());
    in_ws!(t.db, f, |tx| tx
        .set_list_archived(f.board, f.list, true)
        .await
        .unwrap());
    let moved = in_ws!(t.db, f, |tx| tx
        .restore_card(f.board, b.id, None)
        .await
        .unwrap());
    assert_eq!(moved.list_id, other);
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn list_rename_move_archive_restore_keeps_cards_and_order() {
    let t = TestDb::new().await;
    let f = fixture(&t.db, "a@example.com").await;
    let doing = in_ws!(t.db, f, |tx| tx
        .create_list(f.board, "Doing")
        .await
        .unwrap());
    let done = in_ws!(t.db, f, |tx| tx.create_list(f.board, "Done").await.unwrap());
    for title in ["one", "two", "three"] {
        in_ws!(t.db, f, |tx| tx
            .create_card(f.board, doing.id, title)
            .await
            .unwrap());
    }
    let renamed = in_ws!(t.db, f, |tx| tx
        .rename_list(f.board, doing.id, "In progress", doing.version)
        .await
        .unwrap());
    assert_eq!(renamed.title, "In progress");
    let mut tx = t.db.begin_workspace(f.user, f.ws).await.unwrap();
    assert!(matches!(
        tx.rename_list(f.board, doing.id, "Stale", doing.version)
            .await,
        Err(StoreError::Conflict("version_conflict"))
    ));
    drop(tx);

    // Move "Done" to the front.
    in_ws!(t.db, f, |tx| tx
        .move_list(
            f.board,
            done.id,
            ListTarget {
                prev_list_id: None,
                next_list_id: Some(f.list)
            }
        )
        .await
        .unwrap());
    let titles: Vec<String> = in_ws!(t.db, f, |tx| tx.board_detail(f.board).await.unwrap())
        .lists
        .into_iter()
        .map(|l| l.title)
        .collect();
    assert_eq!(titles, ["Done", "To do", "In progress"]);

    // Archive and restore: cards and order come back unchanged.
    in_ws!(t.db, f, |tx| tx
        .set_list_archived(f.board, doing.id, true)
        .await
        .unwrap());
    let detail = in_ws!(t.db, f, |tx| tx.board_detail(f.board).await.unwrap());
    assert!(detail.lists.iter().all(|l| l.id != doing.id));
    assert!(detail.cards.iter().all(|c| c.list_id != doing.id));
    let archived = in_ws!(t.db, f, |tx| tx.archived_items(f.board).await.unwrap());
    assert_eq!(
        (archived.lists[0].id, archived.lists[0].card_count),
        (doing.id, 3)
    );
    in_ws!(t.db, f, |tx| tx
        .set_list_archived(f.board, doing.id, false)
        .await
        .unwrap());
    let detail = in_ws!(t.db, f, |tx| tx.board_detail(f.board).await.unwrap());
    let titles: Vec<&str> = detail.lists.iter().map(|l| l.title.as_str()).collect();
    assert_eq!(titles, ["Done", "To do", "In progress"]);
    let cards: Vec<&str> = detail
        .cards
        .iter()
        .filter(|c| c.list_id == doing.id)
        .map(|c| c.title.as_str())
        .collect();
    assert_eq!(cards, ["one", "two", "three"]);
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_list_moves_keep_a_total_order() {
    let t = TestDb::with_pool_size(16).await;
    let f = fixture(&t.db, "a@example.com").await;
    let mut ids = vec![f.list];
    for i in 0..15 {
        ids.push(in_ws!(t.db, f, |tx| tx
            .create_list(f.board, &format!("L{i}"))
            .await
            .unwrap()
            .id));
    }
    let mut handles = Vec::new();
    for (i, id) in ids.iter().copied().enumerate().skip(1) {
        let db = t.db.clone();
        let (user, ws, board, first) = (f.user, f.ws, f.board, f.list);
        handles.push(tokio::spawn(async move {
            let mut tx = db.begin_workspace(user, ws).await?;
            let target = if i % 2 == 0 {
                ListTarget {
                    prev_list_id: None,
                    next_list_id: Some(first),
                }
            } else {
                ListTarget {
                    prev_list_id: Some(first),
                    next_list_id: None,
                }
            };
            tx.move_list(board, id, target).await?;
            tx.commit().await?;
            Ok::<_, StoreError>(())
        }));
    }
    for h in handles {
        h.await
            .unwrap()
            .expect("every concurrent list move succeeds");
    }
    let lists = in_ws!(t.db, f, |tx| tx.board_detail(f.board).await.unwrap()).lists;
    assert_eq!(lists.len(), 16);
    assert!(lists.windows(2).all(|w| w[0].position < w[1].position));
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn board_settings_favorites_search_archive_and_delete() {
    let t = TestDb::new().await;
    let f = fixture(&t.db, "a@example.com").await;
    let b2 = in_ws!(t.db, f, |tx| tx
        .create_board("Marketing 50%_plan", "", "moss")
        .await
        .unwrap());
    let board = in_ws!(t.db, f, |tx| tx.board(f.board).await.unwrap());
    let edited = in_ws!(t.db, f, |tx| tx
        .update_board(
            f.board,
            BoardChanges {
                title: Some("Launch v2".into()),
                description: Some("Q1".into()),
                background: Some("plum".into()),
                ..Default::default()
            },
            board.version
        )
        .await
        .unwrap());
    assert_eq!(
        (
            edited.title.as_str(),
            edited.description.as_str(),
            edited.background.as_str()
        ),
        ("Launch v2", "Q1", "plum")
    );

    in_ws!(t.db, f, |tx| tx.set_favorite(f.board, true).await.unwrap());
    in_ws!(t.db, f, |tx| tx.set_favorite(f.board, true).await.unwrap()); // idempotent
    let boards = in_ws!(t.db, f, |tx| tx.list_boards(false, None).await.unwrap());
    assert!(boards.iter().find(|b| b.id == f.board).unwrap().favorite);
    // Search is literal (wildcards escaped) and case-insensitive.
    let hits = in_ws!(t.db, f, |tx| tx
        .list_boards(false, Some("50%_"))
        .await
        .unwrap());
    assert_eq!(hits.iter().map(|b| b.id).collect::<Vec<_>>(), vec![b2.id]);
    let hits = in_ws!(t.db, f, |tx| tx
        .list_boards(false, Some("LAUNCH"))
        .await
        .unwrap());
    assert_eq!(hits.len(), 1);
    // "%" matches only titles that literally contain it, not everything.
    let literal = in_ws!(t.db, f, |tx| tx
        .list_boards(false, Some("%"))
        .await
        .unwrap());
    assert_eq!(
        literal.iter().map(|b| b.id).collect::<Vec<_>>(),
        vec![b2.id]
    );
    let none = in_ws!(t.db, f, |tx| tx
        .list_boards(false, Some("zzz"))
        .await
        .unwrap());
    assert!(none.is_empty());

    // Deleting needs archive first and the exact title.
    let mut tx = t.db.begin_workspace(f.user, f.ws).await.unwrap();
    assert!(matches!(
        tx.delete_board(f.board, "Launch v2").await,
        Err(StoreError::Conflict("board_not_archived"))
    ));
    drop(tx);
    in_ws!(t.db, f, |tx| tx
        .set_board_archived(f.board, true)
        .await
        .unwrap());
    assert!(
        in_ws!(t.db, f, |tx| tx.list_boards(false, None).await.unwrap())
            .iter()
            .all(|b| b.id != f.board)
    );
    assert!(
        in_ws!(t.db, f, |tx| tx.list_boards(true, None).await.unwrap())
            .iter()
            .any(|b| b.id == f.board)
    );
    let mut tx = t.db.begin_workspace(f.user, f.ws).await.unwrap();
    assert!(matches!(
        tx.board_detail(f.board).await,
        Err(StoreError::NotFound)
    ));
    assert!(matches!(
        tx.delete_board(f.board, "launch v2").await,
        Err(StoreError::Invalid("confirmation_mismatch"))
    ));
    drop(tx);
    // Restore and archive again, then delete for real: lists, cards and favourites cascade.
    in_ws!(t.db, f, |tx| tx
        .set_board_archived(f.board, false)
        .await
        .unwrap());
    in_ws!(t.db, f, |tx| tx
        .create_card(f.board, f.list, "doomed")
        .await
        .unwrap());
    in_ws!(t.db, f, |tx| tx
        .set_board_archived(f.board, true)
        .await
        .unwrap());
    in_ws!(t.db, f, |tx| tx
        .delete_board(f.board, "Launch v2")
        .await
        .unwrap());
    let left: i64 = sqlx::query_scalar("select count(*) from boards where id = $1")
        .bind(f.board)
        .fetch_one(&t.owner)
        .await
        .unwrap();
    assert_eq!(left, 0);
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn rls_denies_deleting_active_boards_and_foreign_favorites() {
    let t = TestDb::new().await;
    let a = fixture(&t.db, "a@example.com").await;
    let b = fixture(&t.db, "b@example.com").await;
    // As tc_app with A's context: an active board cannot be deleted (policy), even directly.
    let mut tx = t.db.pool.begin().await.unwrap();
    for (k, v) in [("app.user_id", a.user), ("app.workspace_id", a.ws)] {
        sqlx::query("select set_config($1, $2, true)")
            .bind(k)
            .bind(v.to_string())
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    let r = sqlx::query("delete from boards where id = $1")
        .bind(a.board)
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(r.rows_affected(), 0, "active boards are not deletable");
    let r = sqlx::query("delete from boards where id = $1")
        .bind(b.board)
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(
        r.rows_affected(),
        0,
        "other workspaces' boards are invisible"
    );
    // Favouriting another workspace's board violates RLS.
    let err = sqlx::query(
        "insert into board_favorites (user_id, board_id, workspace_id) values ($1, $2, $3)",
    )
    .bind(a.user)
    .bind(b.board)
    .bind(b.ws)
    .execute(&mut *tx)
    .await
    .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"));
    drop(tx);
    // Cross-workspace favourite through a mismatched workspace id fails the composite FK.
    let mut tx = t.db.pool.begin().await.unwrap();
    for (k, v) in [("app.user_id", a.user), ("app.workspace_id", a.ws)] {
        sqlx::query("select set_config($1, $2, true)")
            .bind(k)
            .bind(v.to_string())
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    let err = sqlx::query(
        "insert into board_favorites (user_id, board_id, workspace_id) values ($1, $2, $3)",
    )
    .bind(a.user)
    .bind(b.board)
    .bind(a.ws)
    .execute(&mut *tx)
    .await
    .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("23503"));
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn archived_workspace_is_read_only_in_app_and_database() {
    let t = TestDb::new().await;
    let f = fixture(&t.db, "a@example.com").await;
    let card = in_ws!(t.db, f, |tx| tx
        .create_card(f.board, f.list, "Keep")
        .await
        .unwrap());
    let ws = in_ws!(t.db, f, |tx| tx.workspace().await.unwrap());
    let ws = in_ws!(t.db, f, |tx| tx
        .update_workspace(
            WorkspaceChanges {
                name: Some("Renamed".into()),
                description: Some("About".into())
            },
            ws.version
        )
        .await
        .unwrap());
    assert_eq!(
        (ws.name.as_str(), ws.description.as_str()),
        ("Renamed", "About")
    );
    in_ws!(t.db, f, |tx| tx.set_workspace_archived(true).await.unwrap());

    // Still readable (listed as archived, board content visible)...
    let list = t.db.list_workspaces(f.user).await.unwrap();
    assert!(list[0].archived);
    let detail = in_ws!(t.db, f, |tx| tx.board_detail(f.board).await.unwrap());
    assert_eq!(detail.cards.len(), 1);
    // ...but every write is refused by the application layer.
    let mut tx = t.db.begin_workspace(f.user, f.ws).await.unwrap();
    assert!(matches!(
        tx.create_card(f.board, f.list, "x").await,
        Err(StoreError::ReadOnly)
    ));
    assert!(matches!(
        tx.create_board("x", "", "indigo").await,
        Err(StoreError::ReadOnly)
    ));
    assert!(matches!(
        tx.archive_card(f.board, card.id).await,
        Err(StoreError::ReadOnly)
    ));
    drop(tx);
    // And by the database itself, bypassing the application checks.
    let mut tx = t.db.pool.begin().await.unwrap();
    for (k, v) in [("app.user_id", f.user), ("app.workspace_id", f.ws)] {
        sqlx::query("select set_config($1, $2, true)")
            .bind(k)
            .bind(v.to_string())
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    let err = sqlx::query("update cards set title = 'changed' where id = $1")
        .bind(card.id)
        .execute(&mut *tx)
        .await
        .unwrap_err();
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("42501"),
        "RLS must reject writes in archived workspaces"
    );
    drop(tx);
    // Restore makes it writable again; data intact.
    in_ws!(t.db, f, |tx| tx
        .set_workspace_archived(false)
        .await
        .unwrap());
    in_ws!(t.db, f, |tx| tx
        .create_card(f.board, f.list, "Writable again")
        .await
        .unwrap());
    let detail = in_ws!(t.db, f, |tx| tx
        .card_detail(f.board, card.id)
        .await
        .unwrap());
    assert_eq!(detail.title, "Keep");
    t.cleanup().await;
}
