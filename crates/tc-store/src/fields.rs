//! v0.3.0: board custom fields and their card values, plus the per-card data of
//! the map view (location) and of the built-in extensions (estimates and time
//! entries, dependencies, votes, repetition) and list work-in-progress limits.
//!
//! Every change is checked twice: here (board edit rights are verified by the
//! HTTP layer before calling) and by row-level security (migration 8). Changes
//! to field values are recorded in the card's history like other card changes.

use crate::boards::advisory_lock;
use crate::copies::CopyParts;
use crate::error::map_constraint;
use crate::relations::{other_card, CardLink, CardLinks, LINK_COLUMNS, LINK_JOINS};
use crate::{StoreError, WorkspaceTx};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::types::Json;
use sqlx::FromRow;
use tc_core::position::{evenly_spaced_keys, key_between};
use tc_core::validation::LABEL_COLORS;
use time::OffsetDateTime;
use uuid::Uuid;

pub const FIELD_KINDS: &[&str] = &[
    "text",
    "long_text",
    "number",
    "date",
    "checkbox",
    "dropdown",
    "link",
];
pub const MAX_FIELDS_PER_BOARD: i64 = 50;
const MAX_OPTIONS: usize = 50;

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct CustomField {
    pub id: Uuid,
    pub board_id: Uuid,
    pub name: String,
    pub kind: String,
    pub options: Json<Value>,
    pub default_value: Option<Json<Value>>,
    pub show_on_card: bool,
    pub position: String,
    /// How many cards have a value (shown before removing a field).
    pub value_count: i64,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct FieldOption {
    pub id: String,
    pub label: String,
    pub color: String,
}

/// A new field, or the parts of a field to change (`None` keeps it).
#[derive(Debug, Clone, Default, Deserialize)]
pub struct FieldInput {
    pub name: Option<String>,
    pub kind: Option<String>,
    pub options: Option<Vec<FieldOption>>,
    /// `Some(None)` clears the default.
    #[serde(default, deserialize_with = "double_option")]
    pub default_value: Option<Option<Value>>,
    pub show_on_card: Option<bool>,
}

fn double_option<'de, D>(d: D) -> Result<Option<Option<Value>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(Some(Option::<Value>::deserialize(d)?))
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct TimeEntry {
    pub id: Uuid,
    pub user_id: Option<Uuid>,
    pub user_name: Option<String>,
    pub minutes: i32,
    pub note: String,
    pub spent_on: time::Date,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
}

/// Everything v0.3.0 adds to card details.
#[derive(Debug, Clone, Serialize)]
pub struct CardMore {
    pub fields: Value,
    pub location: Option<Location>,
    pub estimate_minutes: Option<i32>,
    pub spent_minutes: i64,
    pub time_entries: Vec<TimeEntry>,
    pub blocked_by: Vec<CardLink>,
    pub blocking: Vec<CardLink>,
    /// v0.6.0: links people made, and the checklist this card came from.
    #[serde(flatten)]
    pub links: CardLinks,
    pub votes: i64,
    pub voted: bool,
    pub recurrence: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Location {
    #[serde(default)]
    pub name: String,
    pub lat: f64,
    pub lng: f64,
}

/// Normalises a field name.
pub fn field_name(raw: &str) -> Result<String, StoreError> {
    let name = raw.trim();
    if name.is_empty() || name.chars().count() > 60 {
        return Err(StoreError::Invalid("invalid_field_name"));
    }
    Ok(name.to_string())
}

/// Validates dropdown options (unique ids, 1-40 character labels, known colours).
pub fn field_options(options: &[FieldOption]) -> Result<Vec<FieldOption>, StoreError> {
    if options.len() > MAX_OPTIONS {
        return Err(StoreError::Invalid("too_many_options"));
    }
    let mut out: Vec<FieldOption> = Vec::new();
    for o in options {
        let label = o.label.trim();
        let id = o.id.trim();
        if label.is_empty() || label.chars().count() > 40 {
            return Err(StoreError::Invalid("invalid_option"));
        }
        if id.is_empty()
            || id.len() > 40
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        {
            return Err(StoreError::Invalid("invalid_option"));
        }
        if !LABEL_COLORS.contains(&o.color.as_str()) {
            return Err(StoreError::Invalid("invalid_option_color"));
        }
        if out.iter().any(|x| x.id == id) {
            return Err(StoreError::Invalid("duplicate_option"));
        }
        out.push(FieldOption {
            id: id.to_string(),
            label: label.to_string(),
            color: o.color.clone(),
        });
    }
    Ok(out)
}

/// A value for a field of `kind`, normalised; `None` means "no value".
pub fn field_value(
    kind: &str,
    options: &[FieldOption],
    raw: &Value,
) -> Result<Option<Value>, StoreError> {
    let bad = || StoreError::Invalid("invalid_field_value");
    if raw.is_null() {
        return Ok(None);
    }
    Ok(match kind {
        "text" | "long_text" => {
            let s = raw.as_str().ok_or_else(bad)?.trim();
            let max = if kind == "text" { 500 } else { 5000 };
            if s.chars().count() > max {
                return Err(bad());
            }
            (!s.is_empty()).then(|| json!(s))
        }
        "number" => {
            let n = match raw {
                Value::Number(n) => n.as_f64().ok_or_else(bad)?,
                Value::String(s) if s.trim().is_empty() => return Ok(None),
                Value::String(s) => s.trim().parse::<f64>().map_err(|_| bad())?,
                _ => return Err(bad()),
            };
            if !n.is_finite() || n.abs() >= 1e12 {
                return Err(bad());
            }
            Some(json!(n))
        }
        "date" => {
            let s = raw.as_str().ok_or_else(bad)?.trim();
            if s.is_empty() {
                return Ok(None);
            }
            let fmt = time::macros::format_description!("[year]-[month]-[day]");
            if time::Date::parse(s, &fmt).is_err()
                && OffsetDateTime::parse(s, &time::format_description::well_known::Rfc3339).is_err()
            {
                return Err(bad());
            }
            Some(json!(s))
        }
        "checkbox" => {
            let b = raw.as_bool().ok_or_else(bad)?;
            b.then_some(json!(true))
        }
        "dropdown" => {
            let s = raw.as_str().ok_or_else(bad)?;
            if s.is_empty() {
                return Ok(None);
            }
            if !options.iter().any(|o| o.id == s) {
                return Err(bad());
            }
            Some(json!(s))
        }
        "link" => {
            let s = raw.as_str().ok_or_else(bad)?.trim();
            if s.is_empty() {
                return Ok(None);
            }
            let url = tc_core::validation::link_url(s).map_err(|_| bad())?;
            Some(json!(url))
        }
        _ => return Err(bad()),
    })
}

/// Human-readable form of a stored value (history, search, variables).
pub fn value_text(kind: &str, options: &[FieldOption], v: &Value) -> String {
    match kind {
        "dropdown" => {
            let id = v.as_str().unwrap_or_default();
            options
                .iter()
                .find(|o| o.id == id)
                .map(|o| o.label.clone())
                .unwrap_or_default()
        }
        "checkbox" => {
            if v.as_bool() == Some(true) {
                "✓".into()
            } else {
                String::new()
            }
        }
        "number" => match v.as_f64() {
            Some(n) if n.fract() == 0.0 => format!("{}", n as i64),
            Some(n) => format!("{n}"),
            None => String::new(),
        },
        _ => v
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| v.to_string()),
    }
}

pub fn options_of(v: &Value) -> Vec<FieldOption> {
    serde_json::from_value(v.clone()).unwrap_or_default()
}

/// Repetition rule of a repeating card: every N days, weeks or months.
pub fn recurrence(raw: &Value) -> Result<Option<Value>, StoreError> {
    if raw.is_null() {
        return Ok(None);
    }
    let unit = raw.get("unit").and_then(Value::as_str).unwrap_or("");
    let every = raw.get("every").and_then(Value::as_i64).unwrap_or(1);
    if !["day", "week", "month"].contains(&unit) || !(1..=365).contains(&every) {
        return Err(StoreError::Invalid("invalid_recurrence"));
    }
    let mut rule = json!({ "unit": unit, "every": every });
    // Where the rule was made: "every week at 09:00" stays 09:00 there when the
    // clocks change. Rules without it repeat by exact days of 24 hours.
    if let Some(tz) = raw.get("timezone").filter(|v| !v.is_null()) {
        let tz = tz
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 64)
            .ok_or(StoreError::Invalid("invalid_time_zone"))?;
        rule["timezone"] = json!(tz);
    }
    Ok(Some(rule))
}

impl WorkspaceTx {
    // ------------------------------------------------------------ definitions

    /// The board's fields in their one order: by position key (bytewise), then by
    /// id when two share a key. The browser sorts the same way (`inFieldOrder`).
    pub async fn board_fields(&mut self, board_id: Uuid) -> Result<Vec<CustomField>, StoreError> {
        Ok(sqlx::query_as::<_, CustomField>(
            "select f.id, f.board_id, f.name, f.kind, f.options, f.default_value, f.show_on_card, f.position,
                    (select count(*) from card_field_values v where v.field_id = f.id) as value_count
             from custom_fields f where f.board_id = $1 and f.workspace_id = $2
             order by f.position, f.id",
        )
        .bind(board_id)
        .bind(self.workspace_id)
        .fetch_all(&mut *self.tx)
        .await?)
    }

    pub async fn field(
        &mut self,
        board_id: Uuid,
        field_id: Uuid,
    ) -> Result<CustomField, StoreError> {
        self.board_fields(board_id)
            .await?
            .into_iter()
            .find(|f| f.id == field_id)
            .ok_or(StoreError::NotFound)
    }

    pub async fn create_field(
        &mut self,
        board_id: Uuid,
        input: &FieldInput,
    ) -> Result<CustomField, StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        let name = field_name(input.name.as_deref().unwrap_or(""))?;
        let kind = input.kind.as_deref().unwrap_or("");
        if !FIELD_KINDS.contains(&kind) {
            return Err(StoreError::Invalid("invalid_field_kind"));
        }
        let count: i64 =
            sqlx::query_scalar("select count(*) from custom_fields where board_id = $1")
                .bind(board_id)
                .fetch_one(&mut *self.tx)
                .await?;
        if count >= MAX_FIELDS_PER_BOARD {
            return Err(StoreError::Conflict("too_many_fields"));
        }
        let options = if kind == "dropdown" {
            field_options(input.options.as_deref().unwrap_or(&[]))?
        } else {
            Vec::new()
        };
        let default = match input.default_value.clone().flatten() {
            Some(v) => field_value(kind, &options, &v)?,
            None => None,
        };
        let last: Option<String> =
            sqlx::query_scalar("select max(position) from custom_fields where board_id = $1")
                .bind(board_id)
                .fetch_one(&mut *self.tx)
                .await?;
        let position = key_between(last.as_deref(), None)?;
        let id = Uuid::now_v7();
        sqlx::query(
            "insert into custom_fields (id, workspace_id, board_id, name, kind, options, default_value, show_on_card, position, created_by)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
        )
        .bind(id)
        .bind(self.workspace_id)
        .bind(board_id)
        .bind(&name)
        .bind(kind)
        .bind(Json(json!(options)))
        .bind(default.map(Json))
        .bind(input.show_on_card.unwrap_or(true))
        .bind(&position)
        .bind(self.user_id)
        .execute(&mut *self.tx)
        .await
        .map_err(|e| map_constraint(e, "field_name_taken"))?;
        self.field(board_id, id).await
    }

    /// Edits a field. Removing a dropdown option clears it from cards (the
    /// caller asks for confirmation first); the kind never changes.
    pub async fn update_field(
        &mut self,
        board_id: Uuid,
        field_id: Uuid,
        input: &FieldInput,
    ) -> Result<CustomField, StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        let current = self.field(board_id, field_id).await?;
        if input.kind.as_deref().is_some_and(|k| k != current.kind) {
            return Err(StoreError::Invalid("field_kind_fixed"));
        }
        let name = match &input.name {
            Some(n) => field_name(n)?,
            None => current.name.clone(),
        };
        let options = match &input.options {
            Some(o) if current.kind == "dropdown" => field_options(o)?,
            _ => options_of(&current.options.0),
        };
        let default = match &input.default_value {
            Some(Some(v)) => field_value(&current.kind, &options, v)?,
            Some(None) => None,
            None => current
                .default_value
                .as_ref()
                .and_then(|d| field_value(&current.kind, &options, &d.0).ok().flatten()),
        };
        sqlx::query(
            "update custom_fields set name = $3, options = $4, default_value = $5,
                    show_on_card = coalesce($6, show_on_card), updated_at = now()
             where id = $1 and board_id = $2",
        )
        .bind(field_id)
        .bind(board_id)
        .bind(&name)
        .bind(Json(json!(options)))
        .bind(default.map(Json))
        .bind(input.show_on_card)
        .execute(&mut *self.tx)
        .await
        .map_err(|e| map_constraint(e, "field_name_taken"))?;
        if current.kind == "dropdown" {
            let ids: Vec<String> = options.iter().map(|o| o.id.clone()).collect();
            sqlx::query(
                "delete from card_field_values where field_id = $1 and not ((value #>> '{}') = any($2))",
            )
            .bind(field_id)
            .bind(&ids)
            .execute(&mut *self.tx)
            .await?;
        }
        self.field(board_id, field_id).await
    }

    /// Puts the board's fields in the given order (ids not listed keep theirs, after).
    pub async fn reorder_fields(
        &mut self,
        board_id: Uuid,
        order: &[Uuid],
    ) -> Result<Vec<CustomField>, StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        let fields = self.board_fields(board_id).await?;
        let mut ids: Vec<Uuid> = order
            .iter()
            .copied()
            .filter(|id| fields.iter().any(|f| f.id == *id))
            .collect();
        for f in &fields {
            if !ids.contains(&f.id) {
                ids.push(f.id);
            }
        }
        let keys = evenly_spaced_keys(ids.len());
        // Two steps so the new keys never collide with old ones mid-way.
        for (i, id) in ids.iter().enumerate() {
            sqlx::query("update custom_fields set position = $3 where id = $1 and board_id = $2")
                .bind(id)
                .bind(board_id)
                .bind(format!("~{i:05}"))
                .execute(&mut *self.tx)
                .await?;
        }
        for (id, key) in ids.iter().zip(keys) {
            sqlx::query("update custom_fields set position = $3, updated_at = now() where id = $1 and board_id = $2")
                .bind(id)
                .bind(board_id)
                .bind(key)
                .execute(&mut *self.tx)
                .await?;
        }
        self.board_fields(board_id).await
    }

    /// Removes a field and its values. Refused with `field_in_use` when cards
    /// have values, unless `confirmed`.
    pub async fn delete_field(
        &mut self,
        board_id: Uuid,
        field_id: Uuid,
        confirmed: bool,
    ) -> Result<i64, StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        let field = self.field(board_id, field_id).await?;
        if field.value_count > 0 && !confirmed {
            return Err(StoreError::Conflict("field_in_use"));
        }
        sqlx::query("delete from custom_fields where id = $1 and board_id = $2")
            .bind(field_id)
            .bind(board_id)
            .execute(&mut *self.tx)
            .await?;
        Ok(field.value_count)
    }

    // ------------------------------------------------------------------ values

    /// Sets (or with `None` clears) a card's value. Returns whether it changed.
    pub async fn set_field_value(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        field_id: Uuid,
        raw: &Value,
    ) -> Result<bool, StoreError> {
        self.editable_card(board_id, card_id).await?;
        let field = self.field(board_id, field_id).await?;
        let options = options_of(&field.options.0);
        let value = field_value(&field.kind, &options, raw)?;
        let before: Option<Json<Value>> = sqlx::query_scalar(
            "select value from card_field_values where card_id = $1 and field_id = $2",
        )
        .bind(card_id)
        .bind(field_id)
        .fetch_optional(&mut *self.tx)
        .await?;
        let before = before.map(|j| j.0);
        if before == value {
            return Ok(false);
        }
        match &value {
            Some(v) => {
                sqlx::query(
                    "insert into card_field_values (card_id, field_id, board_id, workspace_id, value)
                     values ($1, $2, $3, $4, $5)
                     on conflict (card_id, field_id) do update set value = excluded.value, updated_at = now()",
                )
                .bind(card_id)
                .bind(field_id)
                .bind(board_id)
                .bind(self.workspace_id)
                .bind(Json(v))
                .execute(&mut *self.tx)
                .await?;
            }
            None => {
                sqlx::query("delete from card_field_values where card_id = $1 and field_id = $2")
                    .bind(card_id)
                    .bind(field_id)
                    .execute(&mut *self.tx)
                    .await?;
            }
        }
        self.touch_card(card_id).await?;
        let text = value
            .as_ref()
            .map(|v| value_text(&field.kind, &options, v))
            .unwrap_or_default();
        self.log(
            board_id,
            Some(card_id),
            None,
            "field_changed",
            json!({ "field_id": field_id, "field": field.name, "value": text }),
        )
        .await?;
        Ok(true)
    }

    async fn touch_card(&mut self, card_id: Uuid) -> Result<(), StoreError> {
        sqlx::query("update cards set version = version + 1, updated_at = now() where id = $1")
            .bind(card_id)
            .execute(&mut *self.tx)
            .await?;
        Ok(())
    }

    /// A card's field values as `{field id: value}`.
    pub async fn card_field_values(&mut self, card_id: Uuid) -> Result<Value, StoreError> {
        let rows: Vec<(Uuid, Json<Value>)> =
            sqlx::query_as("select field_id, value from card_field_values where card_id = $1")
                .bind(card_id)
                .fetch_all(&mut *self.tx)
                .await?;
        let mut map = serde_json::Map::new();
        for (id, v) in rows {
            map.insert(id.to_string(), v.0);
        }
        Ok(Value::Object(map))
    }

    // ------------------------------------------------------- card extras

    pub async fn card_more(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
    ) -> Result<CardMore, StoreError> {
        #[allow(clippy::type_complexity)]
        let row: Option<(
            Option<String>,
            Option<f64>,
            Option<f64>,
            Option<i32>,
            Option<Json<Value>>,
        )> = sqlx::query_as(
            "select location_name, location_lat, location_lng, estimate_minutes, recurrence
             from cards where id = $1 and board_id = $2 and workspace_id = $3",
        )
        .bind(card_id)
        .bind(board_id)
        .bind(self.workspace_id)
        .fetch_optional(&mut *self.tx)
        .await?;
        let (name, lat, lng, estimate, recurrence) = row.ok_or(StoreError::NotFound)?;
        let time_entries = sqlx::query_as::<_, TimeEntry>(
            "select t.id, t.user_id, coalesce(u.display_name, t.user_name) as user_name, t.minutes, t.note, t.spent_on, t.created_at
             from time_entries t left join users u on u.id = t.user_id
             where t.card_id = $1 order by t.spent_on desc, t.created_at desc limit 200",
        )
        .bind(card_id)
        .fetch_all(&mut *self.tx)
        .await?;
        let spent: i64 = sqlx::query_scalar(
            "select coalesce(sum(minutes), 0) from time_entries where card_id = $1",
        )
        .bind(card_id)
        .fetch_one(&mut *self.tx)
        .await?;
        let link = format!(
            "select {LINK_COLUMNS} from card_dependencies d join cards c on c.id = d.{{other}} {LINK_JOINS}
             where d.{{me}} = $1 order by c.due_complete, lower(c.title), c.id"
        );
        let blocked_by = sqlx::query_as::<_, CardLink>(
            &link
                .replace("{other}", "blocker_id")
                .replace("{me}", "card_id"),
        )
        .bind(card_id)
        .fetch_all(&mut *self.tx)
        .await?;
        let blocking = sqlx::query_as::<_, CardLink>(
            &link
                .replace("{other}", "card_id")
                .replace("{me}", "blocker_id"),
        )
        .bind(card_id)
        .fetch_all(&mut *self.tx)
        .await?;
        let (votes, voted): (i64, bool) = sqlx::query_as(
            "select count(*), coalesce(bool_or(user_id = tc_current_user()), false) from card_votes where card_id = $1",
        )
        .bind(card_id)
        .fetch_one(&mut *self.tx)
        .await?;
        Ok(CardMore {
            fields: self.card_field_values(card_id).await?,
            location: match (lat, lng) {
                (Some(lat), Some(lng)) => Some(Location {
                    name: name.unwrap_or_default(),
                    lat,
                    lng,
                }),
                _ => None,
            },
            estimate_minutes: estimate,
            spent_minutes: spent,
            time_entries,
            blocked_by,
            blocking,
            links: self.card_links(card_id).await?,
            votes,
            voted,
            recurrence: recurrence.map(|j| j.0),
        })
    }

    pub async fn set_location(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        loc: Option<&Location>,
    ) -> Result<(), StoreError> {
        self.editable_card(board_id, card_id).await?;
        if let Some(l) = loc {
            if !(-90.0..=90.0).contains(&l.lat)
                || !(-180.0..=180.0).contains(&l.lng)
                || l.name.chars().count() > 200
            {
                return Err(StoreError::Invalid("invalid_location"));
            }
        }
        sqlx::query(
            "update cards set location_name = $2, location_lat = $3, location_lng = $4,
                    version = version + 1, updated_at = now() where id = $1",
        )
        .bind(card_id)
        .bind(
            loc.map(|l| l.name.trim().to_string())
                .filter(|s| !s.is_empty()),
        )
        .bind(loc.map(|l| l.lat))
        .bind(loc.map(|l| l.lng))
        .execute(&mut *self.tx)
        .await?;
        self.log(
            board_id,
            Some(card_id),
            None,
            "location_changed",
            json!({ "name": loc.map(|l| l.name.clone()).unwrap_or_default(), "cleared": loc.is_none() }),
        )
        .await
    }

    pub async fn set_estimate(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        minutes: Option<i32>,
    ) -> Result<(), StoreError> {
        self.editable_card(board_id, card_id).await?;
        if minutes.is_some_and(|m| !(0..=1_000_000).contains(&m)) {
            return Err(StoreError::Invalid("invalid_estimate"));
        }
        sqlx::query("update cards set estimate_minutes = $2, version = version + 1, updated_at = now() where id = $1")
            .bind(card_id)
            .bind(minutes)
            .execute(&mut *self.tx)
            .await?;
        self.log(
            board_id,
            Some(card_id),
            None,
            "estimate_changed",
            json!({ "minutes": minutes }),
        )
        .await
    }

    pub async fn add_time_entry(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        minutes: i32,
        note: &str,
        spent_on: Option<time::Date>,
    ) -> Result<Uuid, StoreError> {
        self.editable_card(board_id, card_id).await?;
        if !(1..=100_000).contains(&minutes) || note.chars().count() > 200 {
            return Err(StoreError::Invalid("invalid_time_entry"));
        }
        let id = Uuid::now_v7();
        sqlx::query(
            "insert into time_entries (id, card_id, workspace_id, user_id, minutes, note, spent_on)
             values ($1, $2, $3, $4, $5, $6, coalesce($7, current_date))",
        )
        .bind(id)
        .bind(card_id)
        .bind(self.workspace_id)
        .bind(self.user_id)
        .bind(minutes)
        .bind(note.trim())
        .bind(spent_on)
        .execute(&mut *self.tx)
        .await?;
        self.log(
            board_id,
            Some(card_id),
            None,
            "time_logged",
            json!({ "minutes": minutes }),
        )
        .await?;
        Ok(id)
    }

    pub async fn delete_time_entry(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        entry: Uuid,
    ) -> Result<(), StoreError> {
        self.editable_card(board_id, card_id).await?;
        let n = sqlx::query("delete from time_entries where id = $1 and card_id = $2")
            .bind(entry)
            .bind(card_id)
            .execute(&mut *self.tx)
            .await?
            .rows_affected();
        if n == 0 {
            return Err(StoreError::NotFound);
        }
        Ok(())
    }

    /// `card_id` is blocked by `blocker_id` (any card of the workspace the
    /// caller can see). Cycles are refused.
    pub async fn set_dependency(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        blocker_id: Uuid,
        on: bool,
    ) -> Result<(), StoreError> {
        self.editable_card(board_id, card_id).await?;
        if card_id == blocker_id {
            return Err(StoreError::Invalid("self_dependency"));
        }
        if on {
            let visible: Option<(Uuid, String)> = sqlx::query_as(
                "select board_id, title from cards where id = $1 and archived_at is null",
            )
            .bind(blocker_id)
            .fetch_optional(&mut *self.tx)
            .await?;
            let (blocker_board, blocker) = visible.ok_or(StoreError::NotFound)?;
            // One at a time, so two people can't close a circle together.
            advisory_lock(&mut self.tx, &format!("card-links:{}", self.workspace_id)).await?;
            let cycle: bool = sqlx::query_scalar("select tc_dependency_loop($1, $2)")
                .bind(card_id)
                .bind(blocker_id)
                .fetch_one(&mut *self.tx)
                .await?;
            if cycle {
                return Err(StoreError::Conflict("dependency_cycle"));
            }
            let n = sqlx::query(
                "insert into card_dependencies (card_id, blocker_id, workspace_id, created_by)
                 values ($1, $2, $3, $4) on conflict do nothing",
            )
            .bind(card_id)
            .bind(blocker_id)
            .bind(self.workspace_id)
            .bind(self.user_id)
            .execute(&mut *self.tx)
            .await?
            .rows_affected();
            if n > 0 {
                self.log(
                    board_id,
                    Some(card_id),
                    None,
                    "dependency_added",
                    other_card(board_id, blocker_board, &blocker),
                )
                .await?;
            }
        } else {
            let n =
                sqlx::query("delete from card_dependencies where card_id = $1 and blocker_id = $2")
                    .bind(card_id)
                    .bind(blocker_id)
                    .execute(&mut *self.tx)
                    .await?
                    .rows_affected();
            if n > 0 {
                self.log(
                    board_id,
                    Some(card_id),
                    None,
                    "dependency_removed",
                    json!({}),
                )
                .await?;
            }
        }
        Ok(())
    }

    pub async fn set_vote(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        on: bool,
    ) -> Result<(), StoreError> {
        self.editable_card(board_id, card_id).await?;
        if on {
            sqlx::query(
                "insert into card_votes (card_id, user_id, workspace_id) values ($1, $2, $3) on conflict do nothing",
            )
            .bind(card_id)
            .bind(self.user_id)
            .bind(self.workspace_id)
            .execute(&mut *self.tx)
            .await?;
        } else {
            sqlx::query("delete from card_votes where card_id = $1 and user_id = $2")
                .bind(card_id)
                .bind(self.user_id)
                .execute(&mut *self.tx)
                .await?;
        }
        Ok(())
    }

    pub async fn set_recurrence(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        raw: &Value,
    ) -> Result<(), StoreError> {
        self.editable_card(board_id, card_id).await?;
        let rule = recurrence(raw)?;
        if let Some(tz) = rule.as_ref().and_then(|r| r["timezone"].as_str()) {
            self.require_time_zone(tz).await?;
        }
        sqlx::query("update cards set recurrence = $2, version = version + 1, updated_at = now() where id = $1")
            .bind(card_id)
            .bind(rule.clone().map(Json))
            .execute(&mut *self.tx)
            .await?;
        self.log(
            board_id,
            Some(card_id),
            None,
            "recurrence_changed",
            json!({ "rule": rule }),
        )
        .await
    }

    pub async fn set_wip_limit(
        &mut self,
        board_id: Uuid,
        list_id: Uuid,
        limit: Option<i32>,
    ) -> Result<(), StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        if limit.is_some_and(|l| !(1..=999).contains(&l)) {
            return Err(StoreError::Invalid("invalid_wip_limit"));
        }
        let n = sqlx::query(
            "update lists set wip_limit = $3, version = version + 1, updated_at = now()
             where id = $1 and board_id = $2 and archived_at is null",
        )
        .bind(list_id)
        .bind(board_id)
        .bind(limit)
        .execute(&mut *self.tx)
        .await?
        .rows_affected();
        if n == 0 {
            return Err(StoreError::NotFound);
        }
        Ok(())
    }

    /// The next occurrence of a completed repeating card: a copy in the same
    /// list with its dates moved on, which carries the rule forward. Returns
    /// the new card, or `None` when the card no longer repeats.
    pub async fn repeat_card(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
    ) -> Result<Option<Uuid>, StoreError> {
        #[allow(clippy::type_complexity)]
        let row: Option<(
            Uuid,
            String,
            Option<Json<Value>>,
            Option<OffsetDateTime>,
            Option<OffsetDateTime>,
            bool,
        )> = sqlx::query_as(
            "select list_id, title, recurrence, start_at, due_at, due_complete from cards
                 where id = $1 and board_id = $2 and archived_at is null",
        )
        .bind(card_id)
        .bind(board_id)
        .fetch_optional(&mut *self.tx)
        .await?;
        let Some((list, title, Some(rule), start, due, done)) = row else {
            return Ok(None);
        };
        if !done {
            return Ok(None);
        }
        let every = rule
            .0
            .get("every")
            .and_then(Value::as_i64)
            .unwrap_or(1)
            .clamp(1, 365);
        let unit = rule.0.get("unit").and_then(Value::as_str).unwrap_or("week");
        let tz = rule.0.get("timezone").and_then(Value::as_str);
        let copy = self.duplicate_card(board_id, card_id, list, &title).await?;
        self.copy_card_parts(card_id, copy.id, &CopyParts::automatic())
            .await?;
        // Checklist deadlines move on with the card's own dates.
        let items: Vec<(Uuid, OffsetDateTime)> = sqlx::query_as(
            "select id, due_at from checklist_items where card_id = $1 and due_at is not null",
        )
        .bind(copy.id)
        .fetch_all(&mut *self.tx)
        .await?;
        for (item, due) in items {
            sqlx::query("update checklist_items set due_at = $2 where id = $1")
                .bind(item)
                .bind(self.next_occurrence(due, unit, every, tz).await?)
                .execute(&mut *self.tx)
                .await?;
        }
        let new_start = match start {
            Some(t) => Some(self.next_occurrence(t, unit, every, tz).await?),
            None => None,
        };
        let new_due = match due {
            Some(t) => Some(self.next_occurrence(t, unit, every, tz).await?),
            None if new_start.is_none() => Some(
                self.next_occurrence(OffsetDateTime::now_utc(), unit, every, tz)
                    .await?,
            ),
            None => None,
        };
        sqlx::query(
            "update cards set start_at = $2, due_at = $3, due_complete = false, recurrence = $4,
                    start_has_time = (select start_has_time from cards where id = $5),
                    reminder_minutes = (select reminder_minutes from cards where id = $5)
             where id = $1",
        )
        .bind(copy.id)
        .bind(new_start)
        .bind(new_due)
        .bind(&rule)
        .bind(card_id)
        .execute(&mut *self.tx)
        .await?;
        // The finished card stops repeating: only the newest occurrence carries the rule.
        sqlx::query("update cards set recurrence = null where id = $1")
            .bind(card_id)
            .execute(&mut *self.tx)
            .await?;
        self.log(
            board_id,
            Some(copy.id),
            Some(list),
            "card_repeated",
            json!({ "from": title }),
        )
        .await?;
        Ok(Some(copy.id))
    }

    /// Fails unless PostgreSQL knows this IANA time zone.
    pub async fn require_time_zone(&mut self, tz: &str) -> Result<(), StoreError> {
        let known: bool =
            sqlx::query_scalar("select exists (select 1 from pg_timezone_names where name = $1)")
                .bind(tz)
                .fetch_one(&mut *self.tx)
                .await?;
        if known {
            Ok(())
        } else {
            Err(StoreError::Invalid("invalid_time_zone"))
        }
    }

    /// `t` moved on by one period: at the same local time in `tz` when the rule
    /// has a zone (so changing clocks don't shift it), else by exact time.
    async fn next_occurrence(
        &mut self,
        t: OffsetDateTime,
        unit: &str,
        every: i64,
        tz: Option<&str>,
    ) -> Result<OffsetDateTime, StoreError> {
        let Some(tz) = tz else {
            return Ok(add_period(t, unit, every));
        };
        Ok(sqlx::query_scalar(
            "select ((($1::timestamptz at time zone $2) + make_interval(
                        months => case when $3 = 'month' then $4::int else 0 end,
                        weeks => case when $3 = 'week' then $4::int else 0 end,
                        days => case when $3 = 'day' then $4::int else 0 end)) at time zone $2)",
        )
        .bind(t)
        .bind(tz)
        .bind(unit)
        .bind(every as i32)
        .fetch_one(&mut *self.tx)
        .await?)
    }

    /// Copies the chosen parts of a card to another one of the same board. The
    /// card's own dates and its stored files are the caller's to copy.
    pub async fn copy_card_parts(
        &mut self,
        from: Uuid,
        to: Uuid,
        parts: &CopyParts,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "update cards t set priority = case when $3 then s.priority else t.priority end,
                    estimate_minutes = case when $4 then s.estimate_minutes end,
                    location_name = case when $4 then s.location_name end,
                    location_lat = case when $4 then s.location_lat end,
                    location_lng = case when $4 then s.location_lng end
             from cards s where s.id = $1 and t.id = $2",
        )
        .bind(from)
        .bind(to)
        .bind(parts.priority)
        .bind(parts.fields)
        .execute(&mut *self.tx)
        .await?;
        sqlx::query(
            "insert into card_labels (card_id, label_id, workspace_id)
             select $2, cl.label_id, cl.workspace_id from card_labels cl where cl.card_id = $1 and $3 on conflict do nothing",
        )
        .bind(from)
        .bind(to)
        .bind(parts.labels)
        .execute(&mut *self.tx)
        .await?;
        sqlx::query(
            "insert into card_field_values (card_id, field_id, board_id, workspace_id, value)
             select $2, v.field_id, v.board_id, v.workspace_id, v.value from card_field_values v
             join cards t on t.id = $2 and t.board_id = v.board_id
             where v.card_id = $1 and $3
             on conflict (card_id, field_id) do update set value = excluded.value",
        )
        .bind(from)
        .bind(to)
        .bind(parts.fields)
        .execute(&mut *self.tx)
        .await?;
        let lists: Vec<(Uuid, String, String)> = sqlx::query_as(
            "select id, title, position from checklists where card_id = $1 and $2 order by position",
        )
        .bind(from)
        .bind(parts.checklists)
        .fetch_all(&mut *self.tx)
        .await?;
        for (old, title, position) in lists {
            let id = Uuid::now_v7();
            sqlx::query(
                "insert into checklists (id, card_id, workspace_id, title, position) values ($1, $2, $3, $4, $5)",
            )
            .bind(id)
            .bind(to)
            .bind(self.workspace_id)
            .bind(&title)
            .bind(&position)
            .execute(&mut *self.tx)
            .await?;
            sqlx::query(
                "insert into checklist_items (id, checklist_id, card_id, workspace_id, text, position, done, done_by, done_at,
                                              due_at, reminder_minutes, assignee_id)
                 select gen_random_uuid(), $2, $3, i.workspace_id, i.text, i.position,
                        i.done and $5, case when $5 then i.done_by end, case when $5 then i.done_at end,
                        case when $6 then i.due_at end, case when $6 then i.reminder_minutes end,
                        case when $4 and tc_user_can_view_board(i.assignee_id, t.board_id) then i.assignee_id end
                 from checklist_items i join cards t on t.id = $3
                 where i.checklist_id = $1",
            )
            .bind(old)
            .bind(id)
            .bind(to)
            .bind(parts.assignees)
            .bind(parts.progress)
            .bind(parts.dates)
            .execute(&mut *self.tx)
            .await?;
        }
        if parts.assignees {
            sqlx::query(
                "insert into card_assignees (card_id, user_id, workspace_id, assigned_by)
                 select $2, a.user_id, a.workspace_id, $3 from card_assignees a
                 join cards t on t.id = $2
                 where a.card_id = $1 and tc_user_can_view_board(a.user_id, t.board_id)
                 on conflict do nothing",
            )
            .bind(from)
            .bind(to)
            .bind(self.user_id)
            .execute(&mut *self.tx)
            .await?;
        }
        if parts.attachments {
            sqlx::query(
                "insert into attachments (id, card_id, workspace_id, kind, name, url, uploader_id)
                 select gen_random_uuid(), $2, workspace_id, 'link', name, url, $3 from attachments
                 where card_id = $1 and kind = 'link'",
            )
            .bind(from)
            .bind(to)
            .bind(self.user_id)
            .execute(&mut *self.tx)
            .await?;
        }
        Ok(())
    }
}

/// `t` moved on by `every` days, weeks or months (month ends are kept in range).
pub fn add_period(t: OffsetDateTime, unit: &str, every: i64) -> OffsetDateTime {
    match unit {
        "day" => t + time::Duration::days(every),
        "month" => {
            let date = t.date();
            let total = date.year() as i64 * 12 + (date.month() as i64 - 1) + every;
            let year = (total / 12) as i32;
            let month =
                time::Month::try_from((total % 12 + 1) as u8).unwrap_or(time::Month::January);
            let last = month.length(year);
            let day = date.day().min(last);
            match time::Date::from_calendar_date(year, month, day) {
                Ok(d) => t.replace_date(d),
                Err(_) => t,
            }
        }
        _ => t + time::Duration::weeks(every),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn opts() -> Vec<FieldOption> {
        vec![FieldOption {
            id: "a".into(),
            label: "Alpha".into(),
            color: "green".into(),
        }]
    }

    #[test]
    fn values_are_normalised_per_kind() {
        assert_eq!(
            field_value("text", &[], &json!("  hi ")).unwrap(),
            Some(json!("hi"))
        );
        assert_eq!(field_value("text", &[], &json!("")).unwrap(), None);
        assert_eq!(
            field_value("number", &[], &json!("4.5")).unwrap(),
            Some(json!(4.5))
        );
        assert!(field_value("number", &[], &json!("x")).is_err());
        assert_eq!(field_value("checkbox", &[], &json!(false)).unwrap(), None);
        assert_eq!(
            field_value("dropdown", &opts(), &json!("a")).unwrap(),
            Some(json!("a"))
        );
        assert!(field_value("dropdown", &opts(), &json!("zzz")).is_err());
        assert!(field_value("date", &[], &json!("2027-02-30")).is_err());
        assert_eq!(
            field_value("date", &[], &json!("2027-02-03")).unwrap(),
            Some(json!("2027-02-03"))
        );
        assert!(field_value("link", &[], &json!("javascript:alert(1)")).is_err());
        assert_eq!(value_text("dropdown", &opts(), &json!("a")), "Alpha");
        assert_eq!(value_text("number", &[], &json!(3.0)), "3");
    }

    #[test]
    fn options_are_checked() {
        assert!(field_options(&[FieldOption {
            id: "a".into(),
            label: "".into(),
            color: "green".into()
        }])
        .is_err());
        assert!(field_options(&[FieldOption {
            id: "a".into(),
            label: "x".into(),
            color: "nope".into()
        }])
        .is_err());
        let dup = vec![opts()[0].clone(), opts()[0].clone()];
        assert!(field_options(&dup).is_err());
    }

    #[test]
    fn periods_roll_over_month_ends() {
        let t = time::macros::datetime!(2027-01-31 09:00 UTC);
        assert_eq!(
            add_period(t, "month", 1).date(),
            time::macros::date!(2027 - 02 - 28)
        );
        assert_eq!(
            add_period(t, "week", 2).date(),
            time::macros::date!(2027 - 02 - 14)
        );
        assert_eq!(
            add_period(t, "day", 1).date(),
            time::macros::date!(2027 - 02 - 01)
        );
        assert!(recurrence(&json!({"unit": "year", "every": 1})).is_err());
    }
}
