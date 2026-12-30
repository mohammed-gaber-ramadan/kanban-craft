//! Searching inside cards, and the board's filters: applying a saved one or
//! one written for this call, saving, sharing and removing them.

use super::cards::{brief, PRIORITIES};
use super::describe::field_value;
use super::find::{pick, Board};
use super::*;
use crate::board_filter::{self, Context, FieldFilter, Filter};
use std::collections::HashSet;
use tc_store::productivity::{MARK_END, MARK_START};
use time::Date;

// ------------------------------------------------------------------- search

pub async fn search(ctx: &Ctx, args: &Value) -> R {
    let limit = count(args, "limit", 20);
    let only = match s(args, "workspace") {
        Some(_) => Some(ctx.workspace(args).await?["id"].clone()),
        None => None,
    };
    let v = ctx
        .get(&format!(
            "/search{}",
            query(&[
                ("q", s(args, "query").map(str::to_owned)),
                ("limit", Some(limit.to_string())),
            ])
        ))
        .await?;
    let r = &v["results"];
    let plain = |v: &Value| v.as_str().map(|t| t.replace([MARK_START, MARK_END], ""));
    let rows = |key: &str| -> Vec<&Value> {
        array(r, key)
            .iter()
            .filter(|x| only.as_ref().is_none_or(|w| &x["workspace_id"] == w))
            .collect()
    };
    let card_url = |x: &Value, card: &str| {
        ctx.card_url(
            id_of(&x["workspace_id"]),
            id_of(&x["board_id"]),
            id_of(&x[card]),
        )
    };
    let inside = |key: &str| -> Vec<Value> {
        rows(key)
            .into_iter()
            .map(|x| {
                tidy(json!({
                    "id": x["id"],
                    "text": plain(&x["text"]),
                    "person": x["person"],
                    "checklist": x["checklist_title"],
                    "done": if key == "items" { x["done"].clone() } else { Value::Null },
                    "due": x["due_at"],
                    "card_id": x["card_id"],
                    "card": x["card_title"],
                    "board": x["board_title"],
                    "url": card_url(x, "card_id"),
                    "more_in_this_card": if x["more"].as_i64().unwrap_or(0) > 0 { x["more"].clone() } else { Value::Null },
                }))
            })
            .collect()
    };
    let boards: Vec<Value> = rows("boards")
        .into_iter()
        .map(|b| {
            json!({ "id": b["id"], "title": b["title"], "workspace": b["workspace_name"],
                    "url": ctx.board_url(id_of(&b["workspace_id"]), id_of(&b["id"])) })
        })
        .collect();
    let cards: Vec<Value> = rows("cards")
        .into_iter()
        .map(|c| {
            tidy(json!({
                "id": c["id"],
                "title": c["title"],
                "found_in_description": plain(&c["snippet"]),
                "board": c["board_title"],
                "list": c["list_title"],
                "completed": c["due_complete"],
                "due": c["due_at"],
                "url": card_url(c, "id"),
            }))
        })
        .collect();
    Ok(tidy(json!({
        "query": v["query"],
        "boards": boards,
        "cards": cards,
        "comments": inside("comments"),
        "attachments": inside("files"),
        "checklist_items": inside("items"),
        "note": "At most `limit` of each kind, best matches first. search_cards finds cards by their properties and has pages.",
    })))
}

// ------------------------------------------------- conditions and their words

const DUE_NAMES: [(&str, &str); 5] = [
    ("overdue", "overdue"),
    ("today", "today"),
    ("this_week", "week"),
    ("later", "upcoming"),
    ("no_due_date", "none"),
];

const RELATION_NAMES: [(&str, &str); 6] = [
    ("blocked", "blocked"),
    ("blocking", "blocking"),
    ("related", "related"),
    ("duplicate", "duplicate"),
    ("any_relation", "any"),
    ("no_relation", "none"),
];

const OP_NAMES: [(&str, &str); 5] = [
    ("has_value", "has"),
    ("is_empty", "none"),
    ("is", "is"),
    ("greater_than", "gt"),
    ("less_than", "lt"),
];

fn known<'a>(names: &[(&'a str, &'a str)], raw: &str) -> &'a str {
    names.iter().find(|(n, _)| *n == raw).map_or("", |(_, k)| k)
}

fn shown<'a>(names: &[(&'a str, &'a str)], raw: &str) -> &'a str {
    names.iter().find(|(_, k)| *k == raw).map_or("", |(n, _)| n)
}

/// An option of a dropdown field by its label, other values as they are.
fn field_text(field: &Value, raw: &str) -> R<String> {
    if field["kind"] == "dropdown" {
        let option = pick(array(field, "options"), raw, "label", "option")?;
        return Ok(option["id"].as_str().unwrap_or("").into());
    }
    if field["kind"] == "checkbox" && !matches!(raw, "true" | "false") {
        return Err(ToolError::new(
            "invalid_value",
            format!(
                "The field {} is a tick box: use \"true\" or \"false\".",
                field["name"]
            ),
        ));
    }
    Ok(raw.into())
}

/// The website's filter for `conditions`, with names resolved on this board.
fn from_conditions(ctx: &Ctx, board: &Board, c: &Value) -> R<Filter> {
    let text = |v: &Value| v["id"].as_str().unwrap_or("").to_owned();
    let mut f = Filter {
        q: s(c, "text").unwrap_or("").chars().take(100).collect(),
        unassigned: yes(c, "unassigned"),
        mine: yes(c, "assigned_to_me"),
        done: c["completed"].as_bool(),
        ..Filter::default()
    };
    for raw in strings(c, "members") {
        f.members.push(text(board.person(raw, ctx.me())?));
    }
    for raw in strings(c, "labels") {
        f.labels.push(text(board.label(raw)?));
    }
    for raw in strings(c, "priorities") {
        if let Some(p) = PRIORITIES.iter().position(|p| *p == raw) {
            f.priorities.push(p as u8);
        }
    }
    for raw in strings(c, "due") {
        f.due.push(known(&DUE_NAMES, raw).into());
    }
    let wanted: Vec<&str> = strings(c, "relations")
        .iter()
        .map(|r| known(&RELATION_NAMES, r))
        .collect();
    f.relations = board_filter::RELATIONS
        .iter()
        .filter(|r| wanted.contains(r))
        .map(|r| (*r).to_owned())
        .collect();
    for row in array(c, "custom_fields") {
        let raw = s(row, "field").unwrap_or("");
        let field = pick(board.rows("fields"), raw, "name", "custom field")?;
        let op = known(&OP_NAMES, s(row, "is").unwrap_or(""));
        let value = match (op, s(row, "value").filter(|v| !v.is_empty())) {
            ("has" | "none", _) => None,
            (_, Some(v)) => Some(field_text(field, v)?),
            (_, None) => {
                return Err(ToolError::new(
                    "value_needed",
                    format!("Say which `value` to compare the field {raw:?} with."),
                ))
            }
        };
        f.fields.push(FieldFilter {
            id: text(field),
            op: op.into(),
            value,
        });
    }
    // What is saved is what the website would read back.
    Ok(Filter::parse(&f.to_query()))
}

/// A filter in the words `conditions` uses. Things that are gone are named so.
fn to_conditions(board: &Board, f: &Filter) -> Value {
    let named = |rows: &str, ids: &[String], key: &str| -> Vec<Value> {
        ids.iter()
            .map(|id| {
                board
                    .rows(rows)
                    .iter()
                    .find(|r| r["id"] == id.as_str())
                    .map_or_else(|| json!("(no longer on this board)"), |r| r[key].clone())
            })
            .collect()
    };
    let fields: Vec<Value> = f
        .fields
        .iter()
        .map(|ff| {
            let field = board
                .rows("fields")
                .iter()
                .find(|r| r["id"] == ff.id.as_str());
            tidy(json!({
                "field": field.map_or_else(|| json!("(no longer on this board)"), |x| x["name"].clone()),
                "is": shown(&OP_NAMES, &ff.op),
                "value": match (&ff.value, field) {
                    (Some(v), Some(x)) => field_value(x, &json!(v)),
                    (Some(v), None) => json!(v),
                    _ => Value::Null,
                },
            }))
        })
        .collect();
    let only = |on: bool| if on { json!(true) } else { Value::Null };
    tidy(json!({
        "text": f.q,
        "members": named("people", &f.members, "display_name"),
        "unassigned": only(f.unassigned),
        "assigned_to_me": only(f.mine),
        "labels": named("labels", &f.labels, "name"),
        "priorities": f.priorities.iter().map(|p| PRIORITIES[usize::from(*p)]).collect::<Vec<_>>(),
        "due": f.due.iter().map(|d| shown(&DUE_NAMES, d)).collect::<Vec<_>>(),
        "completed": f.done,
        "relations": f.relations.iter().map(|r| shown(&RELATION_NAMES, r)).collect::<Vec<_>>(),
        "custom_fields": fields,
    }))
}

// ------------------------------------------------------------ saved filters

fn row(ctx: &Ctx, board: &Board, f: &Value) -> Value {
    let raw = f["query"].as_str().unwrap_or("");
    let to = ctx.board_url(board.ws, board.id);
    tidy(json!({
        "id": f["id"],
        "name": f["name"],
        "conditions": to_conditions(board, &Filter::parse(raw)),
        "shared": f["shared"],
        "owner": f["owner_name"],
        "yours": f["mine"],
        "preferred": f["is_default"],
        "you_can_change": f["can_change"],
        "url": if raw.is_empty() { to } else { format!("{to}?{raw}") },
    }))
}

async fn rows_of(ctx: &Ctx, board: &Board) -> R<Vec<Value>> {
    let v = ctx.get(&format!("{}/filters", board.path())).await?;
    Ok(array(&v, "filters").to_vec())
}

/// The board and the saved filter a call names.
pub async fn the_filter(ctx: &Ctx, args: &Value) -> R<(Board, Value)> {
    let board = ctx.board(args).await?;
    let rows = rows_of(ctx, &board).await?;
    let raw = s(args, "saved_filter").unwrap_or("");
    let one = pick(&rows, raw, "name", "saved filter")?.clone();
    Ok((board, one))
}

pub async fn list(ctx: &Ctx, args: &Value) -> R {
    let board = ctx.board(args).await?;
    let rows: Vec<Value> = rows_of(ctx, &board)
        .await?
        .iter()
        .map(|f| row(ctx, &board, f))
        .collect();
    Ok(json!({
        "board_id": board.id,
        "board": board.title(),
        "filters": rows,
        "you_can_share": board.field("can_edit"),
    }))
}

pub async fn save(ctx: &Ctx, args: &Value) -> R {
    let board = ctx.board(args).await?;
    let filter = from_conditions(ctx, &board, &args["conditions"])?;
    let v = ctx
        .call(
            Method::POST,
            &format!("{}/filters", board.path()),
            json!({
                "name": s(args, "name"),
                "query": filter.to_query(),
                "shared": yes(args, "shared"),
                "is_default": yes(args, "preferred"),
            }),
        )
        .await?;
    let mut out = row(ctx, &board, &v["filter"]);
    out["status"] = json!("created");
    Ok(out)
}

pub async fn update(ctx: &Ctx, args: &Value) -> R {
    let (board, now) = the_filter(ctx, args).await?;
    let mut change = json!({});
    if let Some(name) = s(args, "name") {
        change["name"] = json!(name);
    }
    if args["conditions"].is_object() {
        change["query"] = json!(from_conditions(ctx, &board, &args["conditions"])?.to_query());
    }
    for (key, field) in [("shared", "shared"), ("preferred", "is_default")] {
        if let Some(on) = args[key].as_bool() {
            change[field] = json!(on);
        }
    }
    if change == json!({}) {
        return Err(ToolError::new(
            "nothing_to_change",
            "Say what to change: name, conditions, shared or preferred.",
        ));
    }
    let v = ctx
        .call(
            Method::PATCH,
            &format!("{}/filters/{}", board.path(), id_of(&now["id"])),
            change,
        )
        .await?;
    if v["filter"].is_null() {
        // It stopped being shared and belongs to someone else.
        return Ok(json!({ "status": "no_longer_shared", "id": now["id"], "name": now["name"] }));
    }
    let mut out = row(ctx, &board, &v["filter"]);
    out["status"] = json!("updated");
    Ok(out)
}

pub async fn delete(ctx: &Ctx, args: &Value) -> R {
    let (board, now) = the_filter(ctx, args).await?;
    ctx.call(
        Method::DELETE,
        &format!("{}/filters/{}", board.path(), id_of(&now["id"])),
        Value::Null,
    )
    .await?;
    Ok(json!({ "status": "deleted", "id": now["id"], "name": now["name"] }))
}

// ----------------------------------------------------------------- applying

/// The person's own dates: today, and of each card that has a due date.
pub async fn local_days(
    ctx: &Ctx,
    cards: &[Value],
    now: OffsetDateTime,
    tz: &str,
) -> R<(Date, HashMap<String, Date>)> {
    let due: Vec<(String, OffsetDateTime)> = cards
        .iter()
        .filter_map(|c| Some((c["id"].as_str()?.to_owned(), when(&c["due_at"])?)))
        .collect();
    let mut moments = vec![now];
    moments.extend(due.iter().map(|(_, t)| *t));
    let texts = ctx.local_texts(&moments, tz).await?;
    let format = time::macros::format_description!("[year]-[month]-[day]");
    let mut days = texts
        .iter()
        .map(|t| Date::parse(t.get(..10).unwrap_or(""), &format).unwrap_or(now.date()));
    let today = days.next().unwrap_or(now.date());
    Ok((today, due.into_iter().map(|(id, _)| id).zip(days).collect()))
}

pub async fn cards(ctx: &Ctx, args: &Value) -> R {
    let (board, saved) = if s(args, "saved_filter").is_some() {
        let (board, f) = the_filter(ctx, args).await?;
        (board, Some(f))
    } else {
        (ctx.board(args).await?, None)
    };
    let filter = match (&saved, args["conditions"].is_object()) {
        (Some(_), true) => {
            return Err(ToolError::new(
                "one_or_the_other",
                "Send either `saved_filter` or `conditions`, not both.",
            ))
        }
        (Some(f), false) => Filter::parse(f["query"].as_str().unwrap_or("")),
        (None, true) => from_conditions(ctx, &board, &args["conditions"])?,
        (None, false) => {
            return Err(ToolError::new(
                "conditions_needed",
                "Say which cards: `saved_filter` (see list_saved_filters) or `conditions`.",
            ))
        }
    };
    let sort = match s(args, "sort") {
        None => "manual".to_owned(),
        Some("custom_field") => {
            let raw = s(args, "sort_field").ok_or_else(|| {
                ToolError::new("value_needed", "Say which custom field with `sort_field`.")
            })?;
            let field = pick(board.rows("fields"), raw, "name", "custom field")?;
            format!("field:{}", field["id"].as_str().unwrap_or(""))
        }
        Some(key) => key.to_owned(),
    };
    let tz = s(args, "timezone")
        .map(str::to_owned)
        .or_else(|| ctx.identity.user.time_zone.clone())
        .unwrap_or_else(|| "UTC".into());
    let now = OffsetDateTime::now_utc();
    let all = board.rows("cards");
    let (today, due_days) = local_days(ctx, all, now, &tz).await?;
    let mut text_matches = HashSet::new();
    if !filter.q.trim().is_empty() {
        let path = format!(
            "{}/search{}",
            board.path(),
            query(&[("q", Some(filter.q.trim().to_owned()))])
        );
        let v = ctx.get(&path).await?;
        text_matches.extend(
            array(&v, "card_ids")
                .iter()
                .filter_map(|x| x.as_str().map(str::to_owned)),
        );
    }
    let me = ctx.me().to_string();
    let context = Context {
        me: &me,
        now,
        today,
        due_days: &due_days,
        text_matches: &text_matches,
        fields: board.rows("fields"),
        dependencies: board.field("extensions")["dependencies"].is_object(),
    };
    let mut hits: Vec<&Value> = all
        .iter()
        .filter(|c| board_filter::matches(c, &filter, &context))
        .collect();
    board_filter::sort(&mut hits, &sort, board.rows("fields"));
    let (offset, limit) = (count(args, "offset", 0), count(args, "limit", 50));
    let rows: Vec<Value> = hits
        .iter()
        .skip(offset)
        .take(limit)
        .map(|c| brief(ctx, &board, c))
        .collect();
    let next = offset + rows.len();
    let raw = filter.to_query();
    let to = ctx.board_url(board.ws, board.id);
    let mut out = json!({
        "board_id": board.id,
        "board": board.title(),
        "conditions": to_conditions(&board, &filter),
        "timezone": tz,
        "total": hits.len(),
        "cards": rows,
        "url": if raw.is_empty() { to } else { format!("{to}?{raw}") },
    });
    if let Some(f) = saved {
        out["saved_filter"] = f["name"].clone();
    }
    if next < hits.len() {
        out["next_offset"] = json!(next);
    }
    Ok(out)
}

/// The names `conditions` accepts, for the tool's schema.
pub fn names() -> [Vec<&'static str>; 3] {
    let of = |rows: &[(&'static str, &'static str)]| rows.iter().map(|(n, _)| *n).collect();
    [of(&DUE_NAMES), of(&RELATION_NAMES), of(&OP_NAMES)]
}
