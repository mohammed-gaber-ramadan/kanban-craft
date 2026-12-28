//! v0.3.0: card and board templates.
//!
//! * Personal templates are seen only by their owner; workspace templates by
//!   every member (row-level security, migration 8). Owners change their own;
//!   workspace owners and admins also change shared ones.
//! * Starter templates are original content that ships with the program; they
//!   are not stored and can be copied into the workspace to customise them.
//! * Applying a template copies its description, labels, priority, custom
//!   fields, checklists and estimate; assignments, dates and attachments only
//!   when asked, and assignees only if they can open the destination board.

use crate::copies::{map_images, Image};
use crate::fields::{field_options, field_value, FieldOption};
use crate::{StoreError, WorkspaceTx};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::types::Json;
use sqlx::FromRow;
use tc_core::validation;
use time::OffsetDateTime;
use uuid::Uuid;

pub const MAX_PAYLOAD_BYTES: usize = 512 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct TemplateLabel {
    #[serde(default)]
    pub name: String,
    pub color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct TemplateChecklist {
    pub title: String,
    #[serde(default)]
    pub items: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct TemplateFieldDef {
    pub name: String,
    pub kind: String,
    #[serde(default)]
    pub options: Vec<FieldOption>,
    #[serde(default)]
    pub default_value: Option<Value>,
    #[serde(default = "yes")]
    pub show_on_card: bool,
}

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct TemplateFieldValue {
    #[serde(flatten)]
    pub field: TemplateFieldDef,
    pub value: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct TemplateLink {
    pub name: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct TemplateCard {
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub priority: i16,
    #[serde(default)]
    pub labels: Vec<TemplateLabel>,
    #[serde(default)]
    pub checklists: Vec<TemplateChecklist>,
    #[serde(default)]
    pub fields: Vec<TemplateFieldValue>,
    #[serde(default)]
    pub estimate_minutes: Option<i32>,
    #[serde(default)]
    pub assignees: Vec<Uuid>,
    /// Dates relative to the day the card is created.
    #[serde(default)]
    pub start_offset_days: Option<i64>,
    #[serde(default)]
    pub due_offset_days: Option<i64>,
    #[serde(default)]
    pub links: Vec<TemplateLink>,
    /// File attachments of the source card (copied when still available).
    #[serde(default)]
    pub files: Vec<Uuid>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct TemplateList {
    pub title: String,
    #[serde(default)]
    pub cards: Vec<TemplateCard>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wip_limit: Option<i32>,
}

/// How two cards of a board template relate. Cards are numbered from 0 through
/// all lists, in order.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct TemplateRelation {
    /// `blocked_by`, `related` or `duplicate_of`, read from `card` to `other`.
    pub kind: String,
    pub card: usize,
    pub other: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct TemplateExtension {
    pub id: String,
    #[serde(default)]
    pub settings: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct TemplateBoard {
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub background: String,
    #[serde(default)]
    pub labels: Vec<TemplateLabel>,
    #[serde(default)]
    pub fields: Vec<TemplateFieldDef>,
    #[serde(default)]
    pub lists: Vec<TemplateList>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub relations: Vec<TemplateRelation>,
    /// Built-in extensions turned on for the board, with their settings.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub extensions: Vec<TemplateExtension>,
}

/// What of a board goes into a template. The person chooses; people, dates and
/// attachments only when they say so.
#[derive(Debug, Clone, Deserialize)]
#[serde(default)]
pub struct TemplateContent {
    pub cards: bool,
    pub descriptions: bool,
    pub checklists: bool,
    pub labels: bool,
    pub priorities: bool,
    /// Custom field definitions.
    pub fields: bool,
    pub field_values: bool,
    /// Background and board description.
    pub appearance: bool,
    /// Extensions and list limits.
    pub settings: bool,
    pub relations: bool,
    pub assignees: bool,
    pub dates: bool,
    pub attachments: bool,
}

impl Default for TemplateContent {
    fn default() -> Self {
        Self::structure()
    }
}

impl TemplateContent {
    /// Lists, labels, fields and looks, without cards.
    pub fn structure() -> Self {
        Self {
            cards: false,
            descriptions: true,
            checklists: true,
            labels: true,
            priorities: true,
            fields: true,
            field_values: true,
            appearance: true,
            settings: true,
            relations: true,
            assignees: false,
            dates: false,
            attachments: false,
        }
    }

    pub fn with_cards() -> Self {
        Self {
            cards: true,
            ..Self::structure()
        }
    }
}

/// What a new board couldn't take from its template.
#[derive(Debug, Clone, Default, Serialize)]
pub struct TemplateSkipped {
    /// Assignments of people who can't open the new board.
    pub members: i64,
    pub files: i64,
    pub relations: i64,
    /// Extensions an administrator has turned off.
    pub extensions: Vec<String>,
}

/// A board made from a template, with the files still to copy for its cards.
#[derive(Debug, Clone, Default)]
pub struct AppliedBoard {
    pub board_id: Uuid,
    pub files: Vec<Applied>,
    pub skipped: TemplateSkipped,
}

/// The extension behind "blocked by".
const DEPENDENCIES: &str = "dependencies";
/// Cards a template can hold.
pub const MAX_TEMPLATE_CARDS: usize = 500;
/// Files copied for one new board.
const MAX_BOARD_FILES: usize = 200;

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct TemplateRow {
    pub id: Uuid,
    pub kind: String,
    pub scope: String,
    pub category: String,
    pub name: String,
    pub description: String,
    pub owner_id: Uuid,
    pub owner_name: Option<String>,
    pub payload: Json<Value>,
    pub can_edit: bool,
    #[serde(with = "time::serde::rfc3339")]
    pub updated_at: OffsetDateTime,
}

/// Fields of a template being created or edited.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct TemplateInput {
    pub kind: Option<String>,
    pub scope: Option<String>,
    pub category: Option<String>,
    pub name: Option<String>,
    pub description: Option<String>,
    pub payload: Option<Value>,
}

/// What to copy besides the always-copied parts.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct ApplyOptions {
    /// Left out: no.
    #[serde(default)]
    pub assignees: Option<bool>,
    /// Left out: no for a card, yes for a board.
    #[serde(default)]
    pub dates: Option<bool>,
    #[serde(default)]
    pub attachments: Option<bool>,
    /// The IANA time zone "09:00" and "17:00" of template dates are in (the
    /// person's own); UTC when left out.
    #[serde(default)]
    pub timezone: Option<String>,
}

/// A card created from a template, and the stored files still to copy for it.
#[derive(Debug, Clone, Default)]
pub struct Applied {
    pub card_id: Uuid,
    pub files: Vec<Uuid>,
}

fn text(
    raw: Option<&str>,
    min: usize,
    max: usize,
    code: &'static str,
) -> Result<String, StoreError> {
    let s = raw.unwrap_or("").trim();
    let n = s.chars().count();
    if n < min || n > max {
        return Err(StoreError::Invalid(code));
    }
    Ok(s.to_string())
}

/// Checks a template payload for its kind and returns it normalised.
pub fn check_payload(kind: &str, payload: &Value) -> Result<Value, StoreError> {
    if serde_json::to_vec(payload)
        .map(|v| v.len())
        .unwrap_or(usize::MAX)
        > MAX_PAYLOAD_BYTES
    {
        return Err(StoreError::Invalid("template_too_large"));
    }
    let bad = |_| StoreError::Invalid("invalid_template");
    match kind {
        "card" => {
            let card: TemplateCard = serde_json::from_value(payload.clone()).map_err(bad)?;
            check_card(&card)?;
            Ok(json!(card))
        }
        "board" => {
            let board: TemplateBoard = serde_json::from_value(payload.clone()).map_err(bad)?;
            if board.lists.len() > 50 || board.labels.len() > 100 || board.fields.len() > 50 {
                return Err(StoreError::Invalid("template_too_large"));
            }
            if board.lists.iter().map(|l| l.cards.len()).sum::<usize>() > MAX_TEMPLATE_CARDS {
                return Err(StoreError::Invalid("template_too_large"));
            }
            for l in &board.lists {
                validation::list_title(&l.title)
                    .map_err(|_| StoreError::Invalid("invalid_template"))?;
                for c in &l.cards {
                    check_card(c)?;
                }
            }
            for f in &board.fields {
                check_field_def(f)?;
            }
            let cards = board.lists.iter().map(|l| l.cards.len()).sum::<usize>();
            let known = |r: &TemplateRelation| {
                ["blocked_by", "related", "duplicate_of"].contains(&r.kind.as_str())
                    && r.card < cards
                    && r.other < cards
                    && r.card != r.other
            };
            if board.relations.len() > 5000 || board.extensions.len() > 50 {
                return Err(StoreError::Invalid("template_too_large"));
            }
            if !board.relations.iter().all(known)
                || board
                    .lists
                    .iter()
                    .any(|l| l.wip_limit.is_some_and(|n| !(1..=999).contains(&n)))
            {
                return Err(StoreError::Invalid("invalid_template"));
            }
            Ok(json!(board))
        }
        _ => Err(StoreError::Invalid("invalid_template_kind")),
    }
}

fn check_card(card: &TemplateCard) -> Result<(), StoreError> {
    let bad = StoreError::Invalid("invalid_template");
    validation::card_title(&card.title).map_err(|_| StoreError::Invalid("invalid_template"))?;
    if card.description.chars().count() > 20_000 || !(0..=4).contains(&card.priority) {
        return Err(bad);
    }
    if card.checklists.len() > 20
        || card.checklists.iter().any(|c| c.items.len() > 100)
        || card.labels.len() > 20
    {
        return Err(StoreError::Invalid("template_too_large"));
    }
    for f in &card.fields {
        check_field_def(&f.field)?;
    }
    Ok(())
}

fn check_field_def(f: &TemplateFieldDef) -> Result<(), StoreError> {
    crate::fields::field_name(&f.name)?;
    if !crate::fields::FIELD_KINDS.contains(&f.kind.as_str()) {
        return Err(StoreError::Invalid("invalid_field_kind"));
    }
    field_options(&f.options)?;
    Ok(())
}

impl WorkspaceTx {
    // ------------------------------------------------------------- catalogue

    pub async fn templates(&mut self, kind: Option<&str>) -> Result<Vec<TemplateRow>, StoreError> {
        Ok(sqlx::query_as::<_, TemplateRow>(
            "select t.id, t.kind, t.scope, t.category, t.name, t.description, t.owner_id, u.display_name as owner_name,
                    t.payload, (t.owner_id = tc_current_user() or (t.scope = 'workspace' and tc_current_role() in ('owner', 'admin'))) as can_edit,
                    t.updated_at
             from templates t left join users u on u.id = t.owner_id
             where t.workspace_id = $1 and ($2::text is null or t.kind = $2)
             order by t.category, lower(t.name), t.id",
        )
        .bind(self.workspace_id)
        .bind(kind)
        .fetch_all(&mut *self.tx)
        .await?)
    }

    pub async fn template(&mut self, id: Uuid) -> Result<TemplateRow, StoreError> {
        self.templates(None)
            .await?
            .into_iter()
            .find(|t| t.id == id)
            .ok_or(StoreError::NotFound)
    }

    pub async fn create_template(
        &mut self,
        input: &TemplateInput,
    ) -> Result<TemplateRow, StoreError> {
        self.require_writable()?;
        let kind = input.kind.as_deref().unwrap_or("");
        let scope = input.scope.as_deref().unwrap_or("personal");
        if !["personal", "workspace"].contains(&scope) {
            return Err(StoreError::Invalid("invalid_template_scope"));
        }
        let name = text(input.name.as_deref(), 1, 100, "invalid_template_name")?;
        let category = text(
            input.category.as_deref().or(Some("general")),
            1,
            40,
            "invalid_template_category",
        )?;
        let description = text(
            input.description.as_deref(),
            0,
            1000,
            "invalid_template_description",
        )?;
        let payload = check_payload(kind, input.payload.as_ref().unwrap_or(&Value::Null))?;
        let id = Uuid::now_v7();
        sqlx::query(
            "insert into templates (id, workspace_id, owner_id, kind, scope, category, name, description, payload)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
        )
        .bind(id)
        .bind(self.workspace_id)
        .bind(self.user_id)
        .bind(kind)
        .bind(scope)
        .bind(&category)
        .bind(&name)
        .bind(&description)
        .bind(Json(payload))
        .execute(&mut *self.tx)
        .await?;
        self.template(id).await
    }

    pub async fn update_template(
        &mut self,
        id: Uuid,
        input: &TemplateInput,
    ) -> Result<TemplateRow, StoreError> {
        self.require_writable()?;
        let current = self.template(id).await?;
        if !current.can_edit {
            return Err(StoreError::Forbidden);
        }
        let scope = input.scope.as_deref().unwrap_or(&current.scope).to_string();
        if !["personal", "workspace"].contains(&scope.as_str()) {
            return Err(StoreError::Invalid("invalid_template_scope"));
        }
        let name = match &input.name {
            Some(n) => text(Some(n), 1, 100, "invalid_template_name")?,
            None => current.name.clone(),
        };
        let category = match &input.category {
            Some(c) => text(Some(c), 1, 40, "invalid_template_category")?,
            None => current.category.clone(),
        };
        let description = match &input.description {
            Some(d) => text(Some(d), 0, 1000, "invalid_template_description")?,
            None => current.description.clone(),
        };
        let payload = match &input.payload {
            Some(p) => check_payload(&current.kind, p)?,
            None => current.payload.0.clone(),
        };
        let n = sqlx::query(
            "update templates set scope = $2, name = $3, category = $4, description = $5, payload = $6, updated_at = now()
             where id = $1",
        )
        .bind(id)
        .bind(&scope)
        .bind(&name)
        .bind(&category)
        .bind(&description)
        .bind(Json(payload))
        .execute(&mut *self.tx)
        .await?
        .rows_affected();
        if n == 0 {
            return Err(StoreError::Forbidden);
        }
        self.template(id).await
    }

    pub async fn delete_template(&mut self, id: Uuid) -> Result<(), StoreError> {
        self.require_writable()?;
        let current = self.template(id).await?;
        if !current.can_edit {
            return Err(StoreError::Forbidden);
        }
        sqlx::query("delete from templates where id = $1")
            .bind(id)
            .execute(&mut *self.tx)
            .await?;
        Ok(())
    }

    // ------------------------------------------------------------- capture

    /// A card as a template payload (dates become offsets from today).
    pub async fn card_as_template(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
    ) -> Result<TemplateCard, StoreError> {
        self.card_template(board_id, card_id, OffsetDateTime::now_utc())
            .await
    }

    /// The same with dates counted from `day`.
    async fn card_template(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        day: OffsetDateTime,
    ) -> Result<TemplateCard, StoreError> {
        let detail = self.card_detail(board_id, card_id).await?;
        #[allow(clippy::type_complexity)]
        let (start, due, estimate): (
            Option<OffsetDateTime>,
            Option<OffsetDateTime>,
            Option<i32>,
        ) = sqlx::query_as("select start_at, due_at, estimate_minutes from cards where id = $1")
            .bind(card_id)
            .fetch_one(&mut *self.tx)
            .await?;
        let labels: Vec<(String, String)> = sqlx::query_as(
            "select l.name, l.color from card_labels cl join labels l on l.id = cl.label_id
             where cl.card_id = $1 order by l.name",
        )
        .bind(card_id)
        .fetch_all(&mut *self.tx)
        .await?;
        let mut checklists = Vec::new();
        let lists: Vec<(Uuid, String)> =
            sqlx::query_as("select id, title from checklists where card_id = $1 order by position")
                .bind(card_id)
                .fetch_all(&mut *self.tx)
                .await?;
        for (id, title) in lists {
            let items: Vec<String> = sqlx::query_scalar(
                "select text from checklist_items where checklist_id = $1 order by position",
            )
            .bind(id)
            .fetch_all(&mut *self.tx)
            .await?;
            checklists.push(TemplateChecklist { title, items });
        }
        #[allow(clippy::type_complexity)]
        let fields: Vec<(String, String, Json<Value>, bool, Json<Value>)> = sqlx::query_as(
            "select f.name, f.kind, f.options, f.show_on_card, v.value from card_field_values v
             join custom_fields f on f.id = v.field_id where v.card_id = $1 order by f.position, f.id",
        )
        .bind(card_id)
        .fetch_all(&mut *self.tx)
        .await?;
        let assignees: Vec<Uuid> =
            sqlx::query_scalar("select user_id from card_assignees where card_id = $1")
                .bind(card_id)
                .fetch_all(&mut *self.tx)
                .await?;
        let atts: Vec<(Uuid, String, String, Option<String>)> = sqlx::query_as(
            "select id, kind, name, url from attachments where card_id = $1 order by created_at",
        )
        .bind(card_id)
        .fetch_all(&mut *self.tx)
        .await?;
        let utc = |t: OffsetDateTime| t.to_offset(time::UtcOffset::UTC).date();
        let offset = |t: Option<OffsetDateTime>| t.map(|t| (utc(t) - utc(day)).whole_days().max(0));
        Ok(TemplateCard {
            title: detail.title,
            description: detail.description,
            priority: detail.priority,
            labels: labels
                .into_iter()
                .map(|(name, color)| TemplateLabel { name, color })
                .collect(),
            checklists,
            fields: fields
                .into_iter()
                .map(
                    |(name, kind, options, show_on_card, value)| TemplateFieldValue {
                        field: TemplateFieldDef {
                            name,
                            kind,
                            options: crate::fields::options_of(&options.0),
                            default_value: None,
                            show_on_card,
                        },
                        value: value.0,
                    },
                )
                .collect(),
            estimate_minutes: estimate,
            assignees,
            start_offset_days: offset(start),
            due_offset_days: offset(due),
            links: atts
                .iter()
                .filter(|a| a.1 == "link")
                .map(|a| TemplateLink {
                    name: a.2.clone(),
                    url: a.3.clone().unwrap_or_default(),
                })
                .collect(),
            files: atts.iter().filter(|a| a.1 == "file").map(|a| a.0).collect(),
        })
    }

    /// The chosen content of a board as a template, and how many of its cards
    /// didn't fit.
    pub async fn board_as_template(
        &mut self,
        board_id: Uuid,
        with: &TemplateContent,
    ) -> Result<(TemplateBoard, i64), StoreError> {
        let board = self.board(board_id).await?;
        let lists: Vec<(Uuid, String, Option<i32>)> = sqlx::query_as(
            "select id, title, wip_limit from lists where board_id = $1 and archived_at is null order by position limit 50",
        )
        .bind(board_id)
        .fetch_all(&mut *self.tx)
        .await?;
        let mut out = Vec::new();
        // The included cards in the order relations count them.
        let mut included: Vec<Uuid> = Vec::new();
        let mut left_out = 0;
        // Dates keep their distance from each other: the first one becomes the
        // day the new board is made.
        let first: Option<OffsetDateTime> = if with.cards && with.dates {
            sqlx::query_scalar(
                "select min(least(c.start_at, c.due_at)) from cards c join lists l on l.id = c.list_id
                 where c.board_id = $1 and c.archived_at is null and l.archived_at is null",
            )
            .bind(board_id)
            .fetch_one(&mut *self.tx)
            .await?
        } else {
            None
        };
        let first = first.unwrap_or_else(OffsetDateTime::now_utc);
        for (id, title, wip_limit) in lists {
            let mut cards = Vec::new();
            if with.cards {
                let ids: Vec<Uuid> = sqlx::query_scalar(
                    "select id from cards where list_id = $1 and archived_at is null order by position",
                )
                .bind(id)
                .fetch_all(&mut *self.tx)
                .await?;
                for c in ids {
                    if included.len() >= MAX_TEMPLATE_CARDS {
                        left_out += 1;
                        continue;
                    }
                    let card = self.card_template(board_id, c, first).await?;
                    cards.push(chosen(card, with));
                    included.push(c);
                }
            }
            out.push(TemplateList {
                title,
                cards,
                wip_limit: wip_limit.filter(|_| with.settings),
            });
        }
        let mut relations = if with.relations && included.len() > 1 {
            self.relations_between(&included).await?
        } else {
            Vec::new()
        };
        // What waits for what belongs to an extension and comes along with it.
        let enabled = self.enabled_extensions(board_id).await?;
        if !enabled.iter().any(|(id, _)| id == DEPENDENCIES) {
            relations.retain(|r| r.kind != "blocked_by");
        }
        let waiting = relations.iter().any(|r| r.kind == "blocked_by");
        let labels = if with.labels {
            self.board_labels(board_id).await?
        } else {
            Vec::new()
        };
        let fields = if with.fields {
            self.board_fields(board_id).await?
        } else {
            Vec::new()
        };
        let extensions = enabled
            .into_iter()
            .filter(|(id, _)| with.settings || (waiting && id == DEPENDENCIES))
            .map(|(id, settings)| TemplateExtension { id, settings })
            .collect();
        let board = TemplateBoard {
            description: board.description.clone(),
            background: board.background,
            labels: labels
                .into_iter()
                .map(|l| TemplateLabel {
                    name: l.name,
                    color: l.color,
                })
                .collect(),
            fields: fields
                .into_iter()
                .map(|f| TemplateFieldDef {
                    name: f.name,
                    kind: f.kind,
                    options: crate::fields::options_of(&f.options.0),
                    default_value: f.default_value.map(|d| d.0),
                    show_on_card: f.show_on_card,
                })
                .collect(),
            lists: out,
            relations,
            extensions,
        };
        let plain = TemplateBoard {
            description: String::new(),
            background: String::new(),
            ..board.clone()
        };
        Ok((if with.appearance { board } else { plain }, left_out))
    }

    /// Links and blockers with both ends in `cards`.
    async fn relations_between(
        &mut self,
        cards: &[Uuid],
    ) -> Result<Vec<TemplateRelation>, StoreError> {
        let rows: Vec<(String, Uuid, Uuid)> = sqlx::query_as(
            "select 'blocked_by', card_id, blocker_id from card_dependencies
             where card_id = any($1) and blocker_id = any($1)
             union all
             select case kind when 'duplicate' then 'duplicate_of' else kind end, card_id, other_id from card_links
             where card_id = any($1) and other_id = any($1)",
        )
        .bind(cards)
        .fetch_all(&mut *self.tx)
        .await?;
        let place: std::collections::HashMap<Uuid, usize> =
            cards.iter().enumerate().map(|(i, c)| (*c, i)).collect();
        let mut out: Vec<TemplateRelation> = rows
            .into_iter()
            .filter_map(|(kind, a, b)| {
                Some(TemplateRelation {
                    kind,
                    card: *place.get(&a)?,
                    other: *place.get(&b)?,
                })
            })
            .collect();
        out.sort_by(|a, b| (a.card, a.other, &a.kind).cmp(&(b.card, b.other, &b.kind)));
        Ok(out)
    }

    /// A stored file the caller can see (for copying a template's files):
    /// name, content type, size and SHA-256.
    #[allow(clippy::type_complexity)]
    pub async fn file_attachment(
        &mut self,
        id: Uuid,
    ) -> Result<Option<(String, String, i64, String)>, StoreError> {
        let row: Option<(String, Option<String>, Option<i64>, Option<String>)> = sqlx::query_as(
            "select name, content_type, size_bytes, sha256 from attachments where id = $1 and kind = 'file' and workspace_id = $2",
        )
        .bind(id)
        .bind(self.workspace_id)
        .fetch_optional(&mut *self.tx)
        .await?;
        Ok(row.map(|(n, c, s, h)| {
            (
                n,
                c.unwrap_or_else(|| "application/octet-stream".into()),
                s.unwrap_or(0),
                h.unwrap_or_default(),
            )
        }))
    }

    // --------------------------------------------------------------- apply

    async fn label_for(
        &mut self,
        board_id: Uuid,
        l: &TemplateLabel,
    ) -> Result<Option<Uuid>, StoreError> {
        if validation::label_color(&l.color).is_err() {
            return Ok(None);
        }
        let existing: Option<Uuid> = sqlx::query_scalar(
            "select id from labels where board_id = $1 and name = $2 and color = $3 limit 1",
        )
        .bind(board_id)
        .bind(&l.name)
        .bind(&l.color)
        .fetch_optional(&mut *self.tx)
        .await?;
        if let Some(id) = existing {
            return Ok(Some(id));
        }
        let name = validation::label_name(&l.name).unwrap_or_default();
        match self.create_label(board_id, &name, &l.color).await {
            Ok(label) => Ok(Some(label.id)),
            Err(StoreError::Conflict(_)) => Ok(None),
            Err(e) => Err(e),
        }
    }

    async fn field_for(
        &mut self,
        board_id: Uuid,
        f: &TemplateFieldDef,
    ) -> Result<Option<(Uuid, Vec<FieldOption>)>, StoreError> {
        let existing: Option<(Uuid, String, Json<Value>)> = sqlx::query_as(
            "select id, kind, options from custom_fields where board_id = $1 and name = $2",
        )
        .bind(board_id)
        .bind(&f.name)
        .fetch_optional(&mut *self.tx)
        .await?;
        if let Some((id, kind, options)) = existing {
            if kind != f.kind {
                return Ok(None);
            }
            let mut opts = crate::fields::options_of(&options.0);
            let missing: Vec<FieldOption> = f
                .options
                .iter()
                .filter(|o| !opts.iter().any(|x| x.id == o.id))
                .cloned()
                .collect();
            if !missing.is_empty() && opts.len() + missing.len() <= 50 {
                opts.extend(missing);
                sqlx::query("update custom_fields set options = $2 where id = $1")
                    .bind(id)
                    .bind(Json(json!(opts)))
                    .execute(&mut *self.tx)
                    .await?;
            }
            return Ok(Some((id, opts)));
        }
        let input = crate::fields::FieldInput {
            name: Some(f.name.clone()),
            kind: Some(f.kind.clone()),
            options: Some(f.options.clone()),
            default_value: Some(f.default_value.clone()),
            show_on_card: Some(f.show_on_card),
        };
        match self.create_field(board_id, &input).await {
            Ok(field) => Ok(Some((
                field.id,
                crate::fields::options_of(&field.options.0),
            ))),
            Err(StoreError::Conflict(_)) | Err(StoreError::Invalid(_)) => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// Creates a card from a template at the end of `list_id`.
    pub async fn apply_card_template(
        &mut self,
        board_id: Uuid,
        list_id: Uuid,
        card: &TemplateCard,
        title: Option<&str>,
        opts: ApplyOptions,
    ) -> Result<Applied, StoreError> {
        let title = validation::card_title(title.unwrap_or(&card.title))
            .map_err(|_| StoreError::Invalid("invalid_title"))?;
        let created = self.create_card(board_id, list_id, &title).await?;
        let id = created.id;
        let description = validation::card_description(&card.description).unwrap_or_default();
        sqlx::query(
            "update cards set description = $2, priority = $3, estimate_minutes = $4 where id = $1",
        )
        .bind(id)
        .bind(&description)
        .bind(card.priority.clamp(0, 4))
        .bind(
            card.estimate_minutes
                .filter(|m| (0..=1_000_000).contains(m)),
        )
        .execute(&mut *self.tx)
        .await?;
        for l in &card.labels {
            if let Some(label) = self.label_for(board_id, l).await? {
                sqlx::query("insert into card_labels (card_id, label_id, workspace_id) values ($1, $2, $3) on conflict do nothing")
                    .bind(id)
                    .bind(label)
                    .bind(self.workspace_id)
                    .execute(&mut *self.tx)
                    .await?;
            }
        }
        for c in card.checklists.iter().take(20) {
            let Ok(t) = validation::checklist_title(&c.title) else {
                continue;
            };
            let checklist = self.add_checklist(board_id, id, &t).await?;
            for item in c.items.iter().take(100) {
                if let Ok(text) = validation::checklist_item(item) {
                    self.add_checklist_item(board_id, id, checklist, &text)
                        .await?;
                }
            }
        }
        for f in &card.fields {
            if let Some((field, options)) = self.field_for(board_id, &f.field).await? {
                if let Ok(Some(v)) = field_value(&f.field.kind, &options, &f.value) {
                    sqlx::query(
                        "insert into card_field_values (card_id, field_id, board_id, workspace_id, value)
                         values ($1, $2, $3, $4, $5)
                         on conflict (card_id, field_id) do update set value = excluded.value",
                    )
                    .bind(id)
                    .bind(field)
                    .bind(board_id)
                    .bind(self.workspace_id)
                    .bind(Json(v))
                    .execute(&mut *self.tx)
                    .await?;
                }
            }
        }
        if opts.assignees == Some(true) {
            for user in card.assignees.iter().take(20) {
                let ok: bool = sqlx::query_scalar("select tc_user_can_view_board($1, $2)")
                    .bind(user)
                    .bind(board_id)
                    .fetch_one(&mut *self.tx)
                    .await?;
                if ok {
                    self.set_assignee(board_id, id, *user, true).await?;
                }
            }
        }
        if opts.dates == Some(true)
            && (card.start_offset_days.is_some() || card.due_offset_days.is_some())
        {
            let tz = opts.timezone.as_deref().unwrap_or("UTC");
            self.require_time_zone(tz).await?;
            // Start at 09:00 and end at 17:00 where the person is.
            let (start_at, due_at): (Option<OffsetDateTime>, Option<OffsetDateTime>) =
                sqlx::query_as(
                    "select ((now() at time zone $1)::date + $2::int + time '09:00') at time zone $1,
                            ((now() at time zone $1)::date + $3::int + time '17:00') at time zone $1",
                )
                .bind(tz)
                .bind(card.start_offset_days.map(|d| d.clamp(0, 3650) as i32))
                .bind(card.due_offset_days.map(|d| d.clamp(0, 3650) as i32))
                .fetch_one(&mut *self.tx)
                .await?;
            let dates = crate::collab::CardDates {
                start_at,
                start_has_time: Some(true),
                due_at,
                due_complete: false,
                reminder_minutes: None,
            };
            let ordered = match (dates.start_at, dates.due_at) {
                (Some(s), Some(d)) => s <= d,
                _ => true,
            };
            if ordered {
                self.set_card_dates(board_id, id, &dates).await?;
            }
        }
        let mut files = Vec::new();
        if opts.attachments == Some(true) {
            for l in card.links.iter().take(20) {
                if let (Ok(name), Ok(url)) = (
                    validation::attachment_name(&l.name),
                    validation::link_url(&l.url),
                ) {
                    self.add_link_attachment(board_id, id, &name, &url).await?;
                }
            }
            files = card.files.iter().take(20).copied().collect();
        }
        Ok(Applied { card_id: id, files })
    }

    /// Creates a board from a template (lists, labels, fields, settings and
    /// cards). Everything gets its own identity; what the caller or the new
    /// board can't have is left out and counted.
    pub async fn apply_board_template(
        &mut self,
        board: &TemplateBoard,
        title: &str,
        private: bool,
        with_cards: bool,
        opts: &ApplyOptions,
    ) -> Result<AppliedBoard, StoreError> {
        let background = validation::board_background(&board.background)
            .unwrap_or_else(|_| validation::DEFAULT_BOARD_BACKGROUND.to_string());
        let description = validation::board_description(&board.description).unwrap_or_default();
        let created = self
            .create_board_with(title, &description, &background, private)
            .await?;
        let board_id = created.id;
        let mut done = AppliedBoard {
            board_id,
            ..AppliedBoard::default()
        };
        for l in board.labels.iter().take(100) {
            self.label_for(board_id, l).await?;
        }
        for f in board.fields.iter().take(50) {
            self.field_for(board_id, f).await?;
        }
        for e in &board.extensions {
            match self
                .set_board_extension(board_id, &e.id, Some(true), Some(&e.settings))
                .await
            {
                Ok(_) => {}
                Err(StoreError::Conflict(_)) => {
                    let name = crate::extensions::manifest(&e.id).map_or("", |m| m.name);
                    done.skipped.extensions.push(name.to_string());
                }
                // An extension or setting this version doesn't know.
                Err(StoreError::NotFound | StoreError::Invalid(_)) => {}
                Err(e) => return Err(e),
            }
        }
        let attachments = opts.attachments != Some(false);
        let each = ApplyOptions {
            assignees: None,
            dates: Some(opts.dates != Some(false)),
            attachments: Some(attachments),
            timezone: opts.timezone.clone(),
        };
        // The new cards by their number in the template.
        let mut cards: Vec<Option<Uuid>> = Vec::new();
        let mut files = 0;
        for l in &board.lists {
            let Ok(t) = validation::list_title(&l.title) else {
                cards.extend(l.cards.iter().map(|_| None));
                continue;
            };
            let list = self.create_list(board_id, &t).await?;
            if let Some(limit) = l.wip_limit.filter(|n| (1..=999).contains(n)) {
                sqlx::query("update lists set wip_limit = $2 where id = $1")
                    .bind(list.id)
                    .bind(limit)
                    .execute(&mut *self.tx)
                    .await?;
            }
            if !with_cards {
                continue;
            }
            for c in &l.cards {
                let mut c = c.clone();
                if !attachments {
                    c.description = map_images(&c.description, |_| Image::Gone);
                }
                let mut applied = self
                    .apply_card_template(board_id, list.id, &c, None, each.clone())
                    .await?;
                let id = applied.card_id;
                cards.push(Some(id));
                if opts.assignees == Some(true) {
                    done.skipped.members += self.assign_quietly(board_id, id, &c.assignees).await?;
                }
                let room = MAX_BOARD_FILES - files;
                done.skipped.files += applied.files.len().saturating_sub(room) as i64;
                applied.files.truncate(room);
                files += applied.files.len();
                if !applied.files.is_empty() || c.description.contains("/attachments/") {
                    done.files.push(applied);
                }
            }
        }
        let blocking = self
            .enabled_extensions(board_id)
            .await?
            .iter()
            .any(|(id, _)| id == DEPENDENCIES);
        for r in &board.relations {
            let ends = (
                cards.get(r.card).copied().flatten(),
                cards.get(r.other).copied().flatten(),
            );
            let (Some(card), Some(other)) = ends else {
                continue;
            };
            let made = match crate::relations::LinkKind::parse(&r.kind) {
                Some(kind) => self
                    .link_cards(board_id, card, other, kind)
                    .await
                    .map(|_| ()),
                None if blocking => self.set_dependency(board_id, card, other, true).await,
                None => Err(StoreError::Conflict("extension_disabled")),
            };
            match made {
                Ok(()) => {}
                Err(StoreError::Conflict(_) | StoreError::Invalid(_)) => {
                    done.skipped.relations += 1
                }
                Err(e) => return Err(e),
            }
        }
        Ok(done)
    }

    /// Assigns the people who can open the board, without a notice for every
    /// card of a new board. Returns how many can't.
    async fn assign_quietly(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        people: &[Uuid],
    ) -> Result<i64, StoreError> {
        if people.is_empty() {
            return Ok(0);
        }
        let people: Vec<Uuid> = people.iter().take(20).copied().collect();
        let n = sqlx::query(
            "insert into card_assignees (card_id, user_id, workspace_id, assigned_by)
             select $1, u, $3, $4 from (select distinct unnest($5::uuid[]) as u) p
             where tc_user_can_view_board(u, $2) on conflict do nothing",
        )
        .bind(card_id)
        .bind(board_id)
        .bind(self.workspace_id)
        .bind(self.user_id)
        .bind(&people)
        .execute(&mut *self.tx)
        .await?
        .rows_affected();
        Ok(people.len() as i64 - n as i64)
    }
}

/// A card with only the chosen content.
fn chosen(mut card: TemplateCard, with: &TemplateContent) -> TemplateCard {
    if !with.descriptions {
        card.description.clear();
    }
    if !with.checklists {
        card.checklists.clear();
    }
    if !with.labels {
        card.labels.clear();
    }
    if !with.priorities {
        card.priority = 0;
    }
    if !(with.fields && with.field_values) {
        card.fields.clear();
        card.estimate_minutes = None;
    }
    if !with.assignees {
        card.assignees.clear();
    }
    if !with.dates {
        card.start_offset_days = None;
        card.due_offset_days = None;
    }
    if !with.attachments {
        card.links.clear();
        card.files.clear();
        card.description = map_images(&card.description, |_| Image::Gone);
    }
    card
}

/// What the gallery shows of a board template: enough to picture the board,
/// without the content of its cards.
pub fn board_preview(payload: &Value) -> Value {
    const TITLES: usize = 4;
    let Ok(b) = serde_json::from_value::<TemplateBoard>(payload.clone()) else {
        return Value::Null;
    };
    let cards = || b.lists.iter().flat_map(|l| &l.cards);
    let any = |f: fn(&TemplateCard) -> bool| cards().any(f);
    json!({
        "background": b.background,
        "description": b.description,
        "lists": b.lists.iter().map(|l| json!({
            "title": l.title,
            "cards": l.cards.len(),
            "titles": l.cards.iter().take(TITLES).map(|c| &c.title).collect::<Vec<_>>(),
        })).collect::<Vec<_>>(),
        "cards": cards().count(),
        "checklists": cards().map(|c| c.checklists.len()).sum::<usize>(),
        "items": cards().flat_map(|c| &c.checklists).map(|c| c.items.len()).sum::<usize>(),
        "labels": b.labels,
        "fields": b.fields.iter().map(|f| json!({ "name": f.name, "kind": f.kind })).collect::<Vec<_>>(),
        "extensions": b.extensions.iter()
            .filter_map(|e| crate::extensions::manifest(&e.id)).map(|m| m.name).collect::<Vec<_>>(),
        "relations": b.relations.len(),
        "descriptions": any(|c| !c.description.is_empty()),
        "assignees": any(|c| !c.assignees.is_empty()),
        "dates": any(|c| c.start_offset_days.is_some() || c.due_offset_days.is_some()),
        "attachments": any(|c| !c.links.is_empty() || !c.files.is_empty()),
    })
}

// --------------------------------------------------------------- starters

#[derive(Debug, Clone, Serialize)]
pub struct StarterTemplate {
    pub id: &'static str,
    pub kind: &'static str,
    pub category: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    pub payload: Value,
}

fn c(title: &str, description: &str, labels: &[(&str, &str)], items: &[&str]) -> Value {
    json!({
        "title": title,
        "description": description,
        "labels": labels.iter().map(|(n, c)| json!({"name": n, "color": c})).collect::<Vec<_>>(),
        "checklists": if items.is_empty() { json!([]) } else { json!([{"title": "Checklist", "items": items}]) },
    })
}

fn opt(id: &str, label: &str, color: &str) -> Value {
    json!({"id": id, "label": label, "color": color})
}

/// Original starter templates (written for Kanban Craft).
pub fn starter_templates() -> Vec<StarterTemplate> {
    vec![
        StarterTemplate {
            id: "starter-software",
            kind: "board",
            category: "Software development",
            name: "Software delivery",
            description: "Plan, build, review and ship features with a clear definition of done.",
            payload: json!({
                "background": "nordic-blue",
                "description": "From idea to release. Keep work in progress small and review before shipping.",
                "labels": [{"name": "Feature", "color": "blue"}, {"name": "Tech debt", "color": "orange"}, {"name": "Docs", "color": "purple"}],
                "fields": [
                    {"name": "Story points", "kind": "number"},
                    {"name": "Component", "kind": "dropdown", "options": [opt("web", "Web", "sky"), opt("api", "API", "green"), opt("db", "Database", "purple")]}
                ],
                "lists": [
                    {"title": "Ideas", "cards": [c("Sketch the settings page", "Collect what people change most often.", &[("Feature", "blue")], &[])]},
                    {"title": "Ready", "cards": [c("Add export to CSV", "", &[("Feature", "blue")], &["Agree on columns", "Write tests", "Update the guide"])]},
                    {"title": "In progress", "cards": []},
                    {"title": "Code review", "cards": []},
                    {"title": "Released", "cards": []}
                ]
            }),
        },
        StarterTemplate {
            id: "starter-scrum",
            kind: "board",
            category: "Scrum",
            name: "Sprint board",
            description: "Backlog, sprint, review and retrospective in one place.",
            payload: json!({
                "background": "midnight-navy",
                "labels": [{"name": "Story", "color": "green"}, {"name": "Spike", "color": "yellow"}, {"name": "Blocked", "color": "red"}],
                "fields": [
                    {"name": "Estimate", "kind": "number"},
                    {"name": "Sprint goal", "kind": "checkbox"}
                ],
                "lists": [
                    {"title": "Product backlog", "cards": [c("As a visitor I can reset my password", "", &[("Story", "green")], &["Acceptance criteria agreed", "Design checked"])]},
                    {"title": "Sprint backlog", "cards": []},
                    {"title": "Doing", "cards": []},
                    {"title": "Review", "cards": []},
                    {"title": "Done this sprint", "cards": []},
                    {"title": "Retrospective", "cards": [c("What went well?", "", &[], &[]), c("What should change?", "", &[], &[])]}
                ]
            }),
        },
        StarterTemplate {
            id: "starter-bugs",
            kind: "board",
            category: "Bug tracking",
            name: "Bug triage",
            description: "Report, reproduce, fix and verify defects by severity.",
            payload: json!({
                "background": "graphite",
                "labels": [{"name": "Regression", "color": "red"}, {"name": "UI", "color": "sky"}, {"name": "Data", "color": "purple"}],
                "fields": [
                    {"name": "Severity", "kind": "dropdown", "options": [opt("s1", "Critical", "red"), opt("s2", "Major", "orange"), opt("s3", "Minor", "yellow")]},
                    {"name": "Affected version", "kind": "text"},
                    {"name": "Reported on", "kind": "date"}
                ],
                "lists": [
                    {"title": "New reports", "cards": []},
                    {"title": "Reproduced", "cards": []},
                    {"title": "Fixing", "cards": []},
                    {"title": "Verifying", "cards": []},
                    {"title": "Closed", "cards": []}
                ]
            }),
        },
        StarterTemplate {
            id: "starter-projects",
            kind: "board",
            category: "Project management",
            name: "Project plan",
            description: "Milestones, owners and deadlines for a project with several people.",
            payload: json!({
                "background": "forest-green",
                "labels": [{"name": "Milestone", "color": "purple"}, {"name": "Risk", "color": "red"}, {"name": "Decision", "color": "blue"}],
                "fields": [
                    {"name": "Budget", "kind": "number"},
                    {"name": "Status", "kind": "dropdown", "options": [opt("on", "On track", "green"), opt("risk", "At risk", "yellow"), opt("off", "Off track", "red")]}
                ],
                "lists": [
                    {"title": "Planning", "cards": [c("Kick-off", "Agree on goals, scope and roles.", &[("Milestone", "purple")], &["Invite stakeholders", "Share the agenda", "Write down decisions"])]},
                    {"title": "This month", "cards": []},
                    {"title": "In progress", "cards": []},
                    {"title": "Waiting", "cards": []},
                    {"title": "Complete", "cards": []}
                ]
            }),
        },
        StarterTemplate {
            id: "starter-marketing",
            kind: "board",
            category: "Marketing",
            name: "Content calendar",
            description: "Plan campaigns and posts from draft to published.",
            payload: json!({
                "background": "deep-burgundy",
                "labels": [{"name": "Blog", "color": "blue"}, {"name": "Social", "color": "pink"}, {"name": "Email", "color": "green"}],
                "fields": [
                    {"name": "Channel", "kind": "dropdown", "options": [opt("blog", "Blog", "blue"), opt("social", "Social", "pink"), opt("email", "Newsletter", "green")]},
                    {"name": "Published link", "kind": "link"}
                ],
                "lists": [
                    {"title": "Ideas", "cards": []},
                    {"title": "Drafting", "cards": [c("Spring product update", "", &[("Blog", "blue")], &["Outline", "First draft", "Images", "Proofread"])]},
                    {"title": "Review", "cards": []},
                    {"title": "Scheduled", "cards": []},
                    {"title": "Published", "cards": []}
                ]
            }),
        },
        StarterTemplate {
            id: "starter-personal",
            kind: "board",
            category: "Personal productivity",
            name: "Weekly planner",
            description: "A calm week: inbox, today, this week and done.",
            payload: json!({
                "background": "soft-ivory",
                "labels": [{"name": "Home", "color": "green"}, {"name": "Work", "color": "blue"}, {"name": "Health", "color": "lime"}],
                "fields": [{"name": "Energy", "kind": "dropdown", "options": [opt("low", "Low", "sky"), opt("high", "High", "orange")]}],
                "lists": [
                    {"title": "Inbox", "cards": []},
                    {"title": "Today", "cards": []},
                    {"title": "This week", "cards": [c("Weekly review", "Look back, then plan the next week.", &[], &["Clear the inbox", "Check the calendar", "Pick three priorities"])]},
                    {"title": "Done", "cards": []}
                ]
            }),
        },
        StarterTemplate {
            id: "starter-card-bug",
            kind: "card",
            category: "Bug tracking",
            name: "Bug report",
            description: "Steps to reproduce, expected and actual result, and where it happens.",
            payload: json!({
                "title": "Bug: ",
                "priority": 3,
                "description": "## Steps to reproduce\n1. \n\n## Expected\n\n## Actual\n\n## Where it happens\nVersion, browser or device: \n\n## Logs or pictures\n",
                "labels": [{"name": "Bug", "color": "red"}],
                "checklists": [{"title": "Fix", "items": ["Reproduced", "Fixed", "Test added", "Verified"]}]
            }),
        },
        StarterTemplate {
            id: "starter-card-story",
            kind: "card",
            category: "Scrum",
            name: "User story",
            description: "Who wants what, and why, with acceptance criteria.",
            payload: json!({
                "title": "As a … I want … so that …",
                "description": "## Why it matters\n\n## Out of scope\n- \n\n## Notes and links\n- \n",
                "labels": [{"name": "Story", "color": "green"}],
                "checklists": [{"title": "Acceptance criteria", "items": ["Given … when … then …"]}, {"title": "Definition of done", "items": ["Code reviewed", "Tests pass", "Documented"]}]
            }),
        },
        StarterTemplate {
            id: "starter-card-task",
            kind: "card",
            category: "Software development",
            name: "Technical task",
            description: "What to change, how, and how to know it works.",
            payload: json!({
                "title": "Task: ",
                "description": "## Goal\n\n## Approach\n\n## Files or components\n- \n\n## Risks\n- \n",
                "labels": [{"name": "Task", "color": "blue"}],
                "checklists": [{"title": "Steps", "items": ["Agree on the approach", "Make the change", "Add or update tests", "Update the documentation"]}]
            }),
        },
        StarterTemplate {
            id: "starter-card-review",
            kind: "card",
            category: "Software development",
            name: "Code review",
            description: "What was reviewed, the findings and the decision.",
            payload: json!({
                "title": "Review: ",
                "description": "## What is reviewed\nLink to the branch, commit or pull request: \n\n## Findings\n- \n\n## Decision\n",
                "labels": [{"name": "Review", "color": "purple"}],
                "checklists": [{"title": "Look at", "items": ["Does what it should", "Errors and edge cases", "Security and permissions", "Tests", "Easy to read"]}]
            }),
        },
        StarterTemplate {
            id: "starter-card-qa",
            kind: "card",
            category: "Quality assurance",
            name: "Test session",
            description: "What to test, where, and what came out of it.",
            payload: json!({
                "title": "Test: ",
                "description": "## What to test\n\n## Environment\nVersion, browser or device, test data: \n\n## Results\n\n## Problems found\n- \n",
                "labels": [{"name": "QA", "color": "lime"}],
                "checklists": [{"title": "Test cases", "items": ["The usual way", "Wrong or missing input", "Without permission", "On a phone", "By keyboard"]}]
            }),
        },
        StarterTemplate {
            id: "starter-card-meeting",
            kind: "card",
            category: "Project management",
            name: "Meeting notes",
            description: "Agenda, notes, decisions and follow-ups.",
            payload: json!({
                "title": "Meeting: ",
                "description": "## Agenda\n- \n\n## Notes\n\n## Decisions\n",
                "checklists": [{"title": "Follow-ups", "items": ["Share the notes"]}]
            }),
        },
        StarterTemplate {
            id: "starter-card-campaign",
            kind: "card",
            category: "Marketing",
            name: "Campaign brief",
            description: "Audience, message, channels and timing.",
            payload: json!({
                "title": "Campaign: ",
                "priority": 2,
                "description": "## Audience\n\n## Message\n\n## Channels\n\n## Timing\n",
                "checklists": [{"title": "Launch", "items": ["Brief approved", "Assets ready", "Scheduled", "Results reviewed"]}]
            }),
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn starter_templates_are_valid() {
        let all = starter_templates();
        assert!(all.len() >= 10);
        for t in &all {
            check_payload(t.kind, &t.payload).unwrap_or_else(|e| panic!("{}: {e}", t.id));
        }
        let categories: std::collections::BTreeSet<_> = all.iter().map(|t| t.category).collect();
        for c in [
            "Software development",
            "Scrum",
            "Bug tracking",
            "Project management",
            "Marketing",
            "Personal productivity",
        ] {
            assert!(categories.contains(c), "{c}");
        }
    }

    #[test]
    fn payloads_are_checked() {
        assert!(check_payload("card", &json!({"title": ""})).is_err());
        assert!(check_payload("card", &json!({"title": "x", "priority": 9})).is_err());
        assert!(check_payload("board", &json!({"lists": [{"title": ""}]})).is_err());
        assert!(check_payload("nope", &json!({})).is_err());
        assert!(check_payload("card", &json!({"title": "ok"})).is_ok());
    }
}
