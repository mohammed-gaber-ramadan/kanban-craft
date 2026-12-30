//! Reading and preparing automations. New ones are always off; turning one on,
//! or changing one that is on, needs the person's own approval (`approve.rs`).
//!
//! `when`, `only_if` and `do` use names; this turns them into what the website's
//! builder sends, and the same store code checks and saves it.

use super::cards::PRIORITIES;
use super::find::{pick, Board};
use super::*;
use tc_store::automation::AutomationInput;

/// Events of a rule, and how an automation is started otherwise.
pub const EVENTS: [&str; 21] = [
    "card_created",
    "list_created",
    "card_moved",
    "member_assigned",
    "member_unassigned",
    "label_added",
    "label_removed",
    "priority_changed",
    "custom_field_changed",
    "checklist_completed",
    "checklist_item_assigned",
    "checklist_item_completed",
    "checklist_item_overdue",
    "due_date_set",
    "card_completed",
    "card_reopened",
    "comment_added",
    "around_due_date",
    "on_schedule",
    "card_button_pressed",
    "board_button_pressed",
];

pub const CONDITIONS: [&str; 13] = [
    "in_list",
    "not_in_list",
    "has_member",
    "has_no_members",
    "has_label",
    "without_label",
    "priority",
    "due",
    "completed",
    "not_completed",
    "text_contains",
    "custom_field",
    "group",
];

pub const ACTIONS: [&str; 24] = [
    "create_card",
    "copy_card",
    "move_card",
    "rename_card",
    "append_description",
    "archive_card",
    "assign",
    "unassign",
    "add_label",
    "remove_label",
    "set_priority",
    "set_custom_field",
    "set_due_date",
    "set_start_date",
    "add_checklist",
    "tick_checklist_items",
    "reopen_checklist_items",
    "complete_card",
    "reopen_card",
    "comment",
    "notify",
    "sort_list",
    "board_report",
    "clear_labels",
];

const DUE_STATES: [(&str, &str); 5] = [
    ("overdue", "overdue"),
    ("due_today", "due_today"),
    ("due_within_a_week", "due_week"),
    ("has_due_date", "set"),
    ("no_due_date", "none"),
];

const COMPARE: [(&str, &str); 7] = [
    ("is", "eq"),
    ("is_not", "neq"),
    ("contains", "contains"),
    ("greater_than", "gt"),
    ("less_than", "lt"),
    ("has_value", "set"),
    ("is_empty", "unset"),
];

pub fn due_states() -> Vec<&'static str> {
    DUE_STATES.iter().map(|(n, _)| *n).collect()
}

pub fn comparisons() -> Vec<&'static str> {
    COMPARE.iter().map(|(n, _)| *n).collect()
}

fn needs(what: &str, for_what: &str) -> ToolError {
    ToolError::new(
        "value_needed",
        format!("{for_what:?} needs `{what}` as well."),
    )
}

/// The one a call must name for this event, condition or action.
fn need<'a>(v: &'a Value, key: &str, for_what: &str) -> R<&'a str> {
    s(v, key)
        .filter(|t| !t.is_empty())
        .ok_or_else(|| needs(key, for_what))
}

fn field<'a>(board: &'a Board, raw: &str) -> R<&'a Value> {
    pick(board.rows("fields"), raw, "name", "custom field")
}

fn priority(raw: &str) -> usize {
    PRIORITIES.iter().position(|p| *p == raw).unwrap_or(0)
}

// ----------------------------------------------------- words to the builder's

/// `when` (with the kind of automation it makes) and its schedule.
fn trigger(ctx: &Ctx, board: &Board, w: &Value) -> R<(&'static str, Value, Value)> {
    let event = s(w, "event").unwrap_or("");
    let list = || -> R<Value> {
        s(w, "list").map_or(Ok(Value::Null), |l| Ok(board.list(l)?["id"].clone()))
    };
    let member = || -> R<Value> {
        s(w, "member").map_or(Ok(Value::Null), |m| {
            Ok(board.person(m, ctx.me())?["id"].clone())
        })
    };
    let label = || -> R<Value> {
        s(w, "label").map_or(Ok(Value::Null), |l| Ok(board.label(l)?["id"].clone()))
    };
    let rule = |t: Value| Ok(("rule", t, Value::Null));
    match event {
        "card_created" => rule(json!({ "type": "card_created", "list_id": list()? })),
        "list_created" => rule(json!({ "type": "list_created" })),
        "card_moved" => rule(json!({ "type": "card_moved", "to_list_id": list()? })),
        "member_assigned" => {
            rule(json!({ "type": "assignment", "change": "added", "user_id": member()? }))
        }
        "member_unassigned" => {
            rule(json!({ "type": "assignment", "change": "removed", "user_id": member()? }))
        }
        "label_added" => rule(json!({ "type": "label", "change": "added", "label_id": label()? })),
        "label_removed" => {
            rule(json!({ "type": "label", "change": "removed", "label_id": label()? }))
        }
        "priority_changed" => {
            let to = s(w, "priority").map(priority);
            rule(json!({ "type": "priority_changed", "to": to }))
        }
        "custom_field_changed" => {
            let id = match s(w, "field") {
                Some(f) => field(board, f)?["id"].clone(),
                None => Value::Null,
            };
            rule(json!({ "type": "field_changed", "field_id": id }))
        }
        "checklist_completed" => rule(json!({ "type": "checklist_completed" })),
        "checklist_item_assigned" => rule(json!({ "type": "item_assigned", "user_id": member()? })),
        "checklist_item_completed" => rule(json!({ "type": "item_completed" })),
        "checklist_item_overdue" => rule(json!({ "type": "item_overdue" })),
        "due_date_set" => rule(json!({ "type": "due_date_set" })),
        "card_completed" => rule(json!({ "type": "completion", "done": true })),
        "card_reopened" => rule(json!({ "type": "completion", "done": false })),
        "comment_added" => rule(json!({ "type": "comment_added", "contains": s(w, "text") })),
        "around_due_date" => {
            let n = w["minutes"]
                .as_i64()
                .ok_or_else(|| needs("minutes", event))?;
            let offset = if s(w, "before_or_after") == Some("after") {
                n
            } else {
                -n
            };
            Ok((
                "due_date",
                json!({ "type": "due_date", "offset_minutes": offset }),
                Value::Null,
            ))
        }
        "on_schedule" => {
            let p = &w["schedule"];
            if !p.is_object() {
                return Err(needs("schedule", event));
            }
            let freq = match need(p, "every", event)? {
                "day" => "daily",
                "weekday" => "weekdays",
                "week" => "weekly",
                _ => "monthly",
            };
            let days = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
            let weekdays: Vec<usize> = strings(p, "on_days")
                .iter()
                .filter_map(|d| days.iter().position(|x| x == d))
                .map(|i| i + 1)
                .collect();
            if freq == "weekly" && weekdays.is_empty() {
                return Err(needs("schedule.on_days", event));
            }
            if freq == "monthly" && p["day_of_month"].is_null() {
                return Err(needs("schedule.day_of_month", event));
            }
            let tz = s(p, "timezone")
                .map(str::to_owned)
                .or_else(|| ctx.identity.user.time_zone.clone())
                .ok_or_else(|| needs("schedule.timezone", event))?;
            Ok((
                "scheduled",
                json!({ "type": "schedule" }),
                json!({
                    "freq": freq,
                    "time": need(p, "at", event)?,
                    "weekdays": weekdays,
                    "day": p["day_of_month"],
                    "tz": tz,
                }),
            ))
        }
        "board_button_pressed" => Ok(("board_button", json!({ "type": "button" }), Value::Null)),
        _ => Ok(("card_button", json!({ "type": "button" }), Value::Null)),
    }
}

fn condition(ctx: &Ctx, board: &Board, c: &Value) -> R<Value> {
    let is = s(c, "is").unwrap_or("");
    Ok(match is {
        "in_list" | "not_in_list" => {
            let ids: Vec<Value> = strings(c, "lists")
                .iter()
                .map(|l| Ok(board.list(l)?["id"].clone()))
                .collect::<R<_>>()?;
            if ids.is_empty() {
                return Err(needs("lists", is));
            }
            json!({ "type": is, "list_ids": ids })
        }
        "has_member" => {
            let who = match s(c, "member") {
                Some(m) => board.person(m, ctx.me())?["id"].clone(),
                None => Value::Null,
            };
            json!({ "type": "has_member", "user_id": who })
        }
        "has_no_members" => json!({ "type": "no_members" }),
        "has_label" | "without_label" => {
            let id = &board.label(need(c, "label", is)?)?["id"];
            json!({ "type": if is == "has_label" { "has_label" } else { "not_label" }, "label_id": id })
        }
        "priority" => {
            let cmp = match s(c, "priority_is") {
                Some("at_least") => "gte",
                Some("at_most") => "lte",
                _ => "eq",
            };
            json!({ "type": "priority", "cmp": cmp, "value": priority(need(c, "priority", is)?) })
        }
        "due" => {
            let raw = need(c, "due", is)?;
            let state = DUE_STATES.iter().find(|(n, _)| *n == raw).map(|(_, k)| k);
            json!({ "type": "due", "state": state })
        }
        "completed" => json!({ "type": "completed", "value": true }),
        "not_completed" => json!({ "type": "completed", "value": false }),
        "text_contains" => json!({ "type": "keyword", "text": need(c, "text", is)? }),
        "custom_field" => {
            let f = field(board, need(c, "field", is)?)?;
            let raw = need(c, "field_is", is)?;
            let op = COMPARE
                .iter()
                .find(|(n, _)| *n == raw)
                .map_or("eq", |(_, k)| k);
            let value = match op {
                "set" | "unset" => Value::Null,
                // Part of the option's name, not one option.
                "contains" => json!(need(c, "value", raw)?),
                _ => super::fields::value_for(f, need(c, "value", raw)?)?,
            };
            json!({ "type": "field", "field_id": f["id"], "op": op, "value": value })
        }
        _ => {
            let mut group = conditions(ctx, board, &c["group"])?;
            if array(&group, "items").is_empty() {
                return Err(needs("group", is));
            }
            group["type"] = json!("group");
            group
        }
    })
}

/// `only_if`: all or any of some conditions.
fn conditions(ctx: &Ctx, board: &Board, c: &Value) -> R<Value> {
    let items: Vec<Value> = array(c, "conditions")
        .iter()
        .map(|x| condition(ctx, board, x))
        .collect::<R<_>>()?;
    let op = if s(c, "match") == Some("any") {
        "or"
    } else {
        "and"
    };
    Ok(json!({ "op": op, "items": items }))
}

async fn action(ctx: &Ctx, board: &Board, a: &Value) -> R<Value> {
    let what = s(a, "action").unwrap_or("");
    let list = || -> R<Value> { Ok(board.list(need(a, "list", what)?)?["id"].clone()) };
    // The person in the change, or someone by name.
    let who = |raw: &str| -> R<Value> {
        Ok(if raw == "person_in_the_change" {
            json!("trigger_member")
        } else {
            json!({ "user": board.person(raw, ctx.me())?["id"] })
        })
    };
    let date = |which: &str| -> R<Value> {
        Ok(match need(a, "date", what)? {
            "clear" => json!({ "type": "set_date", "which": which, "mode": "clear" }),
            mode => {
                let days = a["days"].as_i64().ok_or_else(|| needs("days", what))?;
                let mode = if mode == "shift" { "shift" } else { "relative" };
                json!({ "type": "set_date", "which": which, "mode": mode, "days": days, "hour": a["hour"] })
            }
        })
    };
    Ok(match what {
        "create_card" => {
            let template = match s(a, "template") {
                Some(raw) => {
                    let rows = read::template_rows(ctx, board.ws, Some("card")).await?;
                    pick(&rows, raw, "name", "card template")?["id"].clone()
                }
                None => Value::Null,
            };
            let title = match s(a, "title") {
                Some(t) => t,
                None if template.is_null() => return Err(needs("title", what)),
                None => "",
            };
            json!({ "type": what, "list_id": list()?, "title": title, "template_id": template })
        }
        "copy_card" => json!({ "type": what, "list_id": list()? }),
        "move_card" => {
            json!({ "type": what, "list_id": list()?, "top": s(a, "position") == Some("top") })
        }
        "rename_card" => json!({ "type": what, "title": need(a, "title", what)? }),
        "append_description" | "comment" => {
            json!({ "type": what, "text": need(a, "text", what)? })
        }
        "archive_card" => json!({ "type": what }),
        "assign" => json!({ "type": what, "who": who(need(a, "member", what)?)? }),
        "unassign" => match s(a, "member") {
            Some(raw) => json!({ "type": what, "who": who(raw)? }),
            None => json!({ "type": what }),
        },
        "add_label" | "remove_label" => {
            json!({ "type": what, "label_id": board.label(need(a, "label", what)?)?["id"] })
        }
        "clear_labels" => json!({ "type": "remove_label" }),
        "set_priority" => {
            json!({ "type": what, "priority": priority(need(a, "priority", what)?) })
        }
        "set_custom_field" => {
            let f = field(board, need(a, "field", what)?)?;
            let raw = s(a, "value").unwrap_or("");
            let value = if raw.contains('{') {
                // A variable is filled in when the automation runs.
                json!(raw)
            } else {
                super::fields::value_for(f, raw)?
            };
            json!({ "type": "set_field", "field_id": f["id"], "value": value })
        }
        "set_due_date" => date("due")?,
        "set_start_date" => date("start")?,
        "add_checklist" => {
            json!({ "type": what, "title": need(a, "title", what)?, "items": strings(a, "items") })
        }
        "tick_checklist_items" => json!({ "type": "check_items", "done": true }),
        "reopen_checklist_items" => json!({ "type": "check_items", "done": false }),
        "complete_card" => json!({ "type": "complete", "done": true }),
        "reopen_card" => json!({ "type": "complete", "done": false }),
        "notify" => {
            json!({ "type": what, "to": need(a, "to", what)?, "text": need(a, "text", what)? })
        }
        "sort_list" => json!({ "type": what, "list_id": list()?, "by": need(a, "by", what)? }),
        _ => {
            let to = if s(a, "to") == Some("board") {
                "board"
            } else {
                "me"
            };
            json!({ "type": "report", "to": to })
        }
    })
}

/// What the builder would send for these arguments, over what is there now.
async fn input(ctx: &Ctx, board: &Board, now: Option<&Value>, args: &Value) -> R {
    let old = |key: &str| now.map_or(Value::Null, |n| n[key].clone());
    let (kind, when, schedule) = if args["when"].is_object() {
        let (kind, t, schedule) = trigger(ctx, board, &args["when"])?;
        (json!(kind), t, schedule)
    } else {
        (old("kind"), old("trigger"), old("schedule"))
    };
    let only_if = match (args["only_if"].is_object(), now) {
        (true, _) => conditions(ctx, board, &args["only_if"])?,
        (false, Some(_)) => old("conditions"),
        (false, None) => json!({ "op": "and", "items": [] }),
    };
    let actions = if args["do"].is_array() {
        let mut out = Vec::new();
        for (i, a) in array(args, "do").iter().enumerate() {
            out.push(
                action(ctx, board, a)
                    .await
                    .map_err(|e| e.with("action", json!(i)))?,
            );
        }
        json!(out)
    } else {
        old("actions")
    };
    let v = json!({
        "name": s(args, "name").map_or_else(|| old("name"), |n| json!(n)),
        "kind": kind,
        "enabled": now.is_some_and(|n| n["enabled"] == true),
        "trigger": when,
        "conditions": only_if,
        "actions": actions,
        "schedule": schedule,
    });
    serde_json::from_value::<AutomationInput>(v.clone()).map_err(|e| {
        ToolError::new(
            "invalid_automation",
            format!("This automation can't be saved: {e}."),
        )
    })?;
    Ok(v)
}

/// The automation as it would be after `update_automation`.
pub async fn changed(ctx: &Ctx, board: &Board, now: &Value, args: &Value) -> R {
    if ["name", "when", "only_if", "do"]
        .iter()
        .all(|k| args[k].is_null())
    {
        return Err(ToolError::new(
            "nothing_to_change",
            "Say what to change: name, when, only_if or do.",
        ));
    }
    let mut v = input(ctx, board, Some(now), args).await?;
    v["expected_version"] = now["version"].clone();
    Ok(v)
}

// -------------------------------------------------------------------- tools

async fn all(ctx: &Ctx, board: &Board) -> R<Arc<Value>> {
    ctx.get(&format!("{}/automations", board.path())).await
}

/// The board and the automation a call names.
pub async fn the_automation(ctx: &Ctx, args: &Value) -> R<(Board, Value)> {
    let board = ctx.board(args).await?;
    let v = all(ctx, &board).await?;
    let raw = s(args, "automation").unwrap_or("");
    let one = pick(array(&v, "automations"), raw, "name", "automation")?.clone();
    Ok((board, one))
}

fn row(board: &Board, a: &Value) -> Value {
    tidy(json!({
        "id": a["id"],
        "name": a["name"],
        "enabled": a["enabled"],
        "in_words": describe::automation_lines(board, a),
        "runs_with_the_rights_of": a["creator_name"],
        "last_run_at": a["last_run_at"],
        "last_result": a["last_status"],
        "next_run_at": if a["enabled"] == true { a["next_run_at"].clone() } else { Value::Null },
        "runs_this_week": a["runs_week"],
        "failures_this_week": a["failures_week"],
    }))
}

fn answer(ctx: &Ctx, board: &Board, a: &Value, status: &str) -> Value {
    let mut out = row(board, a);
    out["status"] = json!(status);
    out["board_id"] = json!(board.id);
    out["board"] = json!(board.title());
    out["url"] = json!(ctx.board_url(board.ws, board.id));
    out
}

pub async fn list(ctx: &Ctx, args: &Value) -> R {
    let board = ctx.board(args).await?;
    let v = all(ctx, &board).await?;
    let rows: Vec<Value> = array(&v, "automations")
        .iter()
        .map(|a| row(&board, a))
        .collect();
    Ok(json!({
        "board_id": board.id,
        "board": board.title(),
        "automations": rows,
        "you_can_change_them": v["can_edit"] == true && ctx.identity.allows("automation"),
    }))
}

pub async fn create(ctx: &Ctx, args: &Value) -> R {
    let board = ctx.board(args).await?;
    let body = input(ctx, &board, None, args).await?;
    let v = ctx
        .call(Method::POST, &format!("{}/automations", board.path()), body)
        .await?;
    let mut out = answer(ctx, &board, &v["automation"], "created");
    out["note"] = json!("It is off and does nothing yet. test_automation shows what it would do; set_automation_enabled asks the person to turn it on.");
    Ok(out)
}

pub async fn update(ctx: &Ctx, args: &Value) -> R {
    let (board, now) = the_automation(ctx, args).await?;
    let body = changed(ctx, &board, &now, args).await?;
    let path = format!("{}/automations/{}", board.path(), id_of(&now["id"]));
    let v = ctx.call(Method::PUT, &path, body).await?;
    Ok(answer(ctx, &board, &v["automation"], "updated"))
}

pub async fn set_enabled(ctx: &Ctx, args: &Value) -> R {
    let (board, now) = the_automation(ctx, args).await?;
    let on = yes(args, "enabled");
    if (now["enabled"] == true) == on {
        return Ok(answer(ctx, &board, &now, "unchanged"));
    }
    let v = ctx
        .call(
            Method::PUT,
            &format!("{}/automations/{}/enabled", board.path(), id_of(&now["id"])),
            json!({ "enabled": on, "expected_version": now["version"] }),
        )
        .await?;
    let status = if on { "turned_on" } else { "turned_off" };
    Ok(answer(ctx, &board, &v["automation"], status))
}

pub async fn test(ctx: &Ctx, args: &Value) -> R {
    let (board, now) = the_automation(ctx, args).await?;
    let card = match s(args, "card") {
        Some(raw) => {
            let here = json!({ "workspace": board.ws, "board": board.id });
            Some(ctx.card(&here, raw).await?.id)
        }
        None => None,
    };
    let v = ctx
        .call(
            Method::POST,
            &format!("{}/automations/{}/test", board.path(), id_of(&now["id"])),
            json!({ "card_id": card }),
        )
        .await?;
    let outcome = &v["outcome"];
    Ok(tidy(json!({
        "status": "tested",
        "automation": now["name"],
        "message": outcome["message"],
        "would_happen": outcome["steps"],
        "cards_it_would_work_on": outcome["cards"],
        "note": "Nothing was changed or sent.",
    })))
}

pub async fn runs(ctx: &Ctx, args: &Value) -> R {
    let (board, one) = match s(args, "automation") {
        Some(_) => {
            let (board, a) = the_automation(ctx, args).await?;
            (board, Some(a["id"].as_str().unwrap_or("").to_owned()))
        }
        None => (ctx.board(args).await?, None),
    };
    let v = ctx
        .get(&format!(
            "{}/automation-runs{}",
            board.path(),
            query(&[
                ("automation", one),
                ("limit", Some(count(args, "limit", 30).to_string())),
            ])
        ))
        .await?;
    let rows: Vec<Value> = array(&v, "runs")
        .iter()
        .map(|r| {
            tidy(json!({
                "at": r["started_at"],
                "automation": r["automation_name"],
                "result": r["status"],
                "started_by": r["reason"],
                "as": r["run_by_name"],
                "card_id": r["card_id"],
                "card": r["card_title"],
                "message": r["message"],
            }))
        })
        .collect();
    Ok(json!({ "board_id": board.id, "board": board.title(), "runs": rows }))
}

pub async fn delete(ctx: &Ctx, args: &Value) -> R {
    let (board, now) = the_automation(ctx, args).await?;
    let path = format!("{}/automations/{}", board.path(), id_of(&now["id"]));
    ctx.call(Method::DELETE, &path, Value::Null).await?;
    Ok(json!({ "status": "deleted", "id": now["id"], "name": now["name"] }))
}
