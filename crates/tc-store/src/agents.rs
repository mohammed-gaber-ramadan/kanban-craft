//! Phase 1G: what AI clients (MCP) and "My work" need from the store: personal
//! access tokens, requests that are safe to repeat, card lookups across a
//! workspace, deadlines of cards and checklist items, and local time.
//!
//! Tokens and repeatable requests belong to an account, like sessions: every
//! query here names the user (or the token's hash). Everything about cards runs
//! inside a workspace context, so row-level security decides what is visible.

use crate::identity::User;
use crate::productivity::{contains_pattern, prefix_query, WorkCard, WORK_COLUMNS};
use crate::{Db, StoreError, WorkspaceTx};
use serde::Serialize;
use serde_json::Value;
use sqlx::types::Json;
use sqlx::FromRow;
use time::OffsetDateTime;
use uuid::Uuid;

/// Rights a token can carry besides reading.
pub const SCOPES: &[&str] = &["write", "boards", "automation", "delete"];
/// Tokens a person may have at the same time (revoked ones don't count).
pub const MAX_TOKENS: i64 = 25;

/// A token as its owner sees it: never the secret or its hash.
#[derive(Debug, Clone, FromRow, Serialize)]
pub struct AccessToken {
    pub id: Uuid,
    pub name: String,
    pub token_prefix: String,
    pub scopes: Vec<String>,
    pub workspace_ids: Option<Vec<Uuid>>,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339::option")]
    pub expires_at: Option<OffsetDateTime>,
    #[serde(with = "time::serde::rfc3339::option")]
    pub last_used_at: Option<OffsetDateTime>,
    pub last_client: Option<String>,
    /// Signed in with OAuth by this app (its own name for itself).
    pub app: Option<String>,
    #[serde(with = "time::serde::rfc3339::option")]
    pub revoked_at: Option<OffsetDateTime>,
    pub expired: bool,
}

const TOKEN_COLUMNS: &str = "id, name, token_prefix, scopes, workspace_ids, created_at, expires_at,
    last_used_at, last_client, revoked_at, coalesce(expires_at <= now(), false) as expired,
    (select c.name from oauth_clients c where c.id = oauth_client_id) as app";

pub struct NewToken<'a> {
    pub user_id: Uuid,
    pub name: &'a str,
    pub token_hash: &'a [u8],
    pub token_prefix: &'a str,
    pub scopes: &'a [String],
    pub workspace_ids: Option<&'a [Uuid]>,
    pub expires_at: Option<OffsetDateTime>,
}

/// Who is behind a valid token, and what the token allows.
#[derive(Debug, Clone)]
pub struct TokenIdentity {
    pub token_id: Uuid,
    pub token_name: String,
    pub user: User,
    pub scopes: Vec<String>,
    pub workspace_ids: Option<Vec<Uuid>>,
    pub expires_at: Option<OffsetDateTime>,
    /// Connected with OAuth rather than with a copied token.
    pub oauth: bool,
}

impl TokenIdentity {
    pub fn allows(&self, scope: &str) -> bool {
        scope == "read" || self.scopes.iter().any(|s| s == scope)
    }

    pub fn allows_workspace(&self, id: Uuid) -> bool {
        self.workspace_ids
            .as_ref()
            .is_none_or(|ids| ids.contains(&id))
    }
}

/// What happened to a repeatable request the last time it was sent.
#[derive(Debug, Clone)]
pub enum Claim {
    /// Never seen (or its earlier attempt changed nothing): go ahead.
    New,
    /// Finished before: this is its result.
    Done(Value),
    /// Another attempt is still running.
    Running,
    /// An earlier attempt was cut off; what it changed isn't known.
    Interrupted,
    /// The key was used for a different request.
    Mismatch,
}

/// An open checklist item with a person or a deadline, and where it lives.
#[derive(Debug, Clone, FromRow, Serialize)]
pub struct WorkItem {
    pub id: Uuid,
    pub text: String,
    #[serde(with = "time::serde::rfc3339::option")]
    pub due_at: Option<OffsetDateTime>,
    pub assignee_id: Option<Uuid>,
    pub assignee_name: Option<String>,
    pub checklist_id: Uuid,
    pub checklist_title: String,
    pub card_id: Uuid,
    pub card_title: String,
    pub list_title: String,
    pub board_id: Uuid,
    pub board_title: String,
    pub workspace_id: Uuid,
    #[sqlx(default)]
    pub workspace_name: String,
}

const ITEM_COLUMNS: &str = "i.id, i.text, i.due_at, i.assignee_id,
    (select u.display_name from users u where u.id = i.assignee_id) as assignee_name,
    k.id as checklist_id, k.title as checklist_title, c.id as card_id, c.title as card_title,
    l.title as list_title, b.id as board_id, b.title as board_title, i.workspace_id";

const ITEM_FROM: &str = "checklist_items i
    join checklists k on k.id = i.checklist_id
    join cards c on c.id = i.card_id
    join lists l on l.id = c.list_id
    join boards b on b.id = c.board_id";

/// Only what is open: not done, on an active card, list and board.
const ITEM_OPEN: &str = "i.workspace_id = $1 and not i.done and c.archived_at is null
    and l.archived_at is null and b.archived_at is null";

/// Which cards to find; what is `None` doesn't matter.
#[derive(Debug, Clone, Default)]
pub struct CardQuery {
    pub text: Option<String>,
    pub board_id: Option<Uuid>,
    pub list_id: Option<Uuid>,
    /// A label's name (any case) on the card.
    pub label: Option<String>,
    pub assignee: Option<Uuid>,
    pub unassigned: bool,
    pub priority: Option<i16>,
    /// Marked complete, or still open.
    pub completed: Option<bool>,
    pub due_before: Option<OffsetDateTime>,
    pub due_after: Option<OffsetDateTime>,
    pub archived: bool,
}

/// A found card: where it is, who is on it and its dates.
#[derive(Debug, Clone, FromRow, Serialize)]
pub struct FoundCard {
    #[sqlx(flatten)]
    #[serde(flatten)]
    pub card: WorkCard,
    pub archived: bool,
    pub assignees: Json<Value>,
    #[serde(skip)]
    pub total: i64,
}

impl WorkspaceTx {
    /// Open checklist items assigned to the caller (soonest first; at most 500).
    pub async fn my_items(&mut self) -> Result<Vec<WorkItem>, StoreError> {
        Ok(sqlx::query_as::<_, WorkItem>(&format!(
            "select {ITEM_COLUMNS} from {ITEM_FROM}
             where {ITEM_OPEN} and i.assignee_id = tc_current_user()
             order by i.due_at nulls last, c.updated_at desc, i.position limit 500"
        ))
        .bind(self.workspace_id)
        .fetch_all(&mut *self.tx)
        .await?)
    }

    /// Open checklist items with a deadline before `until`, soonest first.
    pub async fn items_due(
        &mut self,
        board_id: Option<Uuid>,
        assignee: Option<Uuid>,
        until: OffsetDateTime,
        limit: i64,
    ) -> Result<Vec<WorkItem>, StoreError> {
        Ok(sqlx::query_as::<_, WorkItem>(&format!(
            "select {ITEM_COLUMNS} from {ITEM_FROM}
             where {ITEM_OPEN} and i.due_at < $2 and ($3::uuid is null or c.board_id = $3)
               and ($4::uuid is null or i.assignee_id = $4)
             order by i.due_at, i.id limit $5"
        ))
        .bind(self.workspace_id)
        .bind(until)
        .bind(board_id)
        .bind(assignee)
        .bind(limit)
        .fetch_all(&mut *self.tx)
        .await?)
    }

    /// One page of the workspace's cards matching `q`, most recently changed
    /// first (soonest deadline first when looking for deadlines), and how many
    /// match altogether.
    pub async fn find_cards(
        &mut self,
        q: &CardQuery,
        limit: i64,
        offset: i64,
    ) -> Result<(Vec<FoundCard>, i64), StoreError> {
        let text = q.text.as_deref().map(str::trim).filter(|t| !t.is_empty());
        let order = if q.due_before.is_some() || q.due_after.is_some() {
            "c.due_at, c.id"
        } else {
            "c.updated_at desc, c.id"
        };
        let rows = sqlx::query_as::<_, FoundCard>(&format!(
            "select {WORK_COLUMNS}, c.archived_at is not null as archived,
                    coalesce((select json_agg(json_build_object('id', u.id, 'name', u.display_name)
                                              order by u.display_name, u.id)
                              from card_assignees ca join users u on u.id = ca.user_id
                              where ca.card_id = c.id), '[]'::json) as assignees,
                    count(*) over () as total
             from cards c
             join lists l on l.id = c.list_id
             join boards b on b.id = c.board_id
             where c.workspace_id = $1 and b.archived_at is null
               and (c.archived_at is not null) = $2 and ($2 or l.archived_at is null)
               and ($3::uuid is null or c.board_id = $3)
               and ($4::uuid is null or c.list_id = $4)
               and ($5::text is null or ($5 <> '' and c.search @@ to_tsquery('simple', $5))
                    or c.title ilike $6 escape '\\' or tc_card_field_text(c.id) ilike $6 escape '\\')
               and ($7::text is null or exists (select 1 from card_labels cl join labels x on x.id = cl.label_id
                                                where cl.card_id = c.id and lower(x.name) = lower($7)))
               and ($8::uuid is null or exists (select 1 from card_assignees ca
                                                where ca.card_id = c.id and ca.user_id = $8))
               and (not $9 or not exists (select 1 from card_assignees ca where ca.card_id = c.id))
               and ($10::smallint is null or c.priority = $10)
               and ($11::bool is null or c.due_complete = $11)
               and ($12::timestamptz is null or c.due_at < $12)
               and ($13::timestamptz is null or c.due_at >= $13)
             order by {order} limit $14 offset $15"
        ))
        .bind(self.workspace_id)
        .bind(q.archived)
        .bind(q.board_id)
        .bind(q.list_id)
        .bind(text.map(prefix_query))
        .bind(text.map(contains_pattern).unwrap_or_default())
        .bind(q.label.as_deref())
        .bind(q.assignee)
        .bind(q.unassigned)
        .bind(q.priority)
        .bind(q.completed)
        .bind(q.due_before)
        .bind(q.due_after)
        .bind(limit)
        .bind(offset)
        .fetch_all(&mut *self.tx)
        .await?;
        let total = rows.first().map_or(0, |r| r.total);
        Ok((rows, total))
    }
}

impl Db {
    // ------------------------------------------------------- access tokens

    pub async fn create_access_token(&self, new: NewToken<'_>) -> Result<AccessToken, StoreError> {
        let mut tx = self.pool.begin().await?;
        // One person's tokens are counted and added one request at a time.
        sqlx::query("select 1 from users where id = $1 for update")
            .bind(new.user_id)
            .execute(&mut *tx)
            .await?;
        let active: i64 = sqlx::query_scalar(
            "select count(*) from access_tokens
             where user_id = $1 and revoked_at is null and (expires_at is null or expires_at > now())",
        )
        .bind(new.user_id)
        .fetch_one(&mut *tx)
        .await?;
        if active >= MAX_TOKENS {
            return Err(StoreError::Conflict("too_many_tokens"));
        }
        let row = sqlx::query_as::<_, AccessToken>(&format!(
            "insert into access_tokens (id, user_id, name, token_hash, token_prefix, scopes, workspace_ids, expires_at)
             values ($1, $2, $3, $4, $5, $6, $7, $8) returning {TOKEN_COLUMNS}"
        ))
        .bind(Uuid::now_v7())
        .bind(new.user_id)
        .bind(new.name)
        .bind(new.token_hash)
        .bind(new.token_prefix)
        .bind(new.scopes)
        .bind(new.workspace_ids)
        .bind(new.expires_at)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(row)
    }

    /// The person's tokens, newest first; revoked and expired ones stay listed
    /// for a while (see [`Db::prune_agent_records`]).
    pub async fn access_tokens(&self, user_id: Uuid) -> Result<Vec<AccessToken>, StoreError> {
        Ok(sqlx::query_as::<_, AccessToken>(&format!(
            "select {TOKEN_COLUMNS} from access_tokens where user_id = $1 order by created_at desc, id limit 100"
        ))
        .bind(user_id)
        .fetch_all(&self.pool)
        .await?)
    }

    /// Revokes one of the person's own tokens; it stops working at once.
    pub async fn revoke_access_token(
        &self,
        user_id: Uuid,
        id: Uuid,
    ) -> Result<AccessToken, StoreError> {
        sqlx::query_as::<_, AccessToken>(&format!(
            "update access_tokens set revoked_at = coalesce(revoked_at, now())
             where id = $1 and user_id = $2 returning {TOKEN_COLUMNS}"
        ))
        .bind(id)
        .bind(user_id)
        .fetch_optional(&self.pool)
        .await?
        .ok_or(StoreError::NotFound)
    }

    /// Who a token belongs to; `None` when unknown, revoked or expired. Notes
    /// when (at most once a minute) and by which client it was used.
    pub async fn identity_for_token(
        &self,
        token_hash: &[u8],
        client: Option<&str>,
    ) -> Result<Option<TokenIdentity>, StoreError> {
        type Row = (
            Uuid,
            Uuid,
            String,
            Vec<String>,
            Option<Vec<Uuid>>,
            Option<OffsetDateTime>,
            bool,
            bool,
        );
        let row: Option<Row> = sqlx::query_as(
            "select id, user_id, name, scopes, workspace_ids, expires_at,
                    last_used_at is null or last_used_at < now() - interval '60 seconds'
                    or ($2::text is not null and last_client is distinct from $2),
                    oauth_client_id is not null
             from access_tokens
             where id = coalesce(
                       (select id from access_tokens where token_hash = $1),
                       (select token_id from oauth_secrets
                        where secret_hash = $1 and kind = 'access' and expires_at > now()))
               and revoked_at is null and (expires_at is null or expires_at > now())",
        )
        .bind(token_hash)
        .bind(client)
        .fetch_optional(&self.pool)
        .await?;
        let Some((token_id, user_id, token_name, scopes, workspace_ids, expires_at, stale, oauth)) =
            row
        else {
            return Ok(None);
        };
        if stale {
            sqlx::query(
                "update access_tokens set last_used_at = now(), last_client = coalesce($2, last_client) where id = $1",
            )
            .bind(token_id)
            .bind(client)
            .execute(&self.pool)
            .await?;
        }
        Ok(self.user_by_id(user_id).await?.map(|user| TokenIdentity {
            token_id,
            token_name,
            user,
            scopes,
            workspace_ids,
            expires_at,
            oauth,
        }))
    }

    /// Whether a token someone got earlier still works, and still for this.
    pub async fn token_allows(
        &self,
        token_id: Uuid,
        user_id: Uuid,
        scope: &str,
        workspace: Option<Uuid>,
    ) -> Result<bool, StoreError> {
        Ok(sqlx::query_scalar(
            "select exists (select 1 from access_tokens
             where id = $1 and user_id = $2 and revoked_at is null
               and (expires_at is null or expires_at > now())
               and $3 = any(scopes)
               and (workspace_ids is null or $4 = any(workspace_ids)))",
        )
        .bind(token_id)
        .bind(user_id)
        .bind(scope)
        .bind(workspace)
        .fetch_one(&self.pool)
        .await?)
    }

    // -------------------------------------------------- repeatable requests

    /// Claims a repeatable request before running it. An earlier attempt that
    /// never finished counts as interrupted after two minutes; `resume` lets a
    /// bulk request, whose finished items are known, start again.
    pub async fn claim_request(
        &self,
        user_id: Uuid,
        key: &str,
        tool: &str,
        hash: &[u8],
        resume: bool,
    ) -> Result<Claim, StoreError> {
        let inserted = sqlx::query(
            "insert into agent_requests (user_id, key, tool, request_hash, status)
             values ($1, $2, $3, $4, 'running') on conflict do nothing",
        )
        .bind(user_id)
        .bind(key)
        .bind(tool)
        .bind(hash)
        .execute(&self.pool)
        .await?;
        if inserted.rows_affected() == 1 {
            return Ok(Claim::New);
        }
        #[allow(clippy::type_complexity)]
        let row: Option<(String, Vec<u8>, String, Option<Json<Value>>, bool)> = sqlx::query_as(
            "select tool, request_hash, status, result, created_at < now() - interval '2 minutes'
             from agent_requests where user_id = $1 and key = $2 and item = -1",
        )
        .bind(user_id)
        .bind(key)
        .fetch_optional(&self.pool)
        .await?;
        let Some((was_tool, was_hash, status, result, old)) = row else {
            // Released in between: the other attempt changed nothing.
            return Ok(Claim::Running);
        };
        if was_tool != tool || was_hash != hash {
            return Ok(Claim::Mismatch);
        }
        if status == "done" {
            return Ok(Claim::Done(result.map_or(Value::Null, |r| r.0)));
        }
        if !old {
            return Ok(Claim::Running);
        }
        if !resume {
            return Ok(Claim::Interrupted);
        }
        // Only one of several repeats takes over.
        let taken = sqlx::query(
            "update agent_requests set created_at = now()
             where user_id = $1 and key = $2 and item = -1 and status = 'running'
               and created_at < now() - interval '2 minutes'",
        )
        .bind(user_id)
        .bind(key)
        .execute(&self.pool)
        .await?;
        Ok(if taken.rows_affected() == 1 {
            Claim::New
        } else {
            Claim::Running
        })
    }

    pub async fn finish_request(
        &self,
        user_id: Uuid,
        key: &str,
        result: &Value,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "update agent_requests set status = 'done', result = $3
             where user_id = $1 and key = $2 and item = -1",
        )
        .bind(user_id)
        .bind(key)
        .bind(Json(result))
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Lets a request be sent again: nothing changed, or (for bulk requests)
    /// the items that worked are remembered on their own.
    pub async fn release_request(&self, user_id: Uuid, key: &str) -> Result<(), StoreError> {
        sqlx::query("delete from agent_requests where user_id = $1 and key = $2 and item = -1")
            .bind(user_id)
            .bind(key)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// The items of a bulk request that finished, or were started but cut off
    /// (`None`), in an earlier attempt with the same content.
    pub async fn request_items(
        &self,
        user_id: Uuid,
        key: &str,
        hash: &[u8],
    ) -> Result<Vec<(i32, Option<Value>)>, StoreError> {
        let rows: Vec<(i32, Option<Json<Value>>)> = sqlx::query_as(
            "select item, result from agent_requests
             where user_id = $1 and key = $2 and item >= 0 and request_hash = $3",
        )
        .bind(user_id)
        .bind(key)
        .bind(hash)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows.into_iter().map(|(i, r)| (i, r.map(|v| v.0))).collect())
    }

    pub async fn start_request_item(
        &self,
        user_id: Uuid,
        key: &str,
        item: i32,
        tool: &str,
        hash: &[u8],
    ) -> Result<(), StoreError> {
        sqlx::query(
            "insert into agent_requests (user_id, key, item, tool, request_hash, status)
             values ($1, $2, $3, $4, $5, 'running')
             on conflict (user_id, key, item) do update
             set tool = excluded.tool, request_hash = excluded.request_hash, status = 'running', result = null",
        )
        .bind(user_id)
        .bind(key)
        .bind(item)
        .bind(tool)
        .bind(hash)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Records a finished item, or forgets one that changed nothing (`None`).
    pub async fn finish_request_item(
        &self,
        user_id: Uuid,
        key: &str,
        item: i32,
        result: Option<&Value>,
    ) -> Result<(), StoreError> {
        match result {
            Some(r) => sqlx::query(
                "update agent_requests set status = 'done', result = $4
                 where user_id = $1 and key = $2 and item = $3",
            )
            .bind(user_id)
            .bind(key)
            .bind(item)
            .bind(Json(r)),
            None => sqlx::query(
                "delete from agent_requests where user_id = $1 and key = $2 and item = $3",
            )
            .bind(user_id)
            .bind(key)
            .bind(item),
        }
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Housekeeping: forgets repeatable requests after 7 days, approvals
    /// after 30, and tokens 90 days after they were revoked or expired.
    pub async fn prune_agent_records(&self) -> Result<u64, StoreError> {
        let requests =
            sqlx::query("delete from agent_requests where created_at < now() - interval '7 days'")
                .execute(&self.pool)
                .await?;
        let tokens = sqlx::query(
            "delete from access_tokens
             where revoked_at < now() - interval '90 days' or expires_at < now() - interval '90 days'",
        )
        .execute(&self.pool)
        .await?;
        let approvals = sqlx::query(
            "delete from agent_approvals where created_at < now() - interval '30 days'",
        )
        .execute(&self.pool)
        .await?;
        let oauth = self.prune_oauth().await?;
        Ok(approvals.rows_affected() + requests.rows_affected() + tokens.rows_affected() + oauth)
    }

    // ------------------------------------------------------------ local time

    /// The moment a local date and time (`2027-03-28T14:30`) names in an IANA
    /// time zone. Times skipped by a clock change don't exist and are refused;
    /// a time that happens twice means the later one (standard time).
    pub async fn local_moment(&self, local: &str, tz: &str) -> Result<OffsetDateTime, StoreError> {
        let known: bool =
            sqlx::query_scalar("select exists (select 1 from pg_timezone_names where name = $1)")
                .bind(tz)
                .fetch_one(&self.pool)
                .await?;
        if !known {
            return Err(StoreError::Invalid("invalid_time_zone"));
        }
        let (moment, exists): (OffsetDateTime, bool) = sqlx::query_as(
            "select t at time zone $2, (t at time zone $2) at time zone $2 = t
             from (select $1::text::timestamp as t) x",
        )
        .bind(local)
        .bind(tz)
        .fetch_one(&self.pool)
        .await
        .map_err(|_| StoreError::Invalid("invalid_date"))?;
        if !exists {
            return Err(StoreError::Invalid("time_skipped"));
        }
        Ok(moment)
    }

    /// The same moments as local wall-clock text in an IANA time zone.
    pub async fn local_texts(
        &self,
        moments: &[OffsetDateTime],
        tz: &str,
    ) -> Result<Vec<String>, StoreError> {
        sqlx::query_scalar(
            "select to_char(m at time zone $2, 'YYYY-MM-DD HH24:MI')
             from unnest($1::timestamptz[]) with ordinality as x(m, n) order by n",
        )
        .bind(moments)
        .bind(tz)
        .fetch_all(&self.pool)
        .await
        .map_err(|_| StoreError::Invalid("invalid_time_zone"))
    }

    /// Open checklist items assigned to the user, in every workspace (or only
    /// in `only`), soonest first.
    pub async fn my_items(
        &self,
        user_id: Uuid,
        only: Option<&[Uuid]>,
    ) -> Result<Vec<WorkItem>, StoreError> {
        let mut out = Vec::new();
        for ws in self.list_workspaces(user_id).await? {
            if only.is_some_and(|ids| !ids.contains(&ws.id)) {
                continue;
            }
            let mut tx = self.begin_workspace(user_id, ws.id).await?;
            let items = tx.my_items().await?;
            tx.commit().await?;
            out.extend(items.into_iter().map(|mut i| {
                i.workspace_name = ws.name.clone();
                i
            }));
        }
        out.sort_by_key(|i| (i.due_at.is_none(), i.due_at));
        Ok(out)
    }
}
