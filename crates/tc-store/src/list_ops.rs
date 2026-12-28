//! List actions (Phase 1D): copy a list with its cards, move a list or all its
//! cards to another list or board of the same workspace, sort cards, pin and
//! archive all cards.
//!
//! Cross-board moves keep every card's history, comments, checklists and
//! attachments (they follow the card). Labels are board-level, so a moved card's
//! labels are matched by name and colour on the target board (created there when
//! missing). Assignees who can't see the target board are unassigned, and the
//! history says so.

use crate::boards::{advisory_lock, board_lists_lock_key, list_lock_key, ListRow};
use crate::error::map_constraint;
use crate::{StoreError, WorkspaceTx};
use serde_json::json;
use tc_core::position::{evenly_spaced_keys, key_between};
use uuid::Uuid;

/// How "Sort by" orders a list's cards.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SortBy {
    Title,
    Newest,
    Oldest,
    DueDate,
}

impl SortBy {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "title" => Some(Self::Title),
            "newest" => Some(Self::Newest),
            "oldest" => Some(Self::Oldest),
            "due" => Some(Self::DueDate),
            _ => None,
        }
    }

    fn order(self) -> &'static str {
        match self {
            Self::Title => "lower(title), title, id",
            Self::Newest => "created_at desc, id desc",
            Self::Oldest => "created_at, id",
            Self::DueDate => "due_at nulls last, lower(title), id",
        }
    }
}

impl WorkspaceTx {
    async fn active_list(&mut self, board_id: Uuid, list_id: Uuid) -> Result<String, StoreError> {
        sqlx::query_scalar(
            "select title from lists where id = $1 and board_id = $2 and workspace_id = $3 and archived_at is null",
        )
        .bind(list_id)
        .bind(board_id)
        .bind(self.workspace_id)
        .fetch_optional(&mut *self.tx)
        .await?
        .ok_or(StoreError::NotFound)
    }

    /// Takes several advisory locks in ascending key order (deadlock-free).
    async fn lock_all(&mut self, mut keys: Vec<String>) -> Result<(), StoreError> {
        keys.sort();
        keys.dedup();
        for k in &keys {
            advisory_lock(&mut self.tx, k).await?;
        }
        Ok(())
    }

    async fn list_end(&mut self, board_id: Uuid) -> Result<String, StoreError> {
        let last: Option<String> =
            sqlx::query_scalar("select max(position) from lists where board_id = $1")
                .bind(board_id)
                .fetch_one(&mut *self.tx)
                .await?;
        Ok(key_between(last.as_deref(), None)?)
    }

    /// Gives moved cards labels of their new board: same name and colour,
    /// created on the target board when it has none.
    async fn remap_labels(&mut self, card_ids: &[Uuid], to_board: Uuid) -> Result<(), StoreError> {
        let foreign: Vec<(Uuid, Uuid, String, String)> = sqlx::query_as(
            "select cl.card_id, cl.label_id, l.name, l.color
             from card_labels cl join labels l on l.id = cl.label_id
             where cl.card_id = any($1) and l.board_id <> $2",
        )
        .bind(card_ids)
        .bind(to_board)
        .fetch_all(&mut *self.tx)
        .await?;
        for (card, old, name, color) in foreign {
            let existing: Option<Uuid> = sqlx::query_scalar(
                "select id from labels where board_id = $1 and name = $2 and color = $3 order by created_at limit 1",
            )
            .bind(to_board)
            .bind(&name)
            .bind(&color)
            .fetch_optional(&mut *self.tx)
            .await?;
            let target = match existing {
                Some(id) => id,
                None => {
                    let id = Uuid::now_v7();
                    sqlx::query(
                        "insert into labels (id, workspace_id, board_id, name, color, created_by)
                         values ($1, $2, $3, $4, $5, $6)",
                    )
                    .bind(id)
                    .bind(self.workspace_id)
                    .bind(to_board)
                    .bind(&name)
                    .bind(&color)
                    .bind(self.user_id)
                    .execute(&mut *self.tx)
                    .await?;
                    id
                }
            };
            sqlx::query("delete from card_labels where card_id = $1 and label_id = $2")
                .bind(card)
                .bind(old)
                .execute(&mut *self.tx)
                .await?;
            sqlx::query(
                "insert into card_labels (card_id, label_id, workspace_id) values ($1, $2, $3) on conflict do nothing",
            )
            .bind(card)
            .bind(target)
            .bind(self.workspace_id)
            .execute(&mut *self.tx)
            .await?;
        }
        Ok(())
    }

    /// History follows cards to their new board.
    async fn move_history(&mut self, card_ids: &[Uuid], to_board: Uuid) -> Result<(), StoreError> {
        sqlx::query(
            "update activities set board_id = $2 where card_id = any($1) and board_id <> $2",
        )
        .bind(card_ids)
        .bind(to_board)
        .execute(&mut *self.tx)
        .await?;
        Ok(())
    }

    async fn after_board_change(
        &mut self,
        card_ids: &[Uuid],
        from_board: Uuid,
        to_board: Uuid,
    ) -> Result<(), StoreError> {
        if from_board == to_board || card_ids.is_empty() {
            return Ok(());
        }
        self.remap_labels(card_ids, to_board).await?;
        self.move_history(card_ids, to_board).await?;
        self.prune_assignees(to_board).await?;
        Ok(())
    }

    /// Copies a list and its open cards (title, description, dates, labels,
    /// checklists, and the assignees who can see the target board) to the end of
    /// `to_board` (this board or another of the workspace).
    pub async fn copy_list(
        &mut self,
        board_id: Uuid,
        list_id: Uuid,
        title: &str,
        to_board: Uuid,
    ) -> Result<ListRow, StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        self.active_board(to_board).await?;
        let source_title = self.active_list(board_id, list_id).await?;
        self.lock_all(vec![board_lists_lock_key(to_board)]).await?;
        let new_list = Uuid::now_v7();
        let position = self.list_end(to_board).await?;
        sqlx::query(
            "insert into lists (id, workspace_id, board_id, title, position, created_by) values ($1, $2, $3, $4, $5, $6)",
        )
        .bind(new_list)
        .bind(self.workspace_id)
        .bind(to_board)
        .bind(title)
        .bind(&position)
        .bind(self.user_id)
        .execute(&mut *self.tx)
        .await
        .map_err(|e| map_constraint(e, "position_conflict"))?;

        let sources: Vec<(Uuid, String)> = sqlx::query_as(
            "select id, title from cards where list_id = $1 and archived_at is null order by position",
        )
        .bind(list_id)
        .fetch_all(&mut *self.tx)
        .await?;
        let keys = evenly_spaced_keys(sources.len());
        let mut copies = Vec::with_capacity(sources.len());
        for ((src, card_title), key) in sources.iter().zip(keys) {
            let id = Uuid::now_v7();
            sqlx::query(
                "insert into cards (id, workspace_id, board_id, list_id, title, description, position, created_by,
                                    start_at, start_has_time, due_at, due_complete, reminder_minutes)
                 select $1, workspace_id, $2, $3, title, description, $4, $5, start_at, start_has_time, due_at, due_complete, reminder_minutes
                 from cards where id = $6",
            )
            .bind(id)
            .bind(to_board)
            .bind(new_list)
            .bind(&key)
            .bind(self.user_id)
            .bind(src)
            .execute(&mut *self.tx)
            .await?;
            sqlx::query(
                "insert into card_labels (card_id, label_id, workspace_id)
                 select $1, label_id, workspace_id from card_labels where card_id = $2",
            )
            .bind(id)
            .bind(src)
            .execute(&mut *self.tx)
            .await?;
            let checklists: Vec<(Uuid, String, String)> =
                sqlx::query_as("select id, title, position from checklists where card_id = $1")
                    .bind(src)
                    .fetch_all(&mut *self.tx)
                    .await?;
            for (cl, cl_title, cl_pos) in checklists {
                let new_cl = Uuid::now_v7();
                sqlx::query(
                    "insert into checklists (id, workspace_id, card_id, title, position, created_by) values ($1, $2, $3, $4, $5, $6)",
                )
                .bind(new_cl)
                .bind(self.workspace_id)
                .bind(id)
                .bind(&cl_title)
                .bind(&cl_pos)
                .bind(self.user_id)
                .execute(&mut *self.tx)
                .await?;
                sqlx::query(
                    "insert into checklist_items (id, workspace_id, checklist_id, card_id, text, position, done, done_by, done_at, created_by, due_at, reminder_minutes, assignee_id)
                     select gen_random_uuid(), workspace_id, $1, $2, text, position, done, done_by, done_at, $3, due_at, reminder_minutes,
                            case when tc_user_can_view_board(assignee_id, $5) then assignee_id end
                     from checklist_items where checklist_id = $4",
                )
                .bind(new_cl)
                .bind(id)
                .bind(self.user_id)
                .bind(cl)
                .bind(to_board)
                .execute(&mut *self.tx)
                .await?;
            }
            sqlx::query(
                "insert into card_assignees (card_id, user_id, workspace_id, assigned_by)
                 select $1, user_id, workspace_id, $3 from card_assignees
                 where card_id = $2 and tc_user_can_view_board(user_id, $4)",
            )
            .bind(id)
            .bind(src)
            .bind(self.user_id)
            .bind(to_board)
            .execute(&mut *self.tx)
            .await?;
            self.log(
                to_board,
                Some(id),
                Some(new_list),
                "card_copied",
                json!({ "from": card_title, "list": title }),
            )
            .await?;
            copies.push(id);
        }
        if to_board != board_id {
            self.remap_labels(&copies, to_board).await?;
        }
        self.log(
            board_id,
            None,
            Some(list_id),
            "list_copied",
            json!({ "from": source_title, "to": title }),
        )
        .await?;
        sqlx::query_as::<_, ListRow>(
            "select id, title, position, version, pinned from lists where id = $1",
        )
        .bind(new_list)
        .fetch_one(&mut *self.tx)
        .await
        .map_err(StoreError::from)
    }

    /// Moves a list (with its cards) to the end of another board.
    pub async fn transfer_list(
        &mut self,
        board_id: Uuid,
        list_id: Uuid,
        to_board: Uuid,
    ) -> Result<ListRow, StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        self.active_board(to_board).await?;
        if board_id == to_board {
            return Err(StoreError::Invalid("same_board"));
        }
        let title = self.active_list(board_id, list_id).await?;
        self.lock_all(vec![
            board_lists_lock_key(board_id),
            board_lists_lock_key(to_board),
        ])
        .await?;
        let position = self.list_end(to_board).await?;
        let from_board = self.board_title(board_id).await?;
        let to_title = self.board_title(to_board).await?;
        // Cards follow through the cascading (board_id, list_id) foreign key.
        sqlx::query(
            "update lists set board_id = $2, position = $3, pinned = false, version = version + 1, updated_at = now()
             where id = $1 and workspace_id = $4",
        )
        .bind(list_id)
        .bind(to_board)
        .bind(&position)
        .bind(self.workspace_id)
        .execute(&mut *self.tx)
        .await
        .map_err(|e| map_constraint(e, "position_conflict"))?;
        let cards: Vec<Uuid> = sqlx::query_scalar("select id from cards where list_id = $1")
            .bind(list_id)
            .fetch_all(&mut *self.tx)
            .await?;
        self.after_board_change(&cards, board_id, to_board).await?;
        for card in &cards {
            self.log(
                to_board,
                Some(*card),
                Some(list_id),
                "card_moved",
                json!({ "from_board": from_board, "to_board": to_title, "to_list": title }),
            )
            .await?;
        }
        sqlx::query_as::<_, ListRow>(
            "select id, title, position, version, pinned from lists where id = $1",
        )
        .bind(list_id)
        .fetch_one(&mut *self.tx)
        .await
        .map_err(StoreError::from)
    }

    /// Moves every open card of a list to the end of another list (of this board
    /// or another board of the workspace), keeping their order. Returns how many.
    pub async fn move_all_cards(
        &mut self,
        board_id: Uuid,
        list_id: Uuid,
        to_board: Uuid,
        to_list: Uuid,
    ) -> Result<usize, StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        self.active_board(to_board).await?;
        if list_id == to_list {
            return Err(StoreError::Invalid("same_list"));
        }
        let from_title = self.active_list(board_id, list_id).await?;
        let to_title = self.active_list(to_board, to_list).await?;
        self.lock_all(vec![list_lock_key(list_id), list_lock_key(to_list)])
            .await?;
        let ids: Vec<Uuid> = sqlx::query_scalar(
            "select id from cards where list_id = $1 and archived_at is null order by position",
        )
        .bind(list_id)
        .fetch_all(&mut *self.tx)
        .await?;
        if ids.is_empty() {
            return Ok(0);
        }
        self.put_at_end(
            &ids,
            (board_id, &from_title),
            (to_board, to_list, &to_title),
        )
        .await?;
        Ok(ids.len())
    }

    /// Moves one open card to the end of a list of another board. Labels are
    /// matched by name and colour (made when missing), and people who can't see
    /// that board are unassigned, as when a list's cards move there.
    pub async fn transfer_card(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        to_board: Uuid,
        to_list: Uuid,
    ) -> Result<(), StoreError> {
        let (list_id, _) = self.editable_card(board_id, card_id).await?;
        self.active_board(to_board).await?;
        if to_board == board_id {
            return Err(StoreError::Invalid("same_board"));
        }
        let from_title = self.list_title(list_id).await?;
        let to_title = self.active_list(to_board, to_list).await?;
        self.lock_all(vec![list_lock_key(list_id), list_lock_key(to_list)])
            .await?;
        self.put_at_end(
            &[card_id],
            (board_id, &from_title),
            (to_board, to_list, &to_title),
        )
        .await
    }

    /// Puts cards of one board at the end of a list, in the given order, with
    /// their history. Both lists are locked by the caller.
    async fn put_at_end(
        &mut self,
        ids: &[Uuid],
        (board_id, from_title): (Uuid, &str),
        (to_board, to_list, to_title): (Uuid, Uuid, &str),
    ) -> Result<(), StoreError> {
        let mut last: Option<String> =
            sqlx::query_scalar("select max(position) from cards where list_id = $1")
                .bind(to_list)
                .fetch_one(&mut *self.tx)
                .await?;
        let mut keys = Vec::with_capacity(ids.len());
        for _ in ids {
            let k = key_between(last.as_deref(), None)?;
            last = Some(k.clone());
            keys.push(k);
        }
        sqlx::query(
            "update cards c set list_id = $2, board_id = $3, position = v.position, version = c.version + 1, updated_at = now()
             from unnest($1::uuid[], $4::text[]) as v(id, position)
             where c.id = v.id",
        )
        .bind(ids)
        .bind(to_list)
        .bind(to_board)
        .bind(&keys)
        .execute(&mut *self.tx)
        .await
        .map_err(|e| map_constraint(e, "position_conflict"))?;
        self.after_board_change(ids, board_id, to_board).await?;
        let mut data = json!({ "from_list": from_title, "to_list": to_title });
        if to_board != board_id {
            data["from_board"] = json!(self.board_title(board_id).await?);
            data["to_board"] = json!(self.board_title(to_board).await?);
        }
        for id in ids {
            self.log(
                to_board,
                Some(*id),
                Some(to_list),
                "card_moved",
                data.clone(),
            )
            .await?;
        }
        if keys
            .last()
            .is_some_and(|k| tc_core::position::needs_rebalance(k))
        {
            self.rebalance_cards(to_list).await?;
        }
        Ok(())
    }

    /// Sorts a list's cards once (open cards in the chosen order, archived cards
    /// after them so their slots stay unique).
    pub async fn sort_cards(
        &mut self,
        board_id: Uuid,
        list_id: Uuid,
        by: SortBy,
    ) -> Result<(), StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        self.active_list(board_id, list_id).await?;
        advisory_lock(&mut self.tx, &list_lock_key(list_id)).await?;
        let ids: Vec<Uuid> = sqlx::query_scalar(&format!(
            "select id from cards where list_id = $1
             order by archived_at is not null, case when archived_at is null then 0 end, {}",
            by.order()
        ))
        .bind(list_id)
        .fetch_all(&mut *self.tx)
        .await?;
        let keys = evenly_spaced_keys(ids.len());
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
        Ok(())
    }

    pub async fn set_list_pinned(
        &mut self,
        board_id: Uuid,
        list_id: Uuid,
        pinned: bool,
    ) -> Result<ListRow, StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        self.active_list(board_id, list_id).await?;
        sqlx::query_as::<_, ListRow>(
            "update lists set pinned = $2, version = version + 1, updated_at = now() where id = $1
             returning id, title, position, version, pinned",
        )
        .bind(list_id)
        .bind(pinned)
        .fetch_one(&mut *self.tx)
        .await
        .map_err(StoreError::from)
    }

    /// Archives every open card of a list. Returns how many.
    pub async fn archive_all_cards(
        &mut self,
        board_id: Uuid,
        list_id: Uuid,
    ) -> Result<usize, StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        self.active_list(board_id, list_id).await?;
        let ids: Vec<Uuid> = sqlx::query_scalar(
            "update cards set archived_at = now(), version = version + 1, updated_at = now()
             where list_id = $1 and archived_at is null returning id",
        )
        .bind(list_id)
        .fetch_all(&mut *self.tx)
        .await?;
        for id in &ids {
            self.log(
                board_id,
                Some(*id),
                Some(list_id),
                "card_archived",
                json!({ "bulk": true }),
            )
            .await?;
        }
        Ok(ids.len())
    }
}
