//! How cards relate to each other (v0.6.0, ADR-0037): links people make
//! (related, duplicate of), what a checklist item became, and what blocks what
//! seen from a whole board.
//!
//! A relation shows only to people who can see both cards; row-level security
//! decides. History entries never name a card of another board, because the
//! people who read them may not have access there.

use crate::boards::advisory_lock;
use crate::{StoreError, WorkspaceTx};
use serde::Serialize;
use serde_json::{json, Value};
use sqlx::types::Json;
use sqlx::FromRow;
use time::OffsetDateTime;
use uuid::Uuid;

/// Links made by people, per card. Enough for any real card, and it keeps the
/// section short.
const MAX_LINKS: i64 = 50;

/// Another card, as much of it as fits in a row or a small preview.
#[derive(Debug, Clone, FromRow, Serialize)]
pub struct CardLink {
    pub id: Uuid,
    pub title: String,
    pub board_id: Uuid,
    pub board_title: String,
    pub list_title: String,
    pub due_complete: bool,
    /// The card, its list or its board is archived.
    pub archived: bool,
    #[serde(with = "time::serde::rfc3339::option")]
    pub start_at: Option<OffsetDateTime>,
    #[serde(with = "time::serde::rfc3339::option")]
    pub due_at: Option<OffsetDateTime>,
    pub priority: i16,
    /// `[{id, name, avatar}]`
    pub assignees: Json<Value>,
}

pub(crate) const LINK_COLUMNS: &str =
    "c.id, c.title, c.board_id, b.title as board_title, l.title as list_title,
     c.due_complete, (c.archived_at is not null or l.archived_at is not null or b.archived_at is not null) as archived,
     c.start_at, c.due_at, c.priority,
     coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'name', u.display_name, 'avatar', u.avatar) order by a.assigned_at, u.id)
               from card_assignees a join users u on u.id = a.user_id where a.card_id = c.id), '[]'::jsonb) as assignees";
pub(crate) const LINK_JOINS: &str =
    "join lists l on l.id = c.list_id join boards b on b.id = c.board_id";

#[derive(Debug, Clone, Default, Serialize)]
pub struct CardLinks {
    pub related: Vec<CardLink>,
    pub duplicate_of: Option<CardLink>,
    pub duplicates: Vec<CardLink>,
    /// The card this one was a checklist item of.
    pub item_of: Vec<CardLink>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CardPreview {
    #[serde(flatten)]
    pub card: CardLink,
    /// The start of the description, as written.
    pub excerpt: String,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct DependencyEdge {
    pub card_id: Uuid,
    pub blocker_id: Uuid,
}

/// A link that says nothing about time: `related`, `duplicate` (`card_id` is a
/// duplicate of `other_id`) or `item` (`card_id` was a checklist item of it).
#[derive(Debug, Clone, FromRow, Serialize)]
pub struct BoardLink {
    pub kind: String,
    pub card_id: Uuid,
    pub other_id: Uuid,
}

#[derive(Debug, Clone, Serialize)]
pub struct BoardDependencies {
    /// What waits for what; empty without the Dependencies extension.
    pub edges: Vec<DependencyEdge>,
    pub links: Vec<BoardLink>,
    /// Cards at one end of an edge or link that aren't open cards of this board.
    pub elsewhere: Vec<CardLink>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LinkKind {
    Related,
    /// The card is a duplicate of the other one, which is the original.
    DuplicateOf,
}

impl LinkKind {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "related" => Some(Self::Related),
            "duplicate_of" => Some(Self::DuplicateOf),
            _ => None,
        }
    }

    fn stored(self) -> &'static str {
        match self {
            Self::Related => "related",
            Self::DuplicateOf => "duplicate",
        }
    }
}

/// What history says about the other card: its title on the same board, only
/// that there is one elsewhere.
pub(crate) fn other_card(own_board: Uuid, board: Uuid, title: &str) -> Value {
    if own_board == board {
        json!({ "card": title })
    } else {
        json!({ "elsewhere": true })
    }
}

fn with(mut data: Value, key: &str, value: &str) -> Value {
    data[key] = json!(value);
    data
}

impl WorkspaceTx {
    pub async fn card_links(&mut self, card_id: Uuid) -> Result<CardLinks, StoreError> {
        let rows: Vec<(String, Uuid)> = sqlx::query_as(
            "select case when kind = 'related' then 'related' when card_id = $1 then 'duplicate_of' else 'duplicate' end,
                    case when card_id = $1 then other_id else card_id end
             from card_links where card_id = $1 or other_id = $1
             union all
             select distinct 'item_of', card_id from checklist_items where linked_card_id = $1",
        )
        .bind(card_id)
        .fetch_all(&mut *self.tx)
        .await?;
        if rows.is_empty() {
            return Ok(CardLinks::default());
        }
        let ids: Vec<Uuid> = rows.iter().map(|r| r.1).collect();
        let cards = self.linked_cards(&ids).await?;
        let of = |kind: &str| -> Vec<CardLink> {
            cards
                .iter()
                .filter(|c| rows.iter().any(|(k, id)| k == kind && *id == c.id))
                .cloned()
                .collect()
        };
        Ok(CardLinks {
            related: of("related"),
            duplicate_of: of("duplicate_of").into_iter().next(),
            duplicates: of("duplicate"),
            item_of: of("item_of"),
        })
    }

    /// The cards among `ids` that the caller can see, by title.
    pub(crate) async fn linked_cards(&mut self, ids: &[Uuid]) -> Result<Vec<CardLink>, StoreError> {
        Ok(sqlx::query_as::<_, CardLink>(&format!(
            "select {LINK_COLUMNS} from cards c {LINK_JOINS}
             where c.id = any($1) and c.workspace_id = $2 order by c.due_complete, lower(c.title), c.id"
        ))
        .bind(ids)
        .bind(self.workspace_id)
        .fetch_all(&mut *self.tx)
        .await?)
    }

    pub async fn card_preview(&mut self, card_id: Uuid) -> Result<CardPreview, StoreError> {
        let card = self
            .linked_cards(&[card_id])
            .await?
            .pop()
            .ok_or(StoreError::NotFound)?;
        let excerpt: String =
            sqlx::query_scalar("select left(description, 400) from cards where id = $1")
                .bind(card_id)
                .fetch_one(&mut *self.tx)
                .await?;
        Ok(CardPreview { card, excerpt })
    }

    /// Links `card_id` to `other_id`, a card anywhere in this workspace that the
    /// caller can see. A link the two already have is replaced, and so is the
    /// original of a card that is already a duplicate: that is how a mistake is
    /// corrected. Nothing else about either card changes. Returns the other
    /// card's board.
    pub async fn link_cards(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        other_id: Uuid,
        kind: LinkKind,
    ) -> Result<Uuid, StoreError> {
        let (_, title) = self.editable_card(board_id, card_id).await?;
        if card_id == other_id {
            return Err(StoreError::Invalid("self_link"));
        }
        let (other_board, other_title) = self.other_end(other_id).await?;
        advisory_lock(&mut self.tx, &format!("card-links:{}", self.workspace_id)).await?;
        let same: bool = sqlx::query_scalar(
            "select exists (select 1 from card_links where kind = $3 and
                ((card_id = $1 and other_id = $2) or (kind = 'related' and card_id = $2 and other_id = $1)))",
        )
        .bind(card_id)
        .bind(other_id)
        .bind(kind.stored())
        .fetch_one(&mut *self.tx)
        .await?;
        if same {
            return Ok(other_board);
        }
        if kind == LinkKind::DuplicateOf {
            let loops: bool = sqlx::query_scalar(
                "select tc_duplicate_loop($1, $2) and not exists
                    (select 1 from card_links where kind = 'duplicate' and card_id = $2 and other_id = $1)",
            )
            .bind(card_id)
            .bind(other_id)
            .fetch_one(&mut *self.tx)
            .await?;
            if loops {
                return Err(StoreError::Conflict("duplicate_cycle"));
            }
        }
        sqlx::query(
            "delete from card_links where (card_id = $1 and other_id = $2) or (card_id = $2 and other_id = $1)
                or ($3 and kind = 'duplicate' and card_id = $1)",
        )
        .bind(card_id)
        .bind(other_id)
        .bind(kind == LinkKind::DuplicateOf)
        .execute(&mut *self.tx)
        .await?;
        let count: i64 = sqlx::query_scalar(
            "select count(*) from card_links where card_id = $1 or other_id = $1",
        )
        .bind(card_id)
        .fetch_one(&mut *self.tx)
        .await?;
        if count >= MAX_LINKS {
            return Err(StoreError::Conflict("too_many_links"));
        }
        sqlx::query(
            "insert into card_links (id, workspace_id, kind, card_id, other_id, created_by) values ($1, $2, $3, $4, $5, $6)",
        )
        .bind(Uuid::now_v7())
        .bind(self.workspace_id)
        .bind(kind.stored())
        .bind(card_id)
        .bind(other_id)
        .bind(self.user_id)
        .execute(&mut *self.tx)
        .await
        .map_err(|e| crate::error::map_constraint(e, "already_linked"))?;
        let (mine, theirs) = match kind {
            LinkKind::Related => ("related", "related"),
            LinkKind::DuplicateOf => ("duplicate_of", "has_duplicate"),
        };
        self.log_link(
            "card_linked",
            (board_id, card_id, &title, mine),
            (other_board, other_id, &other_title, theirs),
        )
        .await?;
        Ok(other_board)
    }

    /// Removes the link between two cards, from either side. Both cards stay as
    /// they are. Returns the other card's board.
    pub async fn unlink_cards(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        other_id: Uuid,
    ) -> Result<Uuid, StoreError> {
        let (_, title) = self.editable_card(board_id, card_id).await?;
        let (other_board, other_title) = self.other_end(other_id).await?;
        let gone: Option<(String, Uuid)> = sqlx::query_as(
            "delete from card_links where (card_id = $1 and other_id = $2) or (card_id = $2 and other_id = $1)
             returning kind, card_id",
        )
        .bind(card_id)
        .bind(other_id)
        .fetch_optional(&mut *self.tx)
        .await?;
        if let Some((kind, duplicate)) = gone {
            let (mine, theirs) = match (kind.as_str(), duplicate == card_id) {
                ("related", _) => ("related", "related"),
                (_, true) => ("duplicate_of", "has_duplicate"),
                (_, false) => ("has_duplicate", "duplicate_of"),
            };
            self.log_link(
                "card_unlinked",
                (board_id, card_id, &title, mine),
                (other_board, other_id, &other_title, theirs),
            )
            .await?;
        }
        Ok(other_board)
    }

    async fn other_end(&mut self, card_id: Uuid) -> Result<(Uuid, String), StoreError> {
        sqlx::query_as("select board_id, title from cards where id = $1 and workspace_id = $2")
            .bind(card_id)
            .bind(self.workspace_id)
            .fetch_optional(&mut *self.tx)
            .await?
            .ok_or(StoreError::NotFound)
    }

    /// History on both cards; on the other one only when the caller may write there.
    async fn log_link(
        &mut self,
        kind: &str,
        (board, card, title, as_seen): (Uuid, Uuid, &str, &str),
        (other_board, other, other_title, other_seen): (Uuid, Uuid, &str, &str),
    ) -> Result<(), StoreError> {
        let data = with(other_card(board, other_board, other_title), "link", as_seen);
        self.log(board, Some(card), None, kind, data).await?;
        let may: bool = sqlx::query_scalar("select tc_can_edit_board($1)")
            .bind(other_board)
            .fetch_one(&mut *self.tx)
            .await?;
        if may {
            let data = with(other_card(other_board, board, title), "link", other_seen);
            self.log(other_board, Some(other), None, kind, data).await?;
        }
        Ok(())
    }

    /// How the cards of a board relate, for the Timeline and the Table.
    /// What waits for what (`blocking`) belongs to the Dependencies extension.
    pub async fn board_dependencies(
        &mut self,
        board_id: Uuid,
        blocking: bool,
    ) -> Result<BoardDependencies, StoreError> {
        let edges = if blocking {
            sqlx::query_as::<_, DependencyEdge>(
            "select d.card_id, d.blocker_id from card_dependencies d
             join cards c on c.id = d.card_id join cards k on k.id = d.blocker_id
             where (c.board_id = $1 or k.board_id = $1) and c.archived_at is null and k.archived_at is null
             order by d.created_at, d.card_id, d.blocker_id limit 5000",
            )
            .bind(board_id)
            .fetch_all(&mut *self.tx)
            .await?
        } else {
            Vec::new()
        };
        let links = sqlx::query_as::<_, BoardLink>(
            "select x.kind, x.card_id, x.other_id
             from (select kind, card_id, other_id from card_links
                   union
                   select 'item', linked_card_id, card_id from checklist_items where linked_card_id is not null) x
             join cards c on c.id = x.card_id join cards o on o.id = x.other_id
             where (c.board_id = $1 or o.board_id = $1) and c.archived_at is null and o.archived_at is null
             order by x.card_id, x.other_id, x.kind limit 5000",
        )
        .bind(board_id)
        .fetch_all(&mut *self.tx)
        .await?;
        let ids: Vec<Uuid> = edges
            .iter()
            .flat_map(|e| [e.card_id, e.blocker_id])
            .chain(links.iter().flat_map(|l| [l.card_id, l.other_id]))
            .collect();
        let elsewhere = self
            .linked_cards(&ids)
            .await?
            .into_iter()
            .filter(|c| c.board_id != board_id || c.archived)
            .collect();
        Ok(BoardDependencies {
            edges,
            links,
            elsewhere,
        })
    }
}
