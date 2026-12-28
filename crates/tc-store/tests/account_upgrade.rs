//! v0.5.0 upgrade (v0.4.0 → v0.5.0): a database at migration 14 keeps every
//! person, session, card and history row; nobody gets a preference, a recovery
//! link or a retention rule they didn't choose; and the new tables are closed.

use tc_store::identity::NewUser;
use tc_store::testing::TestDb;
use uuid::Uuid;

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn upgrade_from_v040_changes_nobody_and_switches_nothing_on() {
    let t = TestDb::at_migration(14).await;
    // As v0.4.0 wrote it: its own columns only.
    let user = Uuid::now_v7();
    sqlx::query("insert into users (id, email, display_name, password_hash, is_instance_admin) values ($1, 'owner@example.com', 'Owner', '$argon2id$x', true)")
        .bind(user)
        .execute(&t.owner)
        .await
        .unwrap();
    sqlx::query(
        "insert into sessions (id, user_id, token_hash, idle_expires_at, absolute_expires_at, user_agent)
         values ($1, $2, $3, now() + interval '1 day', now() + interval '2 days', 'Mozilla/5.0')",
    )
    .bind(Uuid::now_v7())
    .bind(user)
    .bind(vec![7u8; 32])
    .execute(&t.owner)
    .await
    .unwrap();
    let ws =
        t.db.create_workspace(user, "Northwind", "")
            .await
            .unwrap()
            .id;
    let mut tx = t.db.begin_workspace(user, ws).await.unwrap();
    let board = tx.create_board("Roadmap", "", "graphite").await.unwrap().id;
    tx.commit().await.unwrap();

    t.migrate_all().await;

    let row: (
        String,
        bool,
        Option<String>,
        Option<String>,
        Option<String>,
        i64,
    ) = sqlx::query_as(
        "select display_name, is_instance_admin, avatar, format_locale, time_zone,
                (select count(*) from sessions) from users where id = $1",
    )
    .bind(user)
    .fetch_one(&t.owner)
    .await
    .unwrap();
    assert_eq!(row, ("Owner".into(), true, None, None, None, 1));
    let mut tx = t.db.begin_workspace(user, ws).await.unwrap();
    assert_eq!(tx.board_detail(board).await.unwrap().board.title, "Roadmap");
    let policy = tx.retention().await.unwrap();
    assert!(policy.archived_days.is_none() && policy.activity_days.is_none());
    tx.commit().await.unwrap();
    for table in [
        "password_resets",
        "security_events",
        "workspace_retention",
        "retention_runs",
        "removed_files",
        "jobs",
    ] {
        let mut tx = t.owner.begin().await.unwrap();
        sqlx::query("set local application_name = 'tc_system'")
            .execute(&mut *tx)
            .await
            .unwrap();
        let n: i64 = sqlx::query_scalar(&format!("select count(*) from {table}"))
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        assert_eq!(n, 0, "{table} starts empty");
    }
    assert_eq!(t.db.security_log_days().await.unwrap(), 180);
    t.cleanup().await;
}

/// The application's database role, on its own, gets no further than before.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_application_role_cannot_borrow_the_systems_hands() {
    let t = TestDb::new().await;
    let mut ids = Vec::new();
    for email in ["a@example.com", "b@example.com"] {
        let user =
            t.db.register_user(NewUser {
                email,
                display_name: "Person",
                password_hash: "$argon2id$x",
            })
            .await
            .unwrap()
            .id;
        t.db.set_open_registration(true).await.unwrap();
        t.db.create_workspace(user, "Private", "").await.unwrap();
        ids.push(user);
    }
    let mut tx = t.db.pool.begin().await.unwrap();
    sqlx::query("select set_config('application_name', 'tc_system', true), set_config('app.user_id', $1, true)")
        .bind(ids[0].to_string())
        .execute(&mut *tx)
        .await
        .unwrap();
    let seen: i64 = sqlx::query_scalar("select count(*) from workspaces")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(seen, 1, "only their own");
    tx.rollback().await.unwrap();
    for closed in [
        "select count(*) from removed_files",
        "delete from security_events",
        "update security_events set kind = 'sign_in'",
        "delete from workspace_retention",
        "insert into retention_runs (id, workspace_id) select gen_random_uuid(), id from workspaces",
        "select tc_note_removed_file()",
    ] {
        assert!(sqlx::query(closed).execute(&t.db.pool).await.is_err(), "{closed}");
    }
    t.cleanup().await;
}
