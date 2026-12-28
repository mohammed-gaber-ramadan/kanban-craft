//! Test support (feature `test-support`): each test gets its own throwaway
//! PostgreSQL database, migrated by the owner role and accessed through the real
//! restricted `tc_app` role, so RLS is exercised exactly as in production.

use crate::{Db, MIGRATOR};
use sqlx::migrate::Migrator;
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::{ConnectOptions, Connection, PgConnection, PgPool};
use std::borrow::Cow;
use std::str::FromStr;
use uuid::Uuid;

pub struct TestDb {
    /// Pool of the restricted application role.
    pub db: Db,
    /// Pool of the schema owner (for test fixtures only).
    pub owner: PgPool,
    pub name: String,
    maintenance: PgConnectOptions,
    pub app_options: PgConnectOptions,
}

fn load_env() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.env");
    let _ = dotenvy::from_path(root);
}

fn required(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| {
        panic!("{name} is not set. Run scripts\\setup-db.ps1 (it writes .env) before running database tests.")
    })
}

fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Test databases older than this are leftovers (no test runs this long).
const STALE_AFTER_SECS: u64 = 30 * 60;

/// Once per test process: drops throwaway test databases left behind by
/// earlier runs (a drop can fail while PostgreSQL still holds a session on a
/// fresh database). Only `tc_test_<time>_<id>` names older than 30 minutes are
/// touched, and a database still in use by the application role can't be
/// dropped by the owner role anyway, so a running test is never disturbed.
async fn sweep_stale_databases(admin: &mut PgConnection) {
    static SWEPT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if SWEPT.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    let names: Vec<String> = sqlx::query_scalar(
        "select datname::text from pg_database where datname like 'tc\\_test\\_%' and not datistemplate",
    )
    .fetch_all(&mut *admin)
    .await
    .unwrap_or_default();
    let now = unix_now();
    // TC_TEST_SWEEP_AFTER_SECS shortens the age limit (to verify the sweep).
    let stale_after = std::env::var("TC_TEST_SWEEP_AFTER_SECS")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .map_or(STALE_AFTER_SECS, |v| v.max(60));
    for name in names {
        let Some(created) = stale_test_database(&name) else {
            continue;
        };
        if now.saturating_sub(created) > stale_after {
            let _ = sqlx::query(&format!("drop database if exists \"{name}\" with (force)"))
                .execute(&mut *admin)
                .await;
        }
    }
}

/// The creation time of a database named by [`TestDb`] (`tc_test_<secs>_<32 hex>`).
fn stale_test_database(name: &str) -> Option<u64> {
    let rest = name.strip_prefix("tc_test_")?;
    let (secs, id) = rest.split_once('_')?;
    if id.len() != 32 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    secs.parse().ok()
}

/// A migrator holding only the first `n` embedded migrations.
fn migrator_up_to(n: usize) -> Migrator {
    Migrator {
        migrations: Cow::Owned(MIGRATOR.iter().take(n).cloned().collect()),
        ..Migrator::DEFAULT
    }
}

impl TestDb {
    /// The first person of an installation, written with the columns every
    /// schema version has: `register_user` needs the newest ones. Leaves the
    /// installation as the first registration does: set up, and closed.
    pub async fn first_user(&self, email: &str, display_name: &str) -> uuid::Uuid {
        let id = uuid::Uuid::now_v7();
        let mut tx = self.db.pool.begin().await.expect("begin");
        sqlx::query(
            "insert into users (id, email, display_name, password_hash, is_instance_admin)
             values ($1, $2, $3, '$argon2id$x', true)",
        )
        .bind(id)
        .bind(email)
        .bind(display_name)
        .execute(&mut *tx)
        .await
        .expect("first user");
        sqlx::query(
            "update instance_state set initialized_at = now(), admin_user_id = $1, open_registration = false where id",
        )
        .bind(id)
        .execute(&mut *tx)
        .await
        .expect("set up");
        tx.commit().await.expect("commit");
        id
    }

    pub async fn new() -> Self {
        Self::with_pool_size(8).await
    }

    pub async fn with_pool_size(max_connections: u32) -> Self {
        Self::build(max_connections, None, None).await
    }

    /// A database migrated only up to (and including) migration number `n`,
    /// e.g. `1` for the Phase 1A schema. Call [`TestDb::migrate_all`] to upgrade.
    pub async fn at_migration(n: usize) -> Self {
        Self::build(8, Some(n), None).await
    }

    /// A database with its own locale (`C`, `en_US.UTF-8`), whatever the
    /// server's default is, optionally migrated only up to migration `n`.
    pub async fn with_locale(locale: &str, up_to: Option<usize>) -> Self {
        Self::build(8, up_to, Some(locale)).await
    }

    async fn build(max_connections: u32, up_to: Option<usize>, locale: Option<&str>) -> Self {
        load_env();
        let maintenance = PgConnectOptions::from_str(&required("TC_TEST_OWNER_URL"))
            .expect("TC_TEST_OWNER_URL")
            .disable_statement_logging();
        // The name carries its creation time, so later runs can recognise stale ones.
        let name = format!("tc_test_{}_{}", unix_now(), uuid::Uuid::new_v4().simple());
        let mut admin = PgConnection::connect_with(&maintenance)
            .await
            .expect("connect as owner (maintenance)");
        sweep_stale_databases(&mut admin).await;
        // Only template0 can be copied with a different locale.
        let locale = locale.map_or(String::new(), |l| {
            format!(" template template0 encoding 'UTF8' locale '{l}'")
        });
        sqlx::query(&format!("create database \"{name}\"{locale}"))
            .execute(&mut admin)
            .await
            .expect("create test database");
        admin.close().await.ok();

        let owner_opts = maintenance.clone().database(&name);
        let owner = PgPoolOptions::new()
            .max_connections(2)
            .connect_with(owner_opts)
            .await
            .expect("owner pool");
        match up_to {
            Some(n) => migrator_up_to(n)
                .run(&owner)
                .await
                .expect("partial migrations"),
            None => MIGRATOR.run(&owner).await.expect("migrations"),
        }

        let app_options = maintenance
            .clone()
            .database(&name)
            .username(&std::env::var("TC_TEST_APP_USER").unwrap_or_else(|_| "tc_app".into()))
            .password(&required("TC_TEST_APP_PASSWORD"));
        let pool = PgPoolOptions::new()
            .max_connections(max_connections)
            .connect_with(app_options.clone())
            .await
            .expect("app pool");
        Self {
            db: Db::from_pool(pool),
            owner,
            name,
            maintenance,
            app_options,
        }
    }

    /// Applies every remaining embedded migration (an upgrade).
    pub async fn migrate_all(&self) {
        MIGRATOR.run(&self.owner).await.expect("upgrade migrations");
    }

    /// Test fixture: adds `user_id` to a workspace with `role`. The application
    /// cannot do this yet (membership management is I3), so the schema owner
    /// briefly lifts the forced RLS on `workspace_members` inside one transaction.
    pub async fn add_member(&self, workspace_id: Uuid, user_id: Uuid, role: &str) {
        let mut tx = self.owner.begin().await.expect("owner tx");
        sqlx::query("alter table workspace_members no force row level security")
            .execute(&mut *tx)
            .await
            .expect("no force");
        sqlx::query(
            "insert into workspace_members (workspace_id, user_id, role) values ($1, $2, $3)",
        )
        .bind(workspace_id)
        .bind(user_id)
        .bind(role)
        .execute(&mut *tx)
        .await
        .expect("insert member");
        sqlx::query("alter table workspace_members force row level security")
            .execute(&mut *tx)
            .await
            .expect("force");
        tx.commit().await.expect("commit");
    }

    /// Test fixture: makes every invitation of a workspace expired (one day ago).
    /// Invitations are immutable for the application, so the schema owner briefly
    /// lifts forced RLS and the immutability trigger inside one transaction.
    pub async fn expire_invitations(&self, workspace_id: Uuid) {
        let mut tx = self.owner.begin().await.expect("owner tx");
        for sql in [
            "alter table workspace_invitations no force row level security",
            "alter table workspace_invitations disable trigger workspace_invitations_immutable",
        ] {
            sqlx::query(sql).execute(&mut *tx).await.expect(sql);
        }
        sqlx::query(
            "update workspace_invitations
             set created_at = now() - interval '2 days', expires_at = now() - interval '1 day'
             where workspace_id = $1",
        )
        .bind(workspace_id)
        .execute(&mut *tx)
        .await
        .expect("expire invitations");
        for sql in [
            "alter table workspace_invitations enable trigger workspace_invitations_immutable",
            "alter table workspace_invitations force row level security",
        ] {
            sqlx::query(sql).execute(&mut *tx).await.expect(sql);
        }
        tx.commit().await.expect("commit");
    }

    /// Closes the pools and drops the database.
    ///
    /// An application-role session can outlive the pool for a while; until it
    /// ends, the drop fails (the owner role may not end the application role's
    /// sessions). The drop is retried for a few seconds; a database that still
    /// can't be dropped is reported and removed by the next run's sweep
    /// ([`sweep_stale_databases`]) once it is 30 minutes old.
    pub async fn cleanup(self) {
        self.db.pool.close().await;
        self.owner.close().await;
        let sql = format!("drop database if exists \"{}\" with (force)", self.name);
        let mut last_error = None;
        for attempt in 0..12 {
            if attempt > 0 {
                tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            }
            match PgConnection::connect_with(&self.maintenance).await {
                Ok(mut admin) => {
                    let result = sqlx::query(&sql).execute(&mut admin).await;
                    admin.close().await.ok();
                    match result {
                        Ok(_) => return,
                        Err(e) => last_error = Some(e.to_string()),
                    }
                }
                Err(e) => last_error = Some(e.to_string()),
            }
        }
        eprintln!(
            "warning: test database {} of {:?} could not be dropped yet (a later run removes it): {}",
            self.name,
            std::thread::current().name(),
            last_error.unwrap_or_default()
        );
    }
}

#[cfg(test)]
mod tests {
    use super::stale_test_database;

    #[test]
    fn only_harness_names_are_recognised() {
        let id = "0123456789abcdef0123456789abcdef";
        assert_eq!(
            stale_test_database(&format!("tc_test_1700000000_{id}")),
            Some(1_700_000_000)
        );
        assert_eq!(stale_test_database(&format!("tc_test_{id}")), None);
        assert_eq!(stale_test_database("kanban_craft"), None);
        assert_eq!(stale_test_database("tc_test_12_short"), None);
    }
}
