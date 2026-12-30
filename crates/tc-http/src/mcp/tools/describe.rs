//! Automations and custom field values in words: a client knows what a button
//! does before pressing it, and a person what they are asked to approve.

use super::cards::priority_name;
use super::find::Board;
use super::*;

/// The name of a row of the board, or a hint that it is gone.
fn name(board: &Board, rows: &str, id: &Value, key: &str) -> String {
    board
        .rows(rows)
        .iter()
        .find(|r| &r["id"] == id)
        .and_then(|r| r[key].as_str())
        .map_or_else(
            || "something that no longer exists".into(),
            |n| format!("{n:?}"),
        )
}

fn list(board: &Board, id: &Value) -> String {
    name(board, "lists", id, "title")
}

fn label(board: &Board, id: &Value) -> String {
    name(board, "labels", id, "name")
}

fn field(board: &Board, id: &Value) -> String {
    name(board, "fields", id, "name")
}

fn who(board: &Board, w: &Value, me: &str) -> String {
    match w.as_str() {
        Some("me") => me.into(),
        Some(_) => "the person in the change".into(),
        None => name(board, "people", &w["user"], "display_name"),
    }
}

fn plural(n: i64, one: &str) -> String {
    format!("{n} {one}{}", if n == 1 { "" } else { "s" })
}

fn action(board: &Board, a: &Value, me: &str) -> String {
    let text = |key: &str| a[key].as_str().unwrap_or("").to_owned();
    let done = |yes: &str, no: &str| if a["done"] == true { yes } else { no }.to_owned();
    match a["type"].as_str().unwrap_or("") {
        "create_card" if a["template_id"].is_string() => {
            format!(
                "create a card from a template in {}",
                list(board, &a["list_id"])
            )
        }
        "create_card" => format!(
            "create the card {:?} in {}",
            text("title"),
            list(board, &a["list_id"])
        ),
        "copy_card" => format!("copy the card to {}", list(board, &a["list_id"])),
        "move_card" => format!(
            "move the card to the {} of {}",
            if a["top"] == true { "top" } else { "bottom" },
            list(board, &a["list_id"])
        ),
        "rename_card" => format!("rename the card to {:?}", text("title")),
        "append_description" => format!("add {:?} to the description", text("text")),
        "archive_card" => "archive the card".into(),
        "assign" => format!("assign {}", who(board, &a["who"], me)),
        "unassign" if a["who"].is_null() => "unassign everyone".into(),
        "unassign" => format!("unassign {}", who(board, &a["who"], me)),
        "add_label" => format!("add the label {}", label(board, &a["label_id"])),
        "remove_label" if a["label_id"].is_null() => "take off every label".into(),
        "remove_label" => format!("take off the label {}", label(board, &a["label_id"])),
        "set_priority" => format!("set the priority to {}", priority_name(&a["priority"])),
        "set_field" if a["value"].is_null() || a["value"] == "" => {
            format!("empty the field {}", field(board, &a["field_id"]))
        }
        "set_field" => format!(
            "set the field {} to {}",
            field(board, &a["field_id"]),
            compared(board, &a["field_id"], &a["value"])
        ),
        "set_date" => {
            let which = if a["which"] == "start" {
                "start"
            } else {
                "due date"
            };
            let days = a["days"].as_i64().unwrap_or(0);
            match a["mode"].as_str() {
                Some("clear") => format!("clear the {which}"),
                Some("shift") => format!("move the {which} by {}", plural(days, "day")),
                _ => format!("set the {which} to {} from today", plural(days, "day")),
            }
        }
        "add_checklist" => format!(
            "add the checklist {:?} with {}",
            text("title"),
            plural(array(a, "items").len() as i64, "item")
        ),
        "check_items" => done(
            "tick off every checklist item",
            "reopen every checklist item",
        ),
        "complete" => done("mark the card complete", "reopen the card"),
        "comment" => format!("comment {:?}", text("text")),
        "notify" => {
            let to = match a["to"].as_str() {
                Some("assignees") => "the card's members",
                Some("watchers") => "everyone who watches the card",
                Some("board") => "everyone on the board",
                _ => me,
            };
            format!("notify {to} with {:?}", text("text"))
        }
        "sort_list" => format!("sort {} by {}", list(board, &a["list_id"]), text("by")),
        "report" if a["to"] == "board" => "send everyone on the board a summary of it".into(),
        "report" => format!("send {me} a summary of the board"),
        other => other.replace('_', " "),
    }
}

fn condition(board: &Board, c: &Value) -> String {
    let lists = || {
        array(c, "list_ids")
            .iter()
            .map(|l| list(board, l))
            .collect::<Vec<_>>()
            .join(" or ")
    };
    match c["type"].as_str().unwrap_or("") {
        "group" => format!("({})", conditions(board, c)),
        "in_list" => format!("the card is in {}", lists()),
        "not_in_list" => format!("the card isn't in {}", lists()),
        "has_member" if c["user_id"].is_null() => "someone is assigned".into(),
        "has_member" => format!(
            "{} is assigned",
            name(board, "people", &c["user_id"], "display_name")
        ),
        "no_members" => "nobody is assigned".into(),
        "has_label" => format!("it has the label {}", label(board, &c["label_id"])),
        "not_label" => format!("it doesn't have the label {}", label(board, &c["label_id"])),
        "priority" => format!(
            "the priority is {} {}",
            match c["cmp"].as_str().unwrap_or("") {
                "gte" => "at least",
                "lte" => "at most",
                _ => "exactly",
            },
            priority_name(&c["value"])
        ),
        "due" => match c["state"].as_str().unwrap_or("") {
            "overdue" => "it is overdue",
            "due_today" => "it is due today",
            "due_week" => "it is due within a week",
            "set" => "it has a due date",
            _ => "it has no due date",
        }
        .into(),
        "completed" if c["value"] == true => "it is complete".into(),
        "completed" => "it isn't complete".into(),
        "keyword" => format!(
            "its title or description contains {:?}",
            c["text"].as_str().unwrap_or("")
        ),
        "field" => {
            let what = format!("the field {}", field(board, &c["field_id"]));
            let value = compared(board, &c["field_id"], &c["value"]);
            match c["op"].as_str().unwrap_or("") {
                "set" => format!("{what} has a value"),
                "unset" => format!("{what} is empty"),
                "neq" => format!("{what} isn't {value}"),
                "contains" => format!("{what} contains {value}"),
                "gt" => format!("{what} is more than {value}"),
                "lt" => format!("{what} is less than {value}"),
                _ => format!("{what} is {value}"),
            }
        }
        other => other.replace('_', " "),
    }
}

fn conditions(board: &Board, c: &Value) -> String {
    let joint = if c["op"] == "or" { " or " } else { " and " };
    array(c, "items")
        .iter()
        .map(|i| condition(board, i))
        .collect::<Vec<_>>()
        .join(joint)
}

/// A value an automation compares or sets, as people see it.
fn compared(board: &Board, field_id: &Value, value: &Value) -> String {
    let field = board.rows("fields").iter().find(|f| &f["id"] == field_id);
    match field.map_or_else(|| value.clone(), |f| field_value(f, value)) {
        Value::Bool(true) => "ticked".into(),
        Value::Bool(false) => "not ticked".into(),
        other => other.to_string(),
    }
}

fn span(minutes: i64) -> String {
    match minutes {
        n if n % 1440 == 0 => plural(n / 1440, "day"),
        n if n % 60 == 0 => plural(n / 60, "hour"),
        n => plural(n, "minute"),
    }
}

fn schedule(p: &Value) -> String {
    const DAYS: [&str; 7] = [
        "Monday",
        "Tuesday",
        "Wednesday",
        "Thursday",
        "Friday",
        "Saturday",
        "Sunday",
    ];
    let on = match p["freq"].as_str().unwrap_or("") {
        "daily" => "every day".into(),
        "weekdays" => "every weekday".into(),
        "weekly" => {
            let days: Vec<&str> = array(p, "weekdays")
                .iter()
                .filter_map(|d| DAYS.get((d.as_u64()? as usize).checked_sub(1)?).copied())
                .collect();
            format!("every week on {}", days.join(" and "))
        }
        _ => format!("every month on day {}", p["day"]),
    };
    format!(
        "{on} at {} ({})",
        p["time"].as_str().unwrap_or(""),
        p["tz"].as_str().unwrap_or("")
    )
}

/// What starts an automation.
fn trigger(board: &Board, a: &Value) -> String {
    let t = &a["trigger"];
    let person = |raw: &Value| {
        if raw.is_null() {
            "someone".into()
        } else {
            name(board, "people", raw, "display_name")
        }
    };
    let some_label = || {
        if t["label_id"].is_null() {
            "a label".into()
        } else {
            format!("the label {}", label(board, &t["label_id"]))
        }
    };
    let added = t["change"] == "added";
    match t["type"].as_str().unwrap_or("") {
        "card_created" if t["list_id"].is_null() => "when a card is created".into(),
        "card_created" => format!("when a card is created in {}", list(board, &t["list_id"])),
        "list_created" => "when a list is created".into(),
        "card_moved" if t["to_list_id"].is_null() => "when a card is moved to another list".into(),
        "card_moved" => format!("when a card is moved to {}", list(board, &t["to_list_id"])),
        "assignment" => format!(
            "when {} is {} a card",
            person(&t["user_id"]),
            if added { "assigned to" } else { "taken off" }
        ),
        "label" => format!(
            "when {} is {} a card",
            some_label(),
            if added { "put on" } else { "taken off" }
        ),
        "priority_changed" if t["to"].is_null() => "when a card's priority changes".into(),
        "priority_changed" => format!(
            "when a card's priority is set to {}",
            priority_name(&t["to"])
        ),
        "field_changed" if t["field_id"].is_null() => "when a custom field changes".into(),
        "field_changed" => format!("when the field {} changes", field(board, &t["field_id"])),
        "checklist_completed" => "when a checklist is completed".into(),
        "item_assigned" => format!(
            "when {} is assigned to a checklist item",
            person(&t["user_id"])
        ),
        "item_completed" => "when a checklist item is ticked off".into(),
        "item_overdue" => "when a checklist item becomes overdue".into(),
        "due_date_set" => "when a due date is set".into(),
        "completion" if t["done"] == true => "when a card is completed".into(),
        "completion" => "when a card is reopened".into(),
        "comment_added" if t["contains"].is_null() => "when somebody comments".into(),
        "comment_added" => format!("when a comment contains {}", t["contains"]),
        "schedule" => schedule(&a["schedule"]),
        "due_date" => match t["offset_minutes"].as_i64().unwrap_or(0) {
            0 => "when a card is due".into(),
            n if n < 0 => format!("{} before a card is due", span(-n)),
            n => format!("{} after a card was due", span(n)),
        },
        _ if a["kind"] == "board_button" => "when its button on the board is pressed".into(),
        _ => "when its button on a card is pressed".into(),
    }
}

/// An automation in sentences: what starts it, its conditions, what it does.
pub fn automation_lines(board: &Board, a: &Value) -> Vec<String> {
    let button = a["kind"].as_str().is_some_and(|k| k.ends_with("_button"));
    let me = if button {
        "whoever presses the button"
    } else {
        "the person it runs as"
    };
    let mut out = vec![format!("Starts {}.", trigger(board, a))];
    let only_if = conditions(board, &a["conditions"]);
    if !only_if.is_empty() {
        out.push(format!("Only if {only_if}."));
    }
    for x in array(a, "actions") {
        out.push(format!("Then: {}.", action(board, x, me)));
    }
    out
}

/// One button: what it is called, where it is pressed and what it does.
pub fn button(board: &Board, a: &Value) -> Value {
    let does: Vec<String> = array(a, "actions")
        .iter()
        .map(|x| action(board, x, "whoever presses the button"))
        .collect();
    let only_if = conditions(board, &a["conditions"]);
    tidy(json!({
        "id": a["id"],
        "name": a["name"],
        "pressed_on": if a["kind"] == "card_button" { "a card" } else { "the board" },
        "does": does,
        "only_if": only_if,
        "last_run_at": a["last_run_at"],
    }))
}

/// A custom field's value as people see it: options by their label.
pub fn field_value(field: &Value, value: &Value) -> Value {
    if field["kind"] != "dropdown" {
        return value.clone();
    }
    array(field, "options")
        .iter()
        .find(|o| &o["id"] == value)
        .map_or_else(|| value.clone(), |o| o["label"].clone())
}
