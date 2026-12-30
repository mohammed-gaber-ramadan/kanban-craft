//! Copies of boards and lists, templates, checklist items that become cards,
//! and what is archived. What can come along is the website's own choice of
//! parts; what couldn't is always said.

use super::cards::answer;
use super::find::{pick, CardAt};
use super::write::{all_items, board_answer, list_answer, workspace_row};
use super::*;

/// What a copied card can take along.
pub const CARD_PARTS: [&str; 10] = [
    "description",
    "labels",
    "priority",
    "checklists",
    "progress",
    "fields",
    "assignees",
    "dates",
    "attachments",
    "relations",
];

/// What a copied board, or a template of it, can take along.
pub const BOARD_PARTS: [&str; 13] = [
    "cards",
    "descriptions",
    "checklists",
    "labels",
    "priorities",
    "fields",
    "field_values",
    "appearance",
    "settings",
    "relations",
    "assignees",
    "dates",
    "attachments",
];

/// The parts a call names: what isn't named stays as the website has it.
pub fn parts(all: &[&str], args: &Value) -> R {
    let (with, without) = (strings(args, "include"), strings(args, "leave_out"));
    let mut out = json!({});
    for part in all {
        match (with.contains(part), without.contains(part)) {
            (true, true) => {
                return Err(ToolError::new(
                    "one_or_the_other",
                    format!("{part:?} is both in `include` and in `leave_out`."),
                ))
            }
            (true, false) => out[*part] = json!(true),
            (false, true) => out[*part] = json!(false),
            (false, false) => {}
        }
    }
    Ok(out)
}

/// Says what couldn't come along: counts of things, and names of extensions.
pub fn say_skipped(out: &mut Value, skipped: &Value) {
    let left: Map<String, Value> = skipped
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(_, n)| {
            n.as_i64().is_some_and(|n| n > 0) || n.as_array().is_some_and(|a| !a.is_empty())
        })
        .map(|(k, n)| {
            let key = match k.as_str() {
                "members" => "members_who_cant_open_it",
                "files" => "files_that_couldnt_be_copied",
                "extensions" => "extensions_turned_off_here",
                other => other,
            };
            (key.to_owned(), n.clone())
        })
        .collect();
    if !left.is_empty() {
        out["not_copied"] = Value::Object(left);
    }
}

fn zone(ctx: &Ctx, args: &Value) -> Option<String> {
    s(args, "timezone")
        .map(str::to_owned)
        .or_else(|| ctx.identity.user.time_zone.clone())
}

// ------------------------------------------------------------ boards and lists

pub async fn copy_board(ctx: &Ctx, args: &Value) -> R {
    let board = ctx.board(args).await?;
    let w = workspace_row(ctx, board.ws).await?;
    let v = ctx
        .call(
            Method::POST,
            &format!("{}/copy", board.path()),
            json!({
                "title": s(args, "title"),
                "private": yes(args, "private"),
                "include": parts(&BOARD_PARTS, args)?,
                "timezone": zone(ctx, args),
            }),
        )
        .await?;
    let mut out = board_answer(ctx, &w, &v["board"], "created");
    out["copied_from"] = json!(board.id);
    say_skipped(&mut out, &v["skipped"]);
    if v["cards_left_out"].as_i64().is_some_and(|n| n > 0) {
        out["cards_left_out"] = v["cards_left_out"].clone();
    }
    Ok(out)
}

pub async fn copy_list(ctx: &Ctx, args: &Value) -> R {
    let board = ctx.board(args).await?;
    let list = board.list(s(args, "list").unwrap_or(""))?;
    let to = match s(args, "to_board") {
        Some(_) => Some(
            ctx.board_at(
                &json!({ "workspace": board.ws, "to_board": args["to_board"] }),
                "to_board",
            )
            .await?,
        ),
        None => None,
    };
    if to.as_ref().is_some_and(|t| t.ws != board.ws) {
        return Err(other_workspace());
    }
    let title = s(args, "title").unwrap_or_else(|| list["title"].as_str().unwrap_or(""));
    let v = ctx
        .call(
            Method::POST,
            &format!("{}/lists/{}/copy", board.path(), id_of(&list["id"])),
            json!({ "title": title, "to_board_id": to.as_ref().map(|t| t.id) }),
        )
        .await?;
    let there = to.as_ref().unwrap_or(&board);
    let mut out = list_answer(ctx, there, &v["list"], "created");
    out["copied_from"] = list["id"].clone();
    Ok(out)
}

fn other_workspace() -> ToolError {
    ToolError::new(
        "not_found",
        "The target board doesn't exist in this workspace, or this token can't see it. Lists stay within one workspace.",
    )
    .with("argument", json!("to_board"))
}

/// `move_list` with `to_board`: the list and its cards go to its end.
pub async fn transfer_list(ctx: &Ctx, args: &Value) -> R {
    let board = ctx.board(args).await?;
    let list = board.list(s(args, "list").unwrap_or(""))?;
    let to = ctx
        .board_at(
            &json!({ "workspace": board.ws, "to_board": args["to_board"] }),
            "to_board",
        )
        .await?;
    if to.ws != board.ws {
        return Err(other_workspace());
    }
    if to.id == board.id {
        return super::write::place_list(ctx, args).await;
    }
    if s(args, "position").is_some_and(|p| p != "last") {
        return Err(ToolError::new(
            "position_not_offered",
            "On another board a list goes to the end (position last). Move it there afterwards.",
        ));
    }
    ctx.call(
        Method::POST,
        &format!("{}/lists/{}/transfer", board.path(), id_of(&list["id"])),
        json!({ "to_board_id": to.id }),
    )
    .await?;
    Ok(list_answer(ctx, &to, list, "moved"))
}

pub async fn sort_list(ctx: &Ctx, args: &Value) -> R {
    let board = ctx.board(args).await?;
    let list = board.list(s(args, "list").unwrap_or(""))?;
    ctx.call(
        Method::POST,
        &format!("{}/lists/{}/sort", board.path(), id_of(&list["id"])),
        json!({ "by": s(args, "by") }),
    )
    .await?;
    let now = ctx.load_board(board.ws, board.id).await?;
    let mut out = list_answer(ctx, &board, list, "sorted");
    out["cards"] = json!(now
        .cards_in(&list["id"])
        .iter()
        .map(|c| json!({ "id": c["id"], "title": c["title"] }))
        .collect::<Vec<_>>());
    Ok(out)
}

pub async fn archived(ctx: &Ctx, args: &Value) -> R {
    let board = ctx.board(args).await?;
    let v = ctx.get(&format!("{}/archived", board.path())).await?;
    let most = count(args, "limit", 50);
    let rows = |key: &str, what: fn(&Value) -> Value| -> Vec<Value> {
        array(&v["archived"], key)
            .iter()
            .take(most)
            .map(|x| tidy(what(x)))
            .collect()
    };
    Ok(json!({
        "board_id": board.id,
        "board": board.title(),
        "lists": rows("lists", |l| json!({ "id": l["id"], "title": l["title"], "cards": l["card_count"], "archived_at": l["archived_at"] })),
        "lists_total": array(&v["archived"], "lists").len(),
        "cards": rows("cards", |c| json!({
            "id": c["id"], "title": c["title"], "list": c["list_title"],
            "list_is_archived_too": if c["list_archived"] == true { json!(true) } else { Value::Null },
            "archived_at": c["archived_at"],
        })),
        "cards_total": array(&v["archived"], "cards").len(),
    }))
}

pub async fn item_to_card(ctx: &Ctx, args: &Value) -> R {
    let at = ctx.the_card(args).await?;
    let detail = ctx.detail(&at).await?;
    let items = all_items(&detail);
    let item = pick(
        &items,
        s(args, "item").unwrap_or(""),
        "text",
        "checklist item",
    )?;
    let list = match s(args, "to_list") {
        Some(raw) => ctx.load_board(at.ws, at.board).await?.list(raw)?["id"].clone(),
        None => detail["card"]["list_id"].clone(),
    };
    let title = s(args, "title").unwrap_or_else(|| item["text"].as_str().unwrap_or(""));
    let keep = |key: &str, normally: bool| args[key].as_bool().unwrap_or(normally);
    let v = ctx
        .call(
            Method::POST,
            &format!("{}/checklist-items/{}/card", at.path(), id_of(&item["id"])),
            json!({
                "title": title, "list_id": list,
                "keep_assignee": keep("keep_assignee", true),
                "keep_due": keep("keep_due", true),
                "keep_done": keep("keep_done", false),
            }),
        )
        .await?;
    let from = at.id;
    let card = CardAt {
        id: id_of(&v["id"]),
        ..at
    };
    let mut out = answer(ctx, card, "created", Vec::new()).await;
    out["was_checklist_item_of"] = json!(from);
    Ok(out)
}

// ----------------------------------------------------------------- templates

/// The workspace and every template in it, starters included, as the gallery
/// has them.
async fn gallery(ctx: &Ctx, args: &Value) -> R<(Value, Vec<Value>)> {
    let w = ctx.workspace(args).await?;
    let v = ctx
        .get(&format!(
            "/workspaces/{}/templates?view=preview",
            id_of(&w["id"])
        ))
        .await?;
    let mut rows = array(&v, "templates").to_vec();
    rows.extend(array(&v, "starters").iter().map(|t| {
        let mut t = t.clone();
        t["scope"] = json!("built-in");
        t
    }));
    Ok((w, rows))
}

/// A template people made (not a built-in one), and its workspace.
pub async fn own_template(ctx: &Ctx, args: &Value) -> R<(Value, Value)> {
    let (w, mut rows) = gallery(ctx, args).await?;
    rows.retain(|t| t["scope"] != "built-in");
    let one = pick(&rows, s(args, "template").unwrap_or(""), "name", "template")?.clone();
    if one["can_edit"] == false {
        return Err(explain("forbidden", None, 403));
    }
    Ok((w, one))
}

fn template_row(w: &Value, t: &Value) -> Value {
    tidy(json!({
        "id": t["id"],
        "kind": t["kind"],
        "name": t["name"],
        "description": t["description"],
        "category": t["category"],
        "from": t["scope"].as_str().unwrap_or("built-in"),
        "owner": t["owner_name"],
        "you_can_change": t["can_edit"],
        "updated_at": t["updated_at"],
        "workspace": w["name"],
    }))
}

pub async fn template(ctx: &Ctx, args: &Value) -> R {
    let (w, rows) = gallery(ctx, args).await?;
    let t = pick(&rows, s(args, "template").unwrap_or(""), "name", "template")?;
    let mut out = template_row(&w, t);
    if t["kind"] == "board" {
        out["content"] = tidy(t["preview"].clone());
    } else {
        let c = &t["payload"];
        let lists: Vec<Value> = array(c, "checklists")
            .iter()
            .map(|k| {
                let items: Vec<&Value> = array(k, "items")
                    .iter()
                    .map(|i| if i.is_string() { i } else { &i["text"] })
                    .collect();
                json!({ "title": k["title"], "items": items })
            })
            .collect();
        out["content"] = tidy(json!({
            "title": c["title"],
            "description": c["description"],
            "labels": array(c, "labels").iter().map(|l| &l["name"]).collect::<Vec<_>>(),
            "priority": super::cards::priority_name(&c["priority"]),
            "checklists": lists,
            "fields": array(c, "fields").iter().map(|f| &f["name"]).collect::<Vec<_>>(),
            "members": array(c, "assignees").len(),
            "links": array(c, "links").len(),
            "files": array(c, "files").len(),
        }));
    }
    Ok(out)
}

fn scope_of(args: &Value) -> Option<&'static str> {
    args["shared"]
        .as_bool()
        .map(|on| if on { "workspace" } else { "personal" })
}

pub async fn save_template(ctx: &Ctx, args: &Value) -> R {
    let mut body = json!({
        "name": s(args, "name"),
        "description": s(args, "description").unwrap_or(""),
        "category": s(args, "category").unwrap_or("General"),
        "scope": scope_of(args).unwrap_or("personal"),
    });
    let ws = if s(args, "card").is_some() {
        if !array(args, "include").is_empty() || !array(args, "leave_out").is_empty() {
            return Err(ToolError::new(
                "one_or_the_other",
                "`include` and `leave_out` are for templates of a whole board; a card goes in with everything it has.",
            ));
        }
        let at = ctx.the_card(args).await?;
        body["from_card"] = json!({ "board_id": at.board, "card_id": at.id });
        at.ws
    } else {
        let board = ctx.board(args).await?;
        body["from_board"] = json!({ "board_id": board.id, "include": parts(&BOARD_PARTS, args)? });
        board.ws
    };
    let v = ctx
        .call(Method::POST, &format!("/workspaces/{ws}/templates"), body)
        .await?;
    let w = workspace_row(ctx, ws).await?;
    let mut out = template_row(&w, &v["template"]);
    out["status"] = json!("created");
    if v["cards_left_out"].as_i64().is_some_and(|n| n > 0) {
        out["cards_left_out"] = v["cards_left_out"].clone();
    }
    Ok(out)
}

pub async fn update_template(ctx: &Ctx, args: &Value) -> R {
    let (w, t) = own_template(ctx, args).await?;
    let mut change = json!({});
    for key in ["name", "description", "category"] {
        if let Some(text) = s(args, key) {
            change[key] = json!(text);
        }
    }
    if let Some(scope) = scope_of(args) {
        change["scope"] = json!(scope);
    }
    if change == json!({}) {
        return Err(ToolError::new(
            "nothing_to_change",
            "Say what to change: name, description, category or shared.",
        ));
    }
    let v = ctx
        .call(
            Method::PATCH,
            &format!(
                "/workspaces/{}/templates/{}",
                id_of(&w["id"]),
                id_of(&t["id"])
            ),
            change,
        )
        .await?;
    let mut out = template_row(&w, &v["template"]);
    out["status"] = json!("updated");
    Ok(out)
}

pub async fn delete_template(ctx: &Ctx, args: &Value) -> R {
    let (w, t) = own_template(ctx, args).await?;
    ctx.call(
        Method::DELETE,
        &format!(
            "/workspaces/{}/templates/{}",
            id_of(&w["id"]),
            id_of(&t["id"])
        ),
        Value::Null,
    )
    .await?;
    Ok(json!({ "status": "deleted", "id": t["id"], "name": t["name"], "workspace": w["name"] }))
}
