//! Cards from a CSV file (v0.6.0, ADR-0039). The browser reads the file and
//! shows what each column becomes; here every row is checked again by the rules
//! a card always has, and all of them are written at once or none.
//!
//! It adds cards and changes none. People get no notice for each card, and the
//! board's rules don't run: a file with a thousand rows is one action.

use crate::boards::{advisory_lock, list_lock_key};
use crate::error::map_constraint;
use crate::fields::{field_value, CustomField, FieldOption};
use crate::{StoreError, WorkspaceTx};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::types::Json;
use std::collections::{BTreeMap, HashMap, HashSet};
use tc_core::position::{evenly_spaced_keys, key_between};
use tc_core::validation;
use time::format_description::well_known::Rfc3339;
use time::OffsetDateTime;
use uuid::Uuid;

pub const MAX_ROWS: usize = 5000;
/// Lists or labels made by one file; more means the wrong column was chosen.
const MAX_NEW: usize = 50;
const MAX_LISTED: usize = 500;

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CardRowInput {
    /// Its row in the file, for messages.
    pub row: u32,
    pub title: String,
    #[serde(default)]
    pub description: String,
    /// An existing list, or a place in `new_lists`.
    pub list: Place,
    #[serde(default)]
    pub labels: Vec<Place>,
    #[serde(default)]
    pub priority: i16,
    #[serde(default)]
    pub assignees: Vec<Uuid>,
    #[serde(default, with = "time::serde::rfc3339::option")]
    pub start_at: Option<OffsetDateTime>,
    #[serde(default)]
    pub start_has_time: bool,
    #[serde(default, with = "time::serde::rfc3339::option")]
    pub due_at: Option<OffsetDateTime>,
    #[serde(default)]
    pub done: bool,
    #[serde(default)]
    pub fields: BTreeMap<Uuid, Value>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(untagged)]
pub enum Place {
    There(Uuid),
    New(usize),
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CardImport {
    pub id: Uuid,
    pub file_name: String,
    #[serde(default)]
    pub new_lists: Vec<String>,
    #[serde(default)]
    pub new_labels: Vec<String>,
    pub cards: Vec<CardRowInput>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RowError {
    pub row: u32,
    pub column: &'static str,
    pub code: &'static str,
}

/// What a file would add, or added.
#[derive(Debug, Clone, Default, Serialize)]
pub struct CardImportCheck {
    pub cards: usize,
    pub lists: usize,
    pub labels: usize,
    pub errors: Vec<RowError>,
    pub errors_total: usize,
}

pub enum CardImported {
    /// Something isn't right in some rows; nothing was added.
    Refused(CardImportCheck),
    /// `true`: it had been added before.
    Done(Value, bool),
}

/// A checked row.
struct Ready<'a> {
    from: &'a CardRowInput,
    id: Uuid,
    title: String,
    description: String,
    fields: Vec<(Uuid, Value)>,
}

fn unique(names: &[String], check: impl Fn(&str) -> bool) -> Result<(), StoreError> {
    let mut seen = HashSet::new();
    if names.len() > MAX_NEW {
        return Err(StoreError::Invalid("import_too_many_new"));
    }
    if names
        .iter()
        .any(|n| !check(n) || !seen.insert(n.trim().to_lowercase()))
    {
        return Err(StoreError::Invalid("import_new_name"));
    }
    Ok(())
}

impl WorkspaceTx {
    /// Checks a file's rows and, unless `only_check`, adds them as cards.
    pub async fn import_cards(
        &mut self,
        board_id: Uuid,
        import: &CardImport,
        only_check: bool,
    ) -> Result<CardImported, StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        let file_name = validation::attachment_name(&import.file_name)
            .map_err(|e| StoreError::Invalid(e.code))?;
        if import.cards.is_empty() {
            return Err(StoreError::Invalid("import_no_rows"));
        }
        if import.cards.len() > MAX_ROWS {
            return Err(StoreError::Invalid("import_too_many_rows"));
        }
        // One at a time, so that the same file sent twice is seen.
        advisory_lock(&mut self.tx, &format!("card_import:{}", import.id)).await?;
        let before: Option<Json<Value>> = sqlx::query_scalar(
            "select result from card_imports where id = $1 and board_id = $2 and user_id = $3",
        )
        .bind(import.id)
        .bind(board_id)
        .bind(self.user_id)
        .fetch_optional(&mut *self.tx)
        .await?;
        if let Some(Json(result)) = before {
            return Ok(CardImported::Done(result, true));
        }

        unique(&import.new_lists, |n| validation::list_title(n).is_ok())?;
        unique(&import.new_labels, |n| {
            !n.trim().is_empty() && validation::label_name(n).is_ok()
        })?;
        let lists: HashSet<Uuid> =
            sqlx::query_scalar("select id from lists where board_id = $1 and archived_at is null")
                .bind(board_id)
                .fetch_all(&mut *self.tx)
                .await?
                .into_iter()
                .collect();
        let labels: HashSet<Uuid> = sqlx::query_scalar("select id from labels where board_id = $1")
            .bind(board_id)
            .fetch_all(&mut *self.tx)
            .await?
            .into_iter()
            .collect();
        let named: Vec<Uuid> = import
            .cards
            .iter()
            .flat_map(|c| c.assignees.iter().copied())
            .collect::<HashSet<_>>()
            .into_iter()
            .collect();
        let eligible: HashSet<Uuid> = sqlx::query_scalar(
            "select u from unnest($1::uuid[]) u where tc_user_can_view_board(u, $2)",
        )
        .bind(&named)
        .bind(board_id)
        .fetch_all(&mut *self.tx)
        .await?
        .into_iter()
        .collect();
        let fields: HashMap<Uuid, (CustomField, Vec<FieldOption>)> = self
            .board_fields(board_id)
            .await?
            .into_iter()
            .map(|f| {
                let options = serde_json::from_value(f.options.0.clone()).unwrap_or_default();
                (f.id, (f, options))
            })
            .collect();

        let mut check = CardImportCheck {
            lists: import.new_lists.len(),
            labels: import.new_labels.len(),
            ..CardImportCheck::default()
        };
        let mut ready = Vec::with_capacity(import.cards.len());
        for c in &import.cards {
            let mut bad = Vec::new();
            let title = validation::card_title(&c.title).unwrap_or_else(|e| {
                bad.push(("title", e.code));
                String::new()
            });
            let description = validation::card_description(&c.description).unwrap_or_else(|e| {
                bad.push(("description", e.code));
                String::new()
            });
            let known = |p: &Place, there: &HashSet<Uuid>, new: usize| match p {
                Place::There(id) => there.contains(id),
                Place::New(i) => *i < new,
            };
            if !known(&c.list, &lists, import.new_lists.len()) {
                bad.push(("list", "unknown_list"));
            }
            if c.labels.len() > 20
                || c.labels
                    .iter()
                    .any(|l| !known(l, &labels, import.new_labels.len()))
            {
                bad.push(("labels", "unknown_label"));
            }
            if !(0..=4).contains(&c.priority) {
                bad.push(("priority", "invalid_priority"));
            }
            if c.assignees.len() > 20 || c.assignees.iter().any(|a| !eligible.contains(a)) {
                bad.push(("assignees", "not_eligible"));
            }
            for (column, at) in [("start", c.start_at), ("due", c.due_at)] {
                if at.is_some_and(|t| !(1970..=9999).contains(&t.year())) {
                    bad.push((column, "invalid_date"));
                }
            }
            if matches!((c.start_at, c.due_at), (Some(s), Some(d)) if s > d) {
                bad.push(("due", "start_after_due"));
            }
            let mut values = Vec::new();
            for (id, raw) in &c.fields {
                let value = fields
                    .get(id)
                    .ok_or("unknown_field")
                    .and_then(|(f, options)| {
                        field_value(&f.kind, options, raw).map_err(|_| "invalid_field_value")
                    });
                match value {
                    Ok(Some(v)) => values.push((*id, v)),
                    Ok(None) => {}
                    Err(code) => bad.push(("fields", code)),
                }
            }
            if bad.is_empty() {
                ready.push(Ready {
                    from: c,
                    id: Uuid::now_v7(),
                    title,
                    description,
                    fields: values,
                });
            }
            check.errors_total += bad.len();
            for (column, code) in bad {
                if check.errors.len() < MAX_LISTED {
                    check.errors.push(RowError {
                        row: c.row,
                        column,
                        code,
                    });
                }
            }
        }
        check.cards = ready.len();
        if only_check || check.errors_total > 0 {
            return Ok(CardImported::Refused(check));
        }

        let mut new_lists = Vec::new();
        for name in &import.new_lists {
            let list = self.create_list(board_id, name.trim()).await?;
            new_lists.push(list.id);
        }
        let mut new_labels = Vec::new();
        for name in &import.new_labels {
            let label = self.create_label(board_id, name.trim(), "gray").await?;
            new_labels.push(label.id);
        }
        let at = |p: &Place, new: &[Uuid]| match p {
            Place::There(id) => *id,
            Place::New(i) => new[*i],
        };
        // The rows of a list stay in their order, after the cards it has.
        let mut in_list: BTreeMap<Uuid, Vec<&Ready>> = BTreeMap::new();
        for r in &ready {
            in_list
                .entry(at(&r.from.list, &new_lists))
                .or_default()
                .push(r);
        }
        let (mut cards, mut history) = (Vec::new(), Vec::new());
        for (list, rows) in &in_list {
            advisory_lock(&mut self.tx, &list_lock_key(*list)).await?;
            let last: Option<String> =
                sqlx::query_scalar("select max(position) from cards where list_id = $1")
                    .bind(list)
                    .fetch_one(&mut *self.tx)
                    .await?;
            // One key after the last, and even ones behind it: they stay short
            // however many rows there are.
            let start = key_between(last.as_deref(), None)?;
            let title = self.list_title(*list).await?;
            for (r, key) in rows.iter().zip(evenly_spaced_keys(rows.len())) {
                let c = r.from;
                cards.push(json!({
                    "id": r.id, "list_id": list, "title": r.title, "description": r.description,
                    "position": format!("{start}{key}"), "priority": c.priority,
                    "start_at": c.start_at.and_then(|t| t.format(&Rfc3339).ok()),
                    "start_has_time": c.start_at.is_some() && c.start_has_time,
                    "due_at": c.due_at.and_then(|t| t.format(&Rfc3339).ok()),
                    "due_complete": c.done,
                }));
                history.push(json!({
                    "id": Uuid::now_v7(), "card_id": r.id, "list_id": list,
                    "data": { "list": title, "file": file_name },
                }));
            }
        }
        let labelled: Vec<Value> = ready
            .iter()
            .flat_map(|r| {
                let all: HashSet<Uuid> = r.from.labels.iter().map(|l| at(l, &new_labels)).collect();
                all.into_iter()
                    .map(|l| json!({ "card_id": r.id, "label_id": l }))
            })
            .collect();
        let assigned: Vec<Value> = ready
            .iter()
            .flat_map(|r| {
                let all: HashSet<Uuid> = r.from.assignees.iter().copied().collect();
                all.into_iter()
                    .map(|u| json!({ "card_id": r.id, "user_id": u }))
            })
            .collect();
        let values: Vec<Value> = ready
            .iter()
            .flat_map(|r| {
                r.fields
                    .iter()
                    .map(|(f, v)| json!({ "card_id": r.id, "field_id": f, "value": v }))
            })
            .collect();
        for (rows, sql) in [
            (
                &cards,
                "insert into cards (id, workspace_id, board_id, list_id, title, description, position,
                        priority, start_at, start_has_time, due_at, due_complete, created_by)
                 select r.id, $1, $2, r.list_id, r.title, r.description, r.position,
                        r.priority, r.start_at, r.start_has_time, r.due_at, r.due_complete, $3
                 from jsonb_populate_recordset(null::cards, $4) r",
            ),
            (
                &labelled,
                "insert into card_labels (card_id, label_id, workspace_id)
                 select r.card_id, r.label_id, $1 from jsonb_populate_recordset(null::card_labels, $4) r
                 where $2::uuid is not null and $3::uuid is not null",
            ),
            (
                &assigned,
                "insert into card_assignees (card_id, user_id, workspace_id, assigned_by)
                 select r.card_id, r.user_id, $1, $3 from jsonb_populate_recordset(null::card_assignees, $4) r
                 where $2::uuid is not null",
            ),
            // Over the defaults the new cards just got.
            (
                &values,
                "insert into card_field_values (card_id, field_id, board_id, workspace_id, value)
                 select r.card_id, r.field_id, $2, $1, r.value from jsonb_populate_recordset(null::card_field_values, $4) r
                 where $3::uuid is not null
                 on conflict (card_id, field_id) do update set value = excluded.value, updated_at = now()",
            ),
            // Not `card_created`: that would start the board's rules for each.
            (
                &history,
                "insert into activities (id, workspace_id, board_id, card_id, list_id, actor_id, kind, data)
                 select r.id, $1, $2, r.card_id, r.list_id, $3, 'card_imported', r.data
                 from jsonb_populate_recordset(null::activities, $4) r",
            ),
        ] {
            for part in rows.chunks(500) {
                sqlx::query(sql)
                    .bind(self.workspace_id)
                    .bind(board_id)
                    .bind(self.user_id)
                    .bind(Json(part))
                    .execute(&mut *self.tx)
                    .await?;
            }
        }
        let result =
            json!({ "cards": cards.len(), "lists": new_lists.len(), "labels": new_labels.len() });
        sqlx::query(
            "insert into card_imports (id, workspace_id, board_id, user_id, file_name, result)
             values ($1, $2, $3, $4, $5, $6)",
        )
        .bind(import.id)
        .bind(self.workspace_id)
        .bind(board_id)
        .bind(self.user_id)
        .bind(&file_name)
        .bind(Json(&result))
        .execute(&mut *self.tx)
        .await
        .map_err(|e| map_constraint(e, "import_id_taken"))?;
        Ok(CardImported::Done(result, false))
    }
}
