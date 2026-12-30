//! Phase 1E (v0.2.0 Alpha): priorities, search, "My work", the personal
//! dashboard, the board activity feed, saved filters, board visits and bulk
//! card changes.
//!
//! Everything runs inside the caller's workspace context, so row-level
//! security decides what is visible: private boards of which the caller isn't
//! a member never appear in search results, dashboards or feeds. Cross-workspace
//! views (search, "My work", dashboard) open one context per workspace the
//! caller belongs to and merge the results.

use crate::cards::MoveTarget;
use crate::collab::CardDates;
use crate::{Db, StoreError, WorkspaceTx};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::types::Json;
use sqlx::FromRow;
use std::collections::{BTreeMap, HashSet};
use time::OffsetDateTime;
use uuid::Uuid;

pub const PRIORITY_MAX: i16 = 4;

/// Highlight markers around matched words in search snippets (private-use
/// characters, never present in normal text; the web app renders them safely).
pub const MARK_START: char = '\u{E000}';
pub const MARK_END: char = '\u{E001}';

// ------------------------------------------------------------------- types

#[derive(Debug, Clone, Serialize)]
pub struct SearchWorkspace {
    pub id: Uuid,
    pub name: String,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct SearchBoard {
    pub id: Uuid,
    pub workspace_id: Uuid,
    #[sqlx(default)]
    pub workspace_name: String,
    pub title: String,
    pub background: String,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct SearchCard {
    pub id: Uuid,
    pub workspace_id: Uuid,
    #[sqlx(default)]
    pub workspace_name: String,
    pub board_id: Uuid,
    pub board_title: String,
    pub list_title: String,
    pub title: String,
    /// A short part of the description around the match, with MARK_START /
    /// MARK_END around matched words.
    pub snippet: Option<String>,
    pub priority: i16,
    #[serde(with = "time::serde::rfc3339::option")]
    pub due_at: Option<OffsetDateTime>,
    pub due_complete: bool,
    #[serde(skip)]
    pub rank: f32,
}

/// Something found inside a card: a comment or reply, an attachment by its
/// name, or a checklist item.
#[derive(Debug, Clone, FromRow, Serialize)]
pub struct SearchInside {
    #[serde(skip)]
    pub kind: String,
    pub id: Uuid,
    /// The part of the comment around the match, the file's name or the item's
    /// text, with MARK_START / MARK_END around matched words.
    pub text: String,
    /// Further matches of this kind in the same card (on its last row).
    pub more: i64,
    #[sqlx(default)]
    pub workspace_id: Uuid,
    #[sqlx(default)]
    pub workspace_name: String,
    pub board_id: Uuid,
    pub board_title: String,
    pub list_title: String,
    pub card_id: Uuid,
    pub card_title: String,
    pub card_done: bool,
    /// Who wrote the comment, or who the item is assigned to.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub person: Option<String>,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content_type: Option<String>,
    pub is_link: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checklist_title: Option<String>,
    pub done: bool,
    #[serde(
        with = "time::serde::rfc3339::option",
        skip_serializing_if = "Option::is_none"
    )]
    pub due_at: Option<OffsetDateTime>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct SearchResults {
    pub workspaces: Vec<SearchWorkspace>,
    pub boards: Vec<SearchBoard>,
    pub cards: Vec<SearchCard>,
    // v0.6.0: inside cards.
    pub comments: Vec<SearchInside>,
    pub files: Vec<SearchInside>,
    pub items: Vec<SearchInside>,
}

/// A card assigned to the caller, with where it lives.
#[derive(Debug, Clone, FromRow, Serialize)]
pub struct WorkCard {
    pub id: Uuid,
    pub workspace_id: Uuid,
    #[sqlx(default)]
    pub workspace_name: String,
    pub board_id: Uuid,
    pub board_title: String,
    pub list_id: Uuid,
    pub list_title: String,
    pub title: String,
    pub priority: i16,
    #[serde(with = "time::serde::rfc3339::option")]
    pub start_at: Option<OffsetDateTime>,
    pub start_has_time: bool,
    #[serde(with = "time::serde::rfc3339::option")]
    pub due_at: Option<OffsetDateTime>,
    pub due_complete: bool,
    #[serde(with = "time::serde::rfc3339")]
    pub updated_at: OffsetDateTime,
    pub labels: Json<Value>,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct BoardLink {
    pub id: Uuid,
    pub workspace_id: Uuid,
    #[sqlx(default)]
    pub workspace_name: String,
    pub title: String,
    pub background: String,
    #[serde(with = "time::serde::rfc3339")]
    pub at: OffsetDateTime,
}

/// One entry of an activity feed, with the card and list it concerns.
#[derive(Debug, Clone, FromRow, Serialize)]
pub struct FeedEntry {
    pub id: Uuid,
    pub workspace_id: Uuid,
    pub board_id: Uuid,
    pub board_title: String,
    pub card_id: Option<Uuid>,
    pub card_title: Option<String>,
    pub list_id: Option<Uuid>,
    pub list_title: Option<String>,
    pub actor_id: Option<Uuid>,
    pub actor_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actor_avatar: Option<String>,
    pub kind: String,
    pub data: Json<Value>,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    /// The automation that made this change, if any.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub automation_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub automation_name: Option<String>,
    /// The AI client the change came through.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub via: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Dashboard {
    pub work: Vec<WorkCard>,
    pub recent_boards: Vec<BoardLink>,
    pub favorites: Vec<BoardLink>,
    pub activity: Vec<FeedEntry>,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct SavedFilter {
    pub id: Uuid,
    pub board_id: Uuid,
    pub name: String,
    pub query: String,
    pub is_default: bool,
    #[serde(with = "time::serde::rfc3339")]
    pub updated_at: OffsetDateTime,
    /// Everyone who can see the board sees this filter too.
    pub shared: bool,
    /// The caller's own.
    pub mine: bool,
    /// The caller may rename, update, stop sharing and delete it.
    pub can_change: bool,
    pub owner_name: String,
}

const FILTER_COLUMNS: &str = "f.id, f.board_id, f.name, f.query,
    f.is_default and f.user_id = tc_current_user() as is_default, f.updated_at, f.shared,
    f.user_id = tc_current_user() as mine,
    coalesce(f.user_id = tc_current_user() or (f.shared and tc_can_manage_board(f.board_id)), false) as can_change,
    coalesce((select u.display_name from users u where u.id = f.user_id), '') as owner_name";

/// One bulk change: the same action on a set of cards of one board.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BulkOp {
    pub card_ids: Vec<Uuid>,
    pub action: BulkAction,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum BulkAction {
    /// Move to the bottom of another list of the board.
    Move {
        list_id: Uuid,
    },
    Assign {
        user_id: Uuid,
        on: bool,
    },
    Label {
        label_id: Uuid,
        on: bool,
    },
    Priority {
        priority: i16,
    },
    /// Set (or clear, with null) the due date; start dates are kept.
    Due {
        #[serde(default, with = "time::serde::rfc3339::option")]
        due_at: Option<OffsetDateTime>,
    },
    Complete {
        done: bool,
    },
    Archive,
    Restore,
}

#[derive(Debug, Clone, Serialize)]
pub struct BulkResult {
    /// Cards that actually changed.
    pub changed: usize,
    /// Operations that put every changed card back (Undo).
    pub undo: Vec<BulkOp>,
}

/// Activity kinds per feed filter.
pub fn activity_kinds(filter: &str) -> Option<&'static [&'static str]> {
    Some(match filter {
        "cards" => &[
            "card_created",
            "card_renamed",
            "description_changed",
            "card_copied",
            "card_from_item",
            "priority_changed",
            "card_linked",
            "card_unlinked",
        ],
        "moves" => &["card_moved", "card_moved_concurrently"],
        "members" => &["member_assigned", "member_unassigned"],
        "labels" => &["label_added", "label_removed"],
        "dates" => &["dates_changed", "card_completed", "card_reopened"],
        "comments" => &["comment_added", "comment_edited", "comment_deleted"],
        "attachments" => &["attachment_added", "attachment_removed"],
        "checklists" => &[
            "checklist_added",
            "checklist_renamed",
            "checklist_removed",
            "checklist_item_added",
            "checklist_item_completed",
            "checklist_item_reopened",
            "checklist_item_edited",
            "checklist_item_removed",
            "checklist_item_assigned",
            "checklist_item_unassigned",
            "checklist_item_due_set",
            "checklist_item_due_cleared",
            "checklist_item_converted",
        ],
        "lists" => &[
            "list_created",
            "list_renamed",
            "list_copied",
            "list_archived",
            "list_restored",
        ],
        "archive" => &[
            "card_archived",
            "card_restored",
            "list_archived",
            "list_restored",
        ],
        _ => return None,
    })
}

/// A prefix text-search query (`word:* & other:*`) built only from letters and
/// digits, so user input can never inject query syntax.
pub fn prefix_query(q: &str) -> String {
    q.split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .take(8)
        .map(|w| format!("{}:*", w.to_lowercase()))
        .collect::<Vec<_>>()
        .join(" & ")
}

/// One ILIKE pattern per typed word (for short texts: file names, checklist items).
pub fn word_patterns(q: &str) -> Vec<String> {
    q.split_whitespace().take(8).map(contains_pattern).collect()
}

/// `text` with every typed word marked, wherever it is in a longer word.
pub fn mark_words(text: &str, q: &str) -> String {
    // Lower case can have another length ("İ"); such texts are only marked
    // when positions still agree.
    let low = text.to_lowercase();
    if low.len() != text.len()
        || !low
            .char_indices()
            .map(|c| c.0)
            .eq(text.char_indices().map(|c| c.0))
    {
        return text.to_string();
    }
    let mut on = vec![false; text.len()];
    for word in q.split_whitespace().take(8).map(str::to_lowercase) {
        for (at, found) in low.match_indices(&word) {
            on[at..at + found.len()].fill(true);
        }
    }
    let mut out = String::with_capacity(text.len() + 6);
    let mut inside = false;
    for (at, c) in text.char_indices() {
        if on[at] != inside {
            out.push(if inside { MARK_END } else { MARK_START });
            inside = !inside;
        }
        out.push(c);
    }
    if inside {
        out.push(MARK_END);
    }
    out
}

/// A `%text%` pattern for ILIKE with the wildcard characters escaped.
pub fn contains_pattern(q: &str) -> String {
    let mut out = String::from("%");
    for c in q.trim().chars().take(100) {
        if matches!(c, '%' | '_' | '\\') {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('%');
    out
}

fn headline_options() -> String {
    format!(
        "StartSel={MARK_START}, StopSel={MARK_END}, MaxWords=16, MinWords=6, ShortWord=1, MaxFragments=1, FragmentDelimiter=\" … \""
    )
}

pub(crate) const WORK_COLUMNS: &str = "c.id, c.workspace_id, c.board_id, b.title as board_title, c.list_id,
    l.title as list_title, c.title, c.priority, c.start_at, c.start_has_time, c.due_at, c.due_complete, c.updated_at,
    coalesce((select json_agg(json_build_object('id', lb.id, 'name', lb.name, 'color', lb.color)
                              order by lb.created_at, lb.id)
              from card_labels cl join labels lb on lb.id = cl.label_id
              where cl.card_id = c.id), '[]'::json) as labels";

const FEED_COLUMNS: &str = "a.id, a.workspace_id, a.board_id, b.title as board_title, a.card_id,
    c.title as card_title, coalesce(a.list_id, c.list_id) as list_id,
    coalesce(la.title, lc.title) as list_title, a.actor_id, coalesce(u.display_name, a.actor_name) as actor_name, u.avatar as actor_avatar,
    a.kind, a.data, a.created_at, a.automation_id, a.via,
    (select x.name from automations x where x.id = a.automation_id) as automation_name";

const FEED_FROM: &str = "activities a
    join boards b on b.id = a.board_id
    left join cards c on c.id = a.card_id
    left join lists lc on lc.id = c.list_id
    left join lists la on la.id = a.list_id
    left join users u on u.id = a.actor_id";

impl WorkspaceTx {
    // ------------------------------------------------------------- priority

    /// Sets a card's priority (0 none … 4 urgent) and records it in the history.
    pub async fn set_priority(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        priority: i16,
    ) -> Result<bool, StoreError> {
        if !(0..=PRIORITY_MAX).contains(&priority) {
            return Err(StoreError::Invalid("invalid_priority"));
        }
        self.editable_card(board_id, card_id).await?;
        let before: i16 = sqlx::query_scalar("select priority from cards where id = $1")
            .bind(card_id)
            .fetch_one(&mut *self.tx)
            .await?;
        if before == priority {
            return Ok(false);
        }
        sqlx::query(
            "update cards set priority = $2, version = version + 1, updated_at = now() where id = $1",
        )
        .bind(card_id)
        .bind(priority)
        .execute(&mut *self.tx)
        .await?;
        self.log(
            board_id,
            Some(card_id),
            None,
            "priority_changed",
            json!({ "from": before, "to": priority }),
        )
        .await?;
        Ok(true)
    }

    // --------------------------------------------------------------- search

    /// Boards and cards of this workspace matching `q` (titles and descriptions).
    pub async fn search(
        &mut self,
        q: &str,
        limit: i64,
    ) -> Result<(Vec<SearchBoard>, Vec<SearchCard>), StoreError> {
        let pattern = contains_pattern(q);
        let boards = sqlx::query_as::<_, SearchBoard>(
            "select b.id, b.workspace_id, b.title, b.background from boards b
             where b.workspace_id = $1 and b.archived_at is null and b.title ilike $2 escape '\\'
             order by lower(b.title) limit 10",
        )
        .bind(self.workspace_id)
        .bind(&pattern)
        .fetch_all(&mut *self.tx)
        .await?;
        let tsq = prefix_query(q);
        let options = headline_options();
        let cards = sqlx::query_as::<_, SearchCard>(
            "with q as (select case when $3 = '' then null else to_tsquery('simple', $3) end as tsq)
             select c.id, c.workspace_id, c.board_id, b.title as board_title, l.title as list_title, c.title,
                    case when q.tsq is not null and c.description <> '' and to_tsvector('simple', c.description) @@ q.tsq
                         then ts_headline('simple', c.description, q.tsq, $5)
                         when q.tsq is not null and to_tsvector('simple', tc_card_field_text(c.id)) @@ q.tsq
                         then ts_headline('simple', tc_card_field_text(c.id), q.tsq, $5) end as snippet,
                    c.priority, c.due_at, c.due_complete,
                    ((case when c.title ilike $4 escape '\\' then 1 else 0 end)
                     + coalesce(ts_rank(c.search, q.tsq), 0))::real as rank
             from cards c
             join lists l on l.id = c.list_id
             join boards b on b.id = c.board_id
             cross join q
             where c.workspace_id = $1 and c.archived_at is null and l.archived_at is null
               and b.archived_at is null
               and ((q.tsq is not null and c.search @@ q.tsq) or c.title ilike $4 escape '\\'
                    or tc_card_field_text(c.id) ilike $4 escape '\\')
             order by rank desc, c.updated_at desc
             limit $2",
        )
        .bind(self.workspace_id)
        .bind(limit)
        .bind(&tsq)
        .bind(&pattern)
        .bind(&options)
        .fetch_all(&mut *self.tx)
        .await?;
        Ok((boards, cards))
    }

    /// Comments, attachment names and checklist items matching `q` in the open
    /// cards the caller can see. Several matches in one card stay together.
    pub async fn search_inside(
        &mut self,
        q: &str,
        limit: i32,
    ) -> Result<Vec<SearchInside>, StoreError> {
        let mut found = sqlx::query_as::<_, SearchInside>(
            "select *, $5::uuid as workspace_id from tc_search_inside($1, $2, $3, $4)",
        )
        .bind(prefix_query(q))
        .bind(word_patterns(q))
        .bind(headline_options())
        .bind(limit)
        .bind(self.workspace_id)
        .fetch_all(&mut *self.tx)
        .await?;
        for x in &mut found {
            if x.kind != "comment" {
                x.text = mark_words(&x.text, q);
            }
        }
        Ok(found)
    }

    /// Ids of the open cards of one board whose title or description matches
    /// (used by the board's keyword filter).
    pub async fn board_search(&mut self, board_id: Uuid, q: &str) -> Result<Vec<Uuid>, StoreError> {
        self.active_board(board_id).await?;
        let tsq = prefix_query(q);
        Ok(sqlx::query_scalar(
            "select c.id from cards c
             where c.board_id = $1 and c.workspace_id = $2 and c.archived_at is null
               and (($3 <> '' and c.search @@ to_tsquery('simple', $3)) or c.title ilike $4 escape '\\'
                    or tc_card_field_text(c.id) ilike $4 escape '\\')",
        )
        .bind(board_id)
        .bind(self.workspace_id)
        .bind(&tsq)
        .bind(contains_pattern(q))
        .fetch_all(&mut *self.tx)
        .await?)
    }

    // ------------------------------------------------------- my work, dashboard

    /// Open cards of this workspace assigned to the caller (newest first within
    /// due dates; at most 500).
    pub async fn my_work(&mut self) -> Result<Vec<WorkCard>, StoreError> {
        Ok(sqlx::query_as::<_, WorkCard>(&format!(
            "select {WORK_COLUMNS}
             from cards c
             join card_assignees a on a.card_id = c.id and a.user_id = tc_current_user()
             join lists l on l.id = c.list_id
             join boards b on b.id = c.board_id
             where c.workspace_id = $1 and c.archived_at is null and l.archived_at is null
               and b.archived_at is null
             order by c.due_at nulls last, c.updated_at desc
             limit 500"
        ))
        .bind(self.workspace_id)
        .fetch_all(&mut *self.tx)
        .await?)
    }

    pub async fn recent_boards(&mut self, limit: i64) -> Result<Vec<BoardLink>, StoreError> {
        Ok(sqlx::query_as::<_, BoardLink>(
            "select b.id, b.workspace_id, b.title, b.background, v.visited_at as at
             from board_visits v join boards b on b.id = v.board_id
             where v.workspace_id = $1 and v.user_id = tc_current_user() and b.archived_at is null
             order by v.visited_at desc limit $2",
        )
        .bind(self.workspace_id)
        .bind(limit)
        .fetch_all(&mut *self.tx)
        .await?)
    }

    pub async fn favorite_boards(&mut self) -> Result<Vec<BoardLink>, StoreError> {
        Ok(sqlx::query_as::<_, BoardLink>(
            "select b.id, b.workspace_id, b.title, b.background, f.created_at as at
             from board_favorites f join boards b on b.id = f.board_id
             where f.workspace_id = $1 and f.user_id = tc_current_user() and b.archived_at is null
             order by lower(b.title)",
        )
        .bind(self.workspace_id)
        .fetch_all(&mut *self.tx)
        .await?)
    }

    /// Recent changes by other people to cards the caller is assigned to or watches.
    pub async fn relevant_activity(&mut self, limit: i64) -> Result<Vec<FeedEntry>, StoreError> {
        Ok(sqlx::query_as::<_, FeedEntry>(&format!(
            "select {FEED_COLUMNS} from {FEED_FROM}
             where a.workspace_id = $1 and b.archived_at is null and a.card_id is not null
               and a.actor_id is distinct from tc_current_user()
               and (exists (select 1 from card_assignees x where x.card_id = a.card_id and x.user_id = tc_current_user())
                    or exists (select 1 from card_watchers w where w.card_id = a.card_id and w.user_id = tc_current_user()))
             order by a.created_at desc, a.id desc limit $2"
        ))
        .bind(self.workspace_id)
        .bind(limit)
        .fetch_all(&mut *self.tx)
        .await?)
    }

    /// Remembers that the caller opened a board (for "recently viewed").
    pub async fn record_visit(&mut self, board_id: Uuid) -> Result<(), StoreError> {
        sqlx::query(
            "insert into board_visits (workspace_id, board_id, user_id) values ($1, $2, tc_current_user())
             on conflict (user_id, board_id) do update set visited_at = now()",
        )
        .bind(self.workspace_id)
        .bind(board_id)
        .execute(&mut *self.tx)
        .await?;
        Ok(())
    }

    // ------------------------------------------------------- board activity

    /// One page of a board's history, newest first. `before` continues after
    /// the last entry of the previous page; `kinds` limits the entry kinds.
    pub async fn board_activity(
        &mut self,
        board_id: Uuid,
        before: Option<(OffsetDateTime, Uuid)>,
        kinds: &[&str],
        limit: i64,
    ) -> Result<Vec<FeedEntry>, StoreError> {
        self.board(board_id).await?;
        let kinds: Vec<String> = kinds.iter().map(|k| k.to_string()).collect();
        Ok(sqlx::query_as::<_, FeedEntry>(&format!(
            "select {FEED_COLUMNS} from {FEED_FROM}
             where a.board_id = $1 and a.workspace_id = $2
               and ($3::timestamptz is null or (a.created_at, a.id) < ($3, $4))
               and (cardinality($5::text[]) = 0 or a.kind = any($5))
             order by a.created_at desc, a.id desc limit $6"
        ))
        .bind(board_id)
        .bind(self.workspace_id)
        .bind(before.map(|b| b.0))
        .bind(before.map(|b| b.1).unwrap_or_default())
        .bind(&kinds)
        .bind(limit)
        .fetch_all(&mut *self.tx)
        .await?)
    }

    // -------------------------------------------------------- saved filters

    pub async fn saved_filters(&mut self, board_id: Uuid) -> Result<Vec<SavedFilter>, StoreError> {
        self.board(board_id).await?;
        Ok(sqlx::query_as::<_, SavedFilter>(&format!(
            "select {FILTER_COLUMNS} from saved_filters f
             where f.board_id = $1 and f.workspace_id = $2 and (f.user_id = tc_current_user() or f.shared)
             order by (f.user_id = tc_current_user()) desc, lower(f.name), f.id"
        ))
        .bind(board_id)
        .bind(self.workspace_id)
        .fetch_all(&mut *self.tx)
        .await?)
    }

    async fn clear_default_filter(
        &mut self,
        board_id: Uuid,
        except: Uuid,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "update saved_filters set is_default = false, updated_at = now()
             where board_id = $1 and user_id = tc_current_user() and is_default and id <> $2",
        )
        .bind(board_id)
        .bind(except)
        .execute(&mut *self.tx)
        .await?;
        Ok(())
    }

    pub async fn create_saved_filter(
        &mut self,
        board_id: Uuid,
        name: &str,
        query: &str,
        is_default: bool,
        shared: bool,
    ) -> Result<SavedFilter, StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        if shared {
            self.require_filter_sharing(board_id).await?;
        }
        let id = Uuid::now_v7();
        if is_default {
            self.clear_default_filter(board_id, id).await?;
        }
        sqlx::query(
            "insert into saved_filters (id, workspace_id, board_id, user_id, name, query, is_default, shared)
             values ($1, $2, $3, tc_current_user(), $4, $5, $6, $7)",
        )
        .bind(id)
        .bind(self.workspace_id)
        .bind(board_id)
        .bind(name)
        .bind(query)
        .bind(is_default)
        .bind(shared)
        .execute(&mut *self.tx)
        .await
        .map_err(|e| crate::error::map_constraint(e, "name_taken"))?;
        self.saved_filter(board_id, id).await
    }

    /// Sharing puts something on everybody's screen: for people who may change
    /// the board's cards.
    async fn require_filter_sharing(&mut self, board_id: Uuid) -> Result<(), StoreError> {
        let may: bool = sqlx::query_scalar("select tc_can_edit_board($1)")
            .bind(board_id)
            .fetch_one(&mut *self.tx)
            .await?;
        if may {
            Ok(())
        } else {
            Err(StoreError::Forbidden)
        }
    }

    async fn saved_filter(&mut self, board_id: Uuid, id: Uuid) -> Result<SavedFilter, StoreError> {
        sqlx::query_as::<_, SavedFilter>(&format!(
            "select {FILTER_COLUMNS} from saved_filters f
             where f.id = $1 and f.board_id = $2 and (f.user_id = tc_current_user() or f.shared)"
        ))
        .bind(id)
        .bind(board_id)
        .fetch_optional(&mut *self.tx)
        .await?
        .ok_or(StoreError::NotFound)
    }

    /// Changes a filter: one's own, or a shared one of a board one manages (who
    /// may share or take off, but not choose it as someone else's preferred
    /// one). `None` when it stopped being shared and isn't the caller's.
    pub async fn update_saved_filter(
        &mut self,
        board_id: Uuid,
        id: Uuid,
        name: Option<&str>,
        query: Option<&str>,
        is_default: Option<bool>,
        shared: Option<bool>,
    ) -> Result<Option<SavedFilter>, StoreError> {
        self.require_writable()?;
        let before = self.saved_filter(board_id, id).await?;
        if !before.can_change || (is_default.is_some() && !before.mine) {
            return Err(StoreError::Forbidden);
        }
        if shared.unwrap_or(before.shared) {
            // Also when it already is: someone who lost the right to change the
            // board can still stop sharing, but not change what others see.
            self.require_filter_sharing(board_id).await?;
        }
        if is_default == Some(true) {
            self.clear_default_filter(board_id, id).await?;
        }
        sqlx::query(
            "update saved_filters set name = coalesce($2, name), query = coalesce($3, query),
                    is_default = coalesce($4, is_default), shared = shared or coalesce($5, false),
                    updated_at = now()
             where id = $1",
        )
        .bind(id)
        .bind(name)
        .bind(query)
        .bind(is_default)
        .bind(shared)
        .execute(&mut *self.tx)
        .await
        .map_err(|e| crate::error::map_constraint(e, "name_taken"))?;
        if before.shared && shared == Some(false) {
            sqlx::query("select tc_stop_sharing_filter($1, $2)")
                .bind(board_id)
                .bind(id)
                .execute(&mut *self.tx)
                .await?;
            if !before.mine {
                return Ok(None);
            }
        }
        self.saved_filter(board_id, id).await.map(Some)
    }

    pub async fn delete_saved_filter(
        &mut self,
        board_id: Uuid,
        id: Uuid,
    ) -> Result<(), StoreError> {
        self.require_writable()?;
        if !self.saved_filter(board_id, id).await?.can_change {
            return Err(StoreError::Forbidden);
        }
        sqlx::query("delete from saved_filters where id = $1 and board_id = $2")
            .bind(id)
            .bind(board_id)
            .execute(&mut *self.tx)
            .await?;
        Ok(())
    }

    // ------------------------------------------------------------- bulk

    /// Applies every operation in one transaction: if any card is missing,
    /// not on this board, or any change is refused, nothing is changed.
    /// Returns the operations that undo it.
    pub async fn bulk(&mut self, board_id: Uuid, ops: &[BulkOp]) -> Result<BulkResult, StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        let mut undo: Vec<BulkOp> = Vec::new();
        let mut changed: HashSet<Uuid> = HashSet::new();
        for op in ops {
            let mut ids: Vec<Uuid> = Vec::new();
            for id in &op.card_ids {
                if !ids.contains(id) {
                    ids.push(*id);
                }
            }
            if ids.is_empty() {
                continue;
            }
            let archived = matches!(op.action, BulkAction::Restore);
            #[allow(clippy::type_complexity)]
            let rows: Vec<(Uuid, Uuid, i16, Option<OffsetDateTime>, Option<OffsetDateTime>, bool, Option<i32>)> =
                sqlx::query_as(
                    "select c.id, c.list_id, c.priority, c.start_at, c.due_at, c.due_complete, c.reminder_minutes
                     from cards c join lists l on l.id = c.list_id
                     where c.id = any($1) and c.board_id = $2 and c.workspace_id = $3
                       and (c.archived_at is not null) = $4
                     order by l.position, c.position",
                )
                .bind(&ids)
                .bind(board_id)
                .bind(self.workspace_id)
                .bind(archived)
                .fetch_all(&mut *self.tx)
                .await?;
            if rows.len() != ids.len() {
                return Err(StoreError::NotFound);
            }
            match &op.action {
                BulkAction::Move { list_id } => {
                    let ok: Option<Uuid> = sqlx::query_scalar(
                        "select id from lists where id = $1 and board_id = $2 and archived_at is null",
                    )
                    .bind(list_id)
                    .bind(board_id)
                    .fetch_optional(&mut *self.tx)
                    .await?;
                    ok.ok_or(StoreError::NotFound)?;
                    let mut back: BTreeMap<Uuid, Vec<Uuid>> = BTreeMap::new();
                    for (id, from, ..) in &rows {
                        if from == list_id {
                            continue;
                        }
                        let last: Option<Uuid> = sqlx::query_scalar(
                            "select id from cards where list_id = $1 and archived_at is null
                             order by position desc limit 1",
                        )
                        .bind(list_id)
                        .fetch_optional(&mut *self.tx)
                        .await?;
                        self.move_card(
                            board_id,
                            *id,
                            MoveTarget {
                                to_list_id: *list_id,
                                prev_card_id: last,
                                next_card_id: None,
                            },
                        )
                        .await?;
                        back.entry(*from).or_default().push(*id);
                        changed.insert(*id);
                    }
                    for (from, card_ids) in back {
                        undo.push(BulkOp {
                            card_ids,
                            action: BulkAction::Move { list_id: from },
                        });
                    }
                }
                BulkAction::Assign { user_id, on } => {
                    let mut flipped = Vec::new();
                    for (id, ..) in &rows {
                        let has: bool = sqlx::query_scalar(
                            "select exists (select 1 from card_assignees where card_id = $1 and user_id = $2)",
                        )
                        .bind(id)
                        .bind(user_id)
                        .fetch_one(&mut *self.tx)
                        .await?;
                        if has != *on {
                            self.set_assignee(board_id, *id, *user_id, *on).await?;
                            flipped.push(*id);
                            changed.insert(*id);
                        }
                    }
                    if !flipped.is_empty() {
                        undo.push(BulkOp {
                            card_ids: flipped,
                            action: BulkAction::Assign {
                                user_id: *user_id,
                                on: !on,
                            },
                        });
                    }
                }
                BulkAction::Label { label_id, on } => {
                    let mut flipped = Vec::new();
                    for (id, ..) in &rows {
                        let has: bool = sqlx::query_scalar(
                            "select exists (select 1 from card_labels where card_id = $1 and label_id = $2)",
                        )
                        .bind(id)
                        .bind(label_id)
                        .fetch_one(&mut *self.tx)
                        .await?;
                        if has != *on {
                            self.set_card_label(board_id, *id, *label_id, *on).await?;
                            flipped.push(*id);
                            changed.insert(*id);
                        }
                    }
                    if !flipped.is_empty() {
                        undo.push(BulkOp {
                            card_ids: flipped,
                            action: BulkAction::Label {
                                label_id: *label_id,
                                on: !on,
                            },
                        });
                    }
                }
                BulkAction::Priority { priority } => {
                    if !(0..=PRIORITY_MAX).contains(priority) {
                        return Err(StoreError::Invalid("invalid_priority"));
                    }
                    let mut back: BTreeMap<i16, Vec<Uuid>> = BTreeMap::new();
                    for (id, _, before, ..) in &rows {
                        if self.set_priority(board_id, *id, *priority).await? {
                            back.entry(*before).or_default().push(*id);
                            changed.insert(*id);
                        }
                    }
                    for (priority, card_ids) in back {
                        undo.push(BulkOp {
                            card_ids,
                            action: BulkAction::Priority { priority },
                        });
                    }
                }
                BulkAction::Due { due_at } => {
                    let mut back: BTreeMap<Option<OffsetDateTime>, Vec<Uuid>> = BTreeMap::new();
                    for (id, _, _, start_at, before, complete, reminder) in &rows {
                        if before == due_at {
                            continue;
                        }
                        let dates = CardDates {
                            start_at: *start_at,
                            start_has_time: None,
                            due_at: *due_at,
                            due_complete: *complete,
                            reminder_minutes: *reminder,
                        };
                        self.set_card_dates(board_id, *id, &dates).await?;
                        back.entry(*before).or_default().push(*id);
                        changed.insert(*id);
                    }
                    for (due_at, card_ids) in back {
                        undo.push(BulkOp {
                            card_ids,
                            action: BulkAction::Due { due_at },
                        });
                    }
                }
                BulkAction::Complete { done } => {
                    let mut flipped = Vec::new();
                    for (id, _, _, start_at, due_at, complete, reminder) in &rows {
                        if complete == done {
                            continue;
                        }
                        let dates = CardDates {
                            start_at: *start_at,
                            start_has_time: None,
                            due_at: *due_at,
                            due_complete: *done,
                            reminder_minutes: *reminder,
                        };
                        self.set_card_dates(board_id, *id, &dates).await?;
                        flipped.push(*id);
                        changed.insert(*id);
                    }
                    if !flipped.is_empty() {
                        undo.push(BulkOp {
                            card_ids: flipped,
                            action: BulkAction::Complete { done: !done },
                        });
                    }
                }
                BulkAction::Archive => {
                    for (id, ..) in &rows {
                        self.archive_card(board_id, *id).await?;
                        changed.insert(*id);
                    }
                    undo.push(BulkOp {
                        card_ids: rows.iter().map(|r| r.0).collect(),
                        action: BulkAction::Restore,
                    });
                }
                BulkAction::Restore => {
                    for (id, ..) in &rows {
                        self.restore_card(board_id, *id, None).await?;
                        changed.insert(*id);
                    }
                    undo.push(BulkOp {
                        card_ids: rows.iter().map(|r| r.0).collect(),
                        action: BulkAction::Archive,
                    });
                }
            }
        }
        // Undo runs the inverse operations in reverse order.
        undo.reverse();
        Ok(BulkResult {
            changed: changed.len(),
            undo,
        })
    }
}

/// Cards with a due date first (soonest first), then the most recently changed.
fn sort_work(cards: &mut [WorkCard]) {
    cards.sort_by(|a, b| match (a.due_at, b.due_at) {
        (Some(x), Some(y)) => x.cmp(&y),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => b.updated_at.cmp(&a.updated_at),
    });
}

/// Rows shown per kind of match inside cards.
const INSIDE_LIMIT: usize = 12;

impl Db {
    /// Workspaces, boards, cards and what is inside cards (comments, attachment
    /// names, checklist items) that the user can see and that match `q` (only in
    /// the workspaces of `only`, when given).
    pub async fn search(
        &self,
        user_id: Uuid,
        q: &str,
        limit: i64,
        only: Option<&[Uuid]>,
    ) -> Result<SearchResults, StoreError> {
        let q = q.trim();
        let mut out = SearchResults::default();
        if q.is_empty() {
            return Ok(out);
        }
        let needle = q.to_lowercase();
        for ws in self.list_workspaces(user_id).await? {
            if only.is_some_and(|ids| !ids.contains(&ws.id)) {
                continue;
            }
            if ws.name.to_lowercase().contains(&needle) {
                out.workspaces.push(SearchWorkspace {
                    id: ws.id,
                    name: ws.name.clone(),
                });
            }
            let mut tx = self.begin_workspace(user_id, ws.id).await?;
            let (boards, cards) = tx.search(q, limit).await?;
            let inside = tx.search_inside(q, INSIDE_LIMIT as i32).await?;
            tx.commit().await?;
            for mut x in inside {
                x.workspace_name = ws.name.clone();
                match x.kind.as_str() {
                    "comment" => out.comments.push(x),
                    "file" => out.files.push(x),
                    _ => out.items.push(x),
                }
            }
            out.boards.extend(boards.into_iter().map(|mut b| {
                b.workspace_name = ws.name.clone();
                b
            }));
            out.cards.extend(cards.into_iter().map(|mut c| {
                c.workspace_name = ws.name.clone();
                c
            }));
        }
        out.cards.sort_by(|a, b| {
            b.rank
                .partial_cmp(&a.rank)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        out.cards.truncate(limit as usize);
        out.boards.truncate(20);
        for list in [&mut out.comments, &mut out.files, &mut out.items] {
            list.truncate(INSIDE_LIMIT);
        }
        Ok(out)
    }

    /// Open cards assigned to the user in every workspace (or only in `only`).
    pub async fn my_work(
        &self,
        user_id: Uuid,
        only: Option<&[Uuid]>,
    ) -> Result<Vec<WorkCard>, StoreError> {
        let mut out = Vec::new();
        for ws in self.list_workspaces(user_id).await? {
            if only.is_some_and(|ids| !ids.contains(&ws.id)) {
                continue;
            }
            let mut tx = self.begin_workspace(user_id, ws.id).await?;
            let cards = tx.my_work().await?;
            tx.commit().await?;
            out.extend(cards.into_iter().map(|mut c| {
                c.workspace_name = ws.name.clone();
                c
            }));
        }
        sort_work(&mut out);
        Ok(out)
    }

    /// The personal dashboard: assigned cards, recent and favourite boards and
    /// recent activity on the user's cards, across workspaces.
    pub async fn dashboard(&self, user_id: Uuid) -> Result<Dashboard, StoreError> {
        let mut out = Dashboard {
            work: Vec::new(),
            recent_boards: Vec::new(),
            favorites: Vec::new(),
            activity: Vec::new(),
        };
        for ws in self.list_workspaces(user_id).await? {
            let mut tx = self.begin_workspace(user_id, ws.id).await?;
            let work = tx.my_work().await?;
            let recent = tx.recent_boards(8).await?;
            let favorites = tx.favorite_boards().await?;
            let activity = tx.relevant_activity(15).await?;
            tx.commit().await?;
            let name = |mut b: BoardLink| {
                b.workspace_name = ws.name.clone();
                b
            };
            out.work.extend(work.into_iter().map(|mut c| {
                c.workspace_name = ws.name.clone();
                c
            }));
            out.recent_boards.extend(recent.into_iter().map(&name));
            out.favorites.extend(favorites.into_iter().map(&name));
            out.activity.extend(activity);
        }
        sort_work(&mut out.work);
        out.recent_boards.sort_by_key(|b| std::cmp::Reverse(b.at));
        out.recent_boards.truncate(8);
        out.activity
            .sort_by(|a, b| b.created_at.cmp(&a.created_at).then(b.id.cmp(&a.id)));
        out.activity.truncate(15);
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_input_never_becomes_query_syntax() {
        assert_eq!(prefix_query("Launch plan"), "launch:* & plan:*");
        assert_eq!(prefix_query("a|b & !c:*'x'"), "a:* & b:* & c:* & x:*");
        assert_eq!(prefix_query("  "), "");
        assert_eq!(prefix_query("café über"), "café:* & über:*");
        assert_eq!(contains_pattern("50%_off\\"), "%50\\%\\_off\\\\%");
        assert_eq!(word_patterns(" a_b  c "), ["%a\\_b%", "%c%"]);
    }

    #[test]
    fn typed_words_are_marked_inside_names() {
        let show = |t: &str, q: &str| {
            mark_words(t, q)
                .replace(MARK_START, "[")
                .replace(MARK_END, "]")
        };
        assert_eq!(
            show("Product-Roadmap.xlsx", "road prod"),
            "[Prod]uct-[Road]map.xlsx"
        );
        assert_eq!(show("aaa", "aa a"), "[aaa]");
        assert_eq!(show("عقد العمل", "العمل"), "عقد [العمل]");
        assert_eq!(show("İstanbul plan", "plan"), "İstanbul plan");
        assert_eq!(show("Contract", ""), "Contract");
    }

    #[test]
    fn activity_filters_cover_the_recorded_kinds() {
        assert!(activity_kinds("members")
            .unwrap()
            .contains(&"member_assigned"));
        assert!(activity_kinds("cards")
            .unwrap()
            .contains(&"priority_changed"));
        assert!(activity_kinds("nonsense").is_none());
    }
}
