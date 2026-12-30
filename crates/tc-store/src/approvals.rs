//! A person's approval for what their AI client wants to do.
//!
//! Like access tokens, approvals belong to an account: every query names the
//! person, and what a client asks also names its token. An approval counts for
//! one exact request (its hash), on things that are still as they were when the
//! person was asked (the state hash), once, and for a short time.

use crate::{Db, StoreError};
use serde::Serialize;
use serde_json::Value;
use sqlx::types::Json;
use sqlx::FromRow;
use time::OffsetDateTime;
use uuid::Uuid;

/// How long a person has to look at it, and the client to carry it out.
pub const MINUTES: i32 = 15;
/// Requests one person can have waiting at a time.
pub const MAX_WAITING: i64 = 20;

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct Approval {
    pub id: Uuid,
    pub client: String,
    pub tool: String,
    #[serde(skip)]
    pub request_hash: Vec<u8>,
    #[serde(skip)]
    pub state_hash: Vec<u8>,
    pub workspace_id: Option<Uuid>,
    pub summary: Json<Value>,
    pub status: String,
    #[serde(skip)]
    pub result: Option<Json<Value>>,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub expires_at: OffsetDateTime,
    pub expired: bool,
}

const COLUMNS: &str = "id, client, tool, request_hash, state_hash, workspace_id, summary, status,
    result, created_at, expires_at, expires_at <= now() as expired";

pub struct NewApproval<'a> {
    pub user_id: Uuid,
    pub token_id: Uuid,
    pub client: &'a str,
    pub tool: &'a str,
    pub request_hash: &'a [u8],
    pub state_hash: &'a [u8],
    pub workspace_id: Option<Uuid>,
    pub summary: &'a Value,
}

impl Db {
    /// Asks the person. The same request, asked again while it waits, is the
    /// same question.
    pub async fn ask_approval(&self, new: NewApproval<'_>) -> Result<Approval, StoreError> {
        let mut tx = self.pool.begin().await?;
        // One person's questions are counted and added one at a time.
        sqlx::query("select 1 from users where id = $1 for update")
            .bind(new.user_id)
            .execute(&mut *tx)
            .await?;
        let open = sqlx::query_as::<_, Approval>(&format!(
            "select {COLUMNS} from agent_approvals
             where user_id = $1 and token_id = $2 and tool = $3 and request_hash = $4
               and state_hash = $5 and status in ('pending', 'approved', 'declined') and expires_at > now()
             order by created_at desc limit 1"
        ))
        .bind(new.user_id)
        .bind(new.token_id)
        .bind(new.tool)
        .bind(new.request_hash)
        .bind(new.state_hash)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some(open) = open {
            tx.commit().await?;
            return Ok(open);
        }
        let waiting: i64 = sqlx::query_scalar(
            "select count(*) from agent_approvals
             where user_id = $1 and status = 'pending' and expires_at > now()",
        )
        .bind(new.user_id)
        .fetch_one(&mut *tx)
        .await?;
        if waiting >= MAX_WAITING {
            return Err(StoreError::Conflict("too_many_approvals"));
        }
        let row = sqlx::query_as::<_, Approval>(&format!(
            "insert into agent_approvals (id, user_id, token_id, client, tool, request_hash, state_hash,
                                          workspace_id, summary, expires_at)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, now() + make_interval(mins => $10))
             returning {COLUMNS}"
        ))
        .bind(Uuid::now_v7())
        .bind(new.user_id)
        .bind(new.token_id)
        .bind(new.client)
        .bind(new.tool)
        .bind(new.request_hash)
        .bind(new.state_hash)
        .bind(new.workspace_id)
        .bind(Json(new.summary))
        .bind(MINUTES)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(row)
    }

    /// What waits for this person, newest first.
    pub async fn waiting_approvals(&self, user_id: Uuid) -> Result<Vec<Approval>, StoreError> {
        Ok(sqlx::query_as::<_, Approval>(&format!(
            "select {COLUMNS} from agent_approvals a
             where user_id = $1 and status = 'pending' and expires_at > now()
               and exists (select 1 from access_tokens t where t.id = a.token_id and t.revoked_at is null)
             order by created_at desc"
        ))
        .bind(user_id)
        .fetch_all(&self.pool)
        .await?)
    }

    pub async fn approval(&self, user_id: Uuid, id: Uuid) -> Result<Approval, StoreError> {
        sqlx::query_as::<_, Approval>(&format!(
            "select {COLUMNS} from agent_approvals where id = $1 and user_id = $2"
        ))
        .bind(id)
        .bind(user_id)
        .fetch_optional(&self.pool)
        .await?
        .ok_or(StoreError::NotFound)
    }

    /// An approval as the client it was given to sees it.
    pub async fn approval_for_token(
        &self,
        user_id: Uuid,
        token_id: Uuid,
        id: Uuid,
    ) -> Result<Approval, StoreError> {
        sqlx::query_as::<_, Approval>(&format!(
            "select {COLUMNS} from agent_approvals where id = $1 and user_id = $2 and token_id = $3"
        ))
        .bind(id)
        .bind(user_id)
        .bind(token_id)
        .fetch_optional(&self.pool)
        .await?
        .ok_or(StoreError::NotFound)
    }

    /// The person's own answer; only once, in time, and while the client is
    /// still connected.
    pub async fn decide_approval(
        &self,
        user_id: Uuid,
        id: Uuid,
        approve: bool,
    ) -> Result<Approval, StoreError> {
        let decided = sqlx::query_as::<_, Approval>(&format!(
            "update agent_approvals a set status = $3, decided_at = now()
             where id = $1 and user_id = $2 and status = 'pending' and expires_at > now()
               and exists (select 1 from access_tokens t where t.id = a.token_id and t.revoked_at is null
                           and (t.expires_at is null or t.expires_at > now()))
             returning {COLUMNS}"
        ))
        .bind(id)
        .bind(user_id)
        .bind(if approve { "approved" } else { "declined" })
        .fetch_optional(&self.pool)
        .await?;
        match decided {
            Some(row) => Ok(row),
            None => {
                let now = self.approval(user_id, id).await?;
                Err(StoreError::Conflict(
                    if now.status == "pending" && now.expired {
                        "approval_expired"
                    } else if now.status == "pending" {
                        "client_disconnected"
                    } else {
                        "already_decided"
                    },
                ))
            }
        }
    }

    /// Takes an approval for carrying it out; `false` when another attempt has
    /// it, or it isn't approved any more.
    pub async fn take_approval(&self, user_id: Uuid, id: Uuid) -> Result<bool, StoreError> {
        let taken = sqlx::query(
            "update agent_approvals set status = 'running', used_at = now()
             where id = $1 and user_id = $2 and status = 'approved' and expires_at > now()",
        )
        .bind(id)
        .bind(user_id)
        .execute(&self.pool)
        .await?;
        Ok(taken.rows_affected() == 1)
    }

    /// Done: a repeat gets this result. `None` changed nothing, so the approval
    /// is still good.
    pub async fn finish_approval(
        &self,
        user_id: Uuid,
        id: Uuid,
        result: Option<&Value>,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "update agent_approvals
             set status = case when $3::jsonb is null then 'approved' else 'used' end, result = $3
             where id = $1 and user_id = $2 and status = 'running'",
        )
        .bind(id)
        .bind(user_id)
        .bind(result.map(Json))
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// What it was about changed: the person has to be asked again.
    pub async fn outdate_approval(&self, user_id: Uuid, id: Uuid) -> Result<(), StoreError> {
        sqlx::query(
            "update agent_approvals set status = 'stale'
             where id = $1 and user_id = $2 and status in ('pending', 'approved', 'running')",
        )
        .bind(id)
        .bind(user_id)
        .execute(&self.pool)
        .await?;
        Ok(())
    }
}
