//! Copies of cards (v0.6.0): what goes along, and what it takes for the copy to
//! stand on its own.
//!
//! A copy never brings history, comments, votes, logged time or a repetition,
//! and it never says again what was already said: a reminder whose moment has
//! passed isn't copied. Members come along only when they can open the board,
//! and relations only point from the copy to other cards, so nothing can end
//! up blocking itself.

use crate::boards::CardRow;
use crate::{StoreError, WorkspaceTx};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

/// What a copy takes along besides its title. What is left out of a request is
/// decided by the defaults: the card's content, but not who does it, when, or
/// with which files.
#[derive(Debug, Clone, Deserialize)]
#[serde(default)]
pub struct CopyParts {
    pub description: bool,
    pub labels: bool,
    pub priority: bool,
    pub checklists: bool,
    /// Ticked items stay ticked.
    pub progress: bool,
    /// Custom field values, the estimate and the location.
    pub fields: bool,
    /// Members of the card and of its checklist items.
    pub assignees: bool,
    /// Dates and reminders of the card and of its checklist items.
    pub dates: bool,
    pub attachments: bool,
    /// Related cards, and the cards this one waits for.
    pub relations: bool,
}

impl Default for CopyParts {
    fn default() -> Self {
        Self {
            description: true,
            labels: true,
            priority: true,
            checklists: true,
            progress: false,
            fields: true,
            assignees: false,
            dates: false,
            attachments: false,
            relations: false,
        }
    }
}

impl CopyParts {
    /// What repeating cards and the automation action "Copy card" take along.
    pub fn automatic() -> Self {
        Self {
            assignees: true,
            dates: true,
            attachments: true,
            ..Self::default()
        }
    }
}

/// What a copy had to leave behind.
#[derive(Debug, Clone, Default, Serialize)]
pub struct LeftBehind {
    /// Members who can't open the board.
    pub members: i64,
    /// Files that are gone, or that the caller can't open.
    pub files: i64,
}

#[derive(Debug)]
pub struct CardCopy {
    pub card: CardRow,
    /// Stored files still to copy; the caller owns the disk.
    pub files: Vec<Uuid>,
    /// Boards of the cards the copy now relates to.
    pub boards: Vec<Uuid>,
    pub left_behind: LeftBehind,
}

impl WorkspaceTx {
    /// `duplicate_card` with a choice of what goes along.
    pub async fn duplicate_card_with(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        to_list: Uuid,
        title: &str,
        parts: &CopyParts,
    ) -> Result<CardCopy, StoreError> {
        let card = self
            .duplicate_card(board_id, card_id, to_list, title)
            .await?;
        let mut left_behind = LeftBehind::default();
        self.copy_card_parts(card_id, card.id, parts).await?;
        if !parts.description {
            sqlx::query("update cards set description = '' where id = $1")
                .bind(card.id)
                .execute(&mut *self.tx)
                .await?;
        }
        if parts.dates {
            // Its own dates; a reminder only if it is still to come.
            sqlx::query(
                "update cards t set start_at = s.start_at, start_has_time = s.start_has_time, due_at = s.due_at,
                        reminder_minutes = case when s.due_at - make_interval(mins => s.reminder_minutes) > now()
                                                then s.reminder_minutes end
                 from cards s where s.id = $1 and t.id = $2",
            )
            .bind(card_id)
            .bind(card.id)
            .execute(&mut *self.tx)
            .await?;
            // An item's deadline that has passed was already announced.
            sqlx::query(
                "update checklist_items set
                        due_at = case when due_at > now() then due_at end,
                        reminder_minutes = case when due_at - make_interval(mins => reminder_minutes) > now()
                                                then reminder_minutes end
                 where card_id = $1 and due_at is not null",
            )
            .bind(card.id)
            .execute(&mut *self.tx)
            .await?;
        }
        if parts.assignees {
            left_behind.members = sqlx::query_scalar(
                "select count(*) from card_assignees a where a.card_id = $1
                   and not exists (select 1 from card_assignees b where b.card_id = $2 and b.user_id = a.user_id)",
            )
            .bind(card_id)
            .bind(card.id)
            .fetch_one(&mut *self.tx)
            .await?;
            // Being given a card is news, whichever way it came about.
            let members: Vec<Uuid> =
                sqlx::query_scalar("select user_id from card_assignees where card_id = $1")
                    .bind(card.id)
                    .fetch_all(&mut *self.tx)
                    .await?;
            self.notify(
                &members,
                "assigned",
                board_id,
                Some(card.id),
                json!({ "card": title }),
            )
            .await?;
        }
        let mut boards = Vec::new();
        if parts.relations {
            // Row-level security shows only links to cards the caller can see.
            sqlx::query(
                "insert into card_links (id, workspace_id, kind, card_id, other_id, created_by)
                 select gen_random_uuid(), l.workspace_id, 'related', $2,
                        case when l.card_id = $1 then l.other_id else l.card_id end, $3
                 from card_links l where l.kind = 'related' and (l.card_id = $1 or l.other_id = $1)
                 on conflict do nothing",
            )
            .bind(card_id)
            .bind(card.id)
            .bind(self.user_id)
            .execute(&mut *self.tx)
            .await?;
            let blocking = self
                .enabled_extensions(board_id)
                .await?
                .iter()
                .any(|(id, _)| id == "dependencies");
            sqlx::query(
                "insert into card_dependencies (card_id, blocker_id, workspace_id, created_by)
                 select $2, d.blocker_id, d.workspace_id, $3 from card_dependencies d
                 where d.card_id = $1 and $4 on conflict do nothing",
            )
            .bind(card_id)
            .bind(card.id)
            .bind(self.user_id)
            .bind(blocking)
            .execute(&mut *self.tx)
            .await?;
            boards = sqlx::query_scalar(
                "select distinct c.board_id from cards c
                 where c.board_id <> $2 and c.id in (
                    select other_id from card_links where card_id = $1
                    union select blocker_id from card_dependencies where card_id = $1)",
            )
            .bind(card.id)
            .bind(board_id)
            .fetch_all(&mut *self.tx)
            .await?;
        }
        let files = if parts.attachments {
            sqlx::query_scalar(
                "select id from attachments where card_id = $1 and kind = 'file' order by created_at, id",
            )
            .bind(card_id)
            .fetch_all(&mut *self.tx)
            .await?
        } else {
            Vec::new()
        };
        Ok(CardCopy {
            card,
            files,
            boards,
            left_behind,
        })
    }

    /// Points a copied description at the copy's own pictures.
    pub async fn repoint_images(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        copied: &[(Uuid, Uuid)],
        drop_others: bool,
    ) -> Result<(), StoreError> {
        let text: String = sqlx::query_scalar("select description from cards where id = $1")
            .bind(card_id)
            .fetch_one(&mut *self.tx)
            .await?;
        let ws = self.workspace_id;
        let next = map_images(&text, |old| {
            match copied.iter().find(|(from, _)| *from == old) {
                Some((_, new)) => Image::At(format!(
                    "/api/workspaces/{ws}/boards/{board_id}/cards/{card_id}/attachments/{new}/file"
                )),
                None if drop_others => Image::Gone,
                None => Image::Same,
            }
        });
        if next != text {
            sqlx::query("update cards set description = $2 where id = $1")
                .bind(card_id)
                .bind(&next)
                .execute(&mut *self.tx)
                .await?;
        }
        Ok(())
    }
}

/// What becomes of a picture in a copied text.
pub enum Image {
    Same,
    At(String),
    /// At this address, whatever server the text named.
    Here(String),
    /// Only its name stays.
    Gone,
}

/// Goes through the pictures of a Markdown text that are attachments of this
/// app (`![name](…/attachments/<id>/file)`) and moves or removes them.
pub fn map_images(text: &str, mut to: impl FnMut(Uuid) -> Image) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("![") {
        let (before, from) = rest.split_at(start);
        out.push_str(before);
        let whole = from
            .find("](")
            .and_then(|mid| from[mid..].find(')').map(|end| (mid, mid + end)));
        let Some((mid, end)) = whole else {
            out.push_str(from);
            return out;
        };
        let (name, url) = (&from[2..mid], &from[mid + 2..end]);
        let id = url
            .strip_suffix("/file")
            .and_then(|u| u.rsplit_once("/attachments/"))
            .and_then(|(_, id)| id.parse::<Uuid>().ok());
        match id.map(&mut to) {
            Some(Image::At(new)) => {
                let base = url.find("api/workspaces/").map_or("", |i| &url[..i]);
                let new = if base.is_empty() || base == "/" {
                    new.trim_start_matches(if base.is_empty() { "/" } else { "" })
                        .to_string()
                } else {
                    format!("{base}{}", new.trim_start_matches('/'))
                };
                out.push_str(&format!("![{name}]({new})"));
            }
            Some(Image::Here(new)) => out.push_str(&format!("![{name}]({new})")),
            Some(Image::Gone) => out.push_str(name),
            Some(Image::Same) | None => out.push_str(&from[..=end]),
        }
        rest = &from[end + 1..];
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pictures_in_a_text_are_moved_or_removed() {
        let (a, b, new) = (Uuid::from_u128(1), Uuid::from_u128(2), Uuid::from_u128(3));
        let at = |id: Uuid| format!("/api/workspaces/w/boards/b/cards/c/attachments/{id}/file");
        let text = format!(
            "Look: ![one]({}) and ![two](https://kanban.example{}) ![other](https://example.org/x.png) ![open",
            at(a),
            at(b)
        );
        let out = map_images(&text, |id| {
            if id == a {
                Image::At(at(new))
            } else {
                Image::Gone
            }
        });
        assert_eq!(
            out,
            format!(
                "Look: ![one]({}) and two ![other](https://example.org/x.png) ![open",
                at(new)
            )
        );
        let out = map_images(&text, |id| {
            if id == b {
                Image::At(at(new))
            } else {
                Image::Same
            }
        });
        assert!(out.contains(&format!("![two](https://kanban.example{})", at(new))));
        assert!(out.contains(&at(a)));
        assert_eq!(map_images("plain", |_| Image::Gone), "plain");
    }
}
