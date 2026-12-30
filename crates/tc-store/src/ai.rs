//! A person's own connection to an AI provider (ADR-0041).
//!
//! Every query runs in the person's context (`app.user_id`), and row-level
//! security holds for the table: there is no way in here that takes somebody
//! else's connection, nor one that lists connections.

use crate::{Db, StoreError};
use sqlx::FromRow;
use time::OffsetDateTime;
use uuid::Uuid;

#[derive(Debug, Clone, FromRow)]
pub struct Connection {
    pub id: Uuid,
    pub user_id: Uuid,
    pub provider: String,
    pub client_id: String,
    pub state: String,
    pub sealed: Option<Vec<u8>>,
    pub credits_ok_at: Option<OffsetDateTime>,
    pub connected_at: OffsetDateTime,
    pub verified_at: Option<OffsetDateTime>,
}

const COLUMNS: &str =
    "id, user_id, provider, client_id, state, sealed, credits_ok_at, connected_at, verified_at";

pub struct NewConnection<'a> {
    pub user_id: Uuid,
    pub provider: &'a str,
    pub client_id: &'a str,
    pub subject_hash: &'a [u8],
    pub credits_ok: bool,
}

impl Db {
    /// Whether people may use a plan of their own on this installation.
    pub async fn personal_ai_allowed(&self) -> Result<bool, StoreError> {
        Ok(
            sqlx::query_scalar("select personal_ai from instance_state where id")
                .fetch_one(&self.pool)
                .await?,
        )
    }

    pub async fn set_personal_ai(&self, allowed: bool) -> Result<(), StoreError> {
        sqlx::query("update instance_state set personal_ai = $1 where id")
            .bind(allowed)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// The person's connection, or their latest one that is no longer usable.
    pub async fn ai_connection(&self, user_id: Uuid) -> Result<Option<Connection>, StoreError> {
        let mut tx = self.begin_user(user_id).await?;
        let row = sqlx::query_as::<_, Connection>(&format!(
            "select {COLUMNS} from ai_connections where user_id = $1
             order by state = 'connected' desc, coalesce(ended_at, connected_at) desc limit 1"
        ))
        .bind(user_id)
        .fetch_optional(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(row)
    }

    /// The client this account at the provider was given before, if any.
    pub async fn ai_registration(
        &self,
        user_id: Uuid,
        provider: &str,
        client_id: &str,
    ) -> Result<Option<(Uuid, Vec<u8>)>, StoreError> {
        let mut tx = self.begin_user(user_id).await?;
        let row = sqlx::query_as(
            "select id, subject_hash from ai_connections
             where user_id = $1 and provider = $2 and client_id = $3",
        )
        .bind(user_id)
        .bind(provider)
        .bind(client_id)
        .fetch_optional(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(row)
    }

    /// Makes this the person's connection. `seal` encrypts for the row's id;
    /// without it the sign-in is remembered, but nothing can be spent. Refused
    /// when somebody else here is connected to the same account.
    pub async fn connect_ai(
        &self,
        new: NewConnection<'_>,
        seal: Option<&(dyn Fn(Uuid) -> Vec<u8> + Sync)>,
    ) -> Result<Uuid, StoreError> {
        let mut tx = self.begin_user(new.user_id).await?;
        sqlx::query("select 1 from users where id = $1 for update")
            .bind(new.user_id)
            .execute(&mut *tx)
            .await?;
        // One plan at a time: the other one is disconnected first, by the person.
        let busy: bool = sqlx::query_scalar(
            "select exists (select 1 from ai_connections where user_id = $1 and state = 'connected')",
        )
        .bind(new.user_id)
        .fetch_one(&mut *tx)
        .await?;
        if busy {
            return Err(StoreError::Conflict("ai_already_connected"));
        }
        let known: Option<Uuid> = sqlx::query_scalar(
            "select id from ai_connections where user_id = $1 and provider = $2 and client_id = $3",
        )
        .bind(new.user_id)
        .bind(new.provider)
        .bind(new.client_id)
        .fetch_optional(&mut *tx)
        .await?;
        let id = known.unwrap_or_else(Uuid::now_v7);
        sqlx::query(
            "insert into ai_connections (id, user_id, provider, client_id, subject_hash, state, sealed,
                                         credits_ok_at, verified_at)
             values ($1, $2, $3, $4, $5, $6, $7, case when $8 then now() end, now())
             on conflict (id) do update set subject_hash = excluded.subject_hash, state = excluded.state,
                 sealed = excluded.sealed, credits_ok_at = excluded.credits_ok_at,
                 connected_at = now(), verified_at = now(), ended_at = null",
        )
        .bind(id)
        .bind(new.user_id)
        .bind(new.provider)
        .bind(new.client_id)
        .bind(new.subject_hash)
        .bind(if seal.is_some() { "connected" } else { "no_plan" })
        .bind(seal.map(|s| s(id)))
        .bind(new.credits_ok)
        .execute(&mut *tx)
        .await
        .map_err(|e| {
            let taken = e
                .as_database_error()
                .is_some_and(|d| d.constraint() == Some("ai_connections_subject_idx"));
            if taken {
                StoreError::Conflict("ai_account_in_use")
            } else {
                e.into()
            }
        })?;
        tx.commit().await?;
        Ok(id)
    }

    /// Puts new tokens in place of exactly the ones they were made from. Not
    /// when the person disconnected or connected anew in the meantime.
    pub async fn reseal_ai(
        &self,
        user_id: Uuid,
        id: Uuid,
        before: &[u8],
        after: &[u8],
    ) -> Result<bool, StoreError> {
        self.change_ai(
            user_id,
            sqlx::query(
                "update ai_connections set sealed = $4
                 where id = $1 and user_id = $2 and state = 'connected' and sealed = $3",
            )
            .bind(id)
            .bind(user_id)
            .bind(before)
            .bind(after),
        )
        .await
    }

    /// The provider answered with this connection.
    pub async fn ai_verified(&self, user_id: Uuid, id: Uuid) -> Result<bool, StoreError> {
        self.change_ai(
            user_id,
            sqlx::query("update ai_connections set verified_at = now() where id = $1 and user_id = $2 and state = 'connected'")
                .bind(id)
                .bind(user_id),
        )
        .await
    }

    pub async fn set_ai_credits(
        &self,
        user_id: Uuid,
        id: Uuid,
        allowed: bool,
    ) -> Result<bool, StoreError> {
        self.change_ai(
            user_id,
            sqlx::query(
                "update ai_connections set credits_ok_at = case when $3 then coalesce(credits_ok_at, now()) end
                 where id = $1 and user_id = $2 and state = 'connected'",
            )
            .bind(id)
            .bind(user_id)
            .bind(allowed),
        )
        .await
    }

    /// Clears the tokens. `state`: `disconnected` by the person, or `ended` by
    /// the provider. Whether it was connected until now.
    pub async fn end_ai(&self, user_id: Uuid, id: Uuid, state: &str) -> Result<bool, StoreError> {
        self.change_ai(
            user_id,
            sqlx::query(
                "update ai_connections set state = $3, sealed = null, ended_at = now()
                 where id = $1 and user_id = $2 and state = 'connected'",
            )
            .bind(id)
            .bind(user_id)
            .bind(state),
        )
        .await
    }

    async fn change_ai(
        &self,
        user_id: Uuid,
        query: sqlx::query::Query<'_, sqlx::Postgres, sqlx::postgres::PgArguments>,
    ) -> Result<bool, StoreError> {
        let mut tx = self.begin_user(user_id).await?;
        let changed = query.execute(&mut *tx).await?.rows_affected() == 1;
        tx.commit().await?;
        Ok(changed)
    }
}

// ------------------------------------------------- a board for Crafty

/// A card's dates as the clock on the person's wall shows them.
#[derive(Debug, Clone, FromRow)]
pub struct CardDates {
    pub id: Uuid,
    pub due: Option<String>,
    /// Calendar days from today to the due date there.
    pub due_in: Option<i32>,
    pub past: bool,
    pub start: Option<String>,
}

/// An open checklist item that is the person's own or due soon.
#[derive(Debug, Clone, FromRow)]
pub struct OpenItem {
    pub card_id: Uuid,
    pub text: String,
    pub assignee_id: Option<Uuid>,
    pub due: Option<String>,
    pub due_in: Option<i32>,
    pub past: bool,
}

/// A link made by people: `card_id` is related to, or a duplicate of, `other_id`.
#[derive(Debug, Clone, FromRow)]
pub struct LinkEdge {
    pub kind: String,
    pub card_id: Uuid,
    pub other_id: Uuid,
}

#[derive(Debug, Clone, FromRow)]
pub struct CommentText {
    pub card_id: Uuid,
    pub author: Option<String>,
    pub at: String,
    pub body: String,
}

/// What the board view doesn't have. Read in the person's own context: cards
/// and boards they can't see are not in here, not even as a count.
#[derive(Debug, Default)]
pub struct BoardExtras {
    /// `2026-12-28 14:05` and the day of the week, in the person's time zone.
    pub now: String,
    pub weekday: String,
    pub dates: Vec<CardDates>,
    pub links: Vec<LinkEdge>,
    pub elsewhere: Vec<crate::relations::CardLink>,
    pub items: Vec<OpenItem>,
    pub descriptions: Vec<(Uuid, String)>,
    pub comments: Vec<CommentText>,
}

const CLOCK: &str = "'YYYY-MM-DD HH24:MI'";

impl crate::WorkspaceTx {
    pub async fn board_extras(
        &mut self,
        board: Uuid,
        zone: &str,
        descriptions: bool,
        comments: bool,
    ) -> Result<BoardExtras, StoreError> {
        self.require_time_zone(zone).await?;
        const OPEN: &str = "c.board_id = $1 and c.archived_at is null and l.archived_at is null";
        let (now, weekday): (String, String) = sqlx::query_as(&format!(
            "select to_char(now() at time zone $1, {CLOCK}), to_char(now() at time zone $1, 'FMDay')"
        ))
        .bind(zone)
        .fetch_one(&mut *self.tx)
        .await?;
        let dates = sqlx::query_as::<_, CardDates>(&format!(
            "select c.id, to_char(c.due_at at time zone $2, {CLOCK}) as due,
                    (c.due_at at time zone $2)::date - (now() at time zone $2)::date as due_in,
                    coalesce(c.due_at < now(), false) as past,
                    to_char(c.start_at at time zone $2, {CLOCK}) as start
             from cards c join lists l on l.id = c.list_id
             where {OPEN} and (c.due_at is not null or c.start_at is not null)"
        ))
        .bind(board)
        .bind(zone)
        .fetch_all(&mut *self.tx)
        .await?;
        let links = sqlx::query_as::<_, LinkEdge>(
            "select k.kind, k.card_id, k.other_id from card_links k
             join cards c on c.id = k.card_id join cards o on o.id = k.other_id
             where (c.board_id = $1 or o.board_id = $1) and c.archived_at is null and o.archived_at is null
             order by k.created_at, k.id limit 5000",
        )
        .bind(board)
        .fetch_all(&mut *self.tx)
        .await?;
        let blocked = self.board_dependencies(board, true).await?;
        let ids: Vec<Uuid> = links.iter().flat_map(|e| [e.card_id, e.other_id]).collect();
        let mut elsewhere = self.linked_cards(&ids).await?;
        elsewhere.retain(|c| c.board_id != board && !c.archived);
        for c in blocked.elsewhere {
            if c.board_id != board && !c.archived && !elsewhere.iter().any(|e| e.id == c.id) {
                elsewhere.push(c);
            }
        }
        let mut links = links;
        links.extend(blocked.edges.into_iter().map(|e| LinkEdge {
            kind: "blocked_by".into(),
            card_id: e.card_id,
            other_id: e.blocker_id,
        }));
        let items = sqlx::query_as::<_, OpenItem>(&format!(
            "select i.card_id, i.text, i.assignee_id, to_char(i.due_at at time zone $2, {CLOCK}) as due,
                    (i.due_at at time zone $2)::date - (now() at time zone $2)::date as due_in,
                    coalesce(i.due_at < now(), false) as past
             from checklist_items i join cards c on c.id = i.card_id join lists l on l.id = c.list_id
             where {OPEN} and not i.done and i.linked_card_id is null and not c.due_complete
               and (i.assignee_id = tc_current_user() or i.due_at < now() + interval '7 days')
             order by i.due_at nulls last, i.id limit 200"
        ))
        .bind(board)
        .bind(zone)
        .fetch_all(&mut *self.tx)
        .await?;
        let descriptions = if descriptions {
            sqlx::query_as(&format!(
                "select c.id, left(c.description, 500) from cards c join lists l on l.id = c.list_id
                 where {OPEN} and c.description <> ''"
            ))
            .bind(board)
            .fetch_all(&mut *self.tx)
            .await?
        } else {
            Vec::new()
        };
        let comments = if comments {
            sqlx::query_as::<_, CommentText>(&format!(
                "select x.card_id, x.author, x.at, x.body from (
                    select m.card_id, u.display_name as author, to_char(m.created_at at time zone $2, {CLOCK}) as at,
                           left(m.body, 300) as body, m.created_at,
                           row_number() over (partition by m.card_id order by m.created_at desc, m.id desc) as n
                    from comments m join cards c on c.id = m.card_id join lists l on l.id = c.list_id
                    left join users u on u.id = m.author_id
                    where {OPEN} and m.deleted_at is null) x
                 where x.n <= 3 order by x.created_at"
            ))
            .bind(board)
            .bind(zone)
            .fetch_all(&mut *self.tx)
            .await?
        } else {
            Vec::new()
        };
        Ok(BoardExtras {
            now,
            weekday,
            dates,
            links,
            elsewhere,
            items,
            descriptions,
            comments,
        })
    }
}
