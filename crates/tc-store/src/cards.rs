//! Cards: creation, details, editing, moves, duplication, archiving and
//! restoration. Position changes follow the locking strategy described in
//! `boards.rs` (advisory list locks taken before any row is touched).

use crate::boards::{advisory_lock, list_lock_key, CardRow};
use crate::error::map_constraint;
use crate::{StoreError, WorkspaceTx};
use serde::Serialize;
use serde_json::json;
use sqlx::FromRow;
use tc_core::position::{evenly_spaced_keys, key_between, needs_rebalance};
use time::OffsetDateTime;
use uuid::Uuid;

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct CardDetail {
    pub id: Uuid,
    pub board_id: Uuid,
    pub board_title: String,
    pub list_id: Uuid,
    pub list_title: String,
    pub title: String,
    pub description: String,
    pub position: String,
    pub version: i32,
    pub archived: bool,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub updated_at: OffsetDateTime,
    /// 0 none, 1 low, 2 medium, 3 high, 4 urgent.
    pub priority: i16,
}

/// Where a moved card should land: between `prev_card_id` and `next_card_id`
/// in `to_list_id` (either may be omitted).
#[derive(Debug, Clone, Copy)]
pub struct MoveTarget {
    pub to_list_id: Uuid,
    pub prev_card_id: Option<Uuid>,
    pub next_card_id: Option<Uuid>,
}

/// Fields of a card edit; `None` leaves a field unchanged.
#[derive(Debug, Default)]
pub struct CardChanges {
    pub title: Option<String>,
    pub description: Option<String>,
}

impl WorkspaceTx {
    async fn card(&mut self, card_id: Uuid) -> Result<CardRow, StoreError> {
        sqlx::query_as::<_, CardRow>(
            "select id, list_id, title, position, version from cards where id = $1 and workspace_id = $2",
        )
        .bind(card_id)
        .bind(self.workspace_id)
        .fetch_optional(&mut *self.tx)
        .await?
        .ok_or(StoreError::NotFound)
    }

    /// Full details of a card (active or archived) on an active board.
    pub async fn card_detail(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
    ) -> Result<CardDetail, StoreError> {
        sqlx::query_as::<_, CardDetail>(
            "select c.id, c.board_id, b.title as board_title, c.list_id, l.title as list_title,
                    c.title, c.description, c.position, c.version,
                    c.archived_at is not null as archived, c.created_at, c.updated_at, c.priority
             from cards c
             join lists l on l.id = c.list_id
             join boards b on b.id = c.board_id
             where c.id = $1 and c.board_id = $2 and c.workspace_id = $3 and b.archived_at is null",
        )
        .bind(card_id)
        .bind(board_id)
        .bind(self.workspace_id)
        .fetch_optional(&mut *self.tx)
        .await?
        .ok_or(StoreError::NotFound)
    }

    /// The list of an *active* card on the given board.
    async fn card_list(&mut self, board_id: Uuid, card_id: Uuid) -> Result<Uuid, StoreError> {
        let list: Option<Uuid> = sqlx::query_scalar(
            "select list_id from cards where id = $1 and board_id = $2 and workspace_id = $3 and archived_at is null",
        )
        .bind(card_id)
        .bind(board_id)
        .bind(self.workspace_id)
        .fetch_optional(&mut *self.tx)
        .await?;
        list.ok_or(StoreError::NotFound)
    }

    /// Appends a card to the end of a list.
    pub async fn create_card(
        &mut self,
        board_id: Uuid,
        list_id: Uuid,
        title: &str,
    ) -> Result<CardRow, StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        self.ensure_list(board_id, list_id).await?;
        advisory_lock(&mut self.tx, &list_lock_key(list_id)).await?;
        let position = self.end_of_list(list_id).await?;
        let card = self
            .insert_card(board_id, list_id, title, "", &position)
            .await?;
        let list = self.list_title(list_id).await?;
        self.log(
            board_id,
            Some(card.id),
            Some(list_id),
            "card_created",
            json!({ "list": list }),
        )
        .await?;
        Ok(card)
    }

    async fn end_of_list(&mut self, list_id: Uuid) -> Result<String, StoreError> {
        let last: Option<String> =
            sqlx::query_scalar("select max(position) from cards where list_id = $1")
                .bind(list_id)
                .fetch_one(&mut *self.tx)
                .await?;
        Ok(key_between(last.as_deref(), None)?)
    }

    async fn insert_card(
        &mut self,
        board_id: Uuid,
        list_id: Uuid,
        title: &str,
        description: &str,
        position: &str,
    ) -> Result<CardRow, StoreError> {
        let id = Uuid::now_v7();
        sqlx::query(
            "insert into cards (id, workspace_id, board_id, list_id, title, description, position, created_by)
             values ($1, $2, $3, $4, $5, $6, $7, $8)",
        )
        .bind(id)
        .bind(self.workspace_id)
        .bind(board_id)
        .bind(list_id)
        .bind(title)
        .bind(description)
        .bind(position)
        .bind(self.user_id)
        .execute(&mut *self.tx)
        .await
        .map_err(|e| map_constraint(e, "position_conflict"))?;
        if needs_rebalance(position) {
            self.rebalance_cards(list_id).await?;
        }
        self.card(id).await
    }

    /// Edits title and/or description with optimistic concurrency: fails with
    /// `version_conflict` if the card changed since `expected_version`.
    pub async fn update_card(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        changes: CardChanges,
        expected_version: i32,
    ) -> Result<CardDetail, StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        self.card_list(board_id, card_id).await?;
        let before = self.card_detail(board_id, card_id).await?;
        let updated = sqlx::query(
            "update cards set
                title = coalesce($4, title),
                description = coalesce($5, description),
                version = version + 1,
                updated_at = now()
             where id = $1 and board_id = $2 and workspace_id = $3 and version = $6 and archived_at is null",
        )
        .bind(card_id)
        .bind(board_id)
        .bind(self.workspace_id)
        .bind(changes.title.as_deref())
        .bind(changes.description.as_deref())
        .bind(expected_version)
        .execute(&mut *self.tx)
        .await?;
        if updated.rows_affected() == 0 {
            return Err(StoreError::Conflict("version_conflict"));
        }
        if let Some(t) = changes.title.filter(|t| *t != before.title) {
            self.log(
                board_id,
                Some(card_id),
                None,
                "card_renamed",
                json!({ "from": before.title, "to": t }),
            )
            .await?;
        }
        if changes.description.is_some_and(|d| d != before.description) {
            self.log(
                board_id,
                Some(card_id),
                None,
                "description_changed",
                json!({}),
            )
            .await?;
        }
        self.card_detail(board_id, card_id).await
    }

    /// Records a move between lists (reorders within a list are not history) and
    /// tells the card's watchers.
    async fn log_move(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        from: Uuid,
        to: Uuid,
    ) -> Result<(), StoreError> {
        if from == to {
            return Ok(());
        }
        let from_title = self.list_title(from).await?;
        let to_title = self.list_title(to).await?;
        let title: String = sqlx::query_scalar("select title from cards where id = $1")
            .bind(card_id)
            .fetch_one(&mut *self.tx)
            .await?;
        self.log(
            board_id,
            Some(card_id),
            Some(to),
            "card_moved",
            json!({ "from_list": from_title, "to_list": to_title }),
        )
        .await?;
        self.notify_watchers(
            board_id,
            card_id,
            "card_moved",
            json!({ "card": title, "to_list": to_title }),
        )
        .await?;
        Ok(())
    }

    async fn neighbour_position(
        &mut self,
        list_id: Uuid,
        neighbour: Uuid,
        moving: Uuid,
    ) -> Result<String, StoreError> {
        if neighbour == moving {
            return Err(StoreError::Conflict("invalid_neighbour"));
        }
        let pos: Option<String> = sqlx::query_scalar(
            "select position from cards where id = $1 and list_id = $2 and workspace_id = $3 and archived_at is null",
        )
        .bind(neighbour)
        .bind(list_id)
        .bind(self.workspace_id)
        .fetch_optional(&mut *self.tx)
        .await?;
        pos.ok_or(StoreError::Conflict("stale_neighbour"))
    }

    /// Takes the advisory locks of the card's current list and `to_list` (in
    /// ascending order) and returns the current list. If the card changed lists
    /// between the unlocked read and the locks, answers a conflict (the client
    /// refetches) rather than taking further locks out of order.
    async fn lock_card_lists(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        to_list: Uuid,
    ) -> Result<Uuid, StoreError> {
        let source = self.card_list(board_id, card_id).await?;
        let mut keys = vec![list_lock_key(source), list_lock_key(to_list)];
        keys.sort();
        keys.dedup();
        for k in &keys {
            advisory_lock(&mut self.tx, k).await?;
        }
        if self.card_list(board_id, card_id).await? != source {
            return Err(StoreError::Conflict("card_moved_concurrently"));
        }
        Ok(source)
    }

    /// Moves a card within its list or to another list of the same board.
    pub async fn move_card(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        target: MoveTarget,
    ) -> Result<CardRow, StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        self.ensure_list(board_id, target.to_list_id).await?;
        let source = self
            .lock_card_lists(board_id, card_id, target.to_list_id)
            .await?;

        let to = target.to_list_id;
        let prev = match target.prev_card_id {
            Some(id) => Some(self.neighbour_position(to, id, card_id).await?),
            None => None,
        };
        let next = match target.next_card_id {
            Some(id) => Some(self.neighbour_position(to, id, card_id).await?),
            None => None,
        };
        // The card lands immediately after `prev` (or immediately before `next`),
        // measured against the list as it is *now*, under the lock: a client's view
        // may be stale, and other cards may have landed in the same gap meanwhile.
        let position = match (prev, next) {
            (Some(p), Some(n)) if p >= n => return Err(StoreError::Conflict("stale_neighbour")),
            (Some(p), _) => self.key_after(to, &p, Some(card_id)).await?,
            (None, Some(n)) => {
                let lower: Option<String> = sqlx::query_scalar(
                    "select max(position) from cards where list_id = $1 and position < $2 and id <> $3",
                )
                .bind(to)
                .bind(&n)
                .bind(card_id)
                .fetch_one(&mut *self.tx)
                .await?;
                key_between(lower.as_deref(), Some(&n))?
            }
            (None, None) => {
                let lower: Option<String> = sqlx::query_scalar(
                    "select max(position) from cards where list_id = $1 and id <> $2",
                )
                .bind(to)
                .bind(card_id)
                .fetch_one(&mut *self.tx)
                .await?;
                key_between(lower.as_deref(), None)?
            }
        };
        let card = self.place_card(card_id, to, &position).await?;
        self.log_move(board_id, card_id, source, to).await?;
        Ok(card)
    }

    /// Moves a card to the top of a list (used by the details panel).
    pub async fn move_card_to_top(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        to_list: Uuid,
    ) -> Result<CardRow, StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        self.ensure_list(board_id, to_list).await?;
        let source = self.lock_card_lists(board_id, card_id, to_list).await?;
        let first: Option<String> =
            sqlx::query_scalar("select min(position) from cards where list_id = $1 and id <> $2")
                .bind(to_list)
                .bind(card_id)
                .fetch_one(&mut *self.tx)
                .await?;
        let position = key_between(None, first.as_deref())?;
        let card = self.place_card(card_id, to_list, &position).await?;
        self.log_move(board_id, card_id, source, to_list).await?;
        Ok(card)
    }

    /// A key directly after `after` in `list_id` (archived cards keep their slots).
    async fn key_after(
        &mut self,
        list_id: Uuid,
        after: &str,
        excluding: Option<Uuid>,
    ) -> Result<String, StoreError> {
        let upper: Option<String> = sqlx::query_scalar(
            "select min(position) from cards where list_id = $1 and position > $2 and ($3::uuid is null or id <> $3)",
        )
        .bind(list_id)
        .bind(after)
        .bind(excluding)
        .fetch_one(&mut *self.tx)
        .await?;
        Ok(key_between(Some(after), upper.as_deref())?)
    }

    async fn place_card(
        &mut self,
        card_id: Uuid,
        to: Uuid,
        position: &str,
    ) -> Result<CardRow, StoreError> {
        sqlx::query(
            "update cards set list_id = $1, position = $2, version = version + 1, updated_at = now()
             where id = $3 and workspace_id = $4",
        )
        .bind(to)
        .bind(position)
        .bind(card_id)
        .bind(self.workspace_id)
        .execute(&mut *self.tx)
        .await
        .map_err(|e| map_constraint(e, "position_conflict"))?;
        if needs_rebalance(position) {
            self.rebalance_cards(to).await?;
        }
        self.card(card_id).await
    }

    /// Copies a card's title (given) and description into `to_list`: directly
    /// below the original when it is the same list, otherwise at the end.
    pub async fn duplicate_card(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        to_list: Uuid,
        title: &str,
    ) -> Result<CardRow, StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        self.ensure_list(board_id, to_list).await?;
        let source = self.card_list(board_id, card_id).await?;
        advisory_lock(&mut self.tx, &list_lock_key(to_list)).await?;
        let original = self.card_detail(board_id, card_id).await?;
        let position = if source == to_list && original.list_id == to_list {
            self.key_after(to_list, &original.position, None).await?
        } else {
            self.end_of_list(to_list).await?
        };
        let copy = self
            .insert_card(board_id, to_list, title, &original.description, &position)
            .await?;
        let list = self.list_title(to_list).await?;
        self.log(
            board_id,
            Some(copy.id),
            Some(to_list),
            "card_copied",
            json!({ "from": original.title, "list": list }),
        )
        .await?;
        Ok(copy)
    }

    pub async fn archive_card(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
    ) -> Result<CardRow, StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        let updated = sqlx::query(
            "update cards set archived_at = now(), version = version + 1, updated_at = now()
             where id = $1 and board_id = $2 and workspace_id = $3 and archived_at is null",
        )
        .bind(card_id)
        .bind(board_id)
        .bind(self.workspace_id)
        .execute(&mut *self.tx)
        .await?;
        if updated.rows_affected() == 0 {
            self.card_detail(board_id, card_id).await?;
            return Err(StoreError::Conflict("already_archived"));
        }
        let card = self.card(card_id).await?;
        self.log(
            board_id,
            Some(card_id),
            Some(card.list_id),
            "card_archived",
            json!({}),
        )
        .await?;
        self.notify_watchers(
            board_id,
            card_id,
            "card_archived",
            json!({ "card": card.title }),
        )
        .await?;
        Ok(card)
    }

    /// Restores an archived card into `to_list` (when given), else its own list if
    /// that list is active, else the board's first active list. In its own list it
    /// keeps its original position; elsewhere it goes to the end.
    pub async fn restore_card(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        to_list: Option<Uuid>,
    ) -> Result<CardRow, StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        let detail = self.card_detail(board_id, card_id).await?;
        if !detail.archived {
            return Err(StoreError::Conflict("not_archived"));
        }
        let target = match to_list {
            Some(list) => {
                self.ensure_list(board_id, list).await?;
                list
            }
            None => {
                let own_active: Option<Uuid> = sqlx::query_scalar(
                    "select id from lists where id = $1 and workspace_id = $2 and archived_at is null",
                )
                .bind(detail.list_id)
                .bind(self.workspace_id)
                .fetch_optional(&mut *self.tx)
                .await?;
                match own_active {
                    Some(l) => l,
                    None => sqlx::query_scalar::<_, Uuid>(
                        "select id from lists where board_id = $1 and workspace_id = $2 and archived_at is null
                         order by position limit 1",
                    )
                    .bind(board_id)
                    .bind(self.workspace_id)
                    .fetch_optional(&mut *self.tx)
                    .await?
                    .ok_or(StoreError::Conflict("no_active_list"))?,
                }
            }
        };
        advisory_lock(&mut self.tx, &list_lock_key(target)).await?;
        let position = if target == detail.list_id {
            detail.position.clone()
        } else {
            self.end_of_list(target).await?
        };
        sqlx::query(
            "update cards set archived_at = null, list_id = $3, position = $4, version = version + 1, updated_at = now()
             where id = $1 and workspace_id = $2 and archived_at is not null",
        )
        .bind(card_id)
        .bind(self.workspace_id)
        .bind(target)
        .bind(&position)
        .execute(&mut *self.tx)
        .await
        .map_err(|e| map_constraint(e, "position_conflict"))?;
        let list = self.list_title(target).await?;
        self.log(
            board_id,
            Some(card_id),
            Some(target),
            "card_restored",
            json!({ "list": list }),
        )
        .await?;
        self.card(card_id).await
    }

    /// Rewrites every card position in a list with evenly spaced keys, keeping the
    /// order. Caller must hold the list's advisory lock.
    pub async fn rebalance_cards(&mut self, list_id: Uuid) -> Result<usize, StoreError> {
        let ids: Vec<Uuid> =
            sqlx::query_scalar("select id from cards where list_id = $1 order by position")
                .bind(list_id)
                .fetch_all(&mut *self.tx)
                .await?;
        let keys = evenly_spaced_keys(ids.len());
        // One statement: the deferrable unique constraint is checked at statement end.
        sqlx::query(
            "update cards c set position = v.position, updated_at = now()
             from unnest($1::uuid[], $2::text[]) as v(id, position)
             where c.id = v.id and c.list_id = $3",
        )
        .bind(&ids)
        .bind(&keys)
        .bind(list_id)
        .execute(&mut *self.tx)
        .await?;
        tracing::info!(%list_id, cards = ids.len(), "rebalanced card positions");
        Ok(ids.len())
    }

    /// Takes the list lock and rebalances (used by tests and future maintenance jobs).
    pub async fn lock_and_rebalance_cards(&mut self, list_id: Uuid) -> Result<usize, StoreError> {
        advisory_lock(&mut self.tx, &list_lock_key(list_id)).await?;
        self.rebalance_cards(list_id).await
    }
}
