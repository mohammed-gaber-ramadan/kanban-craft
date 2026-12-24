//! Workspaces: the collaboration, authorisation and isolation boundary.

use crate::{Db, StoreError, WorkspaceTx};
use serde::Serialize;
use sqlx::FromRow;
use time::OffsetDateTime;
use uuid::Uuid;

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct WorkspaceSummary {
    pub id: Uuid,
    pub name: String,
    pub description: String,
    pub role: String,
    pub archived: bool,
    pub version: i32,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    /// Workspace branding (v0.3.0): colours, navigation style, icon.
    pub theme: sqlx::types::Json<serde_json::Value>,
    /// Changes when the logo changes; `None` without a logo.
    pub logo_version: Option<i64>,
}

/// Fields of a workspace edit; `None` leaves a field unchanged.
#[derive(Debug, Default)]
pub struct WorkspaceChanges {
    pub name: Option<String>,
    pub description: Option<String>,
}

const BASE_COLUMNS: &str =
    "w.id, w.name, w.description, m.role, w.archived_at is not null as archived, w.version, w.created_at";

const SUMMARY_COLUMNS: &str =
    "w.id, w.name, w.description, m.role, w.archived_at is not null as archived, w.version, w.created_at, w.theme,
     (select (extract(epoch from l.updated_at) * 1000)::bigint from workspace_logos l where l.workspace_id = w.id) as logo_version";

impl Db {
    /// Workspaces the user belongs to, active ones first (user context; RLS
    /// limits rows to the caller's own memberships).
    pub async fn list_workspaces(
        &self,
        user_id: Uuid,
    ) -> Result<Vec<WorkspaceSummary>, StoreError> {
        let mut tx = self.begin_user(user_id).await?;
        let rows = sqlx::query_as::<_, WorkspaceSummary>(&format!(
            "select {SUMMARY_COLUMNS}
             from workspace_members m
             join workspaces w on w.id = m.workspace_id
             where m.user_id = tc_current_user()
             order by w.archived_at is not null, w.created_at, w.id"
        ))
        .fetch_all(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(rows)
    }

    /// Creates a workspace owned by `user_id`. Runs in a *creation context*: the
    /// workspace context is set to the new, not-yet-existing id, and the RLS
    /// policies only allow inserting that workspace (created by the caller) and
    /// the caller's own owner membership.
    pub async fn create_workspace(
        &self,
        user_id: Uuid,
        name: &str,
        description: &str,
    ) -> Result<WorkspaceSummary, StoreError> {
        let id = Uuid::now_v7();
        let mut tx = self.begin_user(user_id).await?;
        sqlx::query("select set_config('app.workspace_id', $1, true)")
            .bind(id.to_string())
            .execute(&mut *tx)
            .await?;
        sqlx::query(
            "insert into workspaces (id, name, description, created_by) values ($1, $2, $3, $4)",
        )
        .bind(id)
        .bind(name)
        .bind(description)
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner')",
        )
        .bind(id)
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
        // A new workspace has no logo or theme yet (and upgrade tests create
        // workspaces on older schemas), so those come from the row itself.
        let summary = sqlx::query_as::<_, WorkspaceSummary>(&format!(
            "select {BASE_COLUMNS}, coalesce(to_jsonb(w)->'theme', '{{}}') as theme, null::bigint as logo_version
             from workspaces w
             join workspace_members m on m.workspace_id = w.id and m.user_id = tc_current_user()
             where w.id = $1"
        ))
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(summary)
    }
}

impl WorkspaceTx {
    pub async fn workspace(&mut self) -> Result<WorkspaceSummary, StoreError> {
        Ok(sqlx::query_as::<_, WorkspaceSummary>(&format!(
            "select {SUMMARY_COLUMNS} from workspaces w
             join workspace_members m on m.workspace_id = w.id and m.user_id = tc_current_user()
             where w.id = $1"
        ))
        .bind(self.workspace_id)
        .fetch_one(&mut *self.tx)
        .await?)
    }

    /// Optimistic-concurrency edit: fails with `version_conflict` when the
    /// workspace changed since `expected_version` was read.
    pub async fn update_workspace(
        &mut self,
        changes: WorkspaceChanges,
        expected_version: i32,
    ) -> Result<WorkspaceSummary, StoreError> {
        self.require_writable()?;
        let updated = sqlx::query(
            "update workspaces set
                name = coalesce($2, name),
                description = coalesce($3, description),
                version = version + 1,
                updated_at = now()
             where id = $1 and version = $4",
        )
        .bind(self.workspace_id)
        .bind(changes.name)
        .bind(changes.description)
        .bind(expected_version)
        .execute(&mut *self.tx)
        .await?;
        if updated.rows_affected() == 0 {
            return Err(StoreError::Conflict("version_conflict"));
        }
        self.workspace().await
    }

    pub async fn set_workspace_archived(
        &mut self,
        archived: bool,
    ) -> Result<WorkspaceSummary, StoreError> {
        let updated = sqlx::query(
            "update workspaces set
                archived_at = case when $2 then now() else null end,
                version = version + 1,
                updated_at = now()
             where id = $1 and (archived_at is not null) <> $2",
        )
        .bind(self.workspace_id)
        .bind(archived)
        .execute(&mut *self.tx)
        .await?;
        if updated.rows_affected() == 0 {
            return Err(StoreError::Conflict(if archived {
                "already_archived"
            } else {
                "not_archived"
            }));
        }
        self.archived = archived;
        self.workspace().await
    }
}
