//! Card essentials (Phase 1D): assignments, labels, dates, checklists,
//! attachments, comments, watching, the activity history and notifications.
//!
//! Permission *decisions* are taken by the HTTP layer (`tc_core::permissions`);
//! the row-level security policies of migration 5 enforce them again. Every
//! change records an activity (who, what, when) in the same transaction, with the
//! names involved copied at that moment. No history is invented for cards that
//! existed before this version.

use crate::error::map_constraint;
use crate::{Db, StoreError, WorkspaceTx};
use serde::Serialize;
use serde_json::{json, Value};
use sqlx::types::Json;
use sqlx::FromRow;
use tc_core::position::key_between;
use time::OffsetDateTime;
use uuid::Uuid;

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct Person {
    pub id: Uuid,
    pub display_name: String,
    pub email: String,
    /// Colour and initials they chose (`teal/AB`), if any.
    pub avatar: Option<String>,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct Label {
    pub id: Uuid,
    pub name: String,
    pub color: String,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct ChecklistItem {
    pub id: Uuid,
    pub checklist_id: Uuid,
    pub text: String,
    pub position: String,
    pub done: bool,
    pub done_by: Option<Uuid>,
    #[serde(with = "time::serde::rfc3339::option")]
    pub done_at: Option<OffsetDateTime>,
    pub assignee_id: Option<Uuid>,
    pub assignee_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub assignee_avatar: Option<String>,
    #[serde(with = "time::serde::rfc3339::option")]
    pub due_at: Option<OffsetDateTime>,
    /// Minutes before the deadline to remind the person responsible.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reminder_minutes: Option<i32>,
    /// The item became a card: it is only a reference, and its tick follows
    /// that card. `linked_card` is left out when the reader can't see the card.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub is_card: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub linked_card: Option<Json<Value>>,
}

/// Changes to a checklist item; what is `None` stays as it is.
#[derive(Debug, Clone, Default)]
pub struct ItemChange<'a> {
    pub text: Option<&'a str>,
    pub done: Option<bool>,
    /// `Some(None)` removes the assignee.
    pub assignee: Option<Option<Uuid>>,
    /// `Some(None)` removes the due date and time (and the reminder with it).
    pub due_at: Option<Option<OffsetDateTime>>,
    /// Minutes before the deadline; `Some(None)` removes the reminder.
    pub reminder: Option<Option<i32>>,
}

/// Turning a checklist item into a card.
#[derive(Debug, Clone)]
pub struct ItemToCard<'a> {
    pub title: &'a str,
    pub list_id: Uuid,
    pub keep_assignee: bool,
    /// The deadline and its reminder.
    pub keep_due: bool,
    /// Whether a ticked item becomes a completed card.
    pub keep_done: bool,
}

/// An item as it is before a change.
#[derive(FromRow)]
struct ItemBefore {
    text: String,
    done: bool,
    done_by: Option<Uuid>,
    assignee_id: Option<Uuid>,
    due_at: Option<OffsetDateTime>,
    reminder_minutes: Option<i32>,
    linked_card_id: Option<Uuid>,
    checklist: String,
}

fn rfc3339(t: OffsetDateTime) -> Option<String> {
    t.format(&time::format_description::well_known::Rfc3339)
        .ok()
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct ChecklistRow {
    pub id: Uuid,
    pub title: String,
    pub position: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Checklist {
    #[serde(flatten)]
    pub checklist: ChecklistRow,
    pub items: Vec<ChecklistItem>,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct Attachment {
    pub id: Uuid,
    pub kind: String,
    pub name: String,
    pub url: Option<String>,
    pub content_type: Option<String>,
    pub size_bytes: Option<i64>,
    pub uploader_id: Option<Uuid>,
    pub uploader_name: Option<String>,
    /// Its file didn't come along when the workspace was imported.
    pub unavailable: bool,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
}

/// A stored file's location facts (never sent to clients as-is).
#[derive(Debug, Clone, FromRow)]
pub struct StoredFile {
    pub id: Uuid,
    pub workspace_id: Uuid,
    pub kind: String,
    pub name: String,
    pub content_type: Option<String>,
    pub size_bytes: Option<i64>,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct Comment {
    pub id: Uuid,
    pub parent_id: Option<Uuid>,
    pub author_id: Option<Uuid>,
    pub author_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub author_avatar: Option<String>,
    pub body: String,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339::option")]
    pub edited_at: Option<OffsetDateTime>,
    pub deleted: bool,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct Activity {
    pub id: Uuid,
    pub actor_id: Option<Uuid>,
    pub actor_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actor_avatar: Option<String>,
    pub kind: String,
    pub data: Json<Value>,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub automation_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub automation_name: Option<String>,
    /// The AI client the change came through.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub via: Option<String>,
}

/// A card's dates, all exact moments.
#[derive(Debug, Clone, FromRow, Serialize)]
pub struct CardDates {
    #[serde(with = "time::serde::rfc3339::option")]
    pub start_at: Option<OffsetDateTime>,
    /// Whether the start is a chosen moment (`true`) or stands for a whole day.
    /// `None` in a change keeps how this card's start is meant; a start the card
    /// didn't have before is an exact moment.
    pub start_has_time: Option<bool>,
    #[serde(with = "time::serde::rfc3339::option")]
    pub due_at: Option<OffsetDateTime>,
    pub due_complete: bool,
    pub reminder_minutes: Option<i32>,
}

/// Everything shown in card details besides the card's own fields.
#[derive(Debug, Clone, Serialize)]
pub struct CardExtras {
    pub dates: CardDates,
    pub assignees: Vec<Person>,
    pub labels: Vec<Label>,
    pub board_labels: Vec<Label>,
    /// People who can access the board: possible assignees and @mentions.
    pub people: Vec<Person>,
    pub checklists: Vec<Checklist>,
    pub attachments: Vec<Attachment>,
    pub comments: Vec<Comment>,
    pub activity: Vec<Activity>,
    pub watching: bool,
    pub watching_list: bool,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct Notification {
    pub id: Uuid,
    pub workspace_id: Uuid,
    pub kind: String,
    pub board_id: Option<Uuid>,
    pub card_id: Option<Uuid>,
    pub actor_name: Option<String>,
    pub data: Json<Value>,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    pub read: bool,
}

/// An uploaded file's facts (the bytes are already on disk).
pub struct NewFile<'a> {
    pub id: Uuid,
    pub name: &'a str,
    pub content_type: &'a str,
    pub size: i64,
    pub sha256: &'a str,
}

/// A checklist item whose assignee lost access to the board.
#[derive(FromRow)]
struct ReleasedItem {
    board_id: Uuid,
    card_id: Uuid,
    text: String,
    user_id: Uuid,
    name: String,
}

/// What a write changed, for real-time events and notifications.
#[derive(Debug, Clone, Default)]
pub struct Effects {
    /// People who received a notification.
    pub notified: Vec<Uuid>,
    /// Other boards touched (cross-board moves and copies).
    pub boards: Vec<Uuid>,
}

impl WorkspaceTx {
    // ---------------------------------------------------------------- helpers

    /// Records one activity (actor = caller) in the current transaction.
    pub async fn log(
        &mut self,
        board_id: Uuid,
        card_id: Option<Uuid>,
        list_id: Option<Uuid>,
        kind: &str,
        data: Value,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "insert into activities (id, workspace_id, board_id, card_id, list_id, actor_id, kind, data)
             values ($1, $2, $3, $4, $5, $6, $7, $8)",
        )
        .bind(Uuid::now_v7())
        .bind(self.workspace_id)
        .bind(board_id)
        .bind(card_id)
        .bind(list_id)
        .bind(self.user_id)
        .bind(kind)
        .bind(Json(data))
        .execute(&mut *self.tx)
        .await?;
        Ok(())
    }

    pub(crate) async fn list_title(&mut self, list_id: Uuid) -> Result<String, StoreError> {
        sqlx::query_scalar("select title from lists where id = $1 and workspace_id = $2")
            .bind(list_id)
            .bind(self.workspace_id)
            .fetch_optional(&mut *self.tx)
            .await?
            .ok_or(StoreError::NotFound)
    }

    pub(crate) async fn board_title(&mut self, board_id: Uuid) -> Result<String, StoreError> {
        sqlx::query_scalar("select title from boards where id = $1 and workspace_id = $2")
            .bind(board_id)
            .bind(self.workspace_id)
            .fetch_optional(&mut *self.tx)
            .await?
            .ok_or(StoreError::NotFound)
    }

    /// The card's board, list and title (any state). `NotFound` when not on `board_id`.
    pub async fn card_ref(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
    ) -> Result<(Uuid, String, bool), StoreError> {
        let row: Option<(Uuid, String, bool)> = sqlx::query_as(
            "select list_id, title, archived_at is not null from cards
             where id = $1 and board_id = $2 and workspace_id = $3",
        )
        .bind(card_id)
        .bind(board_id)
        .bind(self.workspace_id)
        .fetch_optional(&mut *self.tx)
        .await?;
        row.ok_or(StoreError::NotFound)
    }

    /// An active (not archived) card of an active board, for edits.
    pub(crate) async fn editable_card(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
    ) -> Result<(Uuid, String), StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        let (list, title, archived) = self.card_ref(board_id, card_id).await?;
        if archived {
            return Err(StoreError::Conflict("card_archived"));
        }
        Ok((list, title))
    }

    async fn person_name(&mut self, user_id: Uuid) -> Result<String, StoreError> {
        sqlx::query_scalar("select display_name from users where id = $1")
            .bind(user_id)
            .fetch_optional(&mut *self.tx)
            .await?
            .ok_or(StoreError::NotFound)
    }

    /// Notifies `users` (never the caller, and only people who can see the
    /// board). Returns who was notified.
    pub async fn notify(
        &mut self,
        users: &[Uuid],
        kind: &str,
        board_id: Uuid,
        card_id: Option<Uuid>,
        data: Value,
    ) -> Result<Vec<Uuid>, StoreError> {
        if users.is_empty() {
            return Ok(Vec::new());
        }
        // Recipients first: the new rows can't be read back (RETURNING), since
        // notifications are visible only to the person they are for.
        let notified: Vec<Uuid> = sqlx::query_scalar(
            "select u from (select distinct unnest($1::uuid[]) as u) t
             where u <> $2 and tc_user_can_view_board(u, $3)
               and (not $4 or exists (select 1 from users x where x.id = u and x.checklist_notices))",
        )
        .bind(users)
        .bind(self.user_id)
        .bind(board_id)
        // Notices about checklist items can be switched off by each person.
        .bind(kind.starts_with("item_"))
        .fetch_all(&mut *self.tx)
        .await?;
        if notified.is_empty() {
            return Ok(notified);
        }
        sqlx::query(
            "insert into notifications (id, workspace_id, user_id, actor_id, kind, board_id, card_id, data)
             select gen_random_uuid(), $1, u, $2, $3, $4, $5, $6 from unnest($7::uuid[]) as u
             on conflict do nothing",
        )
        .bind(self.workspace_id)
        .bind(self.user_id)
        .bind(kind)
        .bind(board_id)
        .bind(card_id)
        .bind(Json(data))
        .bind(&notified)
        .execute(&mut *self.tx)
        .await?;
        self.notified.extend(notified.iter().copied());
        Ok(notified)
    }

    /// People watching a card, directly or through its list.
    pub async fn watchers(&mut self, card_id: Uuid) -> Result<Vec<Uuid>, StoreError> {
        Ok(sqlx::query_scalar(
            "select user_id from card_watchers where card_id = $1
             union
             select w.user_id from list_watchers w join cards c on c.list_id = w.list_id where c.id = $1",
        )
        .bind(card_id)
        .fetch_all(&mut *self.tx)
        .await?)
    }

    /// Notifies the watchers of a card about an activity.
    pub async fn notify_watchers(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        kind: &str,
        data: Value,
    ) -> Result<Vec<Uuid>, StoreError> {
        let watchers = self.watchers(card_id).await?;
        self.notify(&watchers, kind, board_id, Some(card_id), data)
            .await
    }

    // ---------------------------------------------------------------- details

    /// People who can see the board (assignable and mentionable).
    pub async fn board_people(&mut self, board_id: Uuid) -> Result<Vec<Person>, StoreError> {
        Ok(sqlx::query_as::<_, Person>(
            "select u.id, u.display_name, u.email::text as email, u.avatar
             from workspace_members m join users u on u.id = m.user_id
             where m.workspace_id = $1 and tc_user_can_view_board(m.user_id, $2)
             order by lower(u.display_name), u.id",
        )
        .bind(self.workspace_id)
        .bind(board_id)
        .fetch_all(&mut *self.tx)
        .await?)
    }

    pub async fn board_labels(&mut self, board_id: Uuid) -> Result<Vec<Label>, StoreError> {
        Ok(sqlx::query_as::<_, Label>(
            "select id, name, color from labels where board_id = $1 and workspace_id = $2
             order by created_at, id",
        )
        .bind(board_id)
        .bind(self.workspace_id)
        .fetch_all(&mut *self.tx)
        .await?)
    }

    pub async fn card_extras(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
    ) -> Result<CardExtras, StoreError> {
        let (list_id, _, _) = self.card_ref(board_id, card_id).await?;
        let dates = sqlx::query_as::<_, CardDates>(
            "select start_at, start_has_time, due_at, due_complete, reminder_minutes from cards where id = $1",
        )
        .bind(card_id)
        .fetch_one(&mut *self.tx)
        .await?;
        let assignees = sqlx::query_as::<_, Person>(
            "select u.id, u.display_name, u.email::text as email, u.avatar
             from card_assignees a join users u on u.id = a.user_id
             where a.card_id = $1 order by a.assigned_at, u.id",
        )
        .bind(card_id)
        .fetch_all(&mut *self.tx)
        .await?;
        let labels = sqlx::query_as::<_, Label>(
            "select l.id, l.name, l.color from card_labels cl join labels l on l.id = cl.label_id
             where cl.card_id = $1 order by l.created_at, l.id",
        )
        .bind(card_id)
        .fetch_all(&mut *self.tx)
        .await?;
        let board_labels = self.board_labels(board_id).await?;
        let people = self.board_people(board_id).await?;
        let lists = sqlx::query_as::<_, ChecklistRow>(
            "select id, title, position from checklists where card_id = $1 order by position",
        )
        .bind(card_id)
        .fetch_all(&mut *self.tx)
        .await?;
        let items = sqlx::query_as::<_, ChecklistItem>(
            "select i.id, i.checklist_id, i.text, i.position, i.done, i.done_by, i.done_at,
                    i.assignee_id, u.display_name as assignee_name, u.avatar as assignee_avatar, i.due_at,
                    i.reminder_minutes, i.linked_card_id is not null as is_card,
                    case when k.id is not null then jsonb_build_object('id', k.id, 'title', k.title, 'board_id', k.board_id,
                        'list_title', kl.title, 'archived', k.archived_at is not null) end as linked_card
             from checklist_items i left join users u on u.id = i.assignee_id
             left join cards k on k.id = i.linked_card_id
             left join lists kl on kl.id = k.list_id
             where i.card_id = $1 order by i.position, i.id",
        )
        .bind(card_id)
        .fetch_all(&mut *self.tx)
        .await?;
        let checklists = lists
            .into_iter()
            .map(|c| Checklist {
                items: items
                    .iter()
                    .filter(|i| i.checklist_id == c.id)
                    .cloned()
                    .collect(),
                checklist: c,
            })
            .collect();
        let attachments = self.attachments(card_id).await?;
        let comments = sqlx::query_as::<_, Comment>(
            "select c.id, c.parent_id, c.author_id, coalesce(u.display_name, c.author_name) as author_name, u.avatar as author_avatar,
                    case when c.deleted_at is null then c.body else '' end as body,
                    c.created_at, c.edited_at, c.deleted_at is not null as deleted
             from comments c left join users u on u.id = c.author_id
             where c.card_id = $1 order by c.created_at, c.id",
        )
        .bind(card_id)
        .fetch_all(&mut *self.tx)
        .await?;
        let activity = sqlx::query_as::<_, Activity>(
            "select a.id, a.actor_id, coalesce(u.display_name, a.actor_name) as actor_name, u.avatar as actor_avatar, a.kind, a.data, a.created_at, a.automation_id, a.via,
                    (select x.name from automations x where x.id = a.automation_id) as automation_name
             from activities a left join users u on u.id = a.actor_id
             where a.card_id = $1 order by a.created_at desc, a.id desc limit 200",
        )
        .bind(card_id)
        .fetch_all(&mut *self.tx)
        .await?;
        let (watching, watching_list): (bool, bool) = sqlx::query_as(
            "select exists (select 1 from card_watchers where card_id = $1 and user_id = tc_current_user()),
                    exists (select 1 from list_watchers where list_id = $2 and user_id = tc_current_user())",
        )
        .bind(card_id)
        .bind(list_id)
        .fetch_one(&mut *self.tx)
        .await?;
        Ok(CardExtras {
            dates,
            assignees,
            labels,
            board_labels,
            people,
            checklists,
            attachments,
            comments,
            activity,
            watching,
            watching_list,
        })
    }

    // ------------------------------------------------------------ assignments

    /// Assigns or unassigns a person. Only people who can see the board can be
    /// assigned (`not_eligible`). Returns the people to notify.
    pub async fn set_assignee(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        user_id: Uuid,
        assigned: bool,
    ) -> Result<Effects, StoreError> {
        let (_, title) = self.editable_card(board_id, card_id).await?;
        let name = self.person_name(user_id).await?;
        let mut effects = Effects::default();
        if assigned {
            let eligible: bool = sqlx::query_scalar("select tc_user_can_view_board($1, $2)")
                .bind(user_id)
                .bind(board_id)
                .fetch_one(&mut *self.tx)
                .await?;
            if !eligible {
                return Err(StoreError::Invalid("not_eligible"));
            }
            let added = sqlx::query(
                "insert into card_assignees (card_id, user_id, workspace_id, assigned_by)
                 values ($1, $2, $3, $4) on conflict do nothing",
            )
            .bind(card_id)
            .bind(user_id)
            .bind(self.workspace_id)
            .bind(self.user_id)
            .execute(&mut *self.tx)
            .await
            .map_err(|e| map_constraint(e, "already_assigned"))?;
            if added.rows_affected() == 1 {
                self.log(
                    board_id,
                    Some(card_id),
                    None,
                    "member_assigned",
                    json!({ "user_id": user_id, "name": name }),
                )
                .await?;
                effects.notified = self
                    .notify(
                        &[user_id],
                        "assigned",
                        board_id,
                        Some(card_id),
                        json!({ "card": title }),
                    )
                    .await?;
            }
        } else {
            let removed =
                sqlx::query("delete from card_assignees where card_id = $1 and user_id = $2")
                    .bind(card_id)
                    .bind(user_id)
                    .execute(&mut *self.tx)
                    .await?;
            if removed.rows_affected() == 1 {
                self.log(
                    board_id,
                    Some(card_id),
                    None,
                    "member_unassigned",
                    json!({ "user_id": user_id, "name": name }),
                )
                .await?;
            }
        }
        Ok(effects)
    }

    /// Removes assignments (of cards and checklist items) of people who can no
    /// longer see the cards' boards
    /// (after a visibility, membership or cross-board change).
    pub async fn prune_assignees(&mut self, board_id: Uuid) -> Result<u64, StoreError> {
        let removed: Vec<(Uuid, Uuid, String)> = sqlx::query_as(
            "delete from card_assignees a using cards c, users u
             where a.card_id = c.id and u.id = a.user_id and c.board_id = $1
               and not tc_user_can_view_board(a.user_id, c.board_id)
             returning a.card_id, a.user_id, u.display_name",
        )
        .bind(board_id)
        .fetch_all(&mut *self.tx)
        .await?;
        for (card, user, name) in &removed {
            self.log(
                board_id,
                Some(*card),
                None,
                "member_unassigned",
                json!({ "user_id": user, "name": name, "reason": "no_access" }),
            )
            .await?;
        }
        let items: Vec<ReleasedItem> = sqlx::query_as(
            "with gone as (
                 select i.id, i.assignee_id from checklist_items i join cards c on c.id = i.card_id
                 where c.board_id = $1 and i.assignee_id is not null
                   and not tc_user_can_view_board(i.assignee_id, c.board_id))
             update checklist_items i set assignee_id = null from gone, users u
             where i.id = gone.id and u.id = gone.assignee_id
             returning $1::uuid as board_id, i.card_id, i.text, u.id as user_id, u.display_name as name",
        )
        .bind(board_id)
        .fetch_all(&mut *self.tx)
        .await?;
        self.log_released_items(&items).await?;
        Ok((removed.len() + items.len()) as u64)
    }

    async fn log_released_items(&mut self, items: &[ReleasedItem]) -> Result<(), StoreError> {
        for i in items {
            self.log(
                i.board_id,
                Some(i.card_id),
                None,
                "checklist_item_unassigned",
                json!({ "text": i.text, "user_id": i.user_id, "name": i.name, "reason": "no_access" }),
            )
            .await?;
        }
        Ok(())
    }

    /// Unassigns a person from private boards they are about to lose access to.
    /// Runs *before* the change, while the caller can still see those cards
    /// (afterwards row-level security would hide them from a person leaving).
    /// - `leaving_board = Some(b)`: the person leaves (or is removed from) board
    ///   `b`; they lose it if it is private and they are not a workspace owner/admin.
    /// - `leaving_board = None`: the person stops being a workspace owner/admin;
    ///   they lose every private board they are not an explicit member of.
    pub async fn release_assignments(
        &mut self,
        user_id: Uuid,
        leaving_board: Option<Uuid>,
    ) -> Result<u64, StoreError> {
        let removed: Vec<(Uuid, Uuid, String)> = sqlx::query_as(
            "delete from card_assignees a using cards c, boards b, users u
             where a.card_id = c.id and c.board_id = b.id and u.id = a.user_id
               and a.user_id = $1 and a.workspace_id = $3 and b.visibility = 'private'
               and case
                   when $2::uuid is not null then
                       b.id = $2 and not exists (
                           select 1 from workspace_members m
                           where m.workspace_id = b.workspace_id and m.user_id = $1
                             and m.role in ('owner', 'admin'))
                   else not exists (
                       select 1 from board_members bm where bm.board_id = b.id and bm.user_id = $1)
               end
             returning c.board_id, a.card_id, u.display_name",
        )
        .bind(user_id)
        .bind(leaving_board)
        .bind(self.workspace_id)
        .fetch_all(&mut *self.tx)
        .await?;
        for (board, card, name) in &removed {
            self.log(
                *board,
                Some(*card),
                None,
                "member_unassigned",
                json!({ "user_id": user_id, "name": name, "reason": "no_access" }),
            )
            .await?;
        }
        let items: Vec<ReleasedItem> = sqlx::query_as(
            "update checklist_items i set assignee_id = null from cards c, boards b, users u
             where i.card_id = c.id and c.board_id = b.id and u.id = $1
               and i.assignee_id = $1 and i.workspace_id = $3 and b.visibility = 'private'
               and case
                   when $2::uuid is not null then
                       b.id = $2 and not exists (
                           select 1 from workspace_members m
                           where m.workspace_id = b.workspace_id and m.user_id = $1
                             and m.role in ('owner', 'admin'))
                   else not exists (
                       select 1 from board_members bm where bm.board_id = b.id and bm.user_id = $1)
               end
             returning c.board_id, i.card_id, i.text, u.id as user_id, u.display_name as name",
        )
        .bind(user_id)
        .bind(leaving_board)
        .bind(self.workspace_id)
        .fetch_all(&mut *self.tx)
        .await?;
        self.log_released_items(&items).await?;
        Ok((removed.len() + items.len()) as u64)
    }

    // ----------------------------------------------------------------- labels

    pub async fn create_label(
        &mut self,
        board_id: Uuid,
        name: &str,
        color: &str,
    ) -> Result<Label, StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        let count: i64 = sqlx::query_scalar("select count(*) from labels where board_id = $1")
            .bind(board_id)
            .fetch_one(&mut *self.tx)
            .await?;
        if count >= 100 {
            return Err(StoreError::Conflict("too_many_labels"));
        }
        Ok(sqlx::query_as::<_, Label>(
            "insert into labels (id, workspace_id, board_id, name, color, created_by)
             values ($1, $2, $3, $4, $5, $6) returning id, name, color",
        )
        .bind(Uuid::now_v7())
        .bind(self.workspace_id)
        .bind(board_id)
        .bind(name)
        .bind(color)
        .bind(self.user_id)
        .fetch_one(&mut *self.tx)
        .await?)
    }

    pub async fn update_label(
        &mut self,
        board_id: Uuid,
        label_id: Uuid,
        name: &str,
        color: &str,
    ) -> Result<Label, StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        sqlx::query_as::<_, Label>(
            "update labels set name = $3, color = $4 where id = $1 and board_id = $2
             returning id, name, color",
        )
        .bind(label_id)
        .bind(board_id)
        .bind(name)
        .bind(color)
        .fetch_optional(&mut *self.tx)
        .await?
        .ok_or(StoreError::NotFound)
    }

    pub async fn delete_label(&mut self, board_id: Uuid, label_id: Uuid) -> Result<(), StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        let deleted = sqlx::query("delete from labels where id = $1 and board_id = $2")
            .bind(label_id)
            .bind(board_id)
            .execute(&mut *self.tx)
            .await?;
        if deleted.rows_affected() == 0 {
            return Err(StoreError::NotFound);
        }
        Ok(())
    }

    /// Adds or removes a label (of the card's own board) on a card.
    pub async fn set_card_label(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        label_id: Uuid,
        on: bool,
    ) -> Result<(), StoreError> {
        self.editable_card(board_id, card_id).await?;
        let label: Option<(String, String)> =
            sqlx::query_as("select name, color from labels where id = $1 and board_id = $2")
                .bind(label_id)
                .bind(board_id)
                .fetch_optional(&mut *self.tx)
                .await?;
        let (name, color) = label.ok_or(StoreError::NotFound)?;
        let changed = if on {
            sqlx::query(
                "insert into card_labels (card_id, label_id, workspace_id) values ($1, $2, $3)
                 on conflict do nothing",
            )
            .bind(card_id)
            .bind(label_id)
            .bind(self.workspace_id)
            .execute(&mut *self.tx)
            .await?
            .rows_affected()
        } else {
            sqlx::query("delete from card_labels where card_id = $1 and label_id = $2")
                .bind(card_id)
                .bind(label_id)
                .execute(&mut *self.tx)
                .await?
                .rows_affected()
        };
        if changed == 1 {
            let kind = if on { "label_added" } else { "label_removed" };
            self.log(
                board_id,
                Some(card_id),
                None,
                kind,
                json!({ "name": name, "color": color, "label_id": label_id }),
            )
            .await?;
        }
        Ok(())
    }

    // ------------------------------------------------------------------ dates

    /// Replaces the card's dates. Returns who was notified.
    pub async fn set_card_dates(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        dates: &CardDates,
    ) -> Result<Effects, StoreError> {
        let (_, title) = self.editable_card(board_id, card_id).await?;
        if let (Some(s), Some(d)) = (dates.start_at, dates.due_at) {
            if s > d {
                return Err(StoreError::Invalid("start_after_due"));
            }
        }
        let before = sqlx::query_as::<_, CardDates>(
            "select start_at, start_has_time, due_at, due_complete, reminder_minutes from cards where id = $1",
        )
        .bind(card_id)
        .fetch_one(&mut *self.tx)
        .await?;
        let start_has_time = dates.start_at.is_some()
            && dates
                .start_has_time
                .unwrap_or(before.start_at.is_none() || before.start_has_time.unwrap_or(false));
        sqlx::query(
            "update cards set start_at = $2, due_at = $3, due_complete = $4, reminder_minutes = $5,
                    start_has_time = $6, version = version + 1, updated_at = now()
             where id = $1",
        )
        .bind(card_id)
        .bind(dates.start_at)
        .bind(dates.due_at)
        .bind(dates.due_complete)
        .bind(if dates.due_at.is_some() {
            dates.reminder_minutes
        } else {
            None
        })
        .bind(start_has_time)
        .execute(&mut *self.tx)
        .await?;
        let mut effects = Effects::default();
        let fmt = |d: Option<OffsetDateTime>| d.and_then(rfc3339);
        if before.start_at != dates.start_at || before.due_at != dates.due_at {
            let data = json!({ "start_at": fmt(dates.start_at), "due_at": fmt(dates.due_at),
                "start_has_time": start_has_time });
            self.log(board_id, Some(card_id), None, "dates_changed", data.clone())
                .await?;
            if before.due_at != dates.due_at {
                let mut payload = data;
                payload["card"] = json!(title);
                effects.notified = self
                    .notify_watchers(board_id, card_id, "due_changed", payload)
                    .await?;
            }
        }
        if before.due_complete != dates.due_complete {
            let kind = if dates.due_complete {
                "card_completed"
            } else {
                "card_reopened"
            };
            self.log(board_id, Some(card_id), None, kind, json!({}))
                .await?;
            self.after_completion(card_id, dates.due_complete).await?;
            effects.notified = self.notified.clone();
        }
        Ok(effects)
    }

    /// What follows from completing or reopening a card: the checklist items it
    /// came from say so in their own cards' history (their ticks already
    /// followed, by trigger), and people waiting for it are told.
    async fn after_completion(&mut self, card_id: Uuid, done: bool) -> Result<(), StoreError> {
        let items: Vec<(Uuid, Uuid, Uuid, String, String)> = sqlx::query_as(
            "select c.board_id, c.id, i.id, i.text, k.title
             from checklist_items i join checklists k on k.id = i.checklist_id join cards c on c.id = i.card_id
             where i.linked_card_id = $1 and tc_can_edit_card(c.id) and c.archived_at is null",
        )
        .bind(card_id)
        .fetch_all(&mut *self.tx)
        .await?;
        for (board, parent, item, text, checklist) in items {
            let kind = if done {
                "checklist_item_completed"
            } else {
                "checklist_item_reopened"
            };
            self.log(
                board,
                Some(parent),
                None,
                kind,
                json!({ "text": text, "item_id": item, "checklist": checklist }),
            )
            .await?;
        }
        let told: Vec<Uuid> = sqlx::query_scalar("select tc_blocker_notices($1)")
            .bind(card_id)
            .fetch_all(&mut *self.tx)
            .await?;
        self.notified.extend(told);
        Ok(())
    }

    // ------------------------------------------------------------- checklists

    pub async fn add_checklist(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        title: &str,
    ) -> Result<Uuid, StoreError> {
        self.editable_card(board_id, card_id).await?;
        let count: i64 = sqlx::query_scalar("select count(*) from checklists where card_id = $1")
            .bind(card_id)
            .fetch_one(&mut *self.tx)
            .await?;
        if count >= 20 {
            return Err(StoreError::Conflict("too_many_checklists"));
        }
        let last: Option<String> =
            sqlx::query_scalar("select max(position) from checklists where card_id = $1")
                .bind(card_id)
                .fetch_one(&mut *self.tx)
                .await?;
        let id = Uuid::now_v7();
        sqlx::query(
            "insert into checklists (id, workspace_id, card_id, title, position, created_by)
             values ($1, $2, $3, $4, $5, $6)",
        )
        .bind(id)
        .bind(self.workspace_id)
        .bind(card_id)
        .bind(title)
        .bind(key_between(last.as_deref(), None)?)
        .bind(self.user_id)
        .execute(&mut *self.tx)
        .await?;
        self.log(
            board_id,
            Some(card_id),
            None,
            "checklist_added",
            json!({ "title": title }),
        )
        .await?;
        Ok(id)
    }

    async fn checklist_title(
        &mut self,
        card_id: Uuid,
        checklist_id: Uuid,
    ) -> Result<String, StoreError> {
        sqlx::query_scalar("select title from checklists where id = $1 and card_id = $2")
            .bind(checklist_id)
            .bind(card_id)
            .fetch_optional(&mut *self.tx)
            .await?
            .ok_or(StoreError::NotFound)
    }

    pub async fn rename_checklist(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        checklist_id: Uuid,
        title: &str,
    ) -> Result<(), StoreError> {
        self.editable_card(board_id, card_id).await?;
        let old = self.checklist_title(card_id, checklist_id).await?;
        sqlx::query("update checklists set title = $2 where id = $1")
            .bind(checklist_id)
            .bind(title)
            .execute(&mut *self.tx)
            .await?;
        if old != title {
            self.log(
                board_id,
                Some(card_id),
                None,
                "checklist_renamed",
                json!({ "from": old, "to": title }),
            )
            .await?;
        }
        Ok(())
    }

    pub async fn delete_checklist(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        checklist_id: Uuid,
    ) -> Result<(), StoreError> {
        self.editable_card(board_id, card_id).await?;
        let title = self.checklist_title(card_id, checklist_id).await?;
        sqlx::query("delete from checklists where id = $1 and card_id = $2")
            .bind(checklist_id)
            .bind(card_id)
            .execute(&mut *self.tx)
            .await?;
        self.log(
            board_id,
            Some(card_id),
            None,
            "checklist_removed",
            json!({ "title": title }),
        )
        .await?;
        Ok(())
    }

    pub async fn add_checklist_item(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        checklist_id: Uuid,
        text: &str,
    ) -> Result<Uuid, StoreError> {
        self.editable_card(board_id, card_id).await?;
        let checklist = self.checklist_title(card_id, checklist_id).await?;
        let count: i64 =
            sqlx::query_scalar("select count(*) from checklist_items where checklist_id = $1")
                .bind(checklist_id)
                .fetch_one(&mut *self.tx)
                .await?;
        if count >= 200 {
            return Err(StoreError::Conflict("too_many_items"));
        }
        let last: Option<String> =
            sqlx::query_scalar("select max(position) from checklist_items where checklist_id = $1")
                .bind(checklist_id)
                .fetch_one(&mut *self.tx)
                .await?;
        let id = Uuid::now_v7();
        sqlx::query(
            "insert into checklist_items (id, workspace_id, checklist_id, card_id, text, position, created_by)
             values ($1, $2, $3, $4, $5, $6, $7)",
        )
        .bind(id)
        .bind(self.workspace_id)
        .bind(checklist_id)
        .bind(card_id)
        .bind(text)
        .bind(key_between(last.as_deref(), None)?)
        .bind(self.user_id)
        .execute(&mut *self.tx)
        .await?;
        self.log(
            board_id,
            Some(card_id),
            None,
            "checklist_item_added",
            json!({ "text": text, "checklist": checklist }),
        )
        .await?;
        Ok(id)
    }

    /// Edits an item: its text, done state, assignee (one person who can see
    /// the board, otherwise `not_eligible`) and due date and time. Each part
    /// changes on its own, so people editing different parts at the same time
    /// never undo each other. The card's own members and dates stay as they are.
    pub async fn update_checklist_item(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        item_id: Uuid,
        change: ItemChange<'_>,
    ) -> Result<(), StoreError> {
        let ItemChange {
            text,
            done,
            assignee,
            due_at,
            reminder,
        } = change;
        let (_, card_title) = self.editable_card(board_id, card_id).await?;
        let before = self.item_before(card_id, item_id).await?;
        if before.linked_card_id.is_some() {
            // Everything about it is changed on the card it became.
            return Err(StoreError::Conflict("item_is_card"));
        }
        let (old_text, old_done, old_assignee, old_due) =
            (before.text, before.done, before.assignee_id, before.due_at);
        let checklist = before.checklist;
        let assignee = assignee.filter(|a| *a != old_assignee);
        let due_at = due_at.filter(|d| *d != old_due);
        let due_now = due_at.unwrap_or(old_due);
        if due_now.is_none() && reminder.flatten().is_some() {
            return Err(StoreError::Invalid("reminder_without_due"));
        }
        let reminder = due_now.and(reminder.unwrap_or(before.reminder_minutes));
        if let Some(Some(person)) = assignee {
            let eligible: bool = sqlx::query_scalar("select tc_user_can_view_board($1, $2)")
                .bind(person)
                .bind(board_id)
                .fetch_one(&mut *self.tx)
                .await?;
            if !eligible {
                return Err(StoreError::Invalid("not_eligible"));
            }
        }
        sqlx::query(
            "update checklist_items set
                text = coalesce($2, text),
                done = coalesce($3, done),
                done_by = case when coalesce($3, done) then coalesce(case when done then done_by end, $4) end,
                done_at = case when coalesce($3, done) then coalesce(case when done then done_at end, now()) end,
                assignee_id = case when $5 then $6 else assignee_id end,
                due_at = case when $7 then $8 else due_at end,
                reminder_minutes = $9
             where id = $1",
        )
        .bind(item_id)
        .bind(text)
        .bind(done)
        .bind(self.user_id)
        .bind(assignee.is_some())
        .bind(assignee.flatten())
        .bind(due_at.is_some())
        .bind(due_at.flatten())
        .bind(reminder)
        .execute(&mut *self.tx)
        .await?;
        let shown = text.unwrap_or(&old_text).to_string();
        let about = |more: Value| {
            let mut data = json!({ "text": shown, "item_id": item_id, "checklist": checklist });
            if let (Some(d), Some(m)) = (data.as_object_mut(), more.as_object()) {
                d.extend(m.clone());
            }
            data
        };
        if let Some(d) = done.filter(|d| *d != old_done) {
            let kind = if d {
                "checklist_item_completed"
            } else {
                "checklist_item_reopened"
            };
            self.log(board_id, Some(card_id), None, kind, about(json!({})))
                .await?;
        }
        if let Some(t) = text.filter(|t| *t != old_text) {
            self.log(
                board_id,
                Some(card_id),
                None,
                "checklist_item_edited",
                json!({ "from": old_text, "to": t }),
            )
            .await?;
        }
        if let Some(to) = assignee {
            let (kind, person) = match (to, old_assignee) {
                (Some(p), _) => ("checklist_item_assigned", p),
                (None, Some(p)) => ("checklist_item_unassigned", p),
                (None, None) => unreachable!("only real changes are left"),
            };
            let name = self.person_name(person).await?;
            self.log(
                board_id,
                Some(card_id),
                None,
                kind,
                about(json!({ "user_id": person, "name": name })),
            )
            .await?;
            if to.is_some() {
                let board = self.board_title(board_id).await?;
                self.notify(
                    &[person],
                    "item_assigned",
                    board_id,
                    Some(card_id),
                    json!({ "card": card_title, "board": board, "item": shown, "item_id": item_id,
                            "due_at": due_now.and_then(rfc3339) }),
                )
                .await?;
            }
        }
        if let Some(to) = due_at {
            let kind = if to.is_some() {
                "checklist_item_due_set"
            } else {
                "checklist_item_due_cleared"
            };
            self.log(
                board_id,
                Some(card_id),
                None,
                kind,
                about(json!({ "due_at": to.and_then(rfc3339) })),
            )
            .await?;
        }
        Ok(())
    }

    async fn item_before(
        &mut self,
        card_id: Uuid,
        item_id: Uuid,
    ) -> Result<ItemBefore, StoreError> {
        sqlx::query_as::<_, ItemBefore>(
            "select i.text, i.done, i.done_by, i.assignee_id, i.due_at, i.reminder_minutes, i.linked_card_id,
                    k.title as checklist
             from checklist_items i join checklists k on k.id = i.checklist_id
             where i.id = $1 and i.card_id = $2 for update of i",
        )
        .bind(item_id)
        .bind(card_id)
        .fetch_optional(&mut *self.tx)
        .await?
        .ok_or(StoreError::NotFound)
    }

    /// Turns a checklist item into a card of its own on the same board. The
    /// item stays in its checklist as a reference: who is responsible, the
    /// deadline and the reminder move to the card, and from then on the item is
    /// ticked exactly when the card is complete. Returns the card and whether it
    /// is new: asking twice gives the same card.
    pub async fn item_to_card(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        item_id: Uuid,
        want: ItemToCard<'_>,
    ) -> Result<(Uuid, bool), StoreError> {
        let (_, parent) = self.editable_card(board_id, card_id).await?;
        let item = self.item_before(card_id, item_id).await?;
        if let Some(existing) = item.linked_card_id {
            return Ok((existing, false));
        }
        let card = self
            .create_card(board_id, want.list_id, want.title)
            .await?
            .id;
        let done = item.done && want.keep_done;
        let due = item.due_at.filter(|_| want.keep_due);
        sqlx::query(
            "update cards set due_at = $2, reminder_minutes = $3, due_complete = $4 where id = $1",
        )
        .bind(card)
        .bind(due)
        .bind(due.and(item.reminder_minutes))
        .bind(done)
        .execute(&mut *self.tx)
        .await?;
        if let Some(person) = item.assignee_id.filter(|_| want.keep_assignee) {
            // They already know about this work, so they aren't told again.
            sqlx::query(
                "insert into card_assignees (card_id, user_id, workspace_id, assigned_by)
                 select $1, $2, $3, $4 where tc_user_can_view_board($2, $5)",
            )
            .bind(card)
            .bind(person)
            .bind(self.workspace_id)
            .bind(self.user_id)
            .bind(board_id)
            .execute(&mut *self.tx)
            .await?;
        }
        sqlx::query(
            "update checklist_items set linked_card_id = $2, assignee_id = null, due_at = null, reminder_minutes = null,
                    done = $3, done_by = case when $3 then $4 end, done_at = case when $3 then done_at end
             where id = $1",
        )
        .bind(item_id)
        .bind(card)
        .bind(done)
        .bind(item.done_by)
        .execute(&mut *self.tx)
        .await?;
        let list = self.list_title(want.list_id).await?;
        self.log(
            board_id,
            Some(card_id),
            None,
            "checklist_item_converted",
            json!({ "text": item.text, "checklist": item.checklist, "item_id": item_id,
                    "card_id": card, "to": want.title, "list": list }),
        )
        .await?;
        self.log(
            board_id,
            Some(card),
            None,
            "card_from_item",
            json!({ "from": parent, "text": item.text, "checklist": item.checklist }),
        )
        .await?;
        Ok((card, true))
    }

    pub async fn delete_checklist_item(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        item_id: Uuid,
    ) -> Result<(), StoreError> {
        self.editable_card(board_id, card_id).await?;
        let text: Option<String> = sqlx::query_scalar(
            "delete from checklist_items where id = $1 and card_id = $2 returning text",
        )
        .bind(item_id)
        .bind(card_id)
        .fetch_optional(&mut *self.tx)
        .await?;
        let text = text.ok_or(StoreError::NotFound)?;
        self.log(
            board_id,
            Some(card_id),
            None,
            "checklist_item_removed",
            json!({ "text": text }),
        )
        .await?;
        Ok(())
    }

    // ------------------------------------------------------------ attachments

    pub async fn attachments(&mut self, card_id: Uuid) -> Result<Vec<Attachment>, StoreError> {
        Ok(sqlx::query_as::<_, Attachment>(
            "select a.id, a.kind, a.name, a.url, a.content_type, a.size_bytes, a.uploader_id,
                    coalesce(u.display_name, a.uploader_name) as uploader_name, a.unavailable, a.created_at
             from attachments a left join users u on u.id = a.uploader_id
             where a.card_id = $1 order by a.created_at desc, a.id",
        )
        .bind(card_id)
        .fetch_all(&mut *self.tx)
        .await?)
    }

    /// Total bytes of files stored for this workspace.
    pub async fn workspace_attachment_bytes(&mut self) -> Result<i64, StoreError> {
        Ok(sqlx::query_scalar(
            "select coalesce(sum(size_bytes), 0)::bigint from attachments
             where workspace_id = $1 and kind = 'file' and not unavailable",
        )
        .bind(self.workspace_id)
        .fetch_one(&mut *self.tx)
        .await?)
    }

    /// Records an uploaded file (already written to disk under `file.id`).
    pub async fn add_file_attachment(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        file: NewFile<'_>,
    ) -> Result<(), StoreError> {
        let NewFile {
            id,
            name,
            content_type,
            size,
            sha256,
        } = file;
        self.editable_card(board_id, card_id).await?;
        sqlx::query(
            "insert into attachments (id, workspace_id, card_id, uploader_id, kind, name, content_type, size_bytes, sha256)
             values ($1, $2, $3, $4, 'file', $5, $6, $7, $8)",
        )
        .bind(id)
        .bind(self.workspace_id)
        .bind(card_id)
        .bind(self.user_id)
        .bind(name)
        .bind(content_type)
        .bind(size)
        .bind(sha256)
        .execute(&mut *self.tx)
        .await?;
        self.log(
            board_id,
            Some(card_id),
            None,
            "attachment_added",
            json!({ "name": name, "kind": "file" }),
        )
        .await?;
        Ok(())
    }

    pub async fn add_link_attachment(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        name: &str,
        url: &str,
    ) -> Result<Uuid, StoreError> {
        self.editable_card(board_id, card_id).await?;
        let id = Uuid::now_v7();
        sqlx::query(
            "insert into attachments (id, workspace_id, card_id, uploader_id, kind, name, url)
             values ($1, $2, $3, $4, 'link', $5, $6)",
        )
        .bind(id)
        .bind(self.workspace_id)
        .bind(card_id)
        .bind(self.user_id)
        .bind(name)
        .bind(url)
        .execute(&mut *self.tx)
        .await?;
        self.log(
            board_id,
            Some(card_id),
            None,
            "attachment_added",
            json!({ "name": name, "kind": "link" }),
        )
        .await?;
        Ok(id)
    }

    /// A stored attachment of a card the caller can see.
    pub async fn stored_file(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        id: Uuid,
    ) -> Result<StoredFile, StoreError> {
        self.card_ref(board_id, card_id).await?;
        sqlx::query_as::<_, StoredFile>(
            "select id, workspace_id, kind, name, content_type, size_bytes from attachments
             where id = $1 and card_id = $2",
        )
        .bind(id)
        .bind(card_id)
        .fetch_optional(&mut *self.tx)
        .await?
        .ok_or(StoreError::NotFound)
    }

    /// Deletes an attachment record; returns it so the caller removes the file.
    pub async fn delete_attachment(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        id: Uuid,
    ) -> Result<StoredFile, StoreError> {
        self.editable_card(board_id, card_id).await?;
        let file = self.stored_file(board_id, card_id, id).await?;
        sqlx::query("delete from attachments where id = $1 and card_id = $2")
            .bind(id)
            .bind(card_id)
            .execute(&mut *self.tx)
            .await?;
        self.log(
            board_id,
            Some(card_id),
            None,
            "attachment_removed",
            json!({ "name": file.name, "kind": file.kind }),
        )
        .await?;
        Ok(file)
    }

    // --------------------------------------------------------------- comments

    /// Adds a comment (or a reply). Notifies mentioned people, the author of the
    /// comment replied to and the card's watchers.
    pub async fn add_comment(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        body: &str,
        parent_id: Option<Uuid>,
        mentions: &[Uuid],
    ) -> Result<(Uuid, Effects), StoreError> {
        let (_, title) = self.editable_card(board_id, card_id).await?;
        // Replies are one level deep: a reply to a reply joins its thread.
        let (parent, parent_author) = match parent_id {
            Some(p) => {
                let row: Option<(Option<Uuid>, Option<Uuid>, bool)> = sqlx::query_as(
                    "select parent_id, author_id, deleted_at is not null from comments where id = $1 and card_id = $2",
                )
                .bind(p)
                .bind(card_id)
                .fetch_optional(&mut *self.tx)
                .await?;
                let (pp, author, _) = row.ok_or(StoreError::NotFound)?;
                (Some(pp.unwrap_or(p)), author)
            }
            None => (None, None),
        };
        let id = Uuid::now_v7();
        sqlx::query(
            "insert into comments (id, workspace_id, card_id, author_id, parent_id, body)
             values ($1, $2, $3, $4, $5, $6)",
        )
        .bind(id)
        .bind(self.workspace_id)
        .bind(card_id)
        .bind(self.user_id)
        .bind(parent)
        .bind(body)
        .execute(&mut *self.tx)
        .await?;
        self.log(
            board_id,
            Some(card_id),
            None,
            "comment_added",
            json!({ "comment_id": id, "reply": parent.is_some() }),
        )
        .await?;
        let excerpt: String = body.chars().take(140).collect();
        let data = json!({ "card": title, "excerpt": excerpt, "comment_id": id });
        let mut effects = Effects::default();
        effects.notified.extend(
            self.notify(mentions, "mention", board_id, Some(card_id), data.clone())
                .await?,
        );
        if let Some(author) = parent_author.filter(|a| !mentions.contains(a)) {
            effects.notified.extend(
                self.notify(&[author], "reply", board_id, Some(card_id), data.clone())
                    .await?,
            );
        }
        let watchers: Vec<Uuid> = self
            .watchers(card_id)
            .await?
            .into_iter()
            .filter(|w| !mentions.contains(w) && Some(*w) != parent_author)
            .collect();
        effects.notified.extend(
            self.notify(&watchers, "comment", board_id, Some(card_id), data)
                .await?,
        );
        Ok((id, effects))
    }

    /// Edits one's own comment.
    pub async fn edit_comment(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        comment_id: Uuid,
        body: &str,
        mentions: &[Uuid],
    ) -> Result<Effects, StoreError> {
        let (_, title) = self.editable_card(board_id, card_id).await?;
        let row: Option<(Option<Uuid>, bool, String)> = sqlx::query_as(
            "select author_id, deleted_at is not null, body from comments where id = $1 and card_id = $2",
        )
        .bind(comment_id)
        .bind(card_id)
        .fetch_optional(&mut *self.tx)
        .await?;
        let (author, deleted, old) = row.ok_or(StoreError::NotFound)?;
        if deleted {
            return Err(StoreError::Conflict("comment_deleted"));
        }
        if author != Some(self.user_id) {
            return Err(StoreError::Forbidden);
        }
        sqlx::query("update comments set body = $2, edited_at = now() where id = $1")
            .bind(comment_id)
            .bind(body)
            .execute(&mut *self.tx)
            .await?;
        self.log(
            board_id,
            Some(card_id),
            None,
            "comment_edited",
            json!({ "comment_id": comment_id }),
        )
        .await?;
        // Only people newly mentioned by the edit are notified.
        let new_mentions: Vec<Uuid> = mentions
            .iter()
            .copied()
            .filter(|m| !old.contains(&m.to_string()))
            .collect();
        let excerpt: String = body.chars().take(140).collect();
        let notified = self
            .notify(
                &new_mentions,
                "mention",
                board_id,
                Some(card_id),
                json!({ "card": title, "excerpt": excerpt, "comment_id": comment_id }),
            )
            .await?;
        Ok(Effects {
            notified,
            boards: Vec::new(),
        })
    }

    /// Deletes a comment (soft: the thread keeps a "deleted" marker). The author
    /// may always; `moderator` (board managers) may delete anyone's.
    pub async fn delete_comment(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        comment_id: Uuid,
        moderator: bool,
    ) -> Result<(), StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        self.card_ref(board_id, card_id).await?;
        let row: Option<(Option<Uuid>, bool)> = sqlx::query_as(
            "select author_id, deleted_at is not null from comments where id = $1 and card_id = $2",
        )
        .bind(comment_id)
        .bind(card_id)
        .fetch_optional(&mut *self.tx)
        .await?;
        let (author, deleted) = row.ok_or(StoreError::NotFound)?;
        if deleted {
            return Err(StoreError::Conflict("comment_deleted"));
        }
        if author != Some(self.user_id) && !moderator {
            return Err(StoreError::Forbidden);
        }
        let updated =
            sqlx::query("update comments set body = '', deleted_at = now() where id = $1")
                .bind(comment_id)
                .execute(&mut *self.tx)
                .await?;
        if updated.rows_affected() == 0 {
            return Err(StoreError::Forbidden);
        }
        self.log(
            board_id,
            Some(card_id),
            None,
            "comment_deleted",
            json!({ "comment_id": comment_id }),
        )
        .await?;
        Ok(())
    }

    // --------------------------------------------------------------- watching

    pub async fn set_card_watch(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        on: bool,
    ) -> Result<(), StoreError> {
        self.card_ref(board_id, card_id).await?;
        if on {
            sqlx::query(
                "insert into card_watchers (card_id, user_id, workspace_id) values ($1, $2, $3) on conflict do nothing",
            )
            .bind(card_id)
            .bind(self.user_id)
            .bind(self.workspace_id)
            .execute(&mut *self.tx)
            .await?;
        } else {
            sqlx::query("delete from card_watchers where card_id = $1 and user_id = $2")
                .bind(card_id)
                .bind(self.user_id)
                .execute(&mut *self.tx)
                .await?;
        }
        Ok(())
    }

    pub async fn set_list_watch(
        &mut self,
        board_id: Uuid,
        list_id: Uuid,
        on: bool,
    ) -> Result<(), StoreError> {
        let found: Option<Uuid> = sqlx::query_scalar(
            "select id from lists where id = $1 and board_id = $2 and workspace_id = $3",
        )
        .bind(list_id)
        .bind(board_id)
        .bind(self.workspace_id)
        .fetch_optional(&mut *self.tx)
        .await?;
        found.ok_or(StoreError::NotFound)?;
        if on {
            sqlx::query(
                "insert into list_watchers (list_id, user_id, workspace_id) values ($1, $2, $3) on conflict do nothing",
            )
            .bind(list_id)
            .bind(self.user_id)
            .bind(self.workspace_id)
            .execute(&mut *self.tx)
            .await?;
        } else {
            sqlx::query("delete from list_watchers where list_id = $1 and user_id = $2")
                .bind(list_id)
                .bind(self.user_id)
                .execute(&mut *self.tx)
                .await?;
        }
        Ok(())
    }

    // ---------------------------------------------------------- notifications

    /// Creates the caller's due-date reminders that have become due (cards they
    /// are assigned to or watch). Idempotent per card, person and due date.
    pub async fn create_due_reminders(&mut self) -> Result<u64, StoreError> {
        if self.archived {
            return Ok(0);
        }
        let created = sqlx::query(
            "insert into notifications (id, workspace_id, user_id, actor_id, kind, board_id, card_id, data)
             select gen_random_uuid(), $1, $2, null, 'due_soon', c.board_id, c.id,
                    jsonb_build_object('card', c.title, 'due_at', to_char(c.due_at at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"'))
             from cards c join workspaces w on w.id = c.workspace_id
             where c.workspace_id = $1 and c.archived_at is null and not c.due_complete
               and c.due_at is not null and c.reminder_minutes is not null
               and c.due_at - make_interval(mins => c.reminder_minutes) <= now()
               and c.due_at > now() - interval '7 days'
               and (w.imported_at is null
                    or c.due_at - make_interval(mins => c.reminder_minutes) >= w.imported_at)
               and (exists (select 1 from card_assignees a where a.card_id = c.id and a.user_id = $2)
                    or exists (select 1 from card_watchers w where w.card_id = c.id and w.user_id = $2))
             on conflict do nothing",
        )
        .bind(self.workspace_id)
        .bind(self.user_id)
        .execute(&mut *self.tx)
        .await?;
        Ok(created.rows_affected())
    }

    /// The current board of a card (notification links survive cross-board moves).
    pub async fn locate_card(&mut self, card_id: Uuid) -> Result<Uuid, StoreError> {
        sqlx::query_scalar("select board_id from cards where id = $1 and workspace_id = $2")
            .bind(card_id)
            .bind(self.workspace_id)
            .fetch_optional(&mut *self.tx)
            .await?
            .ok_or(StoreError::NotFound)
    }
}

impl Db {
    /// The caller's newest notifications (across their workspaces) and the
    /// number unread. Reminders that became due are created first.
    pub async fn notifications(
        &self,
        user_id: Uuid,
        limit: i64,
    ) -> Result<(Vec<Notification>, i64), StoreError> {
        let workspaces = self.list_workspaces(user_id).await?;
        for ws in workspaces.iter().filter(|w| !w.archived) {
            if let Ok(mut tx) = self.begin_workspace(user_id, ws.id).await {
                tx.create_due_reminders().await?;
                tx.commit().await?;
            }
        }
        let mut tx = self.begin_user(user_id).await?;
        let list = sqlx::query_as::<_, Notification>(
            "select n.id, n.workspace_id, n.kind, n.board_id, n.card_id, u.display_name as actor_name,
                    n.data, n.created_at, n.read_at is not null as read
             from notifications n left join users u on u.id = n.actor_id
             where n.user_id = tc_current_user()
             order by n.created_at desc, n.id desc limit $1",
        )
        .bind(limit)
        .fetch_all(&mut *tx)
        .await?;
        let unread: i64 = sqlx::query_scalar(
            "select count(*) from notifications where user_id = tc_current_user() and read_at is null",
        )
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok((list, unread))
    }

    /// Whether the person wants notices about checklist items.
    pub async fn checklist_notices(&self, user_id: Uuid) -> Result<bool, StoreError> {
        Ok(
            sqlx::query_scalar("select checklist_notices from users where id = $1")
                .bind(user_id)
                .fetch_one(&mut *self.begin_user(user_id).await?)
                .await?,
        )
    }

    pub async fn set_checklist_notices(&self, user_id: Uuid, on: bool) -> Result<(), StoreError> {
        let mut tx = self.begin_user(user_id).await?;
        sqlx::query("update users set checklist_notices = $2 where id = $1")
            .bind(user_id)
            .bind(on)
            .execute(&mut *tx)
            .await?;
        Ok(tx.commit().await?)
    }

    /// Sends the checklist reminders and overdue notices that are due at `now`
    /// and returns who got something. Each is sent once, however often this runs.
    pub async fn send_checklist_notices(
        &self,
        now: OffsetDateTime,
        limit: i32,
    ) -> Result<Vec<Uuid>, StoreError> {
        Ok(sqlx::query_scalar("select tc_checklist_notices($1, $2)")
            .bind(now)
            .bind(limit)
            .fetch_all(&self.pool)
            .await?)
    }

    /// Marks the given notifications (or all, when `ids` is `None`) as read.
    pub async fn mark_notifications_read(
        &self,
        user_id: Uuid,
        ids: Option<&[Uuid]>,
    ) -> Result<u64, StoreError> {
        let mut tx = self.begin_user(user_id).await?;
        let done = sqlx::query(
            "update notifications set read_at = now()
             where user_id = tc_current_user() and read_at is null and ($1::uuid[] is null or id = any($1))",
        )
        .bind(ids)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(done.rows_affected())
    }
}
