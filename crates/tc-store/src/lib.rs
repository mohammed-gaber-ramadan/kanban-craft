//! Kanban Craft persistence layer.
//!
//! * [`Db`] owns the connection pool of the restricted `tc_app` role.
//! * Every tenant operation runs inside a transaction opened by
//!   [`Db::begin_user`] or [`Db::begin_workspace`], which set the tenant context
//!   with `set_config(..., true)` (transaction-local, ADR-0006). The workspace
//!   context is only established after the caller's membership is verified.
//! * Migrations run with the schema-owner role through [`migrate`].

pub mod accounts;
pub mod agents;
pub mod ai;
pub mod ai_system;
pub mod approvals;
pub mod automation;
pub mod backups;
pub mod boards;
pub mod branding;
pub mod card_import;
pub mod cards;
pub mod collab;
pub mod copies;
pub mod error;
pub mod export;
pub mod extensions;
pub mod fields;
pub mod identity;
pub mod import;
pub mod list_ops;
pub mod members;
pub mod oauth;
pub mod overview;
pub mod productivity;
pub mod relations;
pub mod repeat;
pub mod retention;
pub mod security;
pub mod templates;
#[cfg(feature = "test-support")]
pub mod testing;
pub mod workspaces;

use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::{PgPool, Postgres, Transaction};
use std::str::FromStr;
use std::time::Duration;
use tc_core::WorkspaceRole;
use uuid::Uuid;

pub use error::StoreError;

pub type Tx = Transaction<'static, Postgres>;

pub static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("../../migrations");

#[derive(Clone)]
pub struct Db {
    pub pool: PgPool,
}

/// An open transaction with an established, membership-checked workspace context.
pub struct WorkspaceTx {
    pub tx: Tx,
    pub workspace_id: Uuid,
    pub user_id: Uuid,
    pub role: WorkspaceRole,
    /// Archived workspaces are read-only (enforced here and by RLS).
    pub archived: bool,
    /// People notified during this transaction (for real-time pushes after commit).
    pub notified: Vec<Uuid>,
}

impl WorkspaceTx {
    /// Fails with [`StoreError::ReadOnly`] when the workspace is archived.
    pub fn require_writable(&self) -> Result<(), StoreError> {
        if self.archived {
            Err(StoreError::ReadOnly)
        } else {
            Ok(())
        }
    }
}

impl Db {
    pub async fn connect(url: &str, max_connections: u32) -> Result<Self, StoreError> {
        let options = PgConnectOptions::from_str(url)?.application_name("kanban-craft");
        let pool = PgPoolOptions::new()
            .max_connections(max_connections)
            .acquire_timeout(Duration::from_secs(5))
            .connect_with(options)
            .await?;
        Ok(Self { pool })
    }

    pub fn from_pool(pool: PgPool) -> Self {
        Self { pool }
    }

    /// Plain transaction without tenant context (identity tables only).
    pub async fn begin(&self) -> Result<Tx, StoreError> {
        Ok(self.pool.begin().await?)
    }

    /// Transaction in user context: the user's own memberships are visible.
    pub async fn begin_user(&self, user_id: Uuid) -> Result<Tx, StoreError> {
        let mut tx = self.pool.begin().await?;
        sqlx::query("select set_config('app.user_id', $1, true)")
            .bind(user_id.to_string())
            .execute(&mut *tx)
            .await?;
        Ok(tx)
    }

    /// Verifies that `user_id` belongs to `workspace_id` *before* establishing the
    /// workspace context. A non-member gets [`StoreError::NotFound`],
    /// indistinguishable from a missing workspace. Archived workspaces can be
    /// opened (read-only); see [`WorkspaceTx::require_writable`].
    pub async fn begin_workspace(
        &self,
        user_id: Uuid,
        workspace_id: Uuid,
    ) -> Result<WorkspaceTx, StoreError> {
        let tx = self.pool.begin().await?;
        enter_workspace(tx, user_id, workspace_id).await
    }

    pub async fn ping(&self) -> Result<(), StoreError> {
        sqlx::query("select 1").execute(&self.pool).await?;
        Ok(())
    }

    /// Whether every embedded migration has been applied successfully.
    pub async fn migrations_applied(&self) -> Result<bool, StoreError> {
        let applied: i64 =
            sqlx::query_scalar("select count(*) from _sqlx_migrations where success")
                .fetch_one(&self.pool)
                .await?;
        Ok(applied as usize >= MIGRATOR.iter().count())
    }
}

tokio::task_local! {
    /// The AI client the current request comes through, for the history. Set by
    /// the server around such a request; nothing on the website has one.
    pub static VIA: String;
}

/// Sets the tenant context of a new transaction, membership checked first.
async fn enter_workspace(
    mut tx: Tx,
    user_id: Uuid,
    workspace_id: Uuid,
) -> Result<WorkspaceTx, StoreError> {
    sqlx::query("select set_config('app.user_id', $1, true)")
        .bind(user_id.to_string())
        .execute(&mut *tx)
        .await?;
    let row: Option<(String, bool)> = sqlx::query_as(
        "select m.role, w.archived_at is not null from workspace_members m
         join workspaces w on w.id = m.workspace_id
         where m.workspace_id = $1 and m.user_id = tc_current_user()",
    )
    .bind(workspace_id)
    .fetch_optional(&mut *tx)
    .await?;
    let (role, archived) = row.ok_or(StoreError::NotFound)?;
    let role = WorkspaceRole::parse(&role).ok_or(StoreError::NotFound)?;
    sqlx::query("select set_config('app.workspace_id', $1, true)")
        .bind(workspace_id.to_string())
        .execute(&mut *tx)
        .await?;
    if let Ok(via) = VIA.try_with(Clone::clone) {
        sqlx::query("select set_config('tc.via', $1, true)")
            .bind(via)
            .execute(&mut *tx)
            .await?;
    }
    Ok(WorkspaceTx {
        tx,
        workspace_id,
        user_id,
        role,
        archived,
        notified: Vec::new(),
    })
}

/// Applies pending migrations using the schema-owner connection string.
pub async fn migrate(owner_url: &str) -> Result<(), StoreError> {
    let pool = PgPoolOptions::new()
        .max_connections(1)
        .connect(owner_url)
        .await?;
    MIGRATOR.run(&pool).await?;
    pool.close().await;
    Ok(())
}
