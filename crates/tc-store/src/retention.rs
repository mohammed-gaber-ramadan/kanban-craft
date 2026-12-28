//! Retention (FR-PRV-03, ADR-0035): a workspace may delete what was archived,
//! and its activity history, after a time it chooses. Off unless switched on.
//!
//! The rules live in the database (`tc_retention_*`), so the preview people see
//! and the deletion ask the same questions.

use crate::{Db, StoreError, WorkspaceTx};
use serde::Serialize;
use sqlx::FromRow;
use time::OffsetDateTime;
use uuid::Uuid;

#[derive(Debug, Clone, Default, FromRow, Serialize)]
pub struct Policy {
    pub archived_days: Option<i32>,
    pub activity_days: Option<i32>,
    #[serde(with = "time::serde::rfc3339::option")]
    pub updated_at: Option<OffsetDateTime>,
    pub updated_by_name: Option<String>,
    #[serde(with = "time::serde::rfc3339::option")]
    pub next_run_at: Option<OffsetDateTime>,
    #[serde(with = "time::serde::rfc3339::option")]
    pub last_success_at: Option<OffsetDateTime>,
}

#[derive(Debug, FromRow, Serialize)]
pub struct Run {
    pub id: Uuid,
    #[serde(with = "time::serde::rfc3339")]
    pub started_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339::option")]
    pub finished_at: Option<OffsetDateTime>,
    pub status: String,
    pub boards: i32,
    pub lists: i32,
    pub cards: i32,
    pub files: i32,
    pub activities: i32,
    pub error: Option<String>,
}

/// What would be deleted now.
#[derive(Debug, Clone, PartialEq, Eq, FromRow, Serialize)]
pub struct Preview {
    pub boards: i64,
    pub lists: i64,
    /// All of them, also the ones that go with their board or list.
    pub cards: i64,
    /// Of those, cards that were never archived themselves.
    pub active_cards: i64,
    pub files: i64,
    pub file_bytes: i64,
    pub activities: i64,
}

/// One workspace in the administrator's overview.
#[derive(Debug, FromRow, Serialize)]
pub struct Overview {
    pub workspace_id: Uuid,
    pub workspace_name: String,
    pub archived: bool,
    pub archived_days: Option<i32>,
    pub activity_days: Option<i32>,
    #[serde(with = "time::serde::rfc3339::option")]
    pub next_run_at: Option<OffsetDateTime>,
    #[serde(with = "time::serde::rfc3339::option")]
    pub last_success_at: Option<OffsetDateTime>,
    pub boards: i64,
    pub lists: i64,
    pub cards: i64,
    pub files: i64,
    pub activities: i64,
}

/// A file that belongs in the data folder.
#[derive(Debug, FromRow)]
pub struct AttachmentFile {
    pub attachment_id: Uuid,
    pub workspace_id: Uuid,
    pub size_bytes: Option<i64>,
    pub sha256: Option<String>,
}

impl WorkspaceTx {
    pub async fn retention(&mut self) -> Result<Policy, StoreError> {
        Ok(sqlx::query_as::<_, Policy>(
            "select r.archived_days, r.activity_days, r.updated_at, u.display_name as updated_by_name,
                    r.next_run_at, r.last_success_at
             from workspace_retention r left join users u on u.id = r.updated_by
             where r.workspace_id = $1",
        )
        .bind(self.workspace_id)
        .fetch_optional(&mut *self.tx)
        .await?
        .unwrap_or_default())
    }

    pub async fn retention_runs(&mut self, limit: i64) -> Result<Vec<Run>, StoreError> {
        Ok(sqlx::query_as::<_, Run>(
            "select id, started_at, finished_at, status, boards, lists, cards, files, activities, error
             from retention_runs where workspace_id = $1 order by started_at desc, id limit $2",
        )
        .bind(self.workspace_id)
        .bind(limit)
        .fetch_all(&mut *self.tx)
        .await?)
    }

    pub async fn retention_preview(
        &mut self,
        archived_days: Option<i32>,
        activity_days: Option<i32>,
    ) -> Result<Preview, StoreError> {
        Ok(
            sqlx::query_as::<_, Preview>("select * from tc_retention_preview($1, $2, $3)")
                .bind(self.workspace_id)
                .bind(archived_days)
                .bind(activity_days)
                .fetch_one(&mut *self.tx)
                .await?,
        )
    }

    /// Saves the choice. Whenever something would be deleted sooner than before,
    /// the next run waits a day.
    pub async fn set_retention(
        &mut self,
        archived_days: Option<i32>,
        activity_days: Option<i32>,
    ) -> Result<Policy, StoreError> {
        self.require_writable()?;
        sqlx::query(
            "insert into workspace_retention as r (workspace_id, archived_days, activity_days, updated_by, next_run_at)
             values ($1, $2, $3, $4, case when $2::int is null and $3::int is null then null else now() + interval '1 day' end)
             on conflict (workspace_id) do update set
                archived_days = excluded.archived_days, activity_days = excluded.activity_days,
                updated_by = excluded.updated_by, updated_at = now(),
                next_run_at = case
                    when excluded.next_run_at is null then null
                    when r.next_run_at is null
                      or excluded.archived_days < coalesce(r.archived_days, 100000)
                      or excluded.activity_days < coalesce(r.activity_days, 100000)
                    then excluded.next_run_at
                    else r.next_run_at end",
        )
        .bind(self.workspace_id)
        .bind(archived_days)
        .bind(activity_days)
        .bind(self.user_id)
        .execute(&mut *self.tx)
        .await?;
        self.retention().await
    }
}

impl Db {
    /// Queues the workspaces whose turn it is; each is queued once.
    pub async fn queue_retention(&self) -> Result<i64, StoreError> {
        Ok(sqlx::query_scalar("select tc_retention_due()")
            .fetch_one(&self.pool)
            .await?)
    }

    pub async fn begin_retention(&self, workspace: Uuid) -> Result<Uuid, StoreError> {
        Ok(sqlx::query_scalar("select tc_retention_begin($1)")
            .bind(workspace)
            .fetch_one(&self.pool)
            .await?)
    }

    /// One small piece of a run; 0 when nothing is left to do.
    pub async fn step_retention(&self, run: Uuid, limit: i32) -> Result<i64, StoreError> {
        Ok(sqlx::query_scalar("select tc_retention_step($1, $2)")
            .bind(run)
            .bind(limit)
            .fetch_one(&self.pool)
            .await?)
    }

    pub async fn end_retention(
        &self,
        run: Uuid,
        error: Option<&str>,
        more: bool,
    ) -> Result<(), StoreError> {
        sqlx::query("select tc_retention_end($1, $2, $3)")
            .bind(run)
            .bind(error)
            .bind(more)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn retention_overview(&self) -> Result<Vec<Overview>, StoreError> {
        Ok(
            sqlx::query_as::<_, Overview>("select * from tc_retention_overview()")
                .fetch_all(&self.pool)
                .await?,
        )
    }

    /// Every uploaded file of the installation, for checking the data folder.
    pub async fn attachment_files(&self) -> Result<Vec<AttachmentFile>, StoreError> {
        Ok(
            sqlx::query_as::<_, AttachmentFile>("select * from tc_attachment_files()")
                .fetch_all(&self.pool)
                .await?,
        )
    }

    /// Files on disk whose attachment is gone: (attachment, workspace).
    pub async fn removed_files(&self, limit: i32) -> Result<Vec<(Uuid, Uuid)>, StoreError> {
        Ok(sqlx::query_as("select * from tc_removed_files($1)")
            .bind(limit)
            .fetch_all(&self.pool)
            .await?)
    }

    pub async fn forget_removed_files(&self, ids: &[Uuid]) -> Result<(), StoreError> {
        sqlx::query("select tc_forget_removed_files($1)")
            .bind(ids)
            .execute(&self.pool)
            .await?;
        Ok(())
    }
}
