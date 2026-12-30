//! v0.3.0: the no-code automation engine (store side).
//!
//! An automation has a *kind* (rule, scheduled, due date, card button, board
//! button), a trigger, AND/OR conditions and one or more actions. Everything
//! is data (JSON checked against the types below); nothing a person writes is
//! ever executed as code. Text may contain a few safe variables such as
//! `{card.title}` that are replaced literally.
//!
//! Runs always happen inside a workspace transaction of the person the
//! automation runs as (its author, or the person who pressed a button), so
//! row-level security and board permissions apply exactly as for that person.
//! The server's scheduler (tc-http) decides *when* to run; this module decides
//! *what* happens, records the run, and marks every change it makes with the
//! automation (activities.automation_id) so history shows who did what.

use crate::collab::CardDates;
use crate::fields::{options_of, value_text};
use crate::list_ops::SortBy;
use crate::{StoreError, WorkspaceTx};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::types::Json;
use sqlx::FromRow;
use std::collections::HashMap;
use tc_core::validation;
use time::OffsetDateTime;
use uuid::Uuid;

/// Automations that trigger each other stop after this many links.
pub const MAX_DEPTH: i32 = 5;
pub const MAX_ACTIONS: usize = 20;
pub const MAX_CONDITIONS: usize = 20;
pub const MAX_AUTOMATIONS_PER_BOARD: i64 = 100;
pub const KINDS: &[&str] = &[
    "rule",
    "scheduled",
    "due_date",
    "card_button",
    "board_button",
];

/// Resource limits of one run (configurable by the server).
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// Most cards one run changes.
    pub max_cards: usize,
    /// Most runs of one automation per hour.
    pub runs_per_hour: i64,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            max_cards: 200,
            runs_per_hour: 500,
        }
    }
}

// ------------------------------------------------------------------- types

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Change {
    Added,
    Removed,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Trigger {
    CardCreated {
        #[serde(default)]
        list_id: Option<Uuid>,
    },
    ListCreated {},
    CardMoved {
        #[serde(default)]
        to_list_id: Option<Uuid>,
    },
    Assignment {
        change: Change,
        #[serde(default)]
        user_id: Option<Uuid>,
    },
    Label {
        change: Change,
        #[serde(default)]
        label_id: Option<Uuid>,
    },
    PriorityChanged {
        #[serde(default)]
        to: Option<i16>,
    },
    FieldChanged {
        #[serde(default)]
        field_id: Option<Uuid>,
    },
    ChecklistCompleted {},
    /// One item, not the whole checklist.
    ItemAssigned {
        #[serde(default)]
        user_id: Option<Uuid>,
    },
    ItemCompleted {},
    /// Watched by the scheduler: nothing happens on the board when time passes.
    ItemOverdue {},
    DueDateSet {},
    Completion {
        done: bool,
    },
    CommentAdded {
        #[serde(default)]
        contains: Option<String>,
    },
    /// Scheduled automations (the schedule is stored separately).
    Schedule {},
    /// Due-date automations: minutes relative to the due date (negative = before).
    DueDate {
        offset_minutes: i64,
    },
    Button {
        #[serde(default)]
        icon: Option<String>,
    },
}

impl Trigger {
    /// Activity kinds a rule listens to.
    pub fn events(&self) -> Vec<&'static str> {
        match self {
            Trigger::CardCreated { .. } => vec!["card_created"],
            Trigger::ListCreated {} => vec!["list_created"],
            Trigger::CardMoved { .. } => vec!["card_moved"],
            Trigger::Assignment {
                change: Change::Added,
                ..
            } => vec!["member_assigned"],
            Trigger::Assignment {
                change: Change::Removed,
                ..
            } => vec!["member_unassigned"],
            Trigger::Label {
                change: Change::Added,
                ..
            } => vec!["label_added"],
            Trigger::Label {
                change: Change::Removed,
                ..
            } => vec!["label_removed"],
            Trigger::PriorityChanged { .. } => vec!["priority_changed"],
            Trigger::FieldChanged { .. } => vec!["field_changed"],
            Trigger::ChecklistCompleted {} | Trigger::ItemCompleted {} => {
                vec!["checklist_item_completed"]
            }
            Trigger::ItemAssigned { .. } => vec!["checklist_item_assigned"],
            Trigger::DueDateSet {} => vec!["dates_changed"],
            Trigger::Completion { done: true } => vec!["card_completed"],
            Trigger::Completion { done: false } => vec!["card_reopened"],
            Trigger::CommentAdded { .. } => vec!["comment_added"],
            Trigger::Schedule {}
            | Trigger::DueDate { .. }
            | Trigger::Button { .. }
            | Trigger::ItemOverdue {} => vec![],
        }
    }

    fn fits(&self, kind: &str) -> bool {
        match self {
            Trigger::Schedule {} => kind == "scheduled",
            Trigger::DueDate { .. } => kind == "due_date",
            Trigger::Button { .. } => kind == "card_button" || kind == "board_button",
            _ => kind == "rule",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum Op {
    #[default]
    And,
    Or,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct Conditions {
    #[serde(default)]
    pub op: Op,
    #[serde(default)]
    pub items: Vec<Condition>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Condition {
    Group {
        #[serde(default)]
        op: Op,
        #[serde(default)]
        items: Vec<Condition>,
    },
    InList {
        list_ids: Vec<Uuid>,
    },
    NotInList {
        list_ids: Vec<Uuid>,
    },
    /// Assigned to this person (or to anyone, without `user_id`).
    HasMember {
        #[serde(default)]
        user_id: Option<Uuid>,
    },
    NoMembers {},
    HasLabel {
        label_id: Uuid,
    },
    NotLabel {
        label_id: Uuid,
    },
    Priority {
        cmp: String,
        value: i16,
    },
    /// overdue, due_today, due_week, set, none
    Due {
        state: String,
    },
    Completed {
        value: bool,
    },
    /// Title or description contains the text (any case).
    Keyword {
        text: String,
    },
    /// eq, neq, contains, gt, lt, set, unset
    Field {
        field_id: Uuid,
        op: String,
        #[serde(default)]
        value: Option<Value>,
    },
}

/// A person an action refers to.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Who {
    /// The person the automation runs as.
    Me,
    /// The person in the triggering change (e.g. who was assigned).
    TriggerMember,
    User(Uuid),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Action {
    CreateCard {
        list_id: Uuid,
        #[serde(default)]
        title: String,
        /// A card template (stored id or starter id): recurring tasks.
        #[serde(default)]
        template_id: Option<String>,
    },
    CopyCard {
        list_id: Uuid,
    },
    MoveCard {
        list_id: Uuid,
        #[serde(default)]
        top: bool,
    },
    RenameCard {
        title: String,
    },
    AppendDescription {
        text: String,
    },
    ArchiveCard {},
    Assign {
        who: Who,
    },
    Unassign {
        /// `None` removes everyone.
        #[serde(default)]
        who: Option<Who>,
    },
    AddLabel {
        label_id: Uuid,
    },
    RemoveLabel {
        /// `None` removes every label.
        #[serde(default)]
        label_id: Option<Uuid>,
    },
    SetPriority {
        priority: i16,
    },
    SetField {
        field_id: Uuid,
        #[serde(default)]
        value: Value,
    },
    /// `which`: due or start; `mode`: relative (days from today, at `hour`),
    /// shift (move by days) or clear.
    SetDate {
        which: String,
        mode: String,
        #[serde(default)]
        days: i64,
        #[serde(default)]
        hour: Option<u8>,
    },
    AddChecklist {
        title: String,
        #[serde(default)]
        items: Vec<String>,
    },
    CheckItems {
        done: bool,
    },
    Complete {
        done: bool,
    },
    Comment {
        text: String,
    },
    /// `to`: assignees, watchers, board, me.
    Notify {
        to: String,
        text: String,
    },
    SortList {
        list_id: Uuid,
        by: String,
    },
    /// A board summary sent as a notification (`to`: me or board).
    Report {
        to: String,
    },
}

impl Action {
    /// Board-level actions run once per run; the others once per matching card.
    pub fn board_level(&self) -> bool {
        matches!(
            self,
            Action::CreateCard { .. } | Action::SortList { .. } | Action::Report { .. }
        )
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Schedule {
    /// daily, weekdays, weekly, monthly
    pub freq: String,
    /// HH:MM
    pub time: String,
    #[serde(default)]
    pub weekdays: Vec<u8>,
    #[serde(default)]
    pub day: Option<u8>,
    pub tz: String,
}

/// An automation as sent by the builder.
#[derive(Debug, Clone, Deserialize)]
pub struct AutomationInput {
    pub name: String,
    pub kind: String,
    #[serde(default)]
    pub enabled: Option<bool>,
    pub trigger: Trigger,
    #[serde(default)]
    pub conditions: Conditions,
    pub actions: Vec<Action>,
    #[serde(default)]
    pub schedule: Option<Schedule>,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct AutomationRow {
    pub id: Uuid,
    pub board_id: Uuid,
    pub name: String,
    pub kind: String,
    pub enabled: bool,
    pub trigger: Json<Value>,
    pub conditions: Json<Value>,
    pub actions: Json<Value>,
    pub schedule: Option<Json<Value>>,
    #[serde(with = "time::serde::rfc3339::option")]
    pub next_run_at: Option<OffsetDateTime>,
    #[serde(with = "time::serde::rfc3339::option")]
    pub last_run_at: Option<OffsetDateTime>,
    pub created_by: Uuid,
    pub creator_name: Option<String>,
    pub runs_week: i64,
    pub failures_week: i64,
    pub last_status: Option<String>,
    pub version: i32,
    #[serde(with = "time::serde::rfc3339")]
    pub updated_at: OffsetDateTime,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct RunRow {
    pub id: Uuid,
    pub automation_id: Uuid,
    pub automation_name: Option<String>,
    pub status: String,
    pub reason: String,
    pub card_id: Option<Uuid>,
    pub card_title: Option<String>,
    pub run_by_name: Option<String>,
    pub message: String,
    pub details: Json<Value>,
    #[serde(with = "time::serde::rfc3339")]
    pub started_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub finished_at: OffsetDateTime,
}

/// Why and how an automation is run.
#[derive(Debug, Clone)]
pub struct RunRequest {
    pub automation_id: Uuid,
    /// event, schedule, due, button, manual, test
    pub reason: String,
    pub card_id: Option<Uuid>,
    pub activity_id: Option<Uuid>,
    /// The checklist item it is about, when the scheduler found one.
    pub item_id: Option<Uuid>,
    pub depth: i32,
    pub dry_run: bool,
    pub started_at: OffsetDateTime,
    pub limits: Limits,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct RunOutcome {
    /// success, skipped, test
    pub status: String,
    pub message: String,
    pub cards: usize,
    pub steps: Vec<String>,
    pub created_cards: Vec<Uuid>,
    /// Whether this outcome was written to the run history.
    pub recorded: bool,
    #[serde(skip)]
    pub board_id: Uuid,
}

#[derive(Debug, Clone, Serialize)]
pub struct Suggestion {
    pub key: String,
    pub title: String,
    pub reason: String,
    pub draft: Value,
}

// --------------------------------------------------------- validation

fn count_conditions(items: &[Condition], depth: usize) -> Result<usize, StoreError> {
    if depth > 3 {
        return Err(StoreError::Invalid("conditions_too_deep"));
    }
    let mut n = 0;
    for c in items {
        n += match c {
            Condition::Group { items, .. } => count_conditions(items, depth + 1)?,
            _ => 1,
        };
    }
    Ok(n)
}

pub fn check_schedule(s: &Schedule) -> Result<(), StoreError> {
    let bad = StoreError::Invalid("invalid_schedule");
    if !["daily", "weekdays", "weekly", "monthly"].contains(&s.freq.as_str()) {
        return Err(bad);
    }
    let fmt = time::macros::format_description!("[hour]:[minute]");
    if time::Time::parse(&s.time, &fmt).is_err() {
        return Err(StoreError::Invalid("invalid_schedule"));
    }
    if s.freq == "weekly"
        && (s.weekdays.is_empty() || s.weekdays.iter().any(|d| !(1..=7).contains(d)))
    {
        return Err(StoreError::Invalid("invalid_schedule"));
    }
    if s.freq == "monthly" && !s.day.is_some_and(|d| (1..=31).contains(&d)) {
        return Err(StoreError::Invalid("invalid_schedule"));
    }
    if s.tz.is_empty()
        || s.tz.len() > 64
        || !s
            .tz
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/_+-".contains(&b))
    {
        return Err(StoreError::Invalid("invalid_time_zone"));
    }
    Ok(())
}

/// Checks the shape of an automation (references are checked against the
/// board by [`WorkspaceTx::check_references`]).
pub fn check_input(input: &AutomationInput) -> Result<(), StoreError> {
    let name = input.name.trim();
    if name.is_empty() || name.chars().count() > 100 {
        return Err(StoreError::Invalid("invalid_automation_name"));
    }
    if !KINDS.contains(&input.kind.as_str()) || !input.trigger.fits(&input.kind) {
        return Err(StoreError::Invalid("invalid_trigger"));
    }
    if input.actions.is_empty() || input.actions.len() > MAX_ACTIONS {
        return Err(StoreError::Invalid("invalid_actions"));
    }
    if count_conditions(&input.conditions.items, 1)? > MAX_CONDITIONS {
        return Err(StoreError::Invalid("too_many_conditions"));
    }
    if input.kind == "scheduled" {
        check_schedule(
            input
                .schedule
                .as_ref()
                .ok_or(StoreError::Invalid("invalid_schedule"))?,
        )?;
    }
    if let Trigger::DueDate { offset_minutes } = input.trigger {
        if offset_minutes.abs() > 60 * 24 * 60 {
            return Err(StoreError::Invalid("invalid_trigger"));
        }
    }
    // Board-only automations (no card in context) can't run card actions on
    // "the card"; they run them on every matching card instead, which is fine.
    // Rules about lists have no card at all.
    if matches!(input.trigger, Trigger::ListCreated {})
        && input.actions.iter().any(|a| !a.board_level())
    {
        return Err(StoreError::Invalid("card_action_without_card"));
    }
    for a in &input.actions {
        let text_ok = |s: &str, max: usize| s.chars().count() <= max;
        let ok = match a {
            Action::CreateCard {
                title, template_id, ..
            } => text_ok(title, 512) && (template_id.is_some() || !title.trim().is_empty()),
            Action::RenameCard { title } => !title.trim().is_empty() && text_ok(title, 512),
            Action::AppendDescription { text } => !text.trim().is_empty() && text_ok(text, 2000),
            Action::SetPriority { priority } => (0..=4).contains(priority),
            Action::SetDate {
                which,
                mode,
                days,
                hour,
            } => {
                ["due", "start"].contains(&which.as_str())
                    && ["relative", "shift", "clear"].contains(&mode.as_str())
                    && days.abs() <= 3650
                    && hour.is_none_or_hour()
            }
            Action::AddChecklist { title, items } => {
                validation::checklist_title(title).is_ok()
                    && items.len() <= 50
                    && items.iter().all(|i| validation::checklist_item(i).is_ok())
            }
            Action::Comment { text } => !text.trim().is_empty() && text_ok(text, 2000),
            Action::Notify { to, text } => {
                ["assignees", "watchers", "board", "me"].contains(&to.as_str())
                    && !text.trim().is_empty()
                    && text_ok(text, 300)
            }
            Action::SortList { by, .. } => SortBy::parse(by).is_some(),
            Action::Report { to } => ["me", "board"].contains(&to.as_str()),
            _ => true,
        };
        if !ok {
            return Err(StoreError::Invalid("invalid_action"));
        }
    }
    Ok(())
}

trait HourCheck {
    fn is_none_or_hour(&self) -> bool;
}

impl HourCheck for Option<u8> {
    fn is_none_or_hour(&self) -> bool {
        self.map(|h| h < 24).unwrap_or(true)
    }
}

/// Replaces the safe variables in `text` (anything else stays as typed). One
/// pass: a value that itself looks like a variable is never replaced again.
pub fn fill(text: &str, vars: &HashMap<&str, String>) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(open) = rest.find('{') {
        out.push_str(&rest[..open]);
        rest = &rest[open..];
        let value = rest
            .find('}')
            .and_then(|close| vars.get(&rest[1..close]).map(|v| (close, v)));
        match value {
            Some((close, v)) => {
                out.push_str(v);
                rest = &rest[close + 1..];
            }
            None => {
                out.push('{');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// The checklist item a run is about, for its variables.
#[derive(Debug, Clone, Default, FromRow)]
struct ItemFacts {
    checklist: String,
    text: String,
    assignee_id: Option<Uuid>,
    assignee: Option<String>,
    due: Option<String>,
    overdue: bool,
}

// ------------------------------------------------------- card facts

#[derive(Debug, Clone)]
struct Facts {
    list_id: Uuid,
    list_title: String,
    title: String,
    description: String,
    priority: i16,
    due_at: Option<OffsetDateTime>,
    start_at: Option<OffsetDateTime>,
    due_complete: bool,
    reminder: Option<i32>,
    archived: bool,
    assignees: Vec<Uuid>,
    labels: Vec<Uuid>,
    fields: HashMap<Uuid, Value>,
}

struct FieldInfo {
    kind: String,
    options: Vec<crate::fields::FieldOption>,
}

fn field_matches(
    info: Option<&FieldInfo>,
    value: Option<&Value>,
    op: &str,
    want: Option<&Value>,
) -> bool {
    match op {
        "set" => value.is_some(),
        "unset" => value.is_none(),
        _ => {
            let Some(v) = value else { return op == "neq" };
            let kind = info.map(|i| i.kind.as_str()).unwrap_or("text");
            match op {
                "eq" | "neq" => {
                    let same = match (v, want) {
                        (Value::Number(a), Some(b)) => {
                            b.as_f64()
                                .or_else(|| b.as_str().and_then(|s| s.parse().ok()))
                                == a.as_f64()
                        }
                        (Value::String(a), Some(Value::String(b))) => a.eq_ignore_ascii_case(b),
                        (Value::Bool(a), Some(Value::Bool(b))) => a == b,
                        _ => false,
                    };
                    (op == "eq") == same
                }
                "contains" => {
                    let text = info
                        .map(|i| value_text(kind, &i.options, v))
                        .unwrap_or_else(|| v.to_string());
                    want.and_then(Value::as_str)
                        .is_some_and(|w| text.to_lowercase().contains(&w.to_lowercase()))
                }
                "gt" | "lt" => {
                    let ord = match (v, want) {
                        (Value::Number(a), Some(b)) => a
                            .as_f64()
                            .zip(
                                b.as_f64()
                                    .or_else(|| b.as_str().and_then(|s| s.parse().ok())),
                            )
                            .and_then(|(a, b)| a.partial_cmp(&b)),
                        (Value::String(a), Some(Value::String(b))) => {
                            Some(a.as_str().cmp(b.as_str()))
                        }
                        _ => None,
                    };
                    match ord {
                        Some(std::cmp::Ordering::Greater) => op == "gt",
                        Some(std::cmp::Ordering::Less) => op == "lt",
                        _ => false,
                    }
                }
                _ => false,
            }
        }
    }
}

fn holds(c: &Condition, f: &Facts, fields: &HashMap<Uuid, FieldInfo>, now: OffsetDateTime) -> bool {
    match c {
        Condition::Group { op, items } => group_holds(*op, items, f, fields, now),
        Condition::InList { list_ids } => list_ids.contains(&f.list_id),
        Condition::NotInList { list_ids } => !list_ids.contains(&f.list_id),
        Condition::HasMember { user_id: Some(u) } => f.assignees.contains(u),
        Condition::HasMember { user_id: None } => !f.assignees.is_empty(),
        Condition::NoMembers {} => f.assignees.is_empty(),
        Condition::HasLabel { label_id } => f.labels.contains(label_id),
        Condition::NotLabel { label_id } => !f.labels.contains(label_id),
        Condition::Priority { cmp, value } => match cmp.as_str() {
            "gte" => f.priority >= *value,
            "lte" => f.priority <= *value,
            _ => f.priority == *value,
        },
        Condition::Due { state } => match (state.as_str(), f.due_at) {
            ("none", d) => d.is_none(),
            ("set", d) => d.is_some(),
            ("overdue", Some(d)) => d < now && !f.due_complete,
            ("due_today", Some(d)) => d.date() == now.date(),
            ("due_week", Some(d)) => d >= now && d <= now + time::Duration::days(7),
            _ => false,
        },
        Condition::Completed { value } => f.due_complete == *value,
        Condition::Keyword { text } => {
            let t = text.to_lowercase();
            !t.is_empty()
                && (f.title.to_lowercase().contains(&t)
                    || f.description.to_lowercase().contains(&t))
        }
        Condition::Field {
            field_id,
            op,
            value,
        } => field_matches(
            fields.get(field_id),
            f.fields.get(field_id),
            op,
            value.as_ref(),
        ),
    }
}

fn group_holds(
    op: Op,
    items: &[Condition],
    f: &Facts,
    fields: &HashMap<Uuid, FieldInfo>,
    now: OffsetDateTime,
) -> bool {
    if items.is_empty() {
        return true;
    }
    match op {
        Op::And => items.iter().all(|c| holds(c, f, fields, now)),
        Op::Or => items.iter().any(|c| holds(c, f, fields, now)),
    }
}

const AUTOMATION_COLUMNS: &str = "a.id, a.board_id, a.name, a.kind, a.enabled, a.trigger, a.conditions, a.actions, a.schedule,
     a.next_run_at, a.last_run_at, a.created_by, u.display_name as creator_name,
     (select count(*) from automation_runs r where r.automation_id = a.id and r.started_at > now() - interval '7 days'
        and r.status = 'success') as runs_week,
     (select count(*) from automation_runs r where r.automation_id = a.id and r.started_at > now() - interval '7 days'
        and r.status = 'failed') as failures_week,
     (select r.status from automation_runs r where r.automation_id = a.id and r.status <> 'test'
        order by r.started_at desc limit 1) as last_status,
     a.version, a.updated_at";

impl WorkspaceTx {
    // ------------------------------------------------------------- CRUD

    pub async fn automations(&mut self, board_id: Uuid) -> Result<Vec<AutomationRow>, StoreError> {
        Ok(sqlx::query_as::<_, AutomationRow>(&format!(
            "select {AUTOMATION_COLUMNS} from automations a left join users u on u.id = a.created_by
             where a.board_id = $1 and a.workspace_id = $2 order by a.kind, lower(a.name), a.id"
        ))
        .bind(board_id)
        .bind(self.workspace_id)
        .fetch_all(&mut *self.tx)
        .await?)
    }

    pub async fn automation(
        &mut self,
        board_id: Uuid,
        id: Uuid,
    ) -> Result<AutomationRow, StoreError> {
        sqlx::query_as::<_, AutomationRow>(&format!(
            "select {AUTOMATION_COLUMNS} from automations a left join users u on u.id = a.created_by
             where a.id = $1 and a.board_id = $2 and a.workspace_id = $3"
        ))
        .bind(id)
        .bind(board_id)
        .bind(self.workspace_id)
        .fetch_optional(&mut *self.tx)
        .await?
        .ok_or(StoreError::NotFound)
    }

    /// Every list, label, field, person and template an automation names must
    /// belong to this board (people: able to see it).
    async fn check_references(
        &mut self,
        board_id: Uuid,
        input: &AutomationInput,
    ) -> Result<(), StoreError> {
        let mut lists = Vec::new();
        let mut labels = Vec::new();
        let mut fields = Vec::new();
        let mut people = Vec::new();
        let mut templates = Vec::new();
        fn walk(
            c: &[Condition],
            lists: &mut Vec<Uuid>,
            labels: &mut Vec<Uuid>,
            fields: &mut Vec<Uuid>,
            people: &mut Vec<Uuid>,
        ) {
            for c in c {
                match c {
                    Condition::Group { items, .. } => walk(items, lists, labels, fields, people),
                    Condition::InList { list_ids } | Condition::NotInList { list_ids } => {
                        lists.extend(list_ids)
                    }
                    Condition::HasLabel { label_id } | Condition::NotLabel { label_id } => {
                        labels.push(*label_id)
                    }
                    Condition::HasMember { user_id: Some(u) } => people.push(*u),
                    Condition::Field { field_id, .. } => fields.push(*field_id),
                    _ => {}
                }
            }
        }
        walk(
            &input.conditions.items,
            &mut lists,
            &mut labels,
            &mut fields,
            &mut people,
        );
        match &input.trigger {
            Trigger::CardCreated { list_id: Some(l) }
            | Trigger::CardMoved {
                to_list_id: Some(l),
            } => lists.push(*l),
            Trigger::Assignment {
                user_id: Some(u), ..
            }
            | Trigger::ItemAssigned { user_id: Some(u) } => people.push(*u),
            Trigger::Label {
                label_id: Some(l), ..
            } => labels.push(*l),
            Trigger::FieldChanged { field_id: Some(f) } => fields.push(*f),
            _ => {}
        }
        for a in &input.actions {
            match a {
                Action::CreateCard {
                    list_id,
                    template_id,
                    ..
                } => {
                    lists.push(*list_id);
                    if let Some(t) = template_id {
                        templates.push(t.clone());
                    }
                }
                Action::CopyCard { list_id }
                | Action::MoveCard { list_id, .. }
                | Action::SortList { list_id, .. } => lists.push(*list_id),
                Action::AddLabel { label_id }
                | Action::RemoveLabel {
                    label_id: Some(label_id),
                } => labels.push(*label_id),
                Action::Assign { who: Who::User(u) }
                | Action::Unassign {
                    who: Some(Who::User(u)),
                } => people.push(*u),
                Action::SetField { field_id, .. } => fields.push(*field_id),
                _ => {}
            }
        }
        let missing = |table: &str| {
            format!("select count(distinct x) from unnest($1::uuid[]) x where not exists (select 1 from {table} t where t.id = x and t.board_id = $2)")
        };
        for (ids, table, code) in [
            (&lists, "lists", "unknown_list"),
            (&labels, "labels", "unknown_label"),
            (&fields, "custom_fields", "unknown_field"),
        ] {
            let n: i64 = sqlx::query_scalar(&missing(table))
                .bind(ids)
                .bind(board_id)
                .fetch_one(&mut *self.tx)
                .await?;
            if n > 0 {
                return Err(StoreError::Invalid(code));
            }
        }
        for p in &people {
            let ok: bool = sqlx::query_scalar("select tc_user_can_view_board($1, $2)")
                .bind(p)
                .bind(board_id)
                .fetch_one(&mut *self.tx)
                .await?;
            if !ok {
                return Err(StoreError::Invalid("unknown_person"));
            }
        }
        for t in &templates {
            if self.card_template_payload(t).await?.is_none() {
                return Err(StoreError::Invalid("unknown_template"));
            }
        }
        if let Some(s) = &input.schedule {
            let ok: Option<bool> = sqlx::query_scalar(
                "select exists (select 1 from pg_timezone_names where name = $1)",
            )
            .bind(&s.tz)
            .fetch_optional(&mut *self.tx)
            .await?;
            if ok != Some(true) {
                return Err(StoreError::Invalid("invalid_time_zone"));
            }
        }
        Ok(())
    }

    async fn card_template_payload(
        &mut self,
        id: &str,
    ) -> Result<Option<crate::templates::TemplateCard>, StoreError> {
        let payload = if let Ok(uuid) = id.parse::<Uuid>() {
            sqlx::query_scalar::<_, Json<Value>>(
                "select payload from templates where id = $1 and kind = 'card'",
            )
            .bind(uuid)
            .fetch_optional(&mut *self.tx)
            .await?
            .map(|j| j.0)
        } else {
            crate::templates::starter_templates()
                .into_iter()
                .find(|t| t.id == id && t.kind == "card")
                .map(|t| t.payload)
        };
        Ok(payload.and_then(|p| serde_json::from_value(p).ok()))
    }

    pub async fn save_automation(
        &mut self,
        board_id: Uuid,
        id: Option<Uuid>,
        input: &AutomationInput,
    ) -> Result<AutomationRow, StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        check_input(input)?;
        self.check_references(board_id, input).await?;
        let events: Vec<&str> = input.trigger.events();
        let schedule = input
            .schedule
            .as_ref()
            .filter(|_| input.kind == "scheduled")
            .map(|s| json!(s));
        let name = input.name.trim();
        let id = match id {
            None => {
                let count: i64 =
                    sqlx::query_scalar("select count(*) from automations where board_id = $1")
                        .bind(board_id)
                        .fetch_one(&mut *self.tx)
                        .await?;
                if count >= MAX_AUTOMATIONS_PER_BOARD {
                    return Err(StoreError::Conflict("too_many_automations"));
                }
                let id = Uuid::now_v7();
                sqlx::query(
                    "insert into automations (id, workspace_id, board_id, name, kind, enabled, trigger, conditions, actions,
                                              events, schedule, next_run_at, created_by, updated_by)
                     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11,
                             case when $11::jsonb is null then null else tc_next_run($11, now()) end, $12, $12)",
                )
                .bind(id)
                .bind(self.workspace_id)
                .bind(board_id)
                .bind(name)
                .bind(&input.kind)
                .bind(input.enabled.unwrap_or(true))
                .bind(Json(json!(input.trigger)))
                .bind(Json(json!(input.conditions)))
                .bind(Json(json!(input.actions)))
                .bind(&events)
                .bind(schedule.map(Json))
                .bind(self.user_id)
                .execute(&mut *self.tx)
                .await?;
                id
            }
            Some(id) => {
                // Whoever saves an automation becomes the person it runs as.
                let n = sqlx::query(
                    "update automations set name = $3, kind = $4, enabled = coalesce($5, enabled), trigger = $6,
                            conditions = $7, actions = $8, events = $9, schedule = $10,
                            next_run_at = case when $10::jsonb is null then null else tc_next_run($10, now()) end,
                            created_by = $11, updated_by = $11, updated_at = now(), version = version + 1
                     where id = $1 and board_id = $2",
                )
                .bind(id)
                .bind(board_id)
                .bind(name)
                .bind(&input.kind)
                .bind(input.enabled)
                .bind(Json(json!(input.trigger)))
                .bind(Json(json!(input.conditions)))
                .bind(Json(json!(input.actions)))
                .bind(&events)
                .bind(schedule.map(Json))
                .bind(self.user_id)
                .execute(&mut *self.tx)
                .await?
                .rows_affected();
                if n == 0 {
                    return Err(StoreError::NotFound);
                }
                id
            }
        };
        self.automation(board_id, id).await
    }

    /// Holds an automation until this transaction ends and refuses when it was
    /// changed since `version`.
    pub async fn expect_automation(
        &mut self,
        board_id: Uuid,
        id: Uuid,
        version: Option<i32>,
    ) -> Result<(), StoreError> {
        let Some(version) = version else {
            return Ok(());
        };
        let now: i32 = sqlx::query_scalar(
            "select version from automations where id = $1 and board_id = $2 for update",
        )
        .bind(id)
        .bind(board_id)
        .fetch_optional(&mut *self.tx)
        .await?
        .ok_or(StoreError::NotFound)?;
        if now != version {
            return Err(StoreError::Conflict("version_conflict"));
        }
        Ok(())
    }

    pub async fn set_automation_enabled(
        &mut self,
        board_id: Uuid,
        id: Uuid,
        enabled: bool,
    ) -> Result<AutomationRow, StoreError> {
        self.require_writable()?;
        let n = sqlx::query(
            "update automations set enabled = $3, updated_by = $4, updated_at = now(),
                    created_by = case when $3 then $4 else created_by end,
                    next_run_at = case when schedule is null then null else tc_next_run(schedule, now()) end
             where id = $1 and board_id = $2",
        )
        .bind(id)
        .bind(board_id)
        .bind(enabled)
        .bind(self.user_id)
        .execute(&mut *self.tx)
        .await?
        .rows_affected();
        if n == 0 {
            return Err(StoreError::NotFound);
        }
        self.automation(board_id, id).await
    }

    pub async fn delete_automation(&mut self, board_id: Uuid, id: Uuid) -> Result<(), StoreError> {
        self.require_writable()?;
        let n = sqlx::query("delete from automations where id = $1 and board_id = $2")
            .bind(id)
            .bind(board_id)
            .execute(&mut *self.tx)
            .await?
            .rows_affected();
        if n == 0 {
            return Err(StoreError::NotFound);
        }
        Ok(())
    }

    pub async fn duplicate_automation(
        &mut self,
        board_id: Uuid,
        id: Uuid,
    ) -> Result<AutomationRow, StoreError> {
        let a = self.automation(board_id, id).await?;
        let input = AutomationInput {
            name: format!("{} (copy)", a.name).chars().take(100).collect(),
            kind: a.kind.clone(),
            enabled: Some(false),
            trigger: serde_json::from_value(a.trigger.0)
                .map_err(|_| StoreError::Invalid("invalid_trigger"))?,
            conditions: serde_json::from_value(a.conditions.0).unwrap_or_default(),
            actions: serde_json::from_value(a.actions.0)
                .map_err(|_| StoreError::Invalid("invalid_actions"))?,
            schedule: a.schedule.and_then(|s| serde_json::from_value(s.0).ok()),
        };
        self.save_automation(board_id, None, &input).await
    }

    pub async fn automation_runs(
        &mut self,
        board_id: Uuid,
        automation: Option<Uuid>,
        limit: i64,
    ) -> Result<Vec<RunRow>, StoreError> {
        Ok(sqlx::query_as::<_, RunRow>(
            "select r.id, r.automation_id, a.name as automation_name, r.status, r.reason, r.card_id,
                    c.title as card_title, u.display_name as run_by_name, r.message, r.details, r.started_at, r.finished_at
             from automation_runs r
             left join automations a on a.id = r.automation_id
             left join cards c on c.id = r.card_id
             left join users u on u.id = r.run_by
             where r.board_id = $1 and r.workspace_id = $2 and ($3::uuid is null or r.automation_id = $3)
             order by r.started_at desc, r.id desc limit $4",
        )
        .bind(board_id)
        .bind(self.workspace_id)
        .bind(automation)
        .bind(limit.clamp(1, 200))
        .fetch_all(&mut *self.tx)
        .await?)
    }

    /// Records a run that changed nothing (skipped, failed, missed).
    #[allow(clippy::too_many_arguments)]
    pub async fn record_run(
        &mut self,
        board_id: Uuid,
        automation_id: Uuid,
        status: &str,
        reason: &str,
        card_id: Option<Uuid>,
        message: &str,
        details: Value,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "insert into automation_runs (id, workspace_id, board_id, automation_id, status, reason, card_id, run_by, message, details)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
        )
        .bind(Uuid::now_v7())
        .bind(self.workspace_id)
        .bind(board_id)
        .bind(automation_id)
        .bind(status)
        .bind(reason)
        .bind(card_id)
        .bind(self.user_id)
        .bind(message.chars().take(500).collect::<String>())
        .bind(Json(details))
        .execute(&mut *self.tx)
        .await?;
        Ok(())
    }

    // --------------------------------------------------------- scheduling

    /// Moves a scheduled automation to its next slot. Returns the slot that
    /// was due and whether it is recent enough to run (missed for less than
    /// 24 hours; older slots are recorded as missed).
    pub async fn advance_schedule(
        &mut self,
        id: Uuid,
    ) -> Result<Option<(OffsetDateTime, bool, Uuid)>, StoreError> {
        let row: Option<(Option<OffsetDateTime>, Uuid, bool)> = sqlx::query_as(
            "select next_run_at, board_id, next_run_at > now() - interval '24 hours' from automations
             where id = $1 and enabled and kind = 'scheduled' for update",
        )
        .bind(id)
        .fetch_optional(&mut *self.tx)
        .await?;
        let Some((Some(slot), board, recent)) = row else {
            return Ok(None);
        };
        if slot > OffsetDateTime::now_utc() {
            return Ok(None);
        }
        sqlx::query(
            "update automations set next_run_at = tc_next_run(schedule, now()) where id = $1",
        )
        .bind(id)
        .execute(&mut *self.tx)
        .await?;
        Ok(Some((slot, recent, board)))
    }

    /// Queues a run (once per `dedupe` key). Returns whether it was new.
    pub async fn enqueue_run(&mut self, payload: Value, dedupe: &str) -> Result<bool, StoreError> {
        Ok(sqlx::query(
            "insert into jobs (workspace_id, kind, payload, dedupe_key) values ($1, 'automation', $2, $3)
             on conflict (dedupe_key) do nothing",
        )
        .bind(self.workspace_id)
        .bind(Json(payload))
        .bind(dedupe)
        .execute(&mut *self.tx)
        .await?
        .rows_affected()
            == 1)
    }

    /// Cards whose due moment (due date + offset) has just passed, for a
    /// due-date automation: within the last day and after the automation was
    /// made, still on the board.
    pub async fn due_candidates(
        &mut self,
        id: Uuid,
    ) -> Result<Vec<(Uuid, Uuid, OffsetDateTime)>, StoreError> {
        Ok(sqlx::query_as(
            "select c.board_id, c.id, c.due_at from automations a
             join cards c on c.board_id = a.board_id and c.archived_at is null and c.due_at is not null
             join lists l on l.id = c.list_id and l.archived_at is null
             where a.id = $1 and a.enabled and a.kind = 'due_date'
               and c.due_at + make_interval(mins => (a.trigger->>'offset_minutes')::int) <= now()
               and c.due_at + make_interval(mins => (a.trigger->>'offset_minutes')::int) > greatest(now() - interval '1 day', a.created_at)
             limit 500",
        )
        .bind(id)
        .fetch_all(&mut *self.tx)
        .await?)
    }

    /// Checklist items whose deadline has just passed, for a rule that waits for
    /// that: within the last day, after the rule was made and after the
    /// workspace got (or was imported with) this feature. Open items only.
    pub async fn overdue_items(
        &mut self,
        id: Uuid,
    ) -> Result<Vec<(Uuid, Uuid, OffsetDateTime)>, StoreError> {
        Ok(sqlx::query_as(
            "select c.id, i.id, i.due_at from automations a
             join workspaces w on w.id = a.workspace_id
             join cards c on c.board_id = a.board_id and c.archived_at is null
             join lists l on l.id = c.list_id and l.archived_at is null
             join checklist_items i on i.card_id = c.id and not i.done and i.linked_card_id is null
             where a.id = $1 and a.enabled and a.trigger->>'type' = 'item_overdue'
               and i.due_at <= now()
               and i.due_at > greatest(now() - interval '1 day', a.created_at, w.notices_from)
             order by i.due_at limit 500",
        )
        .bind(id)
        .fetch_all(&mut *self.tx)
        .await?)
    }

    async fn item_facts(
        &mut self,
        card_id: Uuid,
        item_id: Option<Uuid>,
        tz: &str,
    ) -> Result<Option<ItemFacts>, StoreError> {
        // Without an item (a test run), the card's first open one is the example.
        Ok(sqlx::query_as::<_, ItemFacts>(
            "select k.title as checklist, i.text, i.assignee_id, u.display_name as assignee,
                    to_char(i.due_at at time zone $3, 'YYYY-MM-DD HH24:MI') as due,
                    coalesce(i.due_at <= now(), false) and not i.done and i.linked_card_id is null as overdue
             from checklist_items i join checklists k on k.id = i.checklist_id
             left join users u on u.id = i.assignee_id
             where i.card_id = $1 and ($2::uuid is null or i.id = $2)
             order by i.done, k.position, i.position limit 1",
        )
        .bind(card_id)
        .bind(item_id)
        .bind(tz)
        .fetch_optional(&mut *self.tx)
        .await?)
    }

    // ------------------------------------------------------------ engine

    async fn facts(&mut self, board_id: Uuid, card_id: Uuid) -> Result<Option<Facts>, StoreError> {
        #[allow(clippy::type_complexity)]
        let row: Option<(
            Uuid,
            String,
            String,
            String,
            i16,
            Option<OffsetDateTime>,
            Option<OffsetDateTime>,
            bool,
            Option<i32>,
            bool,
            Vec<Uuid>,
            Vec<Uuid>,
            Json<Value>,
        )> = sqlx::query_as(
            "select c.list_id, l.title, c.title, c.description, c.priority, c.due_at, c.start_at, c.due_complete,
                    c.reminder_minutes, (c.archived_at is not null or l.archived_at is not null),
                    coalesce((select array_agg(user_id) from card_assignees where card_id = c.id), '{}'),
                    coalesce((select array_agg(label_id) from card_labels where card_id = c.id), '{}'),
                    coalesce((select jsonb_object_agg(field_id, value) from card_field_values where card_id = c.id), '{}')
             from cards c join lists l on l.id = c.list_id
             where c.id = $1 and c.board_id = $2 and c.workspace_id = $3",
        )
        .bind(card_id)
        .bind(board_id)
        .bind(self.workspace_id)
        .fetch_optional(&mut *self.tx)
        .await?;
        Ok(row.map(|r| Facts {
            list_id: r.0,
            list_title: r.1,
            title: r.2,
            description: r.3,
            priority: r.4,
            due_at: r.5,
            start_at: r.6,
            due_complete: r.7,
            reminder: r.8,
            archived: r.9,
            assignees: r.10,
            labels: r.11,
            fields: (r.12)
                .0
                .as_object()
                .map(|m| {
                    m.iter()
                        .filter_map(|(k, v)| k.parse().ok().map(|k| (k, v.clone())))
                        .collect()
                })
                .unwrap_or_default(),
        }))
    }

    async fn field_infos(
        &mut self,
        board_id: Uuid,
    ) -> Result<HashMap<Uuid, FieldInfo>, StoreError> {
        let rows: Vec<(Uuid, String, Json<Value>)> =
            sqlx::query_as("select id, kind, options from custom_fields where board_id = $1")
                .bind(board_id)
                .fetch_all(&mut *self.tx)
                .await?;
        Ok(rows
            .into_iter()
            .map(|(id, kind, o)| {
                (
                    id,
                    FieldInfo {
                        kind,
                        options: options_of(&o.0),
                    },
                )
            })
            .collect())
    }

    /// Whether a triggering activity matches the rule's trigger details.
    async fn trigger_matches(
        &mut self,
        trigger: &Trigger,
        activity: Uuid,
    ) -> Result<(bool, Option<Uuid>, Option<Uuid>), StoreError> {
        #[allow(clippy::type_complexity)]
        let row: Option<(String, Option<Uuid>, Option<Uuid>, Json<Value>)> =
            sqlx::query_as("select kind, card_id, list_id, data from activities where id = $1")
                .bind(activity)
                .fetch_optional(&mut *self.tx)
                .await?;
        let Some((kind, card, list, data)) = row else {
            return Ok((false, None, None));
        };
        let data = data.0;
        let uuid = |k: &str| {
            data.get(k)
                .and_then(Value::as_str)
                .and_then(|s| s.parse::<Uuid>().ok())
        };
        let member = uuid("user_id");
        let ok = trigger.events().contains(&kind.as_str())
            && match trigger {
                Trigger::CardCreated { list_id } | Trigger::CardMoved { to_list_id: list_id } => {
                    list_id.is_none() || *list_id == list
                }
                Trigger::Assignment { user_id, .. } | Trigger::ItemAssigned { user_id } => {
                    user_id.is_none() || *user_id == member
                }
                Trigger::Label { label_id, .. } => label_id.is_none() || *label_id == uuid("label_id"),
                Trigger::PriorityChanged { to } => to.is_none() || data.get("to").and_then(Value::as_i64) == to.map(i64::from),
                Trigger::FieldChanged { field_id } => field_id.is_none() || *field_id == uuid("field_id"),
                Trigger::ChecklistCompleted {} => match card {
                    Some(c) => sqlx::query_scalar::<_, bool>(
                        "select count(*) > 0 and bool_and(done) from checklist_items where card_id = $1",
                    )
                    .bind(c)
                    .fetch_one(&mut *self.tx)
                    .await?,
                    None => false,
                },
                Trigger::DueDateSet {} => match card {
                    Some(c) => sqlx::query_scalar::<_, bool>("select due_at is not null from cards where id = $1")
                        .bind(c)
                        .fetch_one(&mut *self.tx)
                        .await?,
                    None => false,
                },
                Trigger::CommentAdded { contains: Some(text) } if !text.trim().is_empty() => {
                    let body: Option<String> = match uuid("comment_id") {
                        Some(id) => sqlx::query_scalar("select body from comments where id = $1")
                            .bind(id)
                            .fetch_optional(&mut *self.tx)
                            .await?,
                        None => None,
                    };
                    body.is_some_and(|b| b.to_lowercase().contains(&text.trim().to_lowercase()))
                }
                _ => true,
            };
        Ok((ok, member, uuid("item_id")))
    }

    /// Runs one automation. The caller commits on success (or rolls back a
    /// dry run) and records failures separately.
    pub async fn run_automation(
        &mut self,
        board_id: Uuid,
        req: &RunRequest,
    ) -> Result<RunOutcome, StoreError> {
        let a = self.automation(board_id, req.automation_id).await?;
        let mut out = RunOutcome {
            board_id,
            ..Default::default()
        };
        let skip = |out: &mut RunOutcome, msg: &str| {
            out.status = "skipped".into();
            out.message = msg.into();
        };
        let manual = matches!(req.reason.as_str(), "manual" | "test" | "button");
        if !a.enabled && req.reason != "test" {
            skip(&mut out, "The automation is turned off.");
            return Ok(out);
        }
        if req.depth >= MAX_DEPTH {
            skip(
                &mut out,
                "Stopped a loop: automations triggered each other too many times in a row.",
            );
            self.record_run(
                board_id,
                a.id,
                "skipped",
                &req.reason,
                req.card_id,
                &out.message,
                json!({ "depth": req.depth }),
            )
            .await?;
            out.recorded = true;
            return Ok(out);
        }
        if !manual {
            let recent: i64 = sqlx::query_scalar(
                "select count(*) from automation_runs where automation_id = $1 and started_at > now() - interval '1 hour'
                   and status = 'success'",
            )
            .bind(a.id)
            .fetch_one(&mut *self.tx)
            .await?;
            if recent >= req.limits.runs_per_hour {
                skip(&mut out, "Hourly run limit reached; this run was skipped.");
                self.record_run(
                    board_id,
                    a.id,
                    "skipped",
                    &req.reason,
                    req.card_id,
                    &out.message,
                    json!({}),
                )
                .await?;
                out.recorded = true;
                return Ok(out);
            }
        }
        // Mark everything this run changes (history and further rules).
        sqlx::query("select set_config('tc.automation_id', $1, true), set_config('tc.automation_depth', $2, true)")
            .bind(a.id.to_string())
            .bind((req.depth + 1).to_string())
            .execute(&mut *self.tx)
            .await?;
        let trigger: Trigger = serde_json::from_value(a.trigger.0.clone())
            .map_err(|_| StoreError::Invalid("invalid_trigger"))?;
        let conditions: Conditions =
            serde_json::from_value(a.conditions.0.clone()).unwrap_or_default();
        let actions: Vec<Action> = serde_json::from_value(a.actions.0.clone())
            .map_err(|_| StoreError::Invalid("invalid_actions"))?;
        let mut trigger_member = None;
        let mut item_id = req.item_id;
        if let (Some(activity), "event") = (req.activity_id, req.reason.as_str()) {
            let (ok, member, item) = self.trigger_matches(&trigger, activity).await?;
            if !ok {
                skip(&mut out, "The change didn't match the trigger.");
                return Ok(out);
            }
            trigger_member = member;
            item_id = item;
        }
        let fields = self.field_infos(board_id).await?;
        let now = OffsetDateTime::now_utc();
        let tz = a
            .schedule
            .as_ref()
            .and_then(|s| s.0.get("tz").and_then(Value::as_str).map(str::to_owned))
            .unwrap_or_else(|| "UTC".into());
        // The checklist item it is about, as it is now.
        let about_item = matches!(
            trigger,
            Trigger::ItemAssigned { .. }
                | Trigger::ItemCompleted {}
                | Trigger::ItemOverdue {}
                | Trigger::ChecklistCompleted {}
        );
        let mut item = ItemFacts::default();
        if let (true, Some(card)) = (about_item, req.card_id) {
            if item_id.is_some() || manual {
                let zone: String = sqlx::query_scalar(
                    "select coalesce((select time_zone from users where id = $1), $2)",
                )
                .bind(self.user_id)
                .bind(&tz)
                .fetch_one(&mut *self.tx)
                .await?;
                item = self
                    .item_facts(card, item_id, &zone)
                    .await?
                    .unwrap_or_default();
            }
            trigger_member = trigger_member.or(item.assignee_id);
            if matches!(trigger, Trigger::ItemOverdue {}) && !manual && !item.overdue {
                skip(
                    &mut out,
                    "The item isn't overdue any more: it was finished, moved or removed.",
                );
                return Ok(out);
            }
        }
        let item_vars = [
            ("checklist.name", item.checklist),
            ("item.title", item.text),
            ("item.member", item.assignee.unwrap_or_default()),
            ("item.due", item.due.unwrap_or_default()),
        ];
        let board_name = self.board_title(board_id).await?;
        let me: String = sqlx::query_scalar("select display_name from users where id = $1")
            .bind(self.user_id)
            .fetch_one(&mut *self.tx)
            .await?;
        let today: String =
            sqlx::query_scalar("select to_char(now() at time zone $1, 'YYYY-MM-DD')")
                .bind(&tz)
                .fetch_one(&mut *self.tx)
                .await?;
        let member_name: String = match trigger_member {
            Some(u) => sqlx::query_scalar("select display_name from users where id = $1")
                .bind(u)
                .fetch_optional(&mut *self.tx)
                .await?
                .unwrap_or_default(),
            None => String::new(),
        };

        // Which cards the card actions apply to.
        let has_card_actions = actions.iter().any(|x| !x.board_level());
        let targets: Vec<Uuid> = match (req.card_id, a.kind.as_str()) {
            (Some(card), _) => vec![card],
            (None, "rule" | "card_button") => vec![],
            (None, _) if has_card_actions => {
                sqlx::query_scalar(
                    "select c.id from cards c join lists l on l.id = c.list_id
                 where c.board_id = $1 and c.archived_at is null and l.archived_at is null
                 order by l.position, c.position limit 2000",
                )
                .bind(board_id)
                .fetch_all(&mut *self.tx)
                .await?
            }
            _ => vec![],
        };
        let mut matched = 0usize;
        let mut limited = false;
        for card in targets {
            let Some(facts) = self.facts(board_id, card).await? else {
                continue;
            };
            if facts.archived
                || !group_holds(conditions.op, &conditions.items, &facts, &fields, now)
            {
                continue;
            }
            if matched >= req.limits.max_cards {
                limited = true;
                break;
            }
            matched += 1;
            let mut vars: HashMap<&str, String> = HashMap::new();
            vars.insert("card.title", facts.title.clone());
            vars.insert("card.list", facts.list_title.clone());
            vars.insert("board.name", board_name.clone());
            vars.insert("date", today.clone());
            vars.insert("member.name", me.clone());
            vars.insert("trigger.member", member_name.clone());
            vars.extend(item_vars.iter().cloned());
            for action in actions.iter().filter(|x| !x.board_level()) {
                if let Some(step) = self
                    .card_action(board_id, card, &facts, action, &vars, trigger_member, &tz)
                    .await?
                {
                    out.steps.push(step);
                }
            }
        }
        // Board-level actions once.
        let mut vars: HashMap<&str, String> = HashMap::new();
        vars.insert("board.name", board_name.clone());
        vars.insert("date", today.clone());
        vars.insert("member.name", me.clone());
        vars.insert("trigger.member", member_name.clone());
        vars.extend(item_vars.iter().cloned());
        let card_needed = has_card_actions && matched == 0;
        for action in actions.iter().filter(|x| x.board_level()) {
            if card_needed && matches!(a.kind.as_str(), "rule" | "due_date" | "card_button") {
                break;
            }
            if let Some(step) = self
                .board_action(board_id, action, &vars, &mut out, &a.name, &tz)
                .await?
            {
                out.steps.push(step);
            }
        }
        out.cards = matched;
        if out.steps.is_empty() {
            skip(
                &mut out,
                if matched == 0 {
                    "No card matched the conditions."
                } else {
                    "Nothing needed to change."
                },
            );
            if manual || a.kind == "scheduled" {
                self.record_run(
                    board_id,
                    a.id,
                    if req.dry_run { "test" } else { "skipped" },
                    &req.reason,
                    req.card_id,
                    &out.message,
                    json!({}),
                )
                .await?;
                out.recorded = true;
            }
            return Ok(out);
        }
        out.status = if req.dry_run {
            "test".into()
        } else {
            "success".into()
        };
        out.message = if limited {
            format!("Changed {matched} cards (the limit per run); the rest were left as they were.")
        } else {
            String::new()
        };
        sqlx::query(
            "insert into automation_runs (id, workspace_id, board_id, automation_id, status, reason, card_id, run_by, message, details, started_at)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)",
        )
        .bind(Uuid::now_v7())
        .bind(self.workspace_id)
        .bind(board_id)
        .bind(a.id)
        .bind(&out.status)
        .bind(&req.reason)
        .bind(req.card_id)
        .bind(self.user_id)
        .bind(&out.message)
        .bind(Json(json!({ "steps": out.steps.iter().take(100).collect::<Vec<_>>(), "cards": matched, "depth": req.depth })))
        .bind(req.started_at)
        .execute(&mut *self.tx)
        .await?;
        sqlx::query("update automations set last_run_at = now() where id = $1")
            .bind(a.id)
            .execute(&mut *self.tx)
            .await?;
        out.recorded = true;
        Ok(out)
    }

    #[allow(clippy::too_many_arguments)]
    async fn card_action(
        &mut self,
        board_id: Uuid,
        card: Uuid,
        f: &Facts,
        action: &Action,
        vars: &HashMap<&str, String>,
        trigger_member: Option<Uuid>,
        tz: &str,
    ) -> Result<Option<String>, StoreError> {
        // A card that an earlier action archived or moved away gets no more changes.
        let state: Option<(bool, Uuid)> =
            sqlx::query_as("select archived_at is not null, board_id from cards where id = $1")
                .bind(card)
                .fetch_optional(&mut *self.tx)
                .await?;
        match state {
            Some((false, b)) if b == board_id => {}
            _ => return Ok(None),
        }
        let title = &f.title;
        let me_id = self.user_id;
        let person = |who: &Who| match who {
            Who::Me => Some(me_id),
            Who::TriggerMember => trigger_member,
            Who::User(u) => Some(*u),
        };
        Ok(match action {
            Action::CopyCard { list_id } => {
                let copy = self.duplicate_card(board_id, card, *list_id, title).await?;
                self.copy_card_parts(card, copy.id, &crate::copies::CopyParts::automatic())
                    .await?;
                Some(format!("Copied “{title}”"))
            }
            Action::MoveCard { list_id, top } => {
                let current: Uuid = sqlx::query_scalar("select list_id from cards where id = $1")
                    .bind(card)
                    .fetch_one(&mut *self.tx)
                    .await?;
                if current == *list_id {
                    None
                } else {
                    if *top {
                        self.move_card_to_top(board_id, card, *list_id).await?;
                    } else {
                        let last: Option<Uuid> = sqlx::query_scalar(
                            "select id from cards where list_id = $1 and archived_at is null order by position desc limit 1",
                        )
                        .bind(list_id)
                        .fetch_optional(&mut *self.tx)
                        .await?;
                        self.move_card(
                            board_id,
                            card,
                            crate::cards::MoveTarget {
                                to_list_id: *list_id,
                                prev_card_id: last,
                                next_card_id: None,
                            },
                        )
                        .await?;
                    }
                    Some(format!(
                        "Moved “{title}” to {}",
                        self.list_title(*list_id).await?
                    ))
                }
            }
            Action::RenameCard { title: t } => {
                let new = validation::card_title(&fill(t, vars))
                    .map_err(|_| StoreError::Invalid("invalid_title"))?;
                if &new == title {
                    None
                } else {
                    let v: i32 = sqlx::query_scalar("select version from cards where id = $1")
                        .bind(card)
                        .fetch_one(&mut *self.tx)
                        .await?;
                    self.update_card(
                        board_id,
                        card,
                        crate::cards::CardChanges {
                            title: Some(new.clone()),
                            description: None,
                        },
                        v,
                    )
                    .await?;
                    Some(format!("Renamed “{title}” to “{new}”"))
                }
            }
            Action::AppendDescription { text } => {
                let (desc, v): (String, i32) =
                    sqlx::query_as("select description, version from cards where id = $1")
                        .bind(card)
                        .fetch_one(&mut *self.tx)
                        .await?;
                let add = fill(text, vars);
                let new = if desc.is_empty() {
                    add
                } else {
                    format!("{desc}\n\n{add}")
                };
                let new = validation::card_description(&new)
                    .map_err(|_| StoreError::Invalid("invalid_description"))?;
                self.update_card(
                    board_id,
                    card,
                    crate::cards::CardChanges {
                        title: None,
                        description: Some(new),
                    },
                    v,
                )
                .await?;
                Some(format!("Added to the description of “{title}”"))
            }
            Action::ArchiveCard {} => {
                self.archive_card(board_id, card).await?;
                Some(format!("Archived “{title}”"))
            }
            Action::Assign { who } => match person(who) {
                Some(u) if !f.assignees.contains(&u) => {
                    let ok: bool = sqlx::query_scalar("select tc_user_can_view_board($1, $2)")
                        .bind(u)
                        .bind(board_id)
                        .fetch_one(&mut *self.tx)
                        .await?;
                    if ok {
                        self.set_assignee(board_id, card, u, true).await?;
                        Some(format!("Assigned someone to “{title}”"))
                    } else {
                        None
                    }
                }
                _ => None,
            },
            Action::Unassign { who } => {
                let current: Vec<Uuid> =
                    sqlx::query_scalar("select user_id from card_assignees where card_id = $1")
                        .bind(card)
                        .fetch_all(&mut *self.tx)
                        .await?;
                let remove: Vec<Uuid> = match who {
                    None => current,
                    Some(w) => person(w)
                        .filter(|u| current.contains(u))
                        .into_iter()
                        .collect(),
                };
                for u in &remove {
                    self.set_assignee(board_id, card, *u, false).await?;
                }
                (!remove.is_empty())
                    .then(|| format!("Removed {} member(s) from “{title}”", remove.len()))
            }
            Action::AddLabel { label_id } => {
                if f.labels.contains(label_id) {
                    None
                } else {
                    self.set_card_label(board_id, card, *label_id, true).await?;
                    Some(format!("Labelled “{title}”"))
                }
            }
            Action::RemoveLabel { label_id } => {
                let current: Vec<Uuid> =
                    sqlx::query_scalar("select label_id from card_labels where card_id = $1")
                        .bind(card)
                        .fetch_all(&mut *self.tx)
                        .await?;
                let remove: Vec<Uuid> = current
                    .into_iter()
                    .filter(|l| label_id.is_none_or_eq(l))
                    .collect();
                for l in &remove {
                    self.set_card_label(board_id, card, *l, false).await?;
                }
                (!remove.is_empty())
                    .then(|| format!("Removed {} label(s) from “{title}”", remove.len()))
            }
            Action::SetPriority { priority } => self
                .set_priority(board_id, card, *priority)
                .await?
                .then(|| format!("Changed the priority of “{title}”")),
            Action::SetField { field_id, value } => {
                let v = match value {
                    Value::String(s) => Value::String(fill(s, vars)),
                    other => other.clone(),
                };
                self.set_field_value(board_id, card, *field_id, &v)
                    .await?
                    .then(|| format!("Changed a field of “{title}”"))
            }
            Action::SetDate {
                which,
                mode,
                days,
                hour,
            } => {
                let current = if which == "due" { f.due_at } else { f.start_at };
                let new = match mode.as_str() {
                    "clear" => None,
                    "shift" => current.map(|t| t + time::Duration::days(*days)),
                    _ => Some(
                        sqlx::query_scalar::<_, OffsetDateTime>(
                            "select (((now() at time zone $1)::date + $2::int) + make_time($3, 0, 0)) at time zone $1",
                        )
                        .bind(tz)
                        .bind(*days as i32)
                        .bind(i32::from(hour.unwrap_or(17)))
                        .fetch_one(&mut *self.tx)
                        .await?,
                    ),
                };
                if new == current {
                    None
                } else {
                    let (s, d) = if which == "due" {
                        (f.start_at, new)
                    } else {
                        (new, f.due_at)
                    };
                    if matches!((s, d), (Some(s), Some(d)) if s > d) {
                        None
                    } else {
                        let dates = CardDates {
                            start_at: s,
                            // A rule sets an exact hour; moving a day keeps it a day.
                            start_has_time: (which == "start" && mode != "shift").then_some(true),
                            due_at: d,
                            due_complete: f.due_complete,
                            reminder_minutes: f.reminder,
                        };
                        self.set_card_dates(board_id, card, &dates).await?;
                        Some(format!("Changed the {which} date of “{title}”"))
                    }
                }
            }
            Action::AddChecklist { title: t, items } => {
                let t = validation::checklist_title(&fill(t, vars))
                    .map_err(|_| StoreError::Invalid("invalid_checklist"))?;
                let id = self.add_checklist(board_id, card, &t).await?;
                for item in items {
                    if let Ok(text) = validation::checklist_item(&fill(item, vars)) {
                        self.add_checklist_item(board_id, card, id, &text).await?;
                    }
                }
                Some(format!("Added the checklist “{t}” to “{title}”"))
            }
            Action::CheckItems { done } => {
                let items: Vec<Uuid> = sqlx::query_scalar(
                    "select id from checklist_items where card_id = $1 and done <> $2",
                )
                .bind(card)
                .bind(done)
                .fetch_all(&mut *self.tx)
                .await?;
                for i in &items {
                    self.update_checklist_item(
                        board_id,
                        card,
                        *i,
                        crate::collab::ItemChange {
                            done: Some(*done),
                            ..Default::default()
                        },
                    )
                    .await?;
                }
                (!items.is_empty())
                    .then(|| format!("Updated {} checklist item(s) on “{title}”", items.len()))
            }
            Action::Complete { done } => {
                if f.due_complete == *done {
                    None
                } else {
                    let dates = CardDates {
                        start_at: f.start_at,
                        start_has_time: None,
                        due_at: f.due_at,
                        due_complete: *done,
                        reminder_minutes: f.reminder,
                    };
                    self.set_card_dates(board_id, card, &dates).await?;
                    Some(format!(
                        "Marked “{title}” {}",
                        if *done { "complete" } else { "incomplete" }
                    ))
                }
            }
            Action::Comment { text } => {
                let body = validation::comment_body(&fill(text, vars))
                    .map_err(|_| StoreError::Invalid("invalid_comment"))?;
                self.add_comment(board_id, card, &body, None, &[]).await?;
                Some(format!("Commented on “{title}”"))
            }
            Action::Notify { to, text } => {
                let users: Vec<Uuid> = match to.as_str() {
                    "assignees" => f.assignees.clone(),
                    "watchers" => self.watchers(card).await?,
                    "board" => self
                        .board_people(board_id)
                        .await?
                        .into_iter()
                        .map(|p| p.id)
                        .collect(),
                    _ => vec![self.user_id],
                };
                let n = self
                    .notify_automation(
                        &users,
                        board_id,
                        Some(card),
                        json!({ "text": fill(text, vars), "card": title }),
                    )
                    .await?;
                (n > 0).then(|| format!("Notified {n} person(s) about “{title}”"))
            }
            Action::CreateCard { .. } | Action::SortList { .. } | Action::Report { .. } => None,
        })
    }

    async fn board_action(
        &mut self,
        board_id: Uuid,
        action: &Action,
        vars: &HashMap<&str, String>,
        out: &mut RunOutcome,
        automation: &str,
        tz: &str,
    ) -> Result<Option<String>, StoreError> {
        Ok(match action {
            Action::CreateCard {
                list_id,
                title,
                template_id,
            } => {
                let title = fill(title, vars);
                let template = match template_id {
                    Some(t) => self.card_template_payload(t).await?,
                    None => None,
                };
                let id = match template {
                    Some(t) => {
                        let name = (!title.trim().is_empty()).then_some(title.as_str());
                        let opts = crate::templates::ApplyOptions {
                            assignees: Some(true),
                            dates: Some(true),
                            attachments: Some(true),
                            timezone: Some(tz.to_string()),
                        };
                        let mut t = t;
                        t.files.clear();
                        self.apply_card_template(board_id, *list_id, &t, name, opts)
                            .await?
                            .card_id
                    }
                    None => {
                        let t = validation::card_title(&title)
                            .map_err(|_| StoreError::Invalid("invalid_title"))?;
                        self.create_card(board_id, *list_id, &t).await?.id
                    }
                };
                out.created_cards.push(id);
                let t: String = sqlx::query_scalar("select title from cards where id = $1")
                    .bind(id)
                    .fetch_one(&mut *self.tx)
                    .await?;
                Some(format!("Created “{t}”"))
            }
            Action::SortList { list_id, by } => {
                let by = SortBy::parse(by).ok_or(StoreError::Invalid("invalid_action"))?;
                self.sort_cards(board_id, *list_id, by).await?;
                Some(format!("Sorted {}", self.list_title(*list_id).await?))
            }
            Action::Report { to } => {
                let report = self.board_report(board_id).await?;
                let users: Vec<Uuid> = if to == "board" {
                    self.board_people(board_id)
                        .await?
                        .into_iter()
                        .map(|p| p.id)
                        .collect()
                } else {
                    vec![self.user_id]
                };
                let mut data = report.clone();
                data["automation"] = json!(automation);
                self.notify_automation_kind(&users, board_id, None, "report", data)
                    .await?;
                Some("Sent a board summary".to_string())
            }
            _ => None,
        })
    }

    /// In-app notification from an automation (the person it runs as may be a recipient).
    pub async fn notify_automation(
        &mut self,
        users: &[Uuid],
        board_id: Uuid,
        card: Option<Uuid>,
        data: Value,
    ) -> Result<usize, StoreError> {
        self.notify_automation_kind(users, board_id, card, "automation", data)
            .await
    }

    async fn notify_automation_kind(
        &mut self,
        users: &[Uuid],
        board_id: Uuid,
        card: Option<Uuid>,
        kind: &str,
        data: Value,
    ) -> Result<usize, StoreError> {
        let notified: Vec<Uuid> = sqlx::query_scalar(
            "select u from (select distinct unnest($1::uuid[]) as u) t where tc_user_can_view_board(u, $2)",
        )
        .bind(users)
        .bind(board_id)
        .fetch_all(&mut *self.tx)
        .await?;
        if notified.is_empty() {
            return Ok(0);
        }
        sqlx::query(
            "insert into notifications (id, workspace_id, user_id, actor_id, kind, board_id, card_id, data)
             select gen_random_uuid(), $1, u, $2, $3, $4, $5, $6 from unnest($7::uuid[]) as u on conflict do nothing",
        )
        .bind(self.workspace_id)
        .bind(self.user_id)
        .bind(kind)
        .bind(board_id)
        .bind(card)
        .bind(Json(data))
        .bind(&notified)
        .execute(&mut *self.tx)
        .await?;
        self.notified.extend(notified.iter().copied());
        Ok(notified.len())
    }

    /// A summary of a board right now (scheduled reports).
    pub async fn board_report(&mut self, board_id: Uuid) -> Result<Value, StoreError> {
        let board = self.board_title(board_id).await?;
        let lists: Vec<(String, i64)> = sqlx::query_as(
            "select l.title, count(c.id) from lists l
             left join cards c on c.list_id = l.id and c.archived_at is null
             where l.board_id = $1 and l.archived_at is null group by l.id, l.title, l.position order by l.position",
        )
        .bind(board_id)
        .fetch_all(&mut *self.tx)
        .await?;
        let (open, overdue, due_week, done_week, created_week): (i64, i64, i64, i64, i64) = sqlx::query_as(
            "select count(*) filter (where not c.due_complete),
                    count(*) filter (where c.due_at < now() and not c.due_complete),
                    count(*) filter (where c.due_at between now() and now() + interval '7 days' and not c.due_complete),
                    (select count(*) from activities a where a.board_id = $1 and a.kind = 'card_completed' and a.created_at > now() - interval '7 days'),
                    count(*) filter (where c.created_at > now() - interval '7 days')
             from cards c join lists l on l.id = c.list_id
             where c.board_id = $1 and c.archived_at is null and l.archived_at is null",
        )
        .bind(board_id)
        .fetch_one(&mut *self.tx)
        .await?;
        Ok(json!({
            "board": board,
            "open": open,
            "overdue": overdue,
            "due_week": due_week,
            "completed_week": done_week,
            "created_week": created_week,
            "lists": lists.into_iter().map(|(t, n)| json!({"title": t, "cards": n})).collect::<Vec<_>>(),
        }))
    }

    // ------------------------------------------------------- suggestions

    /// Automations worth suggesting, from the board's own recent history.
    pub async fn automation_suggestions(
        &mut self,
        board_id: Uuid,
    ) -> Result<Vec<Suggestion>, StoreError> {
        let existing = self.automations(board_id).await?;
        let has_trigger = |t: &str, list: Option<Uuid>| {
            existing.iter().any(|a| {
                a.trigger.0.get("type").and_then(Value::as_str) == Some(t)
                    && (list.is_none()
                        || a.trigger.0.get("to_list_id").and_then(Value::as_str)
                            == list.map(|l| l.to_string()).as_deref())
            })
        };
        let mut out = Vec::new();
        // Cards moved into a list and then marked complete by hand.
        let pairs: Vec<(Uuid, String, i64)> = sqlx::query_as(
            "select m.list_id, l.title, count(*) from activities m
             join activities d on d.card_id = m.card_id and d.kind = 'card_completed'
                  and d.created_at between m.created_at and m.created_at + interval '30 minutes' and d.automation_id is null
             join lists l on l.id = m.list_id and l.archived_at is null
             where m.board_id = $1 and m.kind = 'card_moved' and m.created_at > now() - interval '60 days'
             group by m.list_id, l.title having count(*) >= 2 order by count(*) desc limit 3",
        )
        .bind(board_id)
        .fetch_all(&mut *self.tx)
        .await?;
        let mut done_lists: Vec<(Uuid, String, String)> = pairs
            .into_iter()
            .map(|(id, t, n)| (id, t, format!("Cards moved into this list were marked complete by hand {n} times recently.")))
            .collect();
        if done_lists.is_empty() {
            let named: Option<(Uuid, String)> = sqlx::query_as(
                "select id, title from lists where board_id = $1 and archived_at is null
                   and title ~* '(done|complete|finished|closed|released|published|shipped)' order by position desc limit 1",
            )
            .bind(board_id)
            .fetch_optional(&mut *self.tx)
            .await?;
            if let Some((id, t)) = named {
                done_lists.push((
                    id,
                    t,
                    "This list looks like where finished work goes.".into(),
                ));
            }
        }
        for (list, title, reason) in done_lists {
            if has_trigger("card_moved", Some(list)) {
                continue;
            }
            out.push(Suggestion {
                key: format!("complete-{list}"),
                title: format!("When a card is moved into {title}, mark it complete"),
                reason,
                draft: json!({
                    "name": format!("Complete cards in {title}"),
                    "kind": "rule",
                    "trigger": {"type": "card_moved", "to_list_id": list},
                    "conditions": {"op": "and", "items": []},
                    "actions": [{"type": "complete", "done": true}]
                }),
            });
        }
        let overdue: i64 = sqlx::query_scalar(
            "select count(*) from cards where board_id = $1 and archived_at is null and due_at < now() and not due_complete",
        )
        .bind(board_id)
        .fetch_one(&mut *self.tx)
        .await?;
        if overdue > 0 && !existing.iter().any(|a| a.kind == "due_date") {
            out.push(Suggestion {
                key: "due-reminder".into(),
                title: "One day before a card is due, notify its members".into(),
                reason: format!("{overdue} open card(s) on this board are overdue."),
                draft: json!({
                    "name": "Due tomorrow reminder",
                    "kind": "due_date",
                    "trigger": {"type": "due_date", "offset_minutes": -1440},
                    "conditions": {"op": "and", "items": [{"type": "completed", "value": false}]},
                    "actions": [{"type": "notify", "to": "assignees", "text": "“{card.title}” is due tomorrow."}]
                }),
            });
        }
        if !existing.iter().any(|a| a.kind == "scheduled") {
            out.push(Suggestion {
                key: "weekly-report".into(),
                title: "Every Friday afternoon, send me a summary of this board".into(),
                reason: "A weekly look at open, overdue and finished work.".into(),
                draft: json!({
                    "name": "Weekly board summary",
                    "kind": "scheduled",
                    "trigger": {"type": "schedule"},
                    "schedule": {"freq": "weekly", "time": "16:00", "weekdays": [5], "tz": "UTC"},
                    "conditions": {"op": "and", "items": []},
                    "actions": [{"type": "report", "to": "me"}]
                }),
            });
        }
        Ok(out)
    }
}

/// A claimed job of the durable queue.
#[derive(Debug, Clone, FromRow)]
pub struct Job {
    pub id: Uuid,
    pub workspace_id: Uuid,
    pub kind: String,
    pub payload: Json<Value>,
    pub attempts: i32,
    pub max_attempts: i32,
}

impl crate::Db {
    /// Enabled scheduled automations whose slot has come, and every enabled
    /// due-date automation: (id, workspace, runs as, kind).
    pub async fn automations_due(&self) -> Result<Vec<(Uuid, Uuid, Uuid, String)>, StoreError> {
        Ok(sqlx::query_as("select * from tc_automations_due(now())")
            .fetch_all(&self.pool)
            .await?)
    }

    pub async fn claim_jobs(&self, worker: &str, limit: i32) -> Result<Vec<Job>, StoreError> {
        Ok(
            sqlx::query_as::<_, Job>("select * from tc_claim_jobs($1, $2)")
                .bind(worker)
                .bind(limit)
                .fetch_all(&self.pool)
                .await?,
        )
    }

    /// `status`: done, failed, or retry (pending again at `retry_at`).
    pub async fn finish_job(
        &self,
        id: Uuid,
        status: &str,
        error: Option<&str>,
        retry_at: Option<OffsetDateTime>,
    ) -> Result<(), StoreError> {
        sqlx::query("select tc_finish_job($1, $2, $3, $4)")
            .bind(id)
            .bind(status)
            .bind(error)
            .bind(retry_at)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Switches an automation off and records why (its author lost access).
    pub async fn disable_automation(
        &self,
        id: Uuid,
        reason: &str,
        message: &str,
    ) -> Result<(), StoreError> {
        sqlx::query("select tc_automation_disable($1, $2, $3)")
            .bind(id)
            .bind(reason)
            .bind(message)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn prune_jobs(&self) -> Result<i64, StoreError> {
        Ok(sqlx::query_scalar("select tc_prune_jobs()")
            .fetch_one(&self.pool)
            .await?)
    }
}

impl WorkspaceTx {
    /// The board of an automation of this workspace.
    pub async fn automation_board(&mut self, id: Uuid) -> Result<Option<Uuid>, StoreError> {
        Ok(
            sqlx::query_scalar("select board_id from automations where id = $1")
                .bind(id)
                .fetch_optional(&mut *self.tx)
                .await?,
        )
    }

    /// Marks changes of this transaction as part of an automation chain.
    pub async fn set_automation_depth(&mut self, depth: i64) -> Result<(), StoreError> {
        sqlx::query("select set_config('tc.automation_depth', $1, true)")
            .bind(depth.to_string())
            .execute(&mut *self.tx)
            .await?;
        Ok(())
    }
}

trait OptEq {
    fn is_none_or_eq(&self, x: &Uuid) -> bool;
}

impl OptEq for Option<Uuid> {
    fn is_none_or_eq(&self, x: &Uuid) -> bool {
        self.map(|v| v == *x).unwrap_or(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn facts() -> Facts {
        Facts {
            list_id: Uuid::nil(),
            list_title: "Todo".into(),
            title: "Fix the login page".into(),
            description: "".into(),
            priority: 3,
            due_at: Some(OffsetDateTime::now_utc() - time::Duration::hours(2)),
            start_at: None,
            due_complete: false,
            reminder: None,
            archived: false,
            assignees: vec![],
            labels: vec![Uuid::max()],
            fields: HashMap::new(),
        }
    }

    #[test]
    fn conditions_combine_with_and_or() {
        let f = facts();
        let now = OffsetDateTime::now_utc();
        let none = HashMap::new();
        let overdue = Condition::Due {
            state: "overdue".into(),
        };
        let high = Condition::Priority {
            cmp: "gte".into(),
            value: 3,
        };
        let other_list = Condition::InList {
            list_ids: vec![Uuid::max()],
        };
        assert!(group_holds(
            Op::And,
            &[overdue.clone(), high.clone()],
            &f,
            &none,
            now
        ));
        assert!(!group_holds(
            Op::And,
            &[overdue.clone(), other_list.clone()],
            &f,
            &none,
            now
        ));
        assert!(group_holds(
            Op::Or,
            &[other_list.clone(), high.clone()],
            &f,
            &none,
            now
        ));
        let nested = Condition::Group {
            op: Op::Or,
            items: vec![
                other_list,
                Condition::Keyword {
                    text: "LOGIN".into(),
                },
            ],
        };
        assert!(group_holds(
            Op::And,
            &[nested, Condition::NoMembers {}],
            &f,
            &none,
            now
        ));
        assert!(group_holds(Op::And, &[], &f, &none, now));
    }

    #[test]
    fn variables_are_replaced_literally() {
        let mut v = HashMap::new();
        v.insert("card.title", "A {date} B".to_string());
        v.insert("date", "2027-01-01".to_string());
        let s = fill("Done: {card.title} {unknown}", &v);
        assert!(s.contains("{unknown}"));
        assert!(s.starts_with("Done: A "));
    }

    #[test]
    fn automations_are_validated() {
        let base = || AutomationInput {
            name: "x".into(),
            kind: "rule".into(),
            enabled: None,
            trigger: Trigger::CardMoved { to_list_id: None },
            conditions: Conditions::default(),
            actions: vec![Action::Complete { done: true }],
            schedule: None,
        };
        assert!(check_input(&base()).is_ok());
        let mut a = base();
        a.kind = "scheduled".into();
        assert!(check_input(&a).is_err(), "trigger must fit the kind");
        a.trigger = Trigger::Schedule {};
        assert!(check_input(&a).is_err(), "schedule needed");
        a.schedule = Some(Schedule {
            freq: "weekly".into(),
            time: "09:30".into(),
            weekdays: vec![1],
            day: None,
            tz: "Europe/Berlin".into(),
        });
        assert!(check_input(&a).is_ok());
        let mut b = base();
        b.actions = vec![];
        assert!(check_input(&b).is_err());
        let mut c = base();
        c.actions = vec![Action::Notify {
            to: "everyone".into(),
            text: "x".into(),
        }];
        assert!(check_input(&c).is_err());
        let mut d = base();
        d.trigger = Trigger::ListCreated {};
        assert!(check_input(&d).is_err(), "card actions need a card");
        // Unknown action types are refused when parsing (no scripts).
        assert!(serde_json::from_value::<Action>(
            json!({"type": "run_script", "code": "rm -rf /"})
        )
        .is_err());
    }

    #[test]
    fn rules_listen_to_the_right_events() {
        assert_eq!(
            Trigger::Label {
                change: Change::Removed,
                label_id: None
            }
            .events(),
            vec!["label_removed"]
        );
        assert_eq!(
            Trigger::Completion { done: true }.events(),
            vec!["card_completed"]
        );
        assert!(Trigger::Schedule {}.events().is_empty());
    }
}
