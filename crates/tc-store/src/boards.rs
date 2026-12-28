//! Boards, favourites and lists, including concurrency-safe ordering (ADR-0008).
//!
//! Locking strategy (used by every operation that assigns positions):
//! * Card positions in a list are guarded by the transaction-scoped advisory lock
//!   `tc:list-cards:<list id>`; list positions on a board by `tc:board-lists:<board id>`.
//! * When several locks are needed they are taken in ascending key order.
//! * Locks are always taken *before* touching the rows they protect, so a
//!   rebalance (which rewrites every position in a list while holding the lock)
//!   can never wait on a row held by someone waiting for the same lock.
//! * The unique `(list_id, position)` / `(board_id, position)` constraints remain as
//!   a safety net; a violation surfaces as a conflict instead of corrupt order.
//! * Archived lists and cards keep their positions, so restoring them in place is
//!   always valid and keeps the original order.

use crate::error::map_constraint;
use crate::{StoreError, WorkspaceTx};
use serde::Serialize;
use sqlx::{FromRow, PgConnection};
use tc_core::position::{evenly_spaced_keys, key_between, needs_rebalance};
use time::OffsetDateTime;
use uuid::Uuid;

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct BoardSummary {
    pub id: Uuid,
    pub title: String,
    pub description: String,
    pub background: String,
    pub favorite: bool,
    pub created_by: Uuid,
    /// `workspace` (every workspace member sees it) or `private` (board members only).
    pub visibility: String,
    /// The caller's explicit board role (`admin`, `editor`, `viewer`), if any.
    pub board_role: Option<String>,
    pub archived: bool,
    pub version: i32,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub updated_at: OffsetDateTime,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct ListRow {
    pub id: Uuid,
    pub title: String,
    pub position: String,
    pub version: i32,
    pub pinned: bool,
}

/// A list on the board view, with the caller's watch state.
#[derive(Debug, Clone, FromRow, Serialize)]
pub struct BoardList {
    pub id: Uuid,
    pub title: String,
    pub position: String,
    pub version: i32,
    pub pinned: bool,
    pub watching: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wip_limit: Option<i32>,
}

/// A card tile with its badges (labels, assignees, dates, counts).
#[derive(Debug, Clone, FromRow, Serialize)]
pub struct BoardCard {
    pub id: Uuid,
    pub list_id: Uuid,
    pub title: String,
    pub position: String,
    pub version: i32,
    // Badges: empty values are left out of the JSON (the board payload stays small).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub labels: Vec<Uuid>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub assignees: Vec<Uuid>,
    #[serde(
        with = "time::serde::rfc3339::option",
        skip_serializing_if = "Option::is_none"
    )]
    pub start_at: Option<OffsetDateTime>,
    /// The start is a chosen moment, not just a day.
    #[serde(skip_serializing_if = "is_false")]
    pub start_has_time: bool,
    #[serde(
        with = "time::serde::rfc3339::option",
        skip_serializing_if = "Option::is_none"
    )]
    pub due_at: Option<OffsetDateTime>,
    #[serde(skip_serializing_if = "is_false")]
    pub due_complete: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub has_description: bool,
    #[serde(skip_serializing_if = "is_zero")]
    pub checklist_total: i64,
    #[serde(skip_serializing_if = "is_zero")]
    pub checklist_done: i64,
    #[serde(skip_serializing_if = "is_zero")]
    pub comments: i64,
    #[serde(skip_serializing_if = "is_zero")]
    pub attachments: i64,
    #[serde(skip_serializing_if = "is_false")]
    pub watching: bool,
    /// 0 none, 1 low, 2 medium, 3 high, 4 urgent.
    #[serde(skip_serializing_if = "is_zero16")]
    pub priority: i16,
    #[serde(with = "time::serde::rfc3339")]
    pub updated_at: OffsetDateTime,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reminder_minutes: Option<i32>,
    // v0.3.0: custom field values ({field id: value}), map location and the
    // data of built-in extensions (left out when empty).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fields: Option<sqlx::types::Json<serde_json::Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location_lat: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location_lng: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub estimate_minutes: Option<i32>,
    #[serde(skip_serializing_if = "is_zero")]
    pub spent_minutes: i64,
    #[serde(skip_serializing_if = "is_zero")]
    pub votes: i64,
    #[serde(skip_serializing_if = "is_zero")]
    pub blockers: i64,
    /// v0.6.0: open cards waiting for this one, cards it is related to, and
    /// whether it is a duplicate or has duplicates (only what the reader sees).
    #[serde(skip_serializing_if = "is_zero")]
    pub blocking: i64,
    #[serde(skip_serializing_if = "is_zero")]
    pub related: i64,
    #[serde(skip_serializing_if = "is_false")]
    pub duplicate: bool,
    #[serde(skip_serializing_if = "is_zero")]
    pub duplicates: i64,
    #[serde(skip_serializing_if = "is_false")]
    pub repeats: bool,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
}

fn is_zero16(n: &i16) -> bool {
    *n == 0
}

fn is_false(b: &bool) -> bool {
    !*b
}

fn is_zero(n: &i64) -> bool {
    *n == 0
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct CardRow {
    pub id: Uuid,
    pub list_id: Uuid,
    pub title: String,
    pub position: String,
    pub version: i32,
}

#[derive(Debug, Clone, Serialize)]
pub struct BoardDetail {
    #[serde(flatten)]
    pub board: BoardSummary,
    pub workspace_id: Uuid,
    pub lists: Vec<BoardList>,
    pub cards: Vec<BoardCard>,
    pub labels: Vec<crate::collab::Label>,
    /// People who can see the board (avatars, assignment, mentions).
    pub people: Vec<crate::collab::Person>,
    /// v0.3.0: the board's custom fields, its turned-on extensions (id →
    /// settings) and its card and board buttons.
    pub fields: Vec<crate::fields::CustomField>,
    pub extensions: serde_json::Map<String, serde_json::Value>,
    pub buttons: Vec<ButtonRef>,
}

/// A card or board button (automation) shown on the board.
#[derive(Debug, Clone, FromRow, Serialize)]
pub struct ButtonRef {
    pub id: Uuid,
    pub name: String,
    pub kind: String,
    pub icon: Option<String>,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct ArchivedList {
    pub id: Uuid,
    pub title: String,
    pub card_count: i64,
    #[serde(with = "time::serde::rfc3339")]
    pub archived_at: OffsetDateTime,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct ArchivedCard {
    pub id: Uuid,
    pub title: String,
    pub list_id: Uuid,
    pub list_title: String,
    pub list_archived: bool,
    #[serde(with = "time::serde::rfc3339")]
    pub archived_at: OffsetDateTime,
}

#[derive(Debug, Clone, Serialize)]
pub struct ArchivedItems {
    pub lists: Vec<ArchivedList>,
    pub cards: Vec<ArchivedCard>,
}

/// Fields of a board edit; `None` leaves a field unchanged.
#[derive(Debug, Default)]
pub struct BoardChanges {
    pub title: Option<String>,
    pub description: Option<String>,
    pub background: Option<String>,
    /// `workspace` or `private` (validated by the caller).
    pub visibility: Option<String>,
}

/// Where a moved list should land: between two neighbour lists (either optional).
#[derive(Debug, Clone, Copy)]
pub struct ListTarget {
    pub prev_list_id: Option<Uuid>,
    pub next_list_id: Option<Uuid>,
}

pub(crate) async fn advisory_lock(conn: &mut PgConnection, key: &str) -> Result<(), StoreError> {
    sqlx::query("select pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(key)
        .execute(conn)
        .await?;
    Ok(())
}

pub(crate) fn list_lock_key(list_id: Uuid) -> String {
    format!("tc:list-cards:{list_id}")
}

pub(crate) fn board_lists_lock_key(board_id: Uuid) -> String {
    format!("tc:board-lists:{board_id}")
}

const BOARD_COLUMNS: &str = "b.id, b.title, b.description, b.background,
    exists (select 1 from board_favorites f where f.board_id = b.id and f.user_id = tc_current_user()) as favorite,
    b.created_by, b.visibility, tc_board_role(b.id) as board_role,
    b.archived_at is not null as archived, b.version, b.created_at, b.updated_at";

/// Escapes `%`, `_` and `\` for a literal ILIKE match.
fn like_pattern(q: &str) -> String {
    let mut out = String::with_capacity(q.len() + 2);
    out.push('%');
    for c in q.chars() {
        if matches!(c, '%' | '_' | '\\') {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('%');
    out
}

impl WorkspaceTx {
    pub async fn commit(self) -> Result<(), StoreError> {
        self.tx.commit().await?;
        Ok(())
    }

    // ----------------------------------------------------------------- boards

    /// Active (or archived) boards, optionally filtered by a title search.
    pub async fn list_boards(
        &mut self,
        archived: bool,
        query: Option<&str>,
    ) -> Result<Vec<BoardSummary>, StoreError> {
        let pattern = query
            .map(str::trim)
            .filter(|q| !q.is_empty())
            .map(like_pattern);
        Ok(sqlx::query_as::<_, BoardSummary>(&format!(
            "select {BOARD_COLUMNS} from boards b
             where b.workspace_id = $1 and (b.archived_at is not null) = $2
               and ($3::text is null or b.title ilike $3)
             order by b.created_at desc, b.id"
        ))
        .bind(self.workspace_id)
        .bind(archived)
        .bind(pattern)
        .fetch_all(&mut *self.tx)
        .await?)
    }

    /// A workspace-visible board (see [`WorkspaceTx::create_board_with`]).
    pub async fn create_board(
        &mut self,
        title: &str,
        description: &str,
        background: &str,
    ) -> Result<BoardSummary, StoreError> {
        self.create_board_with(title, description, background, false)
            .await
    }

    /// Creates a board; its creator becomes its first board admin. A private
    /// board is created workspace-visible, gets its admin, then turns private in
    /// the same transaction (the database only lets board members and recovery
    /// roles see a private board, so the creator must be a member first).
    pub async fn create_board_with(
        &mut self,
        title: &str,
        description: &str,
        background: &str,
        private: bool,
    ) -> Result<BoardSummary, StoreError> {
        self.require_writable()?;
        let id = Uuid::now_v7();
        sqlx::query(
            "insert into boards (id, workspace_id, title, description, background, created_by)
             values ($1, $2, $3, $4, $5, $6)",
        )
        .bind(id)
        .bind(self.workspace_id)
        .bind(title)
        .bind(description)
        .bind(background)
        .bind(self.user_id)
        .execute(&mut *self.tx)
        .await?;
        sqlx::query(
            "insert into board_members (board_id, workspace_id, user_id, role, added_by)
             values ($1, $2, $3, 'admin', $3)",
        )
        .bind(id)
        .bind(self.workspace_id)
        .bind(self.user_id)
        .execute(&mut *self.tx)
        .await?;
        if private {
            sqlx::query(
                "update boards set visibility = 'private' where id = $1 and workspace_id = $2",
            )
            .bind(id)
            .bind(self.workspace_id)
            .execute(&mut *self.tx)
            .await?;
        }
        self.board(id).await
    }

    /// Any board of this workspace (active or archived).
    pub async fn board(&mut self, board_id: Uuid) -> Result<BoardSummary, StoreError> {
        sqlx::query_as::<_, BoardSummary>(&format!(
            "select {BOARD_COLUMNS} from boards b where b.id = $1 and b.workspace_id = $2"
        ))
        .bind(board_id)
        .bind(self.workspace_id)
        .fetch_optional(&mut *self.tx)
        .await?
        .ok_or(StoreError::NotFound)
    }

    /// An active board; archived boards answer `board_archived`.
    pub async fn active_board(&mut self, board_id: Uuid) -> Result<BoardSummary, StoreError> {
        let board = self.board(board_id).await?;
        if board.archived {
            return Err(StoreError::Conflict("board_archived"));
        }
        Ok(board)
    }

    pub async fn update_board(
        &mut self,
        board_id: Uuid,
        changes: BoardChanges,
        expected_version: i32,
    ) -> Result<BoardSummary, StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        let visibility_changed = changes.visibility.is_some();
        let updated = sqlx::query(
            "update boards set
                title = coalesce($3, title),
                description = coalesce($4, description),
                background = coalesce($5, background),
                visibility = coalesce($7, visibility),
                version = version + 1,
                updated_at = now()
             where id = $1 and workspace_id = $2 and version = $6 and archived_at is null",
        )
        .bind(board_id)
        .bind(self.workspace_id)
        .bind(changes.title)
        .bind(changes.description)
        .bind(changes.background)
        .bind(expected_version)
        .bind(changes.visibility)
        .execute(&mut *self.tx)
        .await?;
        if updated.rows_affected() == 0 {
            return Err(StoreError::Conflict("version_conflict"));
        }
        if visibility_changed {
            // Making a board private unassigns people who can't see it any more.
            self.prune_assignees(board_id).await?;
        }
        self.board(board_id).await
    }

    pub async fn set_board_archived(
        &mut self,
        board_id: Uuid,
        archived: bool,
    ) -> Result<BoardSummary, StoreError> {
        self.require_writable()?;
        let updated = sqlx::query(
            "update boards set
                archived_at = case when $3 then now() else null end,
                version = version + 1,
                updated_at = now()
             where id = $1 and workspace_id = $2 and (archived_at is not null) <> $3",
        )
        .bind(board_id)
        .bind(self.workspace_id)
        .bind(archived)
        .execute(&mut *self.tx)
        .await?;
        if updated.rows_affected() == 0 {
            self.board(board_id).await?; // NotFound for foreign / missing boards
            return Err(StoreError::Conflict(if archived {
                "already_archived"
            } else {
                "not_archived"
            }));
        }
        self.board(board_id).await
    }

    /// Permanently deletes an *archived* board after the caller typed its exact
    /// title (FR-BRD-01, decision D4). Lists, cards and favourites cascade.
    pub async fn delete_board(
        &mut self,
        board_id: Uuid,
        confirm_title: &str,
    ) -> Result<(), StoreError> {
        self.require_writable()?;
        let board = self.board(board_id).await?;
        if !board.archived {
            return Err(StoreError::Conflict("board_not_archived"));
        }
        if board.title != confirm_title {
            return Err(StoreError::Invalid("confirmation_mismatch"));
        }
        let deleted = sqlx::query(
            "delete from boards where id = $1 and workspace_id = $2 and archived_at is not null",
        )
        .bind(board_id)
        .bind(self.workspace_id)
        .execute(&mut *self.tx)
        .await?;
        if deleted.rows_affected() == 0 {
            return Err(StoreError::NotFound);
        }
        Ok(())
    }

    pub async fn set_favorite(&mut self, board_id: Uuid, favorite: bool) -> Result<(), StoreError> {
        self.board(board_id).await?;
        if favorite {
            sqlx::query(
                "insert into board_favorites (user_id, board_id, workspace_id) values ($1, $2, $3)
                 on conflict (user_id, board_id) do nothing",
            )
            .bind(self.user_id)
            .bind(board_id)
            .bind(self.workspace_id)
            .execute(&mut *self.tx)
            .await?;
        } else {
            sqlx::query("delete from board_favorites where user_id = $1 and board_id = $2")
                .bind(self.user_id)
                .bind(board_id)
                .execute(&mut *self.tx)
                .await?;
        }
        Ok(())
    }

    /// Active board with its active lists and their active cards (3 queries).
    pub async fn board_detail(&mut self, board_id: Uuid) -> Result<BoardDetail, StoreError> {
        let board = self.board(board_id).await?;
        if board.archived {
            return Err(StoreError::NotFound);
        }
        let lists = sqlx::query_as::<_, BoardList>(
            "select l.id, l.title, l.position, l.version, l.pinned,
                    exists (select 1 from list_watchers w where w.list_id = l.id and w.user_id = tc_current_user()) as watching,
                    l.wip_limit
             from lists l
             where l.board_id = $1 and l.workspace_id = $2 and l.archived_at is null
             order by l.position",
        )
        .bind(board_id)
        .bind(self.workspace_id)
        .fetch_all(&mut *self.tx)
        .await?;
        // One query for every tile and its badges: the child tables are
        // aggregated once (hash joins), not looked up card by card.
        let cards = sqlx::query_as::<_, BoardCard>(
            "with bc as (
                select c.id, c.list_id, c.title, c.position, c.version, c.start_at, c.start_has_time, c.due_at,
                       c.due_complete, c.description <> '' as has_description, c.priority, c.updated_at, c.reminder_minutes,
                       c.location_name, c.location_lat, c.location_lng, c.estimate_minutes, c.recurrence is not null as repeats,
                       c.created_at
                from cards c join lists l on l.id = c.list_id
                where c.board_id = $1 and c.workspace_id = $2 and c.archived_at is null and l.archived_at is null
             ),
             lab as (select cl.card_id, array_agg(cl.label_id order by cl.label_id) ids
                     from card_labels cl join bc on bc.id = cl.card_id group by cl.card_id),
             asg as (select a.card_id, array_agg(a.user_id order by a.assigned_at, a.user_id) ids
                     from card_assignees a join bc on bc.id = a.card_id group by a.card_id),
             chk as (select i.card_id, count(*) total, count(*) filter (where i.done) done
                     from checklist_items i join bc on bc.id = i.card_id group by i.card_id),
             com as (select m.card_id, count(*) n from comments m join bc on bc.id = m.card_id
                     where m.deleted_at is null group by m.card_id),
             att as (select t.card_id, count(*) n from attachments t join bc on bc.id = t.card_id group by t.card_id),
             wat as (select w.card_id from card_watchers w join bc on bc.id = w.card_id
                     where w.user_id = tc_current_user()),
             fv as (select v.card_id, jsonb_object_agg(v.field_id, v.value) obj
                    from card_field_values v join bc on bc.id = v.card_id group by v.card_id),
             tim as (select t.card_id, sum(t.minutes) n from time_entries t join bc on bc.id = t.card_id group by t.card_id),
             vot as (select v.card_id, count(*) n from card_votes v join bc on bc.id = v.card_id group by v.card_id),
             blk as (select d.card_id, count(*) n from card_dependencies d join bc on bc.id = d.card_id
                     join cards b on b.id = d.blocker_id where not b.due_complete and b.archived_at is null group by d.card_id),
             wai as (select d.blocker_id as card_id, count(*) n from card_dependencies d join bc on bc.id = d.blocker_id
                     join cards w on w.id = d.card_id
                     where not w.due_complete and w.archived_at is null and not bc.due_complete group by d.blocker_id),
             lnk as (select x.card_id, count(*) filter (where x.how = 'related') as related,
                            bool_or(x.how = 'duplicate') as duplicate, count(*) filter (where x.how = 'original') as duplicates
                     from (select k.card_id, k.kind as how from card_links k join bc on bc.id = k.card_id
                           union all
                           select k.other_id, case when k.kind = 'related' then 'related' else 'original' end
                           from card_links k join bc on bc.id = k.other_id) x group by x.card_id)
             select bc.id, bc.list_id, bc.title, bc.position, bc.version,
                    coalesce(lab.ids, '{}') as labels, coalesce(asg.ids, '{}') as assignees,
                    bc.start_at, bc.start_has_time, bc.due_at, bc.due_complete, bc.has_description,
                    coalesce(chk.total, 0) as checklist_total, coalesce(chk.done, 0) as checklist_done,
                    coalesce(com.n, 0) as comments, coalesce(att.n, 0) as attachments,
                    wat.card_id is not null as watching, bc.priority, bc.updated_at, bc.reminder_minutes,
                    fv.obj as fields, bc.location_name, bc.location_lat, bc.location_lng, bc.estimate_minutes,
                    coalesce(tim.n, 0)::bigint as spent_minutes, coalesce(vot.n, 0) as votes, coalesce(blk.n, 0) as blockers,
                    coalesce(wai.n, 0) as blocking, coalesce(lnk.related, 0) as related,
                    coalesce(lnk.duplicate, false) as duplicate, coalesce(lnk.duplicates, 0) as duplicates,
                    bc.repeats, bc.created_at
             from bc
             left join lab on lab.card_id = bc.id
             left join asg on asg.card_id = bc.id
             left join chk on chk.card_id = bc.id
             left join com on com.card_id = bc.id
             left join att on att.card_id = bc.id
             left join wat on wat.card_id = bc.id
             left join fv on fv.card_id = bc.id
             left join tim on tim.card_id = bc.id
             left join vot on vot.card_id = bc.id
             left join blk on blk.card_id = bc.id
             left join wai on wai.card_id = bc.id
             left join lnk on lnk.card_id = bc.id
             order by bc.list_id, bc.position",
        )
        .bind(board_id)
        .bind(self.workspace_id)
        .fetch_all(&mut *self.tx)
        .await?;
        let labels = self.board_labels(board_id).await?;
        let people = self.board_people(board_id).await?;
        let fields = self.board_fields(board_id).await?;
        let extensions = self
            .enabled_extensions(board_id)
            .await?
            .into_iter()
            .collect::<serde_json::Map<_, _>>();
        let buttons = sqlx::query_as::<_, ButtonRef>(
            "select id, name, kind, trigger->>'icon' as icon from automations
             where board_id = $1 and enabled and kind in ('card_button', 'board_button') order by lower(name), id",
        )
        .bind(board_id)
        .fetch_all(&mut *self.tx)
        .await?;
        Ok(BoardDetail {
            board,
            workspace_id: self.workspace_id,
            lists,
            cards,
            labels,
            people,
            fields,
            extensions,
            buttons,
        })
    }

    /// Archived lists and archived cards of an active board.
    pub async fn archived_items(&mut self, board_id: Uuid) -> Result<ArchivedItems, StoreError> {
        self.active_board(board_id).await?;
        let lists = sqlx::query_as::<_, ArchivedList>(
            "select l.id, l.title, l.archived_at,
                    (select count(*) from cards c where c.list_id = l.id and c.archived_at is null) as card_count
             from lists l
             where l.board_id = $1 and l.workspace_id = $2 and l.archived_at is not null
             order by l.archived_at desc",
        )
        .bind(board_id)
        .bind(self.workspace_id)
        .fetch_all(&mut *self.tx)
        .await?;
        let cards = sqlx::query_as::<_, ArchivedCard>(
            "select c.id, c.title, c.list_id, l.title as list_title,
                    l.archived_at is not null as list_archived, c.archived_at
             from cards c join lists l on l.id = c.list_id
             where c.board_id = $1 and c.workspace_id = $2 and c.archived_at is not null
             order by c.archived_at desc",
        )
        .bind(board_id)
        .bind(self.workspace_id)
        .fetch_all(&mut *self.tx)
        .await?;
        Ok(ArchivedItems { lists, cards })
    }

    // ------------------------------------------------------------------ lists

    pub(crate) async fn ensure_list(
        &mut self,
        board_id: Uuid,
        list_id: Uuid,
    ) -> Result<(), StoreError> {
        let found: Option<Uuid> = sqlx::query_scalar(
            "select id from lists where id = $1 and board_id = $2 and workspace_id = $3 and archived_at is null",
        )
        .bind(list_id)
        .bind(board_id)
        .bind(self.workspace_id)
        .fetch_optional(&mut *self.tx)
        .await?;
        found.map(|_| ()).ok_or(StoreError::NotFound)
    }

    async fn list_row(&mut self, list_id: Uuid) -> Result<ListRow, StoreError> {
        sqlx::query_as::<_, ListRow>(
            "select id, title, position, version, pinned from lists where id = $1 and workspace_id = $2",
        )
        .bind(list_id)
        .bind(self.workspace_id)
        .fetch_optional(&mut *self.tx)
        .await?
        .ok_or(StoreError::NotFound)
    }

    /// Appends a list to the end of a board.
    pub async fn create_list(
        &mut self,
        board_id: Uuid,
        title: &str,
    ) -> Result<ListRow, StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        advisory_lock(&mut self.tx, &board_lists_lock_key(board_id)).await?;
        let last: Option<String> =
            sqlx::query_scalar("select max(position) from lists where board_id = $1")
                .bind(board_id)
                .fetch_one(&mut *self.tx)
                .await?;
        let position = key_between(last.as_deref(), None)?;
        let id = Uuid::now_v7();
        sqlx::query(
            "insert into lists (id, workspace_id, board_id, title, position, created_by)
             values ($1, $2, $3, $4, $5, $6)",
        )
        .bind(id)
        .bind(self.workspace_id)
        .bind(board_id)
        .bind(title)
        .bind(&position)
        .bind(self.user_id)
        .execute(&mut *self.tx)
        .await
        .map_err(|e| map_constraint(e, "position_conflict"))?;
        if needs_rebalance(&position) {
            self.rebalance_lists(board_id).await?;
        }
        self.log(
            board_id,
            None,
            Some(id),
            "list_created",
            serde_json::json!({ "title": title }),
        )
        .await?;
        self.list_row(id).await
    }

    pub async fn rename_list(
        &mut self,
        board_id: Uuid,
        list_id: Uuid,
        title: &str,
        expected_version: i32,
    ) -> Result<ListRow, StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        self.ensure_list(board_id, list_id).await?;
        let updated = sqlx::query(
            "update lists set title = $3, version = version + 1, updated_at = now()
             where id = $1 and workspace_id = $2 and version = $4",
        )
        .bind(list_id)
        .bind(self.workspace_id)
        .bind(title)
        .bind(expected_version)
        .execute(&mut *self.tx)
        .await?;
        if updated.rows_affected() == 0 {
            return Err(StoreError::Conflict("version_conflict"));
        }
        self.log(
            board_id,
            None,
            Some(list_id),
            "list_renamed",
            serde_json::json!({ "title": title }),
        )
        .await?;
        self.list_row(list_id).await
    }

    /// Moves a list between two neighbouring lists of the same board.
    pub async fn move_list(
        &mut self,
        board_id: Uuid,
        list_id: Uuid,
        target: ListTarget,
    ) -> Result<ListRow, StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        advisory_lock(&mut self.tx, &board_lists_lock_key(board_id)).await?;
        self.ensure_list(board_id, list_id).await?;
        let prev = match target.prev_list_id {
            Some(id) => Some(self.neighbour_list_position(board_id, id, list_id).await?),
            None => None,
        };
        let next = match target.next_list_id {
            Some(id) => Some(self.neighbour_list_position(board_id, id, list_id).await?),
            None => None,
        };
        let (lower, upper) = match (prev, next) {
            (Some(p), Some(n)) if p >= n => return Err(StoreError::Conflict("stale_neighbour")),
            (Some(p), _) => {
                let upper: Option<String> = sqlx::query_scalar(
                    "select min(position) from lists where board_id = $1 and position > $2 and id <> $3",
                )
                .bind(board_id)
                .bind(&p)
                .bind(list_id)
                .fetch_one(&mut *self.tx)
                .await?;
                (Some(p), upper)
            }
            (None, Some(n)) => {
                let lower: Option<String> = sqlx::query_scalar(
                    "select max(position) from lists where board_id = $1 and position < $2 and id <> $3",
                )
                .bind(board_id)
                .bind(&n)
                .bind(list_id)
                .fetch_one(&mut *self.tx)
                .await?;
                (lower, Some(n))
            }
            (None, None) => {
                let lower: Option<String> = sqlx::query_scalar(
                    "select max(position) from lists where board_id = $1 and id <> $2",
                )
                .bind(board_id)
                .bind(list_id)
                .fetch_one(&mut *self.tx)
                .await?;
                (lower, None)
            }
        };
        let position = key_between(lower.as_deref(), upper.as_deref())?;
        sqlx::query(
            "update lists set position = $3, version = version + 1, updated_at = now()
             where id = $1 and workspace_id = $2",
        )
        .bind(list_id)
        .bind(self.workspace_id)
        .bind(&position)
        .execute(&mut *self.tx)
        .await
        .map_err(|e| map_constraint(e, "position_conflict"))?;
        if needs_rebalance(&position) {
            self.rebalance_lists(board_id).await?;
        }
        self.list_row(list_id).await
    }

    async fn neighbour_list_position(
        &mut self,
        board_id: Uuid,
        neighbour: Uuid,
        moving: Uuid,
    ) -> Result<String, StoreError> {
        if neighbour == moving {
            return Err(StoreError::Conflict("invalid_neighbour"));
        }
        let pos: Option<String> = sqlx::query_scalar(
            "select position from lists where id = $1 and board_id = $2 and workspace_id = $3 and archived_at is null",
        )
        .bind(neighbour)
        .bind(board_id)
        .bind(self.workspace_id)
        .fetch_optional(&mut *self.tx)
        .await?;
        pos.ok_or(StoreError::Conflict("stale_neighbour"))
    }

    /// Archives or restores a list. Its cards are untouched (they simply stop
    /// showing while the list is archived) and its position is kept, so a restore
    /// brings the list and its card order back exactly as they were.
    pub async fn set_list_archived(
        &mut self,
        board_id: Uuid,
        list_id: Uuid,
        archived: bool,
    ) -> Result<ListRow, StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        let updated = sqlx::query(
            "update lists set
                archived_at = case when $4 then now() else null end,
                version = version + 1,
                updated_at = now()
             where id = $1 and board_id = $2 and workspace_id = $3 and (archived_at is not null) <> $4",
        )
        .bind(list_id)
        .bind(board_id)
        .bind(self.workspace_id)
        .bind(archived)
        .execute(&mut *self.tx)
        .await?;
        if updated.rows_affected() == 0 {
            let exists: Option<Uuid> = sqlx::query_scalar(
                "select id from lists where id = $1 and board_id = $2 and workspace_id = $3",
            )
            .bind(list_id)
            .bind(board_id)
            .bind(self.workspace_id)
            .fetch_optional(&mut *self.tx)
            .await?;
            exists.ok_or(StoreError::NotFound)?;
            return Err(StoreError::Conflict(if archived {
                "already_archived"
            } else {
                "not_archived"
            }));
        }
        let row = self.list_row(list_id).await?;
        let kind = if archived {
            "list_archived"
        } else {
            "list_restored"
        };
        self.log(
            board_id,
            None,
            Some(list_id),
            kind,
            serde_json::json!({ "title": row.title }),
        )
        .await?;
        Ok(row)
    }

    /// Rewrites every list position on a board with evenly spaced keys, keeping the
    /// order. Caller must hold the board's list lock.
    pub async fn rebalance_lists(&mut self, board_id: Uuid) -> Result<usize, StoreError> {
        let ids: Vec<Uuid> =
            sqlx::query_scalar("select id from lists where board_id = $1 order by position")
                .bind(board_id)
                .fetch_all(&mut *self.tx)
                .await?;
        let keys = evenly_spaced_keys(ids.len());
        sqlx::query(
            "update lists l set position = v.position, updated_at = now()
             from unnest($1::uuid[], $2::text[]) as v(id, position)
             where l.id = v.id and l.board_id = $3",
        )
        .bind(&ids)
        .bind(&keys)
        .bind(board_id)
        .execute(&mut *self.tx)
        .await?;
        tracing::info!(%board_id, lists = ids.len(), "rebalanced list positions");
        Ok(ids.len())
    }
}

#[cfg(test)]
mod tests {
    use super::like_pattern;

    #[test]
    fn like_pattern_escapes_wildcards() {
        assert_eq!(like_pattern("50%_off\\"), "%50\\%\\_off\\\\%");
    }
}
