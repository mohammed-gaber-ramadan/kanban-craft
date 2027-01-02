//! The AI provider the installation pays for (ADR-0042): what the administrator
//! decided, and what was used. The provider's key is never in the database.
//!
//! Settings are read by the server for everybody and changed only in the
//! context of an administrator, which the database checks as well. Usage is
//! written by two functions: one takes a place under a lock before anything is
//! sent, the other says once what it really cost.

use crate::{Db, StoreError};
use serde::Serialize;
use sqlx::FromRow;
use time::OffsetDateTime;
use uuid::Uuid;

#[derive(Debug, Clone, FromRow)]
pub struct SystemProvider {
    pub enabled: bool,
    pub is_default: bool,
    pub model: String,
    /// Names the sealed file with the key.
    pub credential: Option<Uuid>,
    pub key_hint: Option<String>,
    pub key_set_at: Option<OffsetDateTime>,
    pub verified_at: Option<OffsetDateTime>,
    pub monthly_budget: i64,
    pub requests_per_day: i32,
    pub user_requests_per_day: i32,
    pub concurrent: i32,
    pub max_input_chars: i32,
    pub max_output_tokens: i32,
    pub revision: i32,
}

/// Everything the administrator decides besides the key.
#[derive(Debug, Clone)]
pub struct SystemSettings<'a> {
    pub enabled: bool,
    pub is_default: bool,
    pub model: &'a str,
    pub monthly_budget: i64,
    pub requests_per_day: i32,
    pub user_requests_per_day: i32,
    pub concurrent: i32,
    pub max_input_chars: i32,
    pub max_output_tokens: i32,
    pub workspaces: &'a [Uuid],
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct WorkspaceChoice {
    pub id: Uuid,
    /// `None` for a workspace the administrator isn't in.
    pub name: Option<String>,
    pub members: i64,
    pub allowed: bool,
}

/// This month's use, added up along one dimension.
#[derive(Debug, Clone, FromRow, Serialize)]
pub struct UsageSum {
    #[serde(skip)]
    pub dimension: String,
    pub key: Option<String>,
    pub name: Option<String>,
    pub requests: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cost: i64,
    /// Calls whose cost is the most they can have cost, not what was reported.
    pub unconfirmed: i64,
}

/// One call that is about to be made.
pub struct NewCall<'a> {
    pub id: Uuid,
    pub request: Uuid,
    pub credential: Uuid,
    /// Every workspace it reads from; none for a test.
    pub workspaces: &'a [Uuid],
    pub board: Option<Uuid>,
    pub kind: &'a str,
    pub model: &'a str,
    /// The most it can cost.
    pub cost: i64,
}

/// What a call turned out to be.
pub struct CallResult<'a> {
    pub outcome: &'a str,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cost: i64,
    /// The provider reported it, so it isn't only the most it can have been.
    pub exact: bool,
}

const COLUMNS: &str = "enabled, is_default, model, credential, key_hint, key_set_at, verified_at,
     monthly_budget, requests_per_day, user_requests_per_day, concurrent, max_input_chars,
     max_output_tokens, revision";

impl Db {
    pub async fn system_ai(&self) -> Result<SystemProvider, StoreError> {
        Ok(sqlx::query_as(&format!(
            "select {COLUMNS} from ai_system_provider where provider = 'claude_api'"
        ))
        .fetch_one(&self.pool)
        .await?)
    }

    /// The provider, if this workspace may use it now.
    pub async fn system_ai_for(
        &self,
        workspace: Uuid,
    ) -> Result<Option<SystemProvider>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "select {COLUMNS} from ai_system_provider p
             where provider = 'claude_api' and enabled and credential is not null
               and exists (select 1 from ai_system_workspaces w
                           where w.provider = p.provider and w.workspace_id = $1)"
        ))
        .bind(workspace)
        .fetch_optional(&self.pool)
        .await?)
    }

    /// Which of these workspaces may use the provider now.
    pub async fn system_ai_allowed(&self, among: &[Uuid]) -> Result<Vec<Uuid>, StoreError> {
        Ok(sqlx::query_scalar(
            "select w.workspace_id from ai_system_workspaces w
             join ai_system_provider p on p.provider = w.provider
             where p.provider = 'claude_api' and p.enabled and p.credential is not null
               and w.workspace_id = any($1)",
        )
        .bind(among)
        .fetch_all(&self.pool)
        .await?)
    }

    /// Saves the administrator's decisions; `Conflict` when somebody else saved
    /// in between or there is no key to switch on.
    pub async fn save_system_ai(
        &self,
        admin: Uuid,
        revision: i32,
        s: &SystemSettings<'_>,
    ) -> Result<(), StoreError> {
        let mut tx = self.begin_user(admin).await?;
        // For somebody who isn't an administrator there is no row to lock.
        let now: Option<(i32, bool)> = sqlx::query_as(
            "select revision, credential is not null from ai_system_provider
             where provider = 'claude_api' for update",
        )
        .fetch_optional(&mut *tx)
        .await?;
        match now {
            None => return Err(StoreError::NotFound),
            Some((r, _)) if r != revision => {
                return Err(StoreError::Conflict("ai_settings_changed"))
            }
            Some((_, false)) if s.enabled => return Err(StoreError::Conflict("ai_key_missing")),
            Some(_) => {}
        }
        sqlx::query(
            "update ai_system_provider
             set enabled = $1, is_default = $2, model = $3, monthly_budget = $4, requests_per_day = $5,
                 user_requests_per_day = $6, concurrent = $7, max_input_chars = $8,
                 max_output_tokens = $9, revision = revision + 1, updated_at = now()
             where provider = 'claude_api'",
        )
        .bind(s.enabled)
        .bind(s.is_default)
        .bind(s.model)
        .bind(s.monthly_budget)
        .bind(s.requests_per_day)
        .bind(s.user_requests_per_day)
        .bind(s.concurrent)
        .bind(s.max_input_chars)
        .bind(s.max_output_tokens)
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "delete from ai_system_workspaces where provider = 'claude_api' and workspace_id <> all($1)",
        )
        .bind(s.workspaces)
        .execute(&mut *tx)
        .await?;
        // One that was deleted in the meantime is simply not there any more.
        sqlx::query(
            "insert into ai_system_workspaces (provider, workspace_id)
             select 'claude_api', c.id from tc_ai_workspace_choices() c where c.id = any($1)
             on conflict do nothing",
        )
        .bind(s.workspaces)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Another key is in place, or none: then the provider is switched off, too.
    pub async fn set_system_ai_key(
        &self,
        admin: Uuid,
        key: Option<(Uuid, &str)>,
    ) -> Result<(), StoreError> {
        let mut tx = self.begin_user(admin).await?;
        let n = sqlx::query(
            "update ai_system_provider
             set credential = $1, key_hint = $2,
                 key_set_at = case when $1::uuid is not null then clock_timestamp() end,
                 verified_at = null, enabled = enabled and $1::uuid is not null,
                 revision = revision + 1, updated_at = now()
             where provider = 'claude_api'",
        )
        .bind(key.map(|k| k.0))
        .bind(key.map(|k| k.1))
        .execute(&mut *tx)
        .await?
        .rows_affected();
        if n != 1 {
            return Err(StoreError::NotFound);
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn system_ai_workspaces(
        &self,
        admin: Uuid,
    ) -> Result<Vec<WorkspaceChoice>, StoreError> {
        let mut tx = self.begin_user(admin).await?;
        let rows = sqlx::query_as("select * from tc_ai_workspace_choices()")
            .fetch_all(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(rows)
    }

    pub async fn system_ai_usage(&self, admin: Uuid) -> Result<Vec<UsageSum>, StoreError> {
        let mut tx = self.begin_user(admin).await?;
        let rows = sqlx::query_as("select * from tc_ai_usage_summary()")
            .fetch_all(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(rows)
    }

    pub async fn system_ai_problem(
        &self,
        admin: Uuid,
    ) -> Result<Option<(String, OffsetDateTime)>, StoreError> {
        let mut tx = self.begin_user(admin).await?;
        let row = sqlx::query_as("select * from tc_ai_last_problem()")
            .fetch_optional(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(row)
    }

    /// How many questions this person asked the organization's provider today (UTC).
    pub async fn system_ai_used_today(&self, user: Uuid) -> Result<i64, StoreError> {
        let mut tx = self.begin_user(user).await?;
        let n = sqlx::query_scalar(
            "select count(*) from ai_usage
             where user_id = $1 and at >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC'",
        )
        .bind(user)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(n)
    }

    /// Takes the place for a call; otherwise the code that says why not.
    pub async fn reserve_ai_call(
        &self,
        user: Uuid,
        c: &NewCall<'_>,
    ) -> Result<Result<(), String>, StoreError> {
        let mut tx = self.begin_user(user).await?;
        let said: String =
            sqlx::query_scalar("select tc_reserve_ai_call($1, $2, $3, $4, $5, $6, $7, $8)")
                .bind(c.id)
                .bind(c.request)
                .bind(c.credential)
                .bind(c.workspaces)
                .bind(c.board)
                .bind(c.kind)
                .bind(c.model)
                .bind(c.cost)
                .fetch_one(&mut *tx)
                .await?;
        tx.commit().await?;
        Ok(if said == "ok" { Ok(()) } else { Err(said) })
    }

    /// Replaces the highest cost with what it really was, once.
    pub async fn settle_ai_call(
        &self,
        user: Uuid,
        id: Uuid,
        r: &CallResult<'_>,
    ) -> Result<bool, StoreError> {
        let mut tx = self.begin_user(user).await?;
        let done = sqlx::query_scalar("select tc_settle_ai_call($1, $2, $3, $4, $5, $6)")
            .bind(id)
            .bind(r.outcome)
            .bind(r.input_tokens)
            .bind(r.output_tokens)
            .bind(r.cost)
            .bind(r.exact)
            .fetch_one(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(done)
    }

    pub async fn prune_ai_usage(&self) -> Result<i64, StoreError> {
        Ok(sqlx::query_scalar("select tc_prune_ai_usage()")
            .fetch_one(&self.pool)
            .await?)
    }
}
