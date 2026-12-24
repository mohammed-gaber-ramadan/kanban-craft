//! PostgreSQL integration tests: tenant isolation through the real restricted
//! role, connection reuse, relationship constraints, registration concurrency and
//! concurrency-safe ordering. Each test runs in its own throwaway database.

use std::collections::HashSet;
use tc_store::cards::MoveTarget;
use tc_store::identity::NewUser;
use tc_store::testing::TestDb;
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
        password_hash: "$argon2id$placeholder",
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

async fn add_card(db: &Db, f: &Fixture, list: Uuid, title: &str) -> Uuid {
    let mut tx = db.begin_workspace(f.user, f.ws).await.unwrap();
    let id = tx.create_card(f.board, list, title).await.unwrap().id;
    tx.commit().await.unwrap();
    id
}

async fn add_list(db: &Db, f: &Fixture, title: &str) -> Uuid {
    let mut tx = db.begin_workspace(f.user, f.ws).await.unwrap();
    let id = tx.create_list(f.board, title).await.unwrap().id;
    tx.commit().await.unwrap();
    id
}

async fn list_order(db: &Db, f: &Fixture, list: Uuid) -> Vec<(Uuid, String)> {
    let mut tx = db.begin_workspace(f.user, f.ws).await.unwrap();
    let detail = tx.board_detail(f.board).await.unwrap();
    tx.commit().await.unwrap();
    detail
        .cards
        .into_iter()
        .filter(|c| c.list_id == list)
        .map(|c| (c.id, c.position))
        .collect()
}

fn sqlstate(err: &sqlx::Error) -> Option<String> {
    match err {
        sqlx::Error::Database(e) => e.code().map(|c| c.to_string()),
        _ => None,
    }
}

async fn raw_tx(
    db: &Db,
    user: Option<Uuid>,
    ws: Option<&str>,
) -> sqlx::Transaction<'static, sqlx::Postgres> {
    let mut tx = db.pool.begin().await.unwrap();
    if let Some(u) = user {
        sqlx::query("select set_config('app.user_id', $1, true)")
            .bind(u.to_string())
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    if let Some(w) = ws {
        sqlx::query("select set_config('app.workspace_id', $1, true)")
            .bind(w)
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    tx
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn app_role_is_restricted() {
    let t = TestDb::new().await;
    let (superuser, bypass): (bool, bool) =
        sqlx::query_as("select rolsuper, rolbypassrls from pg_roles where rolname = current_user")
            .fetch_one(&t.db.pool)
            .await
            .unwrap();
    assert!(
        !superuser && !bypass,
        "tc_app must not be superuser or bypass RLS"
    );
    let owned: i64 = sqlx::query_scalar(
        "select count(*) from pg_tables where schemaname = 'public' and tableowner = current_user",
    )
    .fetch_one(&t.db.pool)
    .await
    .unwrap();
    assert_eq!(
        owned, 0,
        "tc_app must not own tables (owners could bypass non-forced RLS)"
    );
    let forced: i64 = sqlx::query_scalar(
        "select count(*) from pg_class where relname in ('workspaces','workspace_members','boards','lists','cards')
         and relrowsecurity and relforcerowsecurity",
    )
    .fetch_one(&t.db.pool)
    .await
    .unwrap();
    assert_eq!(forced, 5);
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn rls_isolates_workspaces() {
    let t = TestDb::new().await;
    let a = fixture(&t.db, "a@example.com").await;
    let a_card = add_card(&t.db, &a, a.list, "Secret A").await;
    let b = fixture(&t.db, "b@example.com").await;

    // Application layer: B cannot open A's workspace.
    assert!(matches!(
        t.db.begin_workspace(b.user, a.ws).await,
        Err(StoreError::NotFound)
    ));
    // B only sees B's workspace in the switcher.
    let b_ws: Vec<Uuid> =
        t.db.list_workspaces(b.user)
            .await
            .unwrap()
            .into_iter()
            .map(|w| w.id)
            .collect();
    assert_eq!(b_ws, vec![b.ws]);

    // Database layer, as tc_app inside B's context, deliberately querying A's ids.
    let mut tx = raw_tx(&t.db, Some(b.user), Some(&b.ws.to_string())).await;
    for table in ["boards", "lists", "cards"] {
        let n: i64 = sqlx::query_scalar(&format!(
            "select count(*) from {table} where workspace_id = $1"
        ))
        .bind(a.ws)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
        assert_eq!(n, 0, "{table} leaked across workspaces");
    }
    let ws_rows: i64 = sqlx::query_scalar("select count(*) from workspaces where id = $1")
        .bind(a.ws)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(ws_rows, 0);
    let updated = sqlx::query("update cards set title = 'pwned' where id = $1")
        .bind(a_card)
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(updated.rows_affected(), 0);
    let err = sqlx::query(
        "insert into cards (id, workspace_id, board_id, list_id, title, position, created_by) values ($1,$2,$3,$4,'x','V',$5)",
    )
    .bind(Uuid::now_v7())
    .bind(a.ws)
    .bind(a.board)
    .bind(a.list)
    .bind(b.user)
    .execute(&mut *tx)
    .await
    .unwrap_err();
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("42501"),
        "insert into another workspace must violate RLS"
    );
    drop(tx);

    // A's card is untouched.
    let order = list_order(&t.db, &a, a.list).await;
    assert_eq!(order.len(), 1);
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn missing_or_invalid_context_fails_closed() {
    let t = TestDb::new().await;
    let a = fixture(&t.db, "a@example.com").await;
    add_card(&t.db, &a, a.list, "Card").await;

    let mut tx = raw_tx(&t.db, None, None).await;
    for table in [
        "workspaces",
        "workspace_members",
        "boards",
        "lists",
        "cards",
        "board_favorites",
        "board_members",
        "workspace_invitations",
        "card_assignees",
        "labels",
        "card_labels",
        "checklists",
        "checklist_items",
        "attachments",
        "comments",
        "card_watchers",
        "list_watchers",
        "activities",
        "notifications",
        "saved_filters",
        "board_visits",
        "custom_fields",
        "card_field_values",
        "templates",
        "board_extensions",
        "workspace_extensions",
        "card_votes",
        "time_entries",
        "card_dependencies",
        "workspace_logos",
        "automations",
        "automation_runs",
        "jobs",
    ] {
        let n: i64 = sqlx::query_scalar(&format!("select count(*) from {table}"))
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        assert_eq!(n, 0, "{table} visible without tenant context");
    }
    drop(tx);

    // A user context alone exposes only the user's memberships, never board data.
    let mut tx = raw_tx(&t.db, Some(a.user), None).await;
    let cards: i64 = sqlx::query_scalar("select count(*) from cards")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(cards, 0);
    drop(tx);

    // A malformed context is an error, not a silent match.
    let mut tx = raw_tx(&t.db, Some(a.user), Some("not-a-uuid")).await;
    let err = sqlx::query_scalar::<_, i64>("select count(*) from cards")
        .fetch_one(&mut *tx)
        .await
        .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("22P02"));
    // Give the connection back before the database is dropped.
    drop(tx);
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn operations_without_policy_or_grant_are_denied() {
    let t = TestDb::new().await;
    let a = fixture(&t.db, "a@example.com").await;
    let mut tx = raw_tx(&t.db, Some(a.user), Some(&a.ws.to_string())).await;
    let err = sqlx::query("delete from cards")
        .execute(&mut *tx)
        .await
        .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"));
    drop(tx);
    // No DELETE grant on invitations (they are revoked, never deleted).
    let mut tx = raw_tx(&t.db, Some(a.user), Some(&a.ws.to_string())).await;
    let err = sqlx::query("delete from workspace_invitations")
        .execute(&mut *tx)
        .await
        .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"));
    drop(tx);
    // Since Phase 1C owners may change roles, but the database still refuses to
    // leave a workspace without an owner (trigger, SQLSTATE TC001).
    let mut tx = raw_tx(&t.db, Some(a.user), Some(&a.ws.to_string())).await;
    let err = sqlx::query("update workspace_members set role = 'viewer'")
        .execute(&mut *tx)
        .await
        .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("TC001"));
    drop(tx);
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn pooled_connections_do_not_leak_tenant_context() {
    // One connection: every transaction below reuses the same backend session.
    let t = TestDb::with_pool_size(1).await;
    let a = fixture(&t.db, "a@example.com").await;
    add_card(&t.db, &a, a.list, "Card").await;

    let pid_before: i32 = sqlx::query_scalar("select pg_backend_pid()")
        .fetch_one(&t.db.pool)
        .await
        .unwrap();

    // Committed tenant transaction...
    let mut ws = t.db.begin_workspace(a.user, a.ws).await.unwrap();
    assert_eq!(ws.board_detail(a.board).await.unwrap().cards.len(), 1);
    ws.commit().await.unwrap();
    // ...and one that is rolled back (dropped).
    let ws = t.db.begin_workspace(a.user, a.ws).await.unwrap();
    drop(ws);

    let pid_after: i32 = sqlx::query_scalar("select pg_backend_pid()")
        .fetch_one(&t.db.pool)
        .await
        .unwrap();
    assert_eq!(
        pid_before, pid_after,
        "test must reuse the same pooled connection"
    );
    let (user_ctx, ws_ctx): (Option<String>, Option<String>) = sqlx::query_as(
        "select nullif(current_setting('app.user_id', true), ''), nullif(current_setting('app.workspace_id', true), '')",
    )
    .fetch_one(&t.db.pool)
    .await
    .unwrap();
    assert_eq!(
        (user_ctx, ws_ctx),
        (None, None),
        "context must not survive the transaction"
    );
    let visible: i64 = sqlx::query_scalar("select count(*) from cards")
        .fetch_one(&t.db.pool)
        .await
        .unwrap();
    assert_eq!(visible, 0);
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn cross_tenant_and_cross_board_relationships_are_rejected() {
    let t = TestDb::new().await;
    let a = fixture(&t.db, "a@example.com").await;
    let b = fixture(&t.db, "b@example.com").await;
    let b_card = add_card(&t.db, &b, b.list, "B card").await;
    // A second board in B's workspace.
    let mut tx = t.db.begin_workspace(b.user, b.ws).await.unwrap();
    let b_board2 = tx.create_board("Other", "", "indigo").await.unwrap().id;
    let b_list2 = tx.create_list(b_board2, "Elsewhere").await.unwrap().id;
    tx.commit().await.unwrap();

    let ctx = b.ws.to_string();
    // List in B's workspace pointing at A's board.
    let mut tx = raw_tx(&t.db, Some(b.user), Some(&ctx)).await;
    let err = sqlx::query(
        "insert into lists (id, workspace_id, board_id, title, position, created_by) values ($1,$2,$3,'x','V',$4)",
    )
    .bind(Uuid::now_v7())
    .bind(b.ws)
    .bind(a.board)
    .bind(b.user)
    .execute(&mut *tx)
    .await
    .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("23503"));
    drop(tx);

    // Card on B's board pointing at A's list.
    let mut tx = raw_tx(&t.db, Some(b.user), Some(&ctx)).await;
    let err = sqlx::query(
        "insert into cards (id, workspace_id, board_id, list_id, title, position, created_by) values ($1,$2,$3,$4,'x','V',$5)",
    )
    .bind(Uuid::now_v7())
    .bind(b.ws)
    .bind(b.board)
    .bind(a.list)
    .bind(b.user)
    .execute(&mut *tx)
    .await
    .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("23503"));
    drop(tx);

    // Moving a card into a list of another board in the same workspace.
    let mut tx = raw_tx(&t.db, Some(b.user), Some(&ctx)).await;
    let err = sqlx::query("update cards set list_id = $1 where id = $2")
        .bind(b_list2)
        .bind(b_card)
        .execute(&mut *tx)
        .await
        .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("23503"));
    drop(tx);

    // The repository refuses the same move with NotFound.
    let mut ws = t.db.begin_workspace(b.user, b.ws).await.unwrap();
    let res = ws
        .move_card(
            b.board,
            b_card,
            MoveTarget {
                to_list_id: b_list2,
                prev_card_id: None,
                next_card_id: None,
            },
        )
        .await;
    assert!(matches!(res, Err(StoreError::NotFound)));
    drop(ws);
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn first_administrator_is_created_once_under_concurrency() {
    let t = TestDb::new().await;
    let mut handles = Vec::new();
    for i in 0..12 {
        let db = t.db.clone();
        handles.push(tokio::spawn(async move {
            let email = format!("user{i}@example.com");
            db.register_user(NewUser {
                email: &email,
                display_name: "U",
                password_hash: "$argon2id$x",
            })
            .await
        }));
    }
    let mut admins = 0;
    let mut closed = 0;
    for h in handles {
        match h.await.unwrap() {
            Ok(u) => {
                assert!(u.is_instance_admin);
                admins += 1;
            }
            Err(StoreError::RegistrationClosed) => closed += 1,
            Err(e) => panic!("unexpected error {e}"),
        }
    }
    assert_eq!((admins, closed), (1, 11));
    let state = t.db.instance_state().await.unwrap();
    assert!(state.initialized && !state.open_registration);
    let count: i64 = sqlx::query_scalar("select count(*) from users")
        .fetch_one(&t.db.pool)
        .await
        .unwrap();
    assert_eq!(count, 1);
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn registration_policy_is_enforced() {
    let t = TestDb::new().await;
    let new = |e: &'static str| NewUser {
        email: e,
        display_name: "U",
        password_hash: "$argon2id$x",
    };
    let admin = t.db.register_user(new("admin@example.com")).await.unwrap();
    assert!(admin.is_instance_admin);
    assert!(matches!(
        t.db.register_user(new("second@example.com")).await,
        Err(StoreError::RegistrationClosed)
    ));
    t.db.set_open_registration(true).await.unwrap();
    let second = t.db.register_user(new("second@example.com")).await.unwrap();
    assert!(!second.is_instance_admin);
    assert!(matches!(
        t.db.register_user(new("SECOND@example.com")).await,
        Err(StoreError::Conflict("email_taken"))
    ));
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_moves_into_the_same_gap_keep_a_total_order() {
    let t = TestDb::with_pool_size(16).await;
    let f = fixture(&t.db, "a@example.com").await;
    let first = add_card(&t.db, &f, f.list, "first").await;
    let last = add_card(&t.db, &f, f.list, "last").await;
    let source = add_list(&t.db, &f, "Source").await;
    let mut movers = Vec::new();
    for i in 0..24 {
        movers.push(add_card(&t.db, &f, source, &format!("m{i}")).await);
    }
    let mut handles = Vec::new();
    for card in movers.clone() {
        let db = t.db.clone();
        let (user, ws, board, list) = (f.user, f.ws, f.board, f.list);
        handles.push(tokio::spawn(async move {
            let mut tx = db.begin_workspace(user, ws).await?;
            let moved = tx
                .move_card(
                    board,
                    card,
                    MoveTarget {
                        to_list_id: list,
                        prev_card_id: Some(first),
                        next_card_id: Some(last),
                    },
                )
                .await?;
            tx.commit().await?;
            Ok::<_, StoreError>(moved)
        }));
    }
    for h in handles {
        h.await.unwrap().expect("every concurrent move succeeds");
    }
    let order = list_order(&t.db, &f, f.list).await;
    assert_eq!(order.len(), 26);
    assert_eq!(order.first().unwrap().0, first);
    assert_eq!(order.last().unwrap().0, last);
    let positions: Vec<&String> = order.iter().map(|(_, p)| p).collect();
    assert!(
        positions.windows(2).all(|w| w[0] < w[1]),
        "positions strictly ascending"
    );
    let ids: HashSet<Uuid> = order.iter().map(|(id, _)| *id).collect();
    assert!(movers.iter().all(|m| ids.contains(m)));
    assert!(list_order(&t.db, &f, source).await.is_empty());
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_appends_get_unique_positions() {
    let t = TestDb::with_pool_size(16).await;
    let f = fixture(&t.db, "a@example.com").await;
    let mut handles = Vec::new();
    for i in 0..40 {
        let db = t.db.clone();
        let (user, ws, board, list) = (f.user, f.ws, f.board, f.list);
        handles.push(tokio::spawn(async move {
            let mut tx = db.begin_workspace(user, ws).await?;
            let c = tx.create_card(board, list, &format!("c{i}")).await?;
            tx.commit().await?;
            Ok::<_, StoreError>(c)
        }));
    }
    for h in handles {
        h.await.unwrap().expect("append succeeds");
    }
    let order = list_order(&t.db, &f, f.list).await;
    assert_eq!(order.len(), 40);
    let unique: HashSet<&String> = order.iter().map(|(_, p)| p).collect();
    assert_eq!(unique.len(), 40);
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_moves_between_lists_do_not_deadlock_or_lose_cards() {
    let t = TestDb::with_pool_size(16).await;
    let f = fixture(&t.db, "a@example.com").await;
    let other = add_list(&t.db, &f, "Doing").await;
    let mut cards = Vec::new();
    for i in 0..10 {
        cards.push(add_card(&t.db, &f, f.list, &format!("a{i}")).await);
        cards.push(add_card(&t.db, &f, other, &format!("b{i}")).await);
    }
    let mut handles = Vec::new();
    for (i, card) in cards.iter().copied().enumerate() {
        for round in 0..3 {
            let db = t.db.clone();
            let (user, ws, board) = (f.user, f.ws, f.board);
            let target = if (i + round) % 2 == 0 { other } else { f.list };
            handles.push(tokio::spawn(async move {
                let mut tx = db.begin_workspace(user, ws).await?;
                tx.move_card(
                    board,
                    card,
                    MoveTarget {
                        to_list_id: target,
                        prev_card_id: None,
                        next_card_id: None,
                    },
                )
                .await?;
                tx.commit().await?;
                Ok::<_, StoreError>(())
            }));
        }
    }
    for h in handles {
        match h.await.unwrap() {
            Ok(()) | Err(StoreError::Conflict(_)) => {}
            Err(e) => panic!("unexpected error (deadlock?): {e} / {:?}", e.sqlstate()),
        }
    }
    let a = list_order(&t.db, &f, f.list).await;
    let b = list_order(&t.db, &f, other).await;
    assert_eq!(a.len() + b.len(), 20, "no card lost or duplicated");
    for l in [&a, &b] {
        assert!(l.windows(2).all(|w| w[0].1 < w[1].1));
    }
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn rebalancing_preserves_order_and_shortens_keys() {
    let t = TestDb::new().await;
    let f = fixture(&t.db, "a@example.com").await;
    let mut cards = Vec::new();
    for i in 0..5 {
        cards.push(add_card(&t.db, &f, f.list, &format!("c{i}")).await);
    }
    // Repeatedly move the last card to the very top: keys at the front grow until
    // the automatic rebalance kicks in.
    for _ in 0..160 {
        let order = list_order(&t.db, &f, f.list).await;
        let (last, _) = order.last().unwrap().clone();
        let (top, _) = order.first().unwrap().clone();
        let mut tx = t.db.begin_workspace(f.user, f.ws).await.unwrap();
        tx.move_card(
            f.board,
            last,
            MoveTarget {
                to_list_id: f.list,
                prev_card_id: None,
                next_card_id: Some(top),
            },
        )
        .await
        .unwrap();
        tx.commit().await.unwrap();
        let after = list_order(&t.db, &f, f.list).await;
        assert_eq!(after.first().unwrap().0, last);
        assert!(after.windows(2).all(|w| w[0].1 < w[1].1));
        assert!(after
            .iter()
            .all(|(_, p)| p.len() <= tc_core::position::REBALANCE_THRESHOLD + 1));
    }
    let before: Vec<Uuid> = list_order(&t.db, &f, f.list)
        .await
        .into_iter()
        .map(|(id, _)| id)
        .collect();
    let mut tx = t.db.begin_workspace(f.user, f.ws).await.unwrap();
    tx.lock_and_rebalance_cards(f.list).await.unwrap();
    tx.commit().await.unwrap();
    let after = list_order(&t.db, &f, f.list).await;
    assert_eq!(after.iter().map(|(id, _)| *id).collect::<Vec<_>>(), before);
    assert!(after.iter().all(|(_, p)| p.len() <= 2));
    t.cleanup().await;
}
