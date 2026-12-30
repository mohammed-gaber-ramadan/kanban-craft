//! Running tools: the context of one call, how it talks to the REST API, what
//! errors look like, and requests that are safe to repeat.
//!
//! * `find`: from what a client writes (id, web address, exact name) to a thing.
//! * `read`: tools that change nothing.
//! * `cards`: creating, changing and moving cards, one or many.
//! * `write`: everything else that changes something.
//! * `describe`: automations in words.
//! * `links`, `filters`, `automations`, `copies`, `fields`, `imports`: the
//!   website's workflows of these names.
//! * `approve`: what a person has to approve themselves first.

mod approve;
mod automations;
mod cards;
mod copies;
mod describe;
mod fields;
mod filters;
mod find;
mod imports;
mod links;
mod read;
mod write;

pub use automations::{comparisons, due_states, ACTIONS, CONDITIONS, EVENTS};
pub use copies::{BOARD_PARTS, CARD_PARTS};
pub use filters::names as filter_names;

use super::catalog::{Kind, Tool};
use crate::session::Agent;
use crate::AppState;
use axum::body::Body;
use axum::http::{header, Method, Request};
use axum::Router;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex};
use tc_store::agents::{Claim, TokenIdentity};
use time::format_description::well_known::Rfc3339;
use time::OffsetDateTime;
use tower::ServiceExt;
use uuid::Uuid;

// ------------------------------------------------------------------ errors

/// Something a model can read and act on: a stable code, plain words, and
/// details such as candidates to choose from.
#[derive(Debug, Clone)]
pub struct ToolError {
    pub code: String,
    pub message: String,
    details: Map<String, Value>,
}

pub type R<T = Value> = Result<T, ToolError>;

impl ToolError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            details: Map::new(),
        }
    }

    pub fn scope(scope: &str) -> Self {
        let right = match scope {
            "write" => "change cards, lists and labels",
            "boards" => "manage workspaces and boards",
            "automation" => "run automation buttons or prepare automations",
            "delete" => "delete things for good",
            other => other,
        };
        Self::new(
            "missing_scope",
            format!("This access token isn't allowed to {right}. The person can create a token with that right in Kanban Craft under Developer integrations."),
        )
        .with("needed_scope", json!(scope))
    }

    pub fn with(mut self, key: &str, value: Value) -> Self {
        self.details.insert(key.into(), value);
        self
    }

    /// Code, message and details, for lists of problems.
    pub fn as_value(&self) -> Value {
        let mut v = self.details.clone();
        v.insert("code".into(), json!(self.code));
        v.insert("message".into(), json!(self.message));
        Value::Object(v)
    }

    /// For people: the message, and what is wrong with each part.
    pub fn readable(&self) -> String {
        let parts = self.details.get("problems").and_then(Value::as_array);
        let mut out = vec![self.message.as_str()];
        out.extend(
            parts
                .into_iter()
                .flatten()
                .filter_map(|p| p["message"].as_str()),
        );
        out.join(" ")
    }

    pub fn into_json(self) -> Value {
        json!({ "error": self.as_value() })
    }
}

impl From<tc_core::ValidationError> for ToolError {
    fn from(e: tc_core::ValidationError) -> Self {
        explain(e.code, Some(e.field), 422)
    }
}

/// An error of the REST API in words that say what to do next.
pub fn explain(code: &str, field: Option<&str>, status: u16) -> ToolError {
    let about = field.map(|f| format!(" ({f})")).unwrap_or_default();
    let message = match code {
        "forbidden" => "The person this token belongs to isn't allowed to do this here: their role on this board or workspace doesn't permit it.".into(),
        "not_found" => "It doesn't exist, was deleted or archived, or this token can't see it.".into(),
        "workspace_archived" => "The workspace is archived, so nothing in it can change. Restore it in the app first.".into(),
        "board_archived" => "The board is archived. Restore it with restore_board first.".into(),
        "card_archived" => "The card is archived. Restore it with restore_card first.".into(),
        "already_archived" => "It is already archived.".into(),
        "not_archived" => "It isn't archived.".into(),
        "board_not_archived" => "The board isn't archived.".into(),
        "no_active_list" => "The board has no list to put it in. Create one with create_lists, or restore a list.".into(),
        "version_conflict" => "Someone changed it in the meantime. Read it again and repeat the change if it still fits.".into(),
        "card_moved_concurrently" | "stale_neighbour" | "invalid_neighbour" | "invalid_position" => "The order changed in the meantime. Read the board again and repeat.".into(),
        "start_after_due" => "The start would be after the due date. Change both together, or clear one.".into(),
        "not_eligible" => "This person can't be assigned here: they can't see the board.".into(),
        "too_many_labels" => "The board has reached its limit of labels.".into(),
        "too_many_checklists" => "The card has reached its limit of 20 checklists.".into(),
        "too_many_items" => "The checklist has reached its limit of 200 items.".into(),
        "item_is_card" => "This checklist item became a card. Change that card instead; the item is ticked when the card is complete.".into(),
        "comment_deleted" => "The comment was deleted.".into(),
        "file_too_large" => "The file is larger than this server accepts.".into(),
        "storage_full" => "The workspace's storage for files is full.".into(),
        "empty_file" => "The file is empty.".into(),
        "invalid_url" => "Links must start with http:// or https:// and contain no spaces.".into(),
        "invalid_color" => "This colour isn't one of the label colours.".into(),
        "invalid_reminder" => "This reminder time isn't offered.".into(),
        "invalid_date" => "This isn't a valid date and time.".into(),
        "invalid_time_zone" => "This time zone isn't known. Use an IANA name such as Africa/Cairo or Europe/London.".into(),
        "time_skipped" => "This local time doesn't exist: the clocks jump over it that day. Choose a time an hour earlier or later.".into(),
        "invalid_template" => "The template can't be used like this.".into(),
        "card_required" => "This button works on a card: say which one with `card`.".into(),
        "self_link" => "A card can't be linked to itself.".into(),
        "duplicate_cycle" => "These cards would be duplicates of each other in a circle. Look at get_card for how they are linked now.".into(),
        "already_linked" => "These two cards are already linked in another way. Take that link off with remove_card_link first.".into(),
        "too_many_links" => "One of the cards has reached its limit of links.".into(),
        "dependency_cycle" => "The cards would wait for each other in a circle.".into(),
        "extension_disabled" => "This needs an extension that is off for this board. Someone who manages the board can turn it on in the board menu under Extensions.".into(),
        "name_taken" | "filter_exists" => format!("The name is already used here{about}. Choose another one."),
        "unknown_list" | "unknown_label" | "unknown_field" | "unknown_person" | "unknown_template" => "It refers to something that isn't on this board any more. Read the board again.".into(),
        "card_action_without_card" => "A rule about lists has no card, so it can only create cards, sort a list or send a summary.".into(),
        "conditions_too_deep" => "Groups of conditions can only be nested twice.".into(),
        "too_many_automations" => "The board has reached its limit of automations.".into(),
        "invalid_schedule" => "The schedule isn't complete: it needs `every` and `at` (HH:MM), with `on_days` for a week or `day_of_month` for a month.".into(),
        "invalid_field_value" => "The value doesn't fit this custom field's type.".into(),
        "template_too_large" => "It is too large for a template.".into(),
        "restricted_token" => "This token is limited to certain workspaces, so it can't create new ones.".into(),
        "required" => format!("It can't be empty{about}."),
        "too_long" => format!("The text is too long{about}."),
        "invalid_characters" => format!("The text contains characters that aren't allowed{about}."),
        "internal_error" => "The server had a problem. Check whether the change happened before trying again.".into(),
        _ if status == 413 => "The request is too large.".into(),
        "" => "The change was refused.".into(),
        other => format!("The change was refused: {}{about}.", other.replace('_', " ")),
    };
    ToolError::new(if code.is_empty() { "refused" } else { code }, message)
}

// ----------------------------------------------------------------- arguments

pub fn s<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args[key].as_str().map(str::trim)
}

pub fn yes(args: &Value, key: &str) -> bool {
    args[key].as_bool() == Some(true)
}

pub fn array<'a>(args: &'a Value, key: &str) -> &'a [Value] {
    args[key].as_array().map_or(&[], Vec::as_slice)
}

pub fn strings<'a>(args: &'a Value, key: &str) -> Vec<&'a str> {
    array(args, key)
        .iter()
        .filter_map(Value::as_str)
        .map(str::trim)
        .collect()
}

pub fn count(args: &Value, key: &str, normally: usize) -> usize {
    args[key].as_u64().map_or(normally, |n| n as usize)
}

/// An id inside an API answer.
pub fn id_of(v: &Value) -> Uuid {
    v.as_str().and_then(|x| x.parse().ok()).unwrap_or_default()
}

pub fn same(a: &str, b: &str) -> bool {
    a.trim().to_lowercase() == b.trim().to_lowercase()
}

pub fn rfc3339(t: OffsetDateTime) -> String {
    let t = t.to_offset(time::UtcOffset::UTC);
    t.replace_nanosecond(0)
        .unwrap_or(t)
        .format(&Rfc3339)
        .unwrap_or_default()
}

/// A moment inside an API answer.
pub fn when(v: &Value) -> Option<OffsetDateTime> {
    OffsetDateTime::parse(v.as_str()?, &Rfc3339).ok()
}

/// Leaves out what is empty, so answers stay short.
pub fn tidy(mut v: Value) -> Value {
    if let Some(o) = v.as_object_mut() {
        o.retain(|_, x| match x {
            Value::Null => false,
            Value::Array(a) => !a.is_empty(),
            Value::String(t) => !t.is_empty(),
            _ => true,
        });
    }
    v
}

/// Text for a query string, percent-encoded.
pub fn encode(raw: &str) -> String {
    raw.bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}

/// `?a=…&b=…` from the parameters that are given.
pub fn query(params: &[(&str, Option<String>)]) -> String {
    let given: Vec<String> = params
        .iter()
        .filter_map(|(k, v)| v.as_ref().map(|v| format!("{k}={}", encode(v))))
        .collect();
    if given.is_empty() {
        String::new()
    } else {
        format!("?{}", given.join("&"))
    }
}

// ------------------------------------------------------------------- context

/// A bulk request with an idempotency key: what earlier attempts achieved.
struct Memo {
    key: String,
    hash: [u8; 32],
    tool: &'static str,
    earlier: HashMap<i32, Option<Value>>,
}

/// One tool call: who it is for, and the way to the REST API.
pub struct Ctx {
    app: AppState,
    api: Router,
    pub identity: Arc<TokenIdentity>,
    agent: Agent,
    pub base: String,
    cache: Mutex<HashMap<String, Arc<Value>>>,
    memo: Option<Memo>,
}

impl Ctx {
    pub fn new(
        app: AppState,
        api: Router,
        identity: Arc<TokenIdentity>,
        agent: Agent,
        base: String,
    ) -> Self {
        Self {
            app,
            api,
            identity,
            agent,
            base,
            cache: Mutex::new(HashMap::new()),
            memo: None,
        }
    }

    pub fn me(&self) -> Uuid {
        self.identity.user.id
    }

    /// The connection's name as the history of cards shows it.
    pub fn via(&self) -> String {
        let name: String = self.identity.token_name.trim().chars().take(80).collect();
        if name.is_empty() {
            "an assistant".into()
        } else {
            name
        }
    }

    /// One request to the REST API as the token's owner, inside this process.
    async fn send(&self, method: Method, path: &str, content_type: &str, body: Body) -> R {
        if method != Method::GET {
            // What was read before may no longer be true.
            self.forget();
        }
        let mut req = Request::builder()
            .method(method)
            .uri(path)
            .header(crate::security::CSRF_HEADER, "1")
            .header(header::CONTENT_TYPE, content_type)
            .body(body)
            .map_err(|_| {
                ToolError::new(
                    "invalid_arguments",
                    "A name or id contains characters that can't be used.",
                )
            })?;
        req.extensions_mut().insert(self.agent.clone());
        // Whatever this changes says in the history which connection did it.
        let res = tc_store::VIA
            .scope(self.via(), self.api.clone().oneshot(req))
            .await
            .unwrap_or_else(|never| match never {});
        let status = res.status();
        let bytes = axum::body::to_bytes(res.into_body(), 64 * 1024 * 1024)
            .await
            .map_err(|_| ToolError::new("internal_error", "The answer was too large."))?;
        let value: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        if status.is_success() {
            Ok(value)
        } else {
            Err(explain(
                value["error"]["code"].as_str().unwrap_or(""),
                value["error"]["field"].as_str(),
                status.as_u16(),
            ))
        }
    }

    pub async fn call(&self, method: Method, path: &str, body: Value) -> R {
        let body = if body.is_null() {
            Body::empty()
        } else {
            Body::from(body.to_string())
        };
        self.send(method, path, "application/json", body).await
    }

    pub async fn upload(&self, path: &str, content_type: &str, bytes: Vec<u8>) -> R {
        self.send(Method::POST, path, content_type, Body::from(bytes))
            .await
    }

    /// Reads something, once per call while nothing changes.
    pub async fn get(&self, path: &str) -> R<Arc<Value>> {
        let known = self.cache.lock().expect("cache lock").get(path).cloned();
        if let Some(v) = known {
            return Ok(v);
        }
        let v = Arc::new(
            self.send(Method::GET, path, "application/json", Body::empty())
                .await?,
        );
        self.cache
            .lock()
            .expect("cache lock")
            .insert(path.to_owned(), v.clone());
        Ok(v)
    }

    pub fn forget(&self) {
        self.cache.lock().expect("cache lock").clear();
    }

    /// Tells open browsers what changed: once per board, after the whole call.
    fn announce(&self) {
        for (board, cards) in self.agent.take_touched() {
            match cards.as_slice() {
                [Some(card)] => self.app.hub.board(board, "card", Some(*card), None),
                _ => self.app.hub.board(board, "board", None, None),
            }
        }
    }

    // -------------------------------------------------------------- links

    pub fn workspace_url(&self, ws: Uuid) -> String {
        format!("{}/#/w/{ws}", self.base)
    }

    pub fn board_url(&self, ws: Uuid, board: Uuid) -> String {
        format!("{}/#/w/{ws}/b/{board}", self.base)
    }

    pub fn card_url(&self, ws: Uuid, board: Uuid, card: Uuid) -> String {
        format!("{}/#/w/{ws}/b/{board}/c/{card}", self.base)
    }

    // -------------------------------------------------------------- times

    /// A time argument: exact (with offset), or local with a time zone.
    pub async fn time(
        &self,
        args: &Value,
        key: &str,
        tz: Option<&str>,
    ) -> R<Option<OffsetDateTime>> {
        let Some(raw) = s(args, key) else {
            return Ok(None);
        };
        self.moment(raw, tz)
            .await
            .map(Some)
            .map_err(|e| e.with("argument", json!(key)))
    }

    async fn moment(&self, raw: &str, tz: Option<&str>) -> R<OffsetDateTime> {
        let bad = || {
            ToolError::new(
                "invalid_time",
                format!("{raw:?} isn't a time I can read. Use 2027-01-15T17:00:00+02:00, or 2027-01-15T17:00 together with timezone."),
            )
        };
        let in_range = |t: &OffsetDateTime| (1970..=9999).contains(&t.year());
        if let Ok(t) = OffsetDateTime::parse(raw, &Rfc3339) {
            return Some(t).filter(in_range).ok_or_else(bad);
        }
        let date = time::macros::format_description!("[year]-[month]-[day]");
        if time::Date::parse(raw, &date).is_ok() {
            return Err(ToolError::new(
                "time_needed",
                format!("{raw} is only a date. Say at what time too, e.g. {raw}T17:00 with timezone; ask the person if you don't know."),
            ));
        }
        let short = time::macros::format_description!("[year]-[month]-[day]T[hour]:[minute]");
        let full =
            time::macros::format_description!("[year]-[month]-[day]T[hour]:[minute]:[second]");
        let text = raw.replacen(' ', "T", 1);
        let local = time::PrimitiveDateTime::parse(&text, &full)
            .or_else(|_| time::PrimitiveDateTime::parse(&text, &short))
            .map_err(|_| bad())?;
        let Some(tz) = tz else {
            return Err(ToolError::new(
                "timezone_needed",
                format!("{raw} is a local time. Send `timezone` with it (an IANA name such as Africa/Cairo), or an exact time with an offset. Ask the person for their time zone if you don't know it."),
            ));
        };
        let local = local.format(&full).map_err(|_| bad())?;
        let t = self.app.db.local_moment(&local, tz).await.map_err(
            |e| match crate::ApiError::from(e) {
                e if e.code == "internal_error" => bad(),
                e => explain(e.code, None, 422),
            },
        )?;
        Some(t).filter(in_range).ok_or_else(bad)
    }

    /// The same moments as local wall-clock text (`2027-01-15 17:00`).
    pub async fn local_texts(&self, moments: &[OffsetDateTime], tz: &str) -> R<Vec<String>> {
        self.app
            .db
            .local_texts(moments, tz)
            .await
            .map_err(|_| explain("invalid_time_zone", None, 422))
    }

    // ---------------------------------------------------- repeated requests

    /// One item of a bulk request: done now, or what an earlier attempt with
    /// the same key achieved. A failed item changed nothing and says why.
    pub async fn once<F>(&self, index: usize, work: F) -> Value
    where
        F: Future<Output = R>,
    {
        let i = index as i32;
        let failed =
            |e: ToolError| json!({ "index": index, "status": "failed", "error": e.as_value() });
        if let Some(memo) = &self.memo {
            match memo.earlier.get(&i) {
                Some(Some(v)) => {
                    let mut v = v.clone();
                    v["replayed"] = json!(true);
                    return v;
                }
                Some(None) => {
                    return json!({ "index": index, "status": "unknown", "error": {
                        "code": "interrupted",
                        "message": "An earlier attempt was cut off while working on this one. Check whether it exists; if not, send it again with a new idempotency_key.",
                    }})
                }
                None => {}
            }
            let started = self
                .app
                .db
                .start_request_item(self.me(), &memo.key, i, memo.tool, &memo.hash)
                .await;
            if let Err(e) = started {
                tracing::error!(error = %e, "could not remember a repeatable item");
                return failed(explain("internal_error", None, 500));
            }
        }
        let result = work.await.map(|mut v| {
            v["index"] = json!(index);
            v
        });
        if let Some(memo) = &self.memo {
            if let Err(e) = self
                .app
                .db
                .finish_request_item(self.me(), &memo.key, i, result.as_ref().ok())
                .await
            {
                tracing::error!(error = %e, "could not remember a finished item");
            }
        }
        result.unwrap_or_else(failed)
    }

    /// Whether an earlier attempt of this bulk request already did an item.
    pub fn done_before(&self, index: usize) -> bool {
        self.memo
            .as_ref()
            .is_some_and(|m| m.earlier.contains_key(&(index as i32)))
    }
}

/// The answer of a bulk tool: every item's result and how many worked.
pub fn bulk_answer(results: Vec<Value>, mut extra: Value) -> Value {
    let failed = results
        .iter()
        .filter(|r| matches!(r["status"].as_str(), Some("failed" | "unknown")))
        .count();
    let partly = results.iter().filter(|r| r["problems"].is_array()).count();
    extra["requested"] = json!(results.len());
    extra["succeeded"] = json!(results.len() - failed);
    extra["failed"] = json!(failed);
    if partly > 0 {
        extra["with_problems"] = json!(partly);
    }
    extra["results"] = json!(results);
    extra
}

/// Several steps that each may fail; the first failure of an otherwise
/// untouched thing is an error, later ones are listed as problems.
#[derive(Default)]
pub struct Steps {
    done: usize,
    problems: Vec<ToolError>,
}

impl Steps {
    pub fn add<T>(&mut self, step: &str, result: R<T>) -> Option<T> {
        match result {
            Ok(v) => {
                self.done += 1;
                Some(v)
            }
            Err(e) => {
                self.problems.push(e.with("step", json!(step)));
                None
            }
        }
    }

    /// `created`: something exists already, so problems never undo that.
    pub fn finish(self, created: bool) -> R<Vec<Value>> {
        if self.done == 0 && !created {
            return match self.problems.into_iter().next() {
                Some(first) => Err(first),
                None => Ok(Vec::new()),
            };
        }
        Ok(self.problems.iter().map(ToolError::as_value).collect())
    }
}

/// Adds `problems` (if any) to an answer.
pub fn with_problems(mut v: Value, problems: Vec<Value>) -> Value {
    if !problems.is_empty() {
        v["problems"] = json!(problems);
        v["note"] = json!("Some steps failed; the rest was saved.");
    }
    v
}

// ------------------------------------------------------------------- running

pub async fn run(mut ctx: Ctx, tool: &'static Tool, args: Value) -> R {
    let confirm = tool.input["required"]
        .as_array()
        .is_some_and(|r| r.iter().any(|x| x == "confirm"));
    if confirm && !yes(&args, "confirm") {
        return Err(ToolError::new(
            "confirmation_needed",
            "Nothing was changed. Ask the person whether they really want this, then send confirm: true.",
        ));
    }
    let key = s(&args, "idempotency_key")
        .filter(|k| tool.kind == Kind::Create && !k.is_empty())
        .map(str::to_owned);
    let Some(key) = key else {
        let out = if tool.input["properties"]["approval_id"].is_object() {
            approve::gate(&ctx, tool, &args).await
        } else {
            dispatch(&ctx, tool, &args).await
        };
        ctx.announce();
        return out;
    };

    let me = ctx.me();
    let db = ctx.app.db.clone();
    let storage = |e: tc_store::StoreError| {
        tracing::error!(error = %e, "repeatable request");
        explain("internal_error", None, 500)
    };
    let mut content = args.clone();
    if let Some(o) = content.as_object_mut() {
        o.remove("idempotency_key");
    }
    // Object keys are sorted, so the same arguments always give the same hash.
    let hash: [u8; 32] = Sha256::digest(format!("{}\n{content}", tool.name)).into();
    let refuse = |code: &str, message: &str| Err(ToolError::new(code, message));
    match db
        .claim_request(me, &key, tool.name, &hash, tool.bulk)
        .await
        .map_err(storage)?
    {
        Claim::New => {}
        Claim::Done(mut v) => {
            v["replayed"] = json!(true);
            return Ok(v);
        }
        Claim::Running => return refuse(
            "still_running",
            "The same request is still being worked on. Wait a moment, then send it again with the same key to get its result.",
        ),
        Claim::Interrupted => return refuse(
            "interrupted",
            "An earlier attempt with this key was cut off, so it isn't known whether it worked. Look for the result first; if it isn't there, send the request again with a new idempotency_key.",
        ),
        Claim::Mismatch => return refuse(
            "key_reused",
            "This idempotency_key was already used for a different request. Use a new one.",
        ),
    }
    if tool.bulk {
        let earlier = db.request_items(me, &key, &hash).await.map_err(storage)?;
        ctx.memo = Some(Memo {
            key: key.clone(),
            hash,
            tool: tool.name,
            earlier: earlier.into_iter().collect(),
        });
    }
    let out = dispatch(&ctx, tool, &args).await;
    ctx.announce();
    let remembered = match &out {
        // Repeating it finishes what failed; finished items are remembered.
        Ok(v) if v["failed"].as_u64().unwrap_or(0) > 0 => db.release_request(me, &key).await,
        Ok(v) => db.finish_request(me, &key, v).await,
        // An error means nothing was changed.
        Err(_) => db.release_request(me, &key).await,
    };
    if let Err(e) = remembered {
        tracing::error!(error = %e, "could not remember a repeatable request");
    }
    out
}

async fn dispatch(ctx: &Ctx, tool: &Tool, args: &Value) -> R {
    match tool.name {
        "get_connection_info" => read::connection(ctx).await,
        "list_workspaces" => read::workspaces(ctx, args).await,
        "get_workspace" => read::workspace(ctx, args).await,
        "list_workspace_members" => read::members(ctx, args).await,
        "list_boards" => read::boards(ctx, args).await,
        "get_board" => read::board(ctx, args).await,
        "get_board_summary" => read::summary(ctx, args).await,
        "get_board_activity" => read::board_activity(ctx, args).await,
        "search_cards" => read::search(ctx, args).await,
        "get_card" => read::card(ctx, args).await,
        "list_card_activity" => read::card_activity(ctx, args).await,
        "list_deadlines" => read::deadlines(ctx, args).await,
        "get_my_work" => read::my_work(ctx, args).await,
        "list_card_buttons" => read::buttons(ctx, args).await,
        "list_templates" => read::templates(ctx, args).await,
        "get_template" => copies::template(ctx, args).await,
        "search_content" => filters::search(ctx, args).await,
        "list_saved_filters" => filters::list(ctx, args).await,
        "filter_cards" => filters::cards(ctx, args).await,
        "list_automations" => automations::list(ctx, args).await,
        "list_automation_runs" => automations::runs(ctx, args).await,
        "list_archived" => copies::archived(ctx, args).await,
        "get_import_status" => imports::status(ctx, args).await,

        "create_workspace" => write::create_workspace(ctx, args).await,
        "update_workspace" => write::update_workspace(ctx, args).await,
        "create_board" => write::create_board(ctx, args).await,
        "update_board" => write::update_board(ctx, args).await,
        "archive_board" => write::archive_board(ctx, args).await,
        "restore_board" => write::restore_board(ctx, args).await,
        "copy_board" => copies::copy_board(ctx, args).await,
        "create_custom_field" => fields::create(ctx, args).await,
        "update_custom_field" => fields::update(ctx, args).await,
        "start_workspace_import" => imports::workspace(ctx, args).await,
        "create_lists" => write::create_lists(ctx, args).await,
        "rename_list" => write::rename_list(ctx, args).await,
        "move_list" => write::move_list(ctx, args).await,
        "archive_list" => write::archive_list(ctx, args).await,
        "restore_list" => write::restore_list(ctx, args).await,
        "copy_list" => copies::copy_list(ctx, args).await,
        "sort_list" => copies::sort_list(ctx, args).await,
        "set_list_limit" => fields::list_limit(ctx, args).await,

        "create_card" => cards::create(ctx, args).await,
        "create_cards" => cards::create_many(ctx, args).await,
        "update_card" => cards::update(ctx, args).await,
        "update_cards" => cards::update_many(ctx, args).await,
        "move_cards" => cards::move_many(ctx, args).await,
        "duplicate_card" => cards::duplicate(ctx, args).await,
        "archive_cards" => cards::archive_many(ctx, args).await,
        "restore_card" => cards::restore(ctx, args).await,
        "add_card_link" => links::add(ctx, args).await,
        "remove_card_link" => links::remove(ctx, args).await,
        "set_card_dependency" => links::dependency(ctx, args).await,
        "set_card_fields" => fields::set(ctx, args).await,
        "set_card_extras" => fields::extras(ctx, args).await,
        "log_time" => fields::log_time(ctx, args).await,
        "start_card_import" => imports::cards(ctx, args).await,

        "save_filter" => filters::save(ctx, args).await,
        "update_filter" => filters::update(ctx, args).await,

        "create_label" => write::create_label(ctx, args).await,
        "update_label" => write::update_label(ctx, args).await,
        "add_checklist" => write::add_checklist(ctx, args).await,
        "rename_checklist" => write::rename_checklist(ctx, args).await,
        "add_checklist_items" => write::add_items(ctx, args).await,
        "update_checklist_items" => write::update_items(ctx, args).await,
        "checklist_item_to_card" => copies::item_to_card(ctx, args).await,
        "add_comment" => write::add_comment(ctx, args).await,
        "update_comment" => write::update_comment(ctx, args).await,
        "add_link_attachment" => write::add_link(ctx, args).await,
        "add_file_attachment" => write::add_file(ctx, args).await,
        "create_from_template" => write::from_template(ctx, args).await,
        "save_template" => copies::save_template(ctx, args).await,
        "update_template" => copies::update_template(ctx, args).await,
        "run_card_button" => write::run_button(ctx, args).await,
        "create_automation" => automations::create(ctx, args).await,
        "update_automation" => automations::update(ctx, args).await,
        "test_automation" => automations::test(ctx, args).await,
        "set_automation_enabled" => automations::set_enabled(ctx, args).await,

        "delete_label" => write::delete_label(ctx, args).await,
        "delete_checklist" => write::delete_checklist(ctx, args).await,
        "delete_checklist_item" => write::delete_item(ctx, args).await,
        "delete_comment" => write::delete_comment(ctx, args).await,
        "delete_attachment" => write::delete_attachment(ctx, args).await,
        "delete_custom_field" => fields::delete(ctx, args).await,
        "delete_filter" => filters::delete(ctx, args).await,
        "delete_template" => copies::delete_template(ctx, args).await,
        "delete_automation" => automations::delete(ctx, args).await,
        other => Err(ToolError::new(
            "unknown_tool",
            format!("{other} isn't available."),
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn queries_are_encoded() {
        assert_eq!(query(&[("a", None)]), "");
        assert_eq!(
            query(&[("q", Some("a&b= ü".into())), ("n", Some("1".into()))]),
            "?q=a%26b%3D%20%C3%BC&n=1"
        );
    }

    #[test]
    fn a_failure_before_anything_changed_is_an_error() {
        let fail = || Err::<(), _>(ToolError::new("x", "y"));
        let mut st = Steps::default();
        st.add("one", fail());
        st.add("two", fail());
        assert_eq!(st.finish(false).unwrap_err().code, "x");
        let mut st = Steps::default();
        st.add("one", Ok(()));
        st.add("two", fail());
        assert_eq!(st.finish(false).unwrap()[0]["step"], "two");
        let mut st = Steps::default();
        st.add("one", fail());
        assert_eq!(st.finish(true).unwrap().len(), 1);
    }

    #[test]
    fn every_refusal_has_a_sentence() {
        for code in ["forbidden", "version_conflict", "something_new", ""] {
            let e = explain(code, Some("title"), 409);
            assert!(e.message.ends_with('.'), "{code}");
        }
    }
}
