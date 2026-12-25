//! Automation buttons and custom field values in words, so a client knows what
//! a button does before pressing it.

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

fn who(board: &Board, w: &Value) -> String {
    match w.as_str() {
        Some("me") => "whoever presses the button".into(),
        Some(_) => "the person in the change".into(),
        None => name(board, "people", &w["user"], "display_name"),
    }
}

fn plural(n: i64, one: &str) -> String {
    format!("{n} {one}{}", if n == 1 { "" } else { "s" })
}

fn action(board: &Board, a: &Value) -> String {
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
        "assign" => format!("assign {}", who(board, &a["who"])),
        "unassign" if a["who"].is_null() => "unassign everyone".into(),
        "unassign" => format!("unassign {}", who(board, &a["who"])),
        "add_label" => format!("add the label {}", label(board, &a["label_id"])),
        "remove_label" if a["label_id"].is_null() => "take off every label".into(),
        "remove_label" => format!("take off the label {}", label(board, &a["label_id"])),
        "set_priority" => format!("set the priority to {}", priority_name(&a["priority"])),
        "set_field" => format!("set the field {}", field(board, &a["field_id"])),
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
        "notify" => format!("notify {} with {:?}", text("to"), text("text")),
        "sort_list" => format!("sort {} by {}", list(board, &a["list_id"]), text("by")),
        "report" => "send a board summary as a notification".into(),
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
        "field" => format!(
            "the field {} fits ({})",
            field(board, &c["field_id"]),
            c["op"].as_str().unwrap_or("")
        ),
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

/// One button: what it is called, where it is pressed and what it does.
pub fn button(board: &Board, a: &Value) -> Value {
    let does: Vec<String> = array(a, "actions")
        .iter()
        .map(|x| action(board, x))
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
