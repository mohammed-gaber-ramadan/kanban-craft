//! Tools that change workspaces, boards, lists, labels, checklists, comments
//! and attachments, use templates and press automation buttons.
//!
//! Same rule as for cards: an error means nothing was changed.

use super::cards::{answer, make_checklist, make_item, next_color, plan_items};
use super::find::{pick, Board, CardAt};
use super::read::{checklist_row, short_board, short_workspace, template_rows};
use super::*;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use tc_core::validation;

fn nothing_to_change(what: &str) -> ToolError {
    ToolError::new(
        "nothing_to_change",
        format!("Say what should change: {what}."),
    )
}

/// The given text arguments as a request body, plus the version last read.
fn changes(args: &Value, keys: &[&str], row: &Value) -> R {
    let mut body = Map::new();
    for key in keys {
        if let Some(v) = s(args, key) {
            body.insert((*key).into(), json!(v));
        }
    }
    if body.is_empty() {
        return Err(nothing_to_change(&keys.join(" or ")));
    }
    body.insert("expected_version".into(), row["version"].clone());
    Ok(Value::Object(body))
}

// ----------------------------------------------------- workspaces and boards

pub async fn create_workspace(ctx: &Ctx, args: &Value) -> R {
    let body = json!({ "name": args["name"], "description": s(args, "description").unwrap_or("") });
    let v = ctx.call(Method::POST, "/workspaces", body).await?;
    let mut out = short_workspace(ctx, &v["workspace"]);
    out["status"] = json!("created");
    Ok(out)
}

pub async fn update_workspace(ctx: &Ctx, args: &Value) -> R {
    let w = ctx.workspace(args).await?;
    let body = changes(args, &["name", "description"], &w)?;
    let path = format!("/workspaces/{}", id_of(&w["id"]));
    let v = ctx.call(Method::PATCH, &path, body).await?;
    let mut out = short_workspace(ctx, &v["workspace"]);
    out["status"] = json!("updated");
    Ok(out)
}

pub fn board_answer(ctx: &Ctx, ws: &Value, board: &Value, status: &str) -> Value {
    let mut out = short_board(ctx, ws, board);
    out["status"] = json!(status);
    out
}

/// The workspace row a board belongs to.
pub async fn workspace_row(ctx: &Ctx, ws: Uuid) -> R {
    let all = ctx.all_workspaces().await?;
    all.into_iter()
        .find(|w| id_of(&w["id"]) == ws)
        .ok_or_else(|| explain("not_found", None, 404))
}

pub async fn create_board(ctx: &Ctx, args: &Value) -> R {
    let w = ctx.workspace(args).await?;
    let ws = id_of(&w["id"]);
    let mut lists = Vec::new();
    for t in strings(args, "lists") {
        lists.push(validation::list_title(t)?);
    }
    let mut labels: Vec<(String, Option<&str>)> = Vec::new();
    for l in array(args, "labels") {
        let name = validation::label_name(s(l, "name").unwrap_or(""))?;
        if !labels.iter().any(|(n, _)| same(n, &name)) {
            labels.push((name, s(l, "color")));
        }
    }
    let body = json!({
        "title": args["title"],
        "description": s(args, "description").unwrap_or(""),
        "visibility": if yes(args, "private") { "private" } else { "workspace" },
    });
    let v = ctx
        .call(Method::POST, &format!("/workspaces/{ws}/boards"), body)
        .await?;
    let id = id_of(&v["board"]["id"]);
    let path = format!("/workspaces/{ws}/boards/{id}");
    let mut st = Steps::default();
    for title in &lists {
        let made = ctx
            .call(
                Method::POST,
                &format!("{path}/lists"),
                json!({ "title": title }),
            )
            .await;
        st.add(&format!("list {title:?}"), made);
    }
    if !labels.is_empty() {
        let empty = ctx.load_board(ws, id).await;
        for (i, (name, color)) in labels.iter().enumerate() {
            let color = match (color, &empty) {
                (Some(c), _) => *c,
                (None, Ok(board)) => next_color(board, i),
                (None, Err(_)) => "blue",
            };
            let made = ctx
                .call(
                    Method::POST,
                    &format!("{path}/labels"),
                    json!({ "name": name, "color": color }),
                )
                .await;
            st.add(&format!("label {name:?}"), made);
        }
    }
    let problems = st.finish(true)?;
    let mut out = board_answer(ctx, &w, &v["board"], "created");
    if let Ok(board) = ctx.load_board(ws, id).await {
        let rows = |key: &str, name: &str| -> Vec<Value> {
            board
                .rows(key)
                .iter()
                .map(|r| json!({ "id": r["id"], name: r[name] }))
                .collect()
        };
        out["lists"] = json!(rows("lists", "title"));
        out["labels"] = json!(rows("labels", "name"));
    }
    Ok(with_problems(out, problems))
}

pub async fn update_board(ctx: &Ctx, args: &Value) -> R {
    let board = ctx.board(args).await?;
    let version = json!({ "version": board.field("version") });
    let body = changes(args, &["title", "description"], &version)?;
    let v = ctx.call(Method::PATCH, &board.path(), body).await?;
    let w = workspace_row(ctx, board.ws).await?;
    Ok(board_answer(ctx, &w, &v["board"], "updated"))
}

async fn set_board_archived(ctx: &Ctx, args: &Value, archive: bool) -> R {
    let raw = s(args, "board").unwrap_or("");
    let (ws, id) = ctx.board_ids(args, raw, !archive).await?;
    let (verb, status) = if archive {
        ("archive", "archived")
    } else {
        ("restore", "restored")
    };
    let path = format!("/workspaces/{ws}/boards/{id}/{verb}");
    let v = ctx.call(Method::POST, &path, Value::Null).await?;
    let w = workspace_row(ctx, ws).await?;
    Ok(board_answer(ctx, &w, &v["board"], status))
}

pub async fn archive_board(ctx: &Ctx, args: &Value) -> R {
    set_board_archived(ctx, args, true).await
}

pub async fn restore_board(ctx: &Ctx, args: &Value) -> R {
    set_board_archived(ctx, args, false).await
}

// --------------------------------------------------------------------- lists

pub async fn create_lists(ctx: &Ctx, args: &Value) -> R {
    let board = ctx.board(args).await?;
    let mut titles = Vec::new();
    for t in strings(args, "titles") {
        titles.push(validation::list_title(t)?);
    }
    let path = format!("{}/lists", board.path());
    let mut results = Vec::new();
    for (i, title) in titles.iter().enumerate() {
        let work = async {
            let v = ctx
                .call(Method::POST, &path, json!({ "title": title }))
                .await?;
            Ok(json!({ "status": "created", "id": v["list"]["id"], "title": v["list"]["title"] }))
        };
        results.push(ctx.once(i, work).await);
    }
    Ok(bulk_answer(results, on_board(ctx, &board)))
}

fn on_board(ctx: &Ctx, board: &Board) -> Value {
    json!({ "board": { "id": board.id, "title": board.title(), "url": ctx.board_url(board.ws, board.id) } })
}

pub fn list_answer(ctx: &Ctx, board: &Board, list: &Value, status: &str) -> Value {
    let mut out = on_board(ctx, board);
    out["status"] = json!(status);
    out["id"] = list["id"].clone();
    out["title"] = list["title"].clone();
    out
}

pub async fn rename_list(ctx: &Ctx, args: &Value) -> R {
    let board = ctx.board(args).await?;
    let list = board.list(s(args, "list").unwrap_or(""))?;
    let v = ctx
        .call(
            Method::PATCH,
            &format!("{}/lists/{}", board.path(), id_of(&list["id"])),
            json!({ "title": args["title"], "expected_version": list["version"] }),
        )
        .await?;
    Ok(list_answer(ctx, &board, &v["list"], "renamed"))
}

pub async fn move_list(ctx: &Ctx, args: &Value) -> R {
    if s(args, "to_board").is_some() {
        return super::copies::transfer_list(ctx, args).await;
    }
    place_list(ctx, args).await
}

/// Puts a list somewhere else on its own board.
pub async fn place_list(ctx: &Ctx, args: &Value) -> R {
    let board = ctx.board(args).await?;
    let list = board.list(s(args, "list").unwrap_or(""))?;
    let rest: Vec<&Value> = board
        .rows("lists")
        .iter()
        .filter(|l| l["id"] != list["id"])
        .collect();
    let position = s(args, "position").unwrap_or("last");
    // The place among the other lists: 0 is before all of them.
    let place = match position {
        "first" => 0,
        "before" | "after" => {
            let raw = s(args, "other_list").ok_or_else(|| {
                ToolError::new(
                    "invalid_arguments",
                    format!("Say which list to put it {position} with `other_list`."),
                )
            })?;
            let other = board.list(raw)?;
            let i = rest
                .iter()
                .position(|l| l["id"] == other["id"])
                .ok_or_else(|| {
                    ToolError::new("invalid_arguments", "A list can't be moved next to itself.")
                })?;
            i + usize::from(position == "after")
        }
        _ => rest.len(),
    };
    let at = |i: Option<usize>| i.and_then(|i| rest.get(i)).map(|l| l["id"].clone());
    let body = json!({ "prev_list_id": at(place.checked_sub(1)), "next_list_id": at(Some(place)) });
    let id = id_of(&list["id"]);
    ctx.call(
        Method::POST,
        &format!("{}/lists/{id}/move", board.path()),
        body,
    )
    .await?;
    let mut out = list_answer(ctx, &board, list, "moved");
    if let Ok(now) = ctx.load_board(board.ws, board.id).await {
        out["order"] = json!(now
            .rows("lists")
            .iter()
            .map(|l| &l["title"])
            .collect::<Vec<_>>());
    }
    Ok(out)
}

pub async fn archive_list(ctx: &Ctx, args: &Value) -> R {
    let board = ctx.board(args).await?;
    let list = board.list(s(args, "list").unwrap_or(""))?;
    let cards = board.cards_in(&list["id"]).len();
    let path = format!("{}/lists/{}/archive", board.path(), id_of(&list["id"]));
    ctx.call(Method::POST, &path, Value::Null).await?;
    let mut out = list_answer(ctx, &board, list, "archived");
    out["cards_archived_with_it"] = json!(cards);
    Ok(out)
}

pub async fn restore_list(ctx: &Ctx, args: &Value) -> R {
    let board = ctx.board(args).await?;
    let v = ctx.get(&format!("{}/archived", board.path())).await?;
    let list = pick(
        array(&v["archived"], "lists"),
        s(args, "list").unwrap_or(""),
        "title",
        "archived list",
    )?;
    let path = format!("{}/lists/{}/restore", board.path(), id_of(&list["id"]));
    ctx.call(Method::POST, &path, Value::Null).await?;
    Ok(list_answer(ctx, &board, list, "restored"))
}

// -------------------------------------------------------------------- labels

fn label_answer(ctx: &Ctx, board: &Board, label: &Value, status: &str) -> Value {
    let mut out = on_board(ctx, board);
    out["status"] = json!(status);
    for key in ["id", "name", "color"] {
        out[key] = label[key].clone();
    }
    out
}

pub async fn create_label(ctx: &Ctx, args: &Value) -> R {
    let board = ctx.board(args).await?;
    let name = s(args, "name").unwrap_or("");
    let twin = board
        .rows("labels")
        .iter()
        .find(|l| l["name"].as_str().is_some_and(|n| same(n, name)));
    if let Some(l) = twin {
        // A second label of the same name would only be confusing.
        return Ok(label_answer(ctx, &board, l, "exists_already"));
    }
    let color = s(args, "color").unwrap_or_else(|| next_color(&board, 0));
    let v = ctx
        .call(
            Method::POST,
            &format!("{}/labels", board.path()),
            json!({ "name": name, "color": color }),
        )
        .await?;
    Ok(label_answer(ctx, &board, &v["label"], "created"))
}

pub async fn update_label(ctx: &Ctx, args: &Value) -> R {
    let board = ctx.board(args).await?;
    let label = board.label(s(args, "label").unwrap_or(""))?;
    let (name, color) = (s(args, "name"), s(args, "color"));
    if name.is_none() && color.is_none() {
        return Err(nothing_to_change("name or color"));
    }
    let new = |given: Option<&str>, key: &str| given.map_or(label[key].clone(), |x| json!(x));
    let v = ctx
        .call(
            Method::PATCH,
            &format!("{}/labels/{}", board.path(), id_of(&label["id"])),
            json!({ "name": new(name, "name"), "color": new(color, "color") }),
        )
        .await?;
    Ok(label_answer(ctx, &board, &v["label"], "updated"))
}

pub async fn delete_label(ctx: &Ctx, args: &Value) -> R {
    let board = ctx.board(args).await?;
    let label = board.label(s(args, "label").unwrap_or(""))?;
    let path = format!("{}/labels/{}", board.path(), id_of(&label["id"]));
    ctx.call(Method::DELETE, &path, Value::Null).await?;
    Ok(label_answer(ctx, &board, label, "deleted"))
}

// ---------------------------------------------------------------- checklists

/// The start of an answer about something on a card.
pub async fn on_card(ctx: &Ctx, at: &CardAt, status: &str) -> Value {
    let title = ctx
        .detail(at)
        .await
        .map_or(Value::Null, |d| d["card"]["title"].clone());
    json!({
        "status": status,
        "card_id": at.id,
        "card": title,
        "url": ctx.card_url(at.ws, at.board, at.id),
    })
}

pub fn checklists(detail: &Value) -> &[Value] {
    array(&detail["extras"], "checklists")
}

/// A checklist as it is now, with its items.
async fn checklist_now(ctx: &Ctx, at: &CardAt, id: Uuid) -> Value {
    ctx.detail(at).await.map_or(Value::Null, |d| {
        checklists(&d)
            .iter()
            .find(|c| id_of(&c["id"]) == id)
            .map_or(Value::Null, checklist_row)
    })
}

fn not_archived(detail: &Value) -> R<()> {
    if detail["card"]["archived"] == true {
        return Err(explain("card_archived", None, 409));
    }
    Ok(())
}

pub async fn add_checklist(ctx: &Ctx, args: &Value) -> R {
    let at = ctx.the_card(args).await?;
    let title = validation::checklist_title(s(args, "title").unwrap_or(""))?;
    let board = ctx.load_board(at.ws, at.board).await?;
    let items = plan_items(ctx, &board, array(args, "items"), s(args, "timezone")).await?;
    let (id, problems) = make_checklist(ctx, &at, &title, &items).await?;
    let mut out = on_card(ctx, &at, "created").await;
    out["checklist"] = checklist_now(ctx, &at, id).await;
    Ok(with_problems(out, problems))
}

pub async fn rename_checklist(ctx: &Ctx, args: &Value) -> R {
    let at = ctx.the_card(args).await?;
    let detail = ctx.detail(&at).await?;
    let raw = s(args, "checklist").unwrap_or("");
    let id = id_of(&pick(checklists(&detail), raw, "title", "checklist")?["id"]);
    ctx.call(
        Method::PATCH,
        &format!("{}/checklists/{id}", at.path()),
        json!({ "title": args["title"] }),
    )
    .await?;
    let mut out = on_card(ctx, &at, "renamed").await;
    out["checklist"] = checklist_now(ctx, &at, id).await;
    Ok(out)
}

pub async fn delete_checklist(ctx: &Ctx, args: &Value) -> R {
    let at = ctx.the_card(args).await?;
    let detail = ctx.detail(&at).await?;
    let raw = s(args, "checklist").unwrap_or("");
    let list = pick(checklists(&detail), raw, "title", "checklist")?;
    let path = format!("{}/checklists/{}", at.path(), id_of(&list["id"]));
    ctx.call(Method::DELETE, &path, Value::Null).await?;
    let mut out = on_card(ctx, &at, "deleted").await;
    // What was removed, so it can be written again if this was a mistake.
    out["deleted_checklist"] = checklist_row(list);
    Ok(out)
}

pub async fn add_items(ctx: &Ctx, args: &Value) -> R {
    let at = ctx.the_card(args).await?;
    let detail = ctx.detail(&at).await?;
    not_archived(&detail)?;
    let all = checklists(&detail);
    let list = match (s(args, "checklist"), all) {
        (Some(raw), _) => pick(all, raw, "title", "checklist")?,
        (None, [one]) => one,
        (None, []) => {
            return Err(ToolError::new(
                "no_checklist",
                "The card has no checklist yet. Create one with add_checklist.",
            ))
        }
        (None, many) => {
            let rows: Vec<Value> = many
                .iter()
                .map(|c| json!({ "id": c["id"], "name": c["title"] }))
                .collect();
            return Err(ToolError::new(
                "checklist_needed",
                "The card has several checklists: say which one with `checklist`.",
            )
            .with("candidates", json!(rows)));
        }
    };
    let id = id_of(&list["id"]);
    let board = ctx.load_board(at.ws, at.board).await?;
    let items = plan_items(ctx, &board, array(args, "items"), s(args, "timezone")).await?;
    let mut results = Vec::new();
    for (i, item) in items.iter().enumerate() {
        let work = async {
            let (item_id, problems) = make_item(ctx, &at, id, item).await?;
            Ok(with_problems(
                json!({ "status": "created", "id": item_id, "text": item.text }),
                problems,
            ))
        };
        results.push(ctx.once(i, work).await);
    }
    let mut out = on_card(ctx, &at, "done").await;
    let now = checklist_now(ctx, &at, id).await;
    out["checklist"] = json!({ "id": now["id"], "title": now["title"], "done": now["done"], "total": now["total"] });
    Ok(bulk_answer(results, out))
}

/// Every item of a card, whichever checklist it is on.
pub fn all_items(detail: &Value) -> Vec<Value> {
    checklists(detail)
        .iter()
        .flat_map(|c| array(c, "items").iter().cloned())
        .collect()
}

pub async fn update_items(ctx: &Ctx, args: &Value) -> R {
    let at = ctx.the_card(args).await?;
    let detail = ctx.detail(&at).await?;
    not_archived(&detail)?;
    let board = ctx.load_board(at.ws, at.board).await?;
    let items = all_items(&detail);
    let tz = s(args, "timezone");
    let mut planned: Vec<(Uuid, Value)> = Vec::new();
    for (i, change) in array(args, "items").iter().enumerate() {
        let one = async {
            let item = pick(
                &items,
                s(change, "item").unwrap_or(""),
                "text",
                "checklist item",
            )?;
            let mut body = Map::new();
            if let Some(t) = s(change, "text") {
                body.insert("text".into(), json!(validation::checklist_item(t)?));
            }
            if let Some(done) = change["done"].as_bool() {
                body.insert("done".into(), json!(done));
            }
            let both = |what: &str| {
                ToolError::new(
                    "invalid_arguments",
                    format!("{what} can be set or removed, not both."),
                )
            };
            match (s(change, "assignee"), yes(change, "unassign")) {
                (Some(_), true) => return Err(both("The responsible person")),
                (Some(raw), false) => {
                    let who = id_of(&board.person(raw, ctx.me())?["id"]);
                    body.insert("assignee_id".into(), json!(who));
                }
                (None, true) => {
                    body.insert("assignee_id".into(), Value::Null);
                }
                (None, false) => {}
            }
            match (ctx.time(change, "due", tz).await?, yes(change, "clear_due")) {
                (Some(_), true) => return Err(both("The deadline")),
                (Some(t), false) => {
                    body.insert("due_at".into(), json!(rfc3339(t)));
                }
                (None, true) => {
                    body.insert("due_at".into(), Value::Null);
                }
                (None, false) => {}
            }
            match (
                change["reminder_minutes"].as_i64(),
                yes(change, "clear_reminder"),
            ) {
                (Some(_), true) => return Err(both("The reminder")),
                (Some(n), false) => {
                    body.insert("reminder_minutes".into(), json!(n));
                }
                (None, true) => {
                    body.insert("reminder_minutes".into(), Value::Null);
                }
                (None, false) => {}
            }
            if body.is_empty() {
                return Err(nothing_to_change(
                    "text, done, assignee, due or reminder_minutes",
                ));
            }
            Ok((id_of(&item["id"]), Value::Object(body)))
        };
        let (id, body) = one
            .await
            .map_err(|e: ToolError| e.with("index", json!(i)))?;
        if planned.iter().any(|(x, _)| *x == id) {
            return Err(ToolError::new(
                "item_twice",
                "The same item is listed twice. List each item once.",
            )
            .with("index", json!(i)));
        }
        planned.push((id, body));
    }
    let mut results = Vec::new();
    for (i, (id, body)) in planned.into_iter().enumerate() {
        let path = format!("{}/checklist-items/{id}", at.path());
        results.push(match ctx.call(Method::PATCH, &path, body).await {
            Ok(_) => json!({ "index": i, "id": id, "status": "updated" }),
            Err(e) => json!({ "index": i, "id": id, "status": "failed", "error": e.as_value() }),
        });
    }
    let mut out = on_card(ctx, &at, "done").await;
    if let Ok(now) = ctx.detail(&at).await {
        let rows = all_items(&now);
        for r in &mut results {
            if let Some(item) = rows.iter().find(|x| x["id"] == r["id"]) {
                r["text"] = item["text"].clone();
                r["done"] = item["done"].clone();
                r["assignee"] = item["assignee_name"].clone();
                r["due"] = item["due_at"].clone();
                r["reminder_minutes"] = item["reminder_minutes"].clone();
            }
        }
        let done = rows.iter().filter(|x| x["done"] == true).count();
        out["progress"] = json!({ "done": done, "total": rows.len() });
    }
    Ok(bulk_answer(results, out))
}

pub async fn delete_item(ctx: &Ctx, args: &Value) -> R {
    let at = ctx.the_card(args).await?;
    let detail = ctx.detail(&at).await?;
    let items = all_items(&detail);
    let item = pick(
        &items,
        s(args, "item").unwrap_or(""),
        "text",
        "checklist item",
    )?;
    let path = format!("{}/checklist-items/{}", at.path(), id_of(&item["id"]));
    ctx.call(Method::DELETE, &path, Value::Null).await?;
    let mut out = on_card(ctx, &at, "deleted").await;
    out["id"] = item["id"].clone();
    out["text"] = item["text"].clone();
    Ok(out)
}

// ------------------------------------------------------------------ comments

/// A comment of the card by its id.
async fn comment_id(ctx: &Ctx, at: &CardAt, raw: &str) -> R<Uuid> {
    let detail = ctx.detail(at).await?;
    array(&detail["extras"], "comments")
        .iter()
        .filter(|c| c["deleted"] != true)
        .map(|c| id_of(&c["id"]))
        .find(|id| raw.parse() == Ok(*id))
        .ok_or_else(|| {
            ToolError::new(
                "not_found",
                format!(
                    "The card has no comment with the id {raw:?}. get_card lists its comments."
                ),
            )
        })
}

pub async fn add_comment(ctx: &Ctx, args: &Value) -> R {
    let at = ctx.the_card(args).await?;
    let parent = match s(args, "reply_to") {
        Some(raw) => Some(comment_id(ctx, &at, raw).await?),
        None => None,
    };
    let v = ctx
        .call(
            Method::POST,
            &format!("{}/comments", at.path()),
            json!({ "body": args["text"], "parent_id": parent }),
        )
        .await?;
    let mut out = on_card(ctx, &at, "created").await;
    out["id"] = v["id"].clone();
    out["text"] = args["text"].clone();
    Ok(out)
}

pub async fn update_comment(ctx: &Ctx, args: &Value) -> R {
    let at = ctx.the_card(args).await?;
    let id = comment_id(ctx, &at, s(args, "comment").unwrap_or("")).await?;
    ctx.call(
        Method::PATCH,
        &format!("{}/comments/{id}", at.path()),
        json!({ "body": args["text"] }),
    )
    .await?;
    let mut out = on_card(ctx, &at, "updated").await;
    out["id"] = json!(id);
    out["text"] = args["text"].clone();
    Ok(out)
}

pub async fn delete_comment(ctx: &Ctx, args: &Value) -> R {
    let at = ctx.the_card(args).await?;
    let id = comment_id(ctx, &at, s(args, "comment").unwrap_or("")).await?;
    let path = format!("{}/comments/{id}", at.path());
    ctx.call(Method::DELETE, &path, Value::Null).await?;
    let mut out = on_card(ctx, &at, "deleted").await;
    out["id"] = json!(id);
    Ok(out)
}

// --------------------------------------------------------------- attachments

pub async fn add_link(ctx: &Ctx, args: &Value) -> R {
    let at = ctx.the_card(args).await?;
    let v = ctx
        .call(
            Method::POST,
            &format!("{}/attachments", at.path()),
            json!({ "url": args["url"], "name": s(args, "name").unwrap_or("") }),
        )
        .await?;
    let mut out = on_card(ctx, &at, "created").await;
    out["id"] = v["id"].clone();
    out["link"] = args["url"].clone();
    Ok(out)
}

/// The file sent along: its bytes and, unless given, a safe media type.
fn file_content(args: &Value) -> R<(Vec<u8>, &str)> {
    let (bytes, kind) = match (args["text"].as_str(), s(args, "base64")) {
        (Some(t), None) => (t.as_bytes().to_vec(), "text/plain"),
        (None, Some(b)) => {
            let packed: String = b.chars().filter(|c| !c.is_ascii_whitespace()).collect();
            let bytes = STANDARD.decode(packed).map_err(|_| {
                ToolError::new("invalid_arguments", "`base64` isn't valid base64 text.")
            })?;
            (bytes, "application/octet-stream")
        }
        _ => {
            return Err(ToolError::new(
                "invalid_arguments",
                "Send the file's content as either `text` or `base64`.",
            ))
        }
    };
    if bytes.len() > super::super::catalog::MAX_FILE {
        return Err(ToolError::new(
            "file_too_large",
            "Files sent through a tool can be up to 1 MB. Larger ones can be uploaded in the app, or attached as a link.",
        ));
    }
    Ok((bytes, s(args, "content_type").unwrap_or(kind)))
}

pub async fn add_file(ctx: &Ctx, args: &Value) -> R {
    let (bytes, content_type) = file_content(args)?;
    let name = validation::attachment_name(s(args, "name").unwrap_or(""))?;
    let at = ctx.the_card(args).await?;
    let size = bytes.len();
    let path = format!(
        "{}/attachments/upload{}",
        at.path(),
        query(&[("name", Some(name.clone()))])
    );
    let v = ctx.upload(&path, content_type, bytes).await?;
    let mut out = on_card(ctx, &at, "created").await;
    out["id"] = v["id"].clone();
    out["name"] = json!(name);
    out["bytes"] = json!(size);
    Ok(out)
}

pub async fn delete_attachment(ctx: &Ctx, args: &Value) -> R {
    let at = ctx.the_card(args).await?;
    let detail = ctx.detail(&at).await?;
    let row = pick(
        array(&detail["extras"], "attachments"),
        s(args, "attachment").unwrap_or(""),
        "name",
        "attachment",
    )?;
    let path = format!("{}/attachments/{}", at.path(), id_of(&row["id"]));
    ctx.call(Method::DELETE, &path, Value::Null).await?;
    let mut out = on_card(ctx, &at, "deleted").await;
    out["id"] = row["id"].clone();
    out["name"] = row["name"].clone();
    Ok(out)
}

// ---------------------------------------------------- templates and buttons

pub async fn from_template(ctx: &Ctx, args: &Value) -> R {
    // A card template goes to a board, which also says the workspace.
    let board = match s(args, "board") {
        Some(_) => Some(ctx.board(args).await?),
        None => None,
    };
    let w = match &board {
        Some(b) => workspace_row(ctx, b.ws).await?,
        None => ctx.workspace(args).await?,
    };
    let ws = id_of(&w["id"]);
    let kind = board.as_ref().map(|_| "card");
    let rows = template_rows(ctx, ws, kind).await?;
    let raw = s(args, "template").unwrap_or("");
    let template = pick(&rows, raw, "name", "template")?;
    let path = format!(
        "/workspaces/{ws}/templates/{}/use",
        template["id"].as_str().unwrap_or("")
    );
    let options = json!({
        "timezone": s(args, "timezone"),
        "assignees": args["with_members"].as_bool(),
        "dates": args["with_dates"].as_bool(),
        "attachments": args["with_attachments"].as_bool(),
    });
    if template["kind"] == "card" {
        let board = board.ok_or_else(|| {
            ToolError::new(
                "board_needed",
                "This is a card template: say on which board to create the card with `board`.",
            )
        })?;
        let list = match s(args, "list") {
            Some(raw) => board.list(raw)?,
            None => board.first_list()?,
        };
        let body = json!({
            "board_id": board.id,
            "list_id": list["id"],
            "title": s(args, "title"),
            "options": options,
        });
        let v = ctx.call(Method::POST, &path, body).await?;
        let at = CardAt {
            ws,
            board: board.id,
            id: id_of(&v["card_id"]),
        };
        return Ok(answer(ctx, at, "created", Vec::new()).await);
    }
    if !ctx.identity.allows("boards") {
        return Err(ToolError::scope("boards"));
    }
    let body = json!({
        "title": s(args, "title"),
        "with_cards": args["with_cards"].as_bool() != Some(false),
        "private": yes(args, "private"),
        "options": options,
    });
    let v = ctx.call(Method::POST, &path, body).await?;
    let mut out = board_answer(ctx, &w, &v["board"], "created");
    super::copies::say_skipped(&mut out, &v["skipped"]);
    Ok(out)
}

pub async fn run_button(ctx: &Ctx, args: &Value) -> R {
    let card = match s(args, "card") {
        Some(raw) => Some(ctx.card(args, raw).await?),
        None => None,
    };
    let board = match &card {
        Some(at) => ctx.load_board(at.ws, at.board).await?,
        None => ctx.board(args).await?,
    };
    let v = ctx.get(&format!("{}/automations", board.path())).await?;
    let buttons: Vec<Value> = array(&v, "automations")
        .iter()
        .filter(|a| {
            a["enabled"] == true && a["kind"].as_str().is_some_and(|k| k.ends_with("_button"))
        })
        .cloned()
        .collect();
    let button = pick(
        &buttons,
        s(args, "button").unwrap_or(""),
        "name",
        "automation button",
    )?;
    let on_a_card = button["kind"] == "card_button";
    if on_a_card && card.is_none() {
        return Err(explain("card_required", None, 422));
    }
    let v = ctx
        .call(
            Method::POST,
            &format!("{}/automations/{}/run", board.path(), id_of(&button["id"])),
            json!({ "card_id": card.filter(|_| on_a_card).map(|c| c.id) }),
        )
        .await?;
    let outcome = &v["outcome"];
    let ran = outcome["status"] == "success";
    let mut out = tidy(json!({
        "status": if ran { "done" } else { "nothing_changed" },
        "button": button["name"],
        "message": outcome["message"],
        "what_happened": outcome["steps"],
        "cards_worked_on": outcome["cards"],
        "created_cards": outcome["created_cards"],
        "board_id": board.id,
        "board": board.title(),
    }));
    if let Some(at) = card.filter(|_| on_a_card) {
        // How the card looks now: the result, not the promise.
        out["card"] = answer(ctx, at, "now", Vec::new()).await;
        if let Some(c) = out["card"].as_object_mut() {
            c.remove("status");
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_come_as_text_or_base64() {
        let plain = json!({ "text": "héllo" });
        let (bytes, kind) = file_content(&plain).unwrap();
        assert_eq!((bytes.as_slice(), kind), ("héllo".as_bytes(), "text/plain"));
        let packed = json!({ "base64": "aGVs\nbG8=", "content_type": "image/png" });
        let (bytes, kind) = file_content(&packed).unwrap();
        assert_eq!((bytes.as_slice(), kind), (&b"hello"[..], "image/png"));
        for bad in [
            json!({}),
            json!({ "text": "a", "base64": "YQ==" }),
            json!({ "base64": "not base64!" }),
        ] {
            assert_eq!(file_content(&bad).unwrap_err().code, "invalid_arguments");
        }
        let big = "é".repeat(700_000);
        let e = file_content(&json!({ "text": big })).unwrap_err();
        assert_eq!(e.code, "file_too_large");
    }
}
