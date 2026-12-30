//! Tools that change nothing: finding things, reading them, and summaries.

use super::cards::{brief, priority_name, priority_number};
use super::*;
use tc_store::agents::SCOPES;
use time::Duration;

/// Cards or items a summary names one by one.
const NAMED: usize = 25;

pub fn short_workspace(ctx: &Ctx, w: &Value) -> Value {
    tidy(json!({
        "id": w["id"],
        "name": w["name"],
        "description": w["description"],
        "your_role": w["role"],
        "archived": if w["archived"] == true { json!(true) } else { Value::Null },
        "url": ctx.workspace_url(id_of(&w["id"])),
    }))
}

pub fn short_board(ctx: &Ctx, w: &Value, b: &Value) -> Value {
    tidy(json!({
        "id": b["id"],
        "title": b["title"],
        "description": b["description"],
        "workspace_id": w["id"],
        "workspace": w["name"],
        "private": b["visibility"] == "private",
        "archived": if b["archived"] == true { json!(true) } else { Value::Null },
        "you_can_edit": b["can_edit"],
        "you_can_manage": b["can_manage"],
        "url": ctx.board_url(id_of(&w["id"]), id_of(&b["id"])),
    }))
}

fn person_row(p: &Value) -> Value {
    json!({ "id": p["id"], "name": p["display_name"], "email": p["email"] })
}

// -------------------------------------------------------------- orientation

pub async fn connection(ctx: &Ctx) -> R {
    let id = &ctx.identity;
    let workspaces = ctx.all_workspaces().await?;
    let (may, may_not): (Vec<&str>, Vec<&str>) = SCOPES.iter().partition(|x| id.allows(x));
    let allows = [&["read"], may.as_slice()].concat();
    Ok(json!({
        "app": "Kanban Craft",
        "version": env!("CARGO_PKG_VERSION"),
        "address": ctx.base,
        "server_time": rfc3339(OffsetDateTime::now_utc()),
        "acting_for": { "id": id.user.id, "name": id.user.display_name, "email": id.user.email },
        "token": {
            "name": id.token_name,
            "allows": allows,
            "does_not_allow": may_not,
            "expires_at": id.expires_at.map(rfc3339),
            "limited_to_workspaces": id.workspace_ids.is_some(),
        },
        "workspaces": workspaces.iter().map(|w| short_workspace(ctx, w)).collect::<Vec<_>>(),
        "limits": {
            "cards_per_call": super::super::catalog::MAX_CARDS,
            "checklist_items_per_call": super::super::catalog::MAX_ITEMS,
            "file_bytes": super::super::catalog::MAX_FILE,
            "calls_per_minute": super::super::CALLS_PER_MINUTE,
        },
    }))
}

pub async fn workspaces(ctx: &Ctx, args: &Value) -> R {
    let archived = yes(args, "include_archived");
    let rows: Vec<Value> = ctx
        .all_workspaces()
        .await?
        .iter()
        .filter(|w| archived || w["archived"] != true)
        .map(|w| short_workspace(ctx, w))
        .collect();
    Ok(json!({ "workspaces": rows }))
}

pub async fn workspace(ctx: &Ctx, args: &Value) -> R {
    let w = ctx.workspace(args).await?;
    let ws = id_of(&w["id"]);
    let detail = ctx.get(&format!("/workspaces/{ws}")).await?;
    let boards = ctx.boards_of(ws, false).await?;
    let mut out = short_workspace(ctx, &w);
    out["created_at"] = w["created_at"].clone();
    out["permissions"] = detail["permissions"].clone();
    out["boards"] = json!(boards
        .iter()
        .map(|b| json!({ "id": b["id"], "title": b["title"], "url": ctx.board_url(ws, id_of(&b["id"])) }))
        .collect::<Vec<_>>());
    Ok(out)
}

pub async fn members(ctx: &Ctx, args: &Value) -> R {
    let w = ctx.workspace(args).await?;
    let v = ctx
        .get(&format!("/workspaces/{}/members", id_of(&w["id"])))
        .await?;
    let rows: Vec<Value> = array(&v, "members")
        .iter()
        .map(|m| json!({ "id": m["user_id"], "name": m["display_name"], "email": m["email"], "role": m["role"] }))
        .collect();
    Ok(json!({ "workspace_id": w["id"], "workspace": w["name"], "members": rows }))
}

pub async fn boards(ctx: &Ctx, args: &Value) -> R {
    let part = s(args, "query").unwrap_or("").to_lowercase();
    let mut rows = Vec::new();
    for w in ctx.spaces(args).await? {
        for b in ctx
            .boards_of(id_of(&w["id"]), yes(args, "archived"))
            .await?
        {
            let title = b["title"].as_str().unwrap_or("").to_lowercase();
            if title.contains(&part) {
                rows.push(short_board(ctx, &w, &b));
            }
        }
    }
    let total = rows.len();
    rows.truncate(200);
    Ok(json!({ "boards": rows, "total": total }))
}

// -------------------------------------------------------------------- boards

pub async fn board(ctx: &Ctx, args: &Value) -> R {
    let board = ctx.board(args).await?;
    let show = count(args, "cards_per_list", 25);
    let lists: Vec<Value> = board
        .rows("lists")
        .iter()
        .map(|l| {
            let cards = board.cards_in(&l["id"]);
            let shown: Vec<Value> = cards
                .iter()
                .take(show)
                .map(|c| {
                    let mut v = brief(ctx, &board, c);
                    if let Some(o) = v.as_object_mut() {
                        // The list and board are already around it.
                        for key in ["board_id", "list", "list_id", "url", "version"] {
                            o.remove(key);
                        }
                        o.retain(|k, x| k != "completed" || *x == json!(true));
                    }
                    v
                })
                .collect();
            tidy(json!({
                "id": l["id"],
                "title": l["title"],
                "card_count": cards.len(),
                "limit": l["wip_limit"],
                "cards": shown,
                "more_cards": if cards.len() > show { json!(cards.len() - show) } else { Value::Null },
            }))
        })
        .collect();
    let labels: Vec<Value> = board
        .rows("labels")
        .iter()
        .map(|l| json!({ "id": l["id"], "name": l["name"], "color": l["color"] }))
        .collect();
    let people: Vec<Value> = board.rows("people").iter().map(person_row).collect();
    let fields: Vec<Value> = board
        .rows("fields")
        .iter()
        .map(|f| {
            let options: Vec<&Value> = array(f, "options").iter().map(|o| &o["label"]).collect();
            tidy(json!({ "id": f["id"], "name": f["name"], "kind": f["kind"], "options": options }))
        })
        .collect();
    Ok(tidy(json!({
        "id": board.id,
        "title": board.title(),
        "description": board.field("description"),
        "workspace_id": board.ws,
        "url": ctx.board_url(board.ws, board.id),
        "card_url": format!("{}/c/<card id>", ctx.board_url(board.ws, board.id)),
        "you_can_edit": board.field("can_edit"),
        "you_can_manage": board.field("can_manage"),
        "lists": lists,
        "labels": labels,
        "custom_fields": fields,
        "people": people,
        "automation_buttons": board.rows("buttons").iter().map(|b| &b["name"]).collect::<Vec<_>>(),
    })))
}

pub async fn summary(ctx: &Ctx, args: &Value) -> R {
    let board = ctx.board(args).await?;
    let days = count(args, "days", 7) as i64;
    let now = OffsetDateTime::now_utc();
    let (soon, since) = (now + Duration::days(days), now - Duration::days(days));
    let cards = board.rows("cards");
    let done = |c: &Value| c["due_complete"] == true;
    let open: Vec<&Value> = cards.iter().filter(|c| !done(c)).collect();
    let mut late = Vec::new();
    let mut next = Vec::new();
    for c in &open {
        match when(&c["due_at"]) {
            Some(d) if d < now => late.push((d, *c)),
            Some(d) if d < soon => next.push((d, *c)),
            _ => {}
        }
    }
    late.sort_by_key(|(d, _)| *d);
    next.sort_by_key(|(d, _)| *d);
    let named = |rows: &[(OffsetDateTime, &Value)]| -> Vec<Value> {
        rows.iter()
            .take(NAMED)
            .map(|(_, c)| brief(ctx, &board, c))
            .collect()
    };
    let lists: Vec<Value> = board
        .rows("lists")
        .iter()
        .map(|l| {
            let own = board.cards_in(&l["id"]);
            json!({ "id": l["id"], "title": l["title"], "cards": own.len(), "completed": own.iter().filter(|c| done(c)).count() })
        })
        .collect();
    let mut people: Vec<Value> = board
        .rows("people")
        .iter()
        .filter_map(|p| {
            let own: Vec<&Value> = cards
                .iter()
                .filter(|c| array(c, "assignees").contains(&p["id"]))
                .collect();
            let finished = own.iter().filter(|c| done(c)).count();
            (!own.is_empty()).then(|| {
                json!({
                    "name": p["display_name"],
                    "open": own.len() - finished,
                    "completed": finished,
                    "overdue": late.iter().filter(|(_, c)| array(c, "assignees").contains(&p["id"])).count(),
                })
            })
        })
        .collect();
    people.sort_by_key(|p| std::cmp::Reverse(p["open"].as_u64()));
    let mut priorities = Map::new();
    for c in &open {
        let n = priorities
            .entry(priority_name(&c["priority"]))
            .or_insert(json!(0));
        *n = json!(n.as_u64().unwrap_or(0) + 1);
    }
    let sum = |key: &str| cards.iter().filter_map(|c| c[key].as_u64()).sum::<u64>();
    let (items, items_done) = (sum("checklist_total"), sum("checklist_done"));

    let path = format!(
        "/workspaces/{}/checklist-items{}",
        board.ws,
        query(&[
            ("board_id", Some(board.id.to_string())),
            ("due_before", Some(rfc3339(soon))),
            ("limit", Some("500".into())),
        ])
    );
    let due_items = ctx.get(&path).await?;
    let (late_items, next_items): (Vec<&Value>, Vec<&Value>) = array(&due_items, "items")
        .iter()
        .partition(|i| when(&i["due_at"]).is_some_and(|d| d < now));
    let item_rows = |rows: &[&Value]| -> Vec<Value> {
        rows.iter().take(NAMED).map(|i| item_row(ctx, i)).collect()
    };

    let changes = ctx
        .get(&format!("{}/activity?filter=dates&limit=100", board.path()))
        .await?;
    let mut finished: Vec<Value> = Vec::new();
    for e in array(&changes, "entries") {
        let recent = when(&e["created_at"]).is_some_and(|t| t >= since);
        let id = id_of(&e["card_id"]);
        let still = board.card(id).is_some_and(done);
        if recent
            && still
            && e["kind"] == "card_completed"
            && !finished.iter().any(|f| f["id"] == e["card_id"])
        {
            finished.push(json!({ "id": id, "title": e["card_title"], "completed_at": e["created_at"], "by": e["actor_name"] }));
        }
    }
    let total = cards.len();
    let completed = total - open.len();
    Ok(json!({
        "board": { "id": board.id, "title": board.title(), "url": ctx.board_url(board.ws, board.id) },
        "as_of": rfc3339(now),
        "days": days,
        "totals": {
            "cards": total,
            "completed": completed,
            "open": open.len(),
            "completed_percent": (completed * 100).checked_div(total).unwrap_or(0),
            "overdue": late.len(),
            "due_soon": next.len(),
            "without_due_date": open.iter().filter(|c| c["due_at"].is_null()).count(),
            "unassigned": open.iter().filter(|c| array(c, "assignees").is_empty()).count(),
        },
        "checklist_items": { "total": items, "done": items_done, "overdue": late_items.len(), "due_soon": next_items.len() },
        "lists": lists,
        "people": people,
        "open_by_priority": priorities,
        "recently": {
            "created": cards.iter().filter(|c| when(&c["created_at"]).is_some_and(|t| t >= since)).count(),
            "completed": finished,
        },
        "overdue_cards": named(&late),
        "due_soon_cards": named(&next),
        "overdue_checklist_items": item_rows(&late_items),
        "due_soon_checklist_items": item_rows(&next_items),
        "note": format!("Lists of cards and items name at most {NAMED}; the totals count all. Archived cards aren't counted."),
    }))
}

pub async fn board_activity(ctx: &Ctx, args: &Value) -> R {
    let board = ctx.board(args).await?;
    let cursor = s(args, "cursor");
    let (before, before_id) = match cursor.map(|c| c.split_once('|')) {
        None => (None, None),
        Some(Some((t, id))) => (Some(t.to_owned()), Some(id.to_owned())),
        Some(None) => {
            return Err(ToolError::new(
                "invalid_arguments",
                "This cursor isn't one from an earlier answer.",
            ))
        }
    };
    let v = ctx
        .get(&format!(
            "{}/activity{}",
            board.path(),
            query(&[
                ("filter", s(args, "filter").map(str::to_owned)),
                ("limit", Some(count(args, "limit", 30).to_string())),
                ("before", before),
                ("before_id", before_id),
            ])
        ))
        .await?;
    let entries = array(&v, "entries");
    let rows: Vec<Value> = entries
        .iter()
        .map(|e| {
            tidy(json!({
                "at": e["created_at"],
                "who": e["actor_name"],
                "what": e["kind"],
                "card_id": e["card_id"],
                "card": e["card_title"],
                "list": e["list_title"],
                "details": e["data"],
                "automation": e["automation_name"],
                "via": e["via"],
            }))
        })
        .collect();
    let next = entries.last().filter(|_| v["more"] == true).map(|e| {
        format!(
            "{}|{}",
            e["created_at"].as_str().unwrap_or(""),
            e["id"].as_str().unwrap_or("")
        )
    });
    Ok(
        json!({ "board_id": board.id, "board": board.title(), "entries": rows, "next_cursor": next }),
    )
}

// --------------------------------------------------------------------- cards

/// A card found across boards.
fn found(ctx: &Ctx, w: &Value, c: &Value) -> Value {
    let due = when(&c["due_at"]);
    let done = c["due_complete"] == true;
    let priority = priority_name(&c["priority"]);
    let names =
        |key: &str| -> Vec<Value> { array(c, key).iter().map(|x| x["name"].clone()).collect() };
    tidy(json!({
        "id": c["id"],
        "title": c["title"],
        "url": ctx.card_url(id_of(&c["workspace_id"]), id_of(&c["board_id"]), id_of(&c["id"])),
        "workspace": w["name"],
        "board_id": c["board_id"],
        "board": c["board_title"],
        "list_id": c["list_id"],
        "list": c["list_title"],
        "priority": if priority == "none" { Value::Null } else { json!(priority) },
        "labels": names("labels"),
        "members": names("assignees"),
        "start": c["start_at"],
        "due": c["due_at"],
        "overdue": if !done && due.is_some_and(|d| d < OffsetDateTime::now_utc()) { json!(true) } else { Value::Null },
        "completed": done,
        "archived": if c["archived"] == true { json!(true) } else { Value::Null },
        "updated_at": c["updated_at"],
    }))
}

/// A card's checklist with its items and how far it is.
pub fn checklist_row(k: &Value) -> Value {
    let items = array(k, "items");
    let rows: Vec<Value> = items
        .iter()
        .map(|i| {
            tidy(json!({
                "id": i["id"],
                "text": i["text"],
                "done": i["done"],
                "assignee_id": i["assignee_id"],
                "assignee": i["assignee_name"],
                "due": i["due_at"],
                "reminder_minutes": i["reminder_minutes"],
                "became_card": i["linked_card"]["id"],
            }))
        })
        .collect();
    json!({
        "id": k["id"],
        "title": k["title"],
        "done": items.iter().filter(|i| i["done"] == true).count(),
        "total": items.len(),
        "items": rows,
    })
}

fn item_row(ctx: &Ctx, i: &Value) -> Value {
    tidy(json!({
        "id": i["id"],
        "text": i["text"],
        "due": i["due_at"],
        "assignee": i["assignee_name"],
        "checklist": i["checklist_title"],
        "card_id": i["card_id"],
        "card": i["card_title"],
        "list": i["list_title"],
        "board": i["board_title"],
        "url": ctx.card_url(id_of(&i["workspace_id"]), id_of(&i["board_id"]), id_of(&i["card_id"])),
    }))
}

/// The workspaces to look into, and the board, when the arguments name one.
async fn where_to_look(ctx: &Ctx, args: &Value) -> R<(Vec<Value>, Option<Uuid>)> {
    let Some(raw) = s(args, "board") else {
        return Ok((ctx.spaces(args).await?, None));
    };
    let (ws, board) = ctx.board_ids(args, raw, false).await?;
    let all = ctx.all_workspaces().await?;
    let w = all.into_iter().filter(|w| id_of(&w["id"]) == ws).collect();
    Ok((w, Some(board)))
}

pub async fn search(ctx: &Ctx, args: &Value) -> R {
    let (spaces, board) = where_to_look(ctx, args).await?;
    let tz = s(args, "timezone");
    let list = match (s(args, "list"), board) {
        (None, _) => None,
        (Some(raw), Some(id)) => {
            let ws = spaces.first().map_or(Uuid::nil(), |w| id_of(&w["id"]));
            let b = ctx.load_board(ws, id).await?;
            Some(id_of(&b.list(raw)?["id"]))
        }
        (Some(_), None) => {
            return Err(ToolError::new(
                "board_needed",
                "A list belongs to a board: say which one with `board`.",
            ))
        }
    };
    let member = match s(args, "member") {
        Some(raw) => Some(ctx.person_in(&spaces, raw).await?),
        None => None,
    };
    let limit = count(args, "limit", 25);
    let offset = count(args, "offset", 0);
    let due_before = ctx.time(args, "due_before", tz).await?;
    let due_after = ctx.time(args, "due_after", tz).await?;
    let text = |key: &str| s(args, key).map(str::to_owned);
    let mut skip = offset;
    let mut total = 0;
    let mut rows = Vec::new();
    for w in &spaces {
        let want = limit - rows.len();
        let v = ctx
            .get(&format!(
                "/workspaces/{}/cards{}",
                id_of(&w["id"]),
                query(&[
                    ("q", text("query")),
                    ("board_id", board.map(|b| b.to_string())),
                    ("list_id", list.map(|l| l.to_string())),
                    ("label", text("label")),
                    ("assignee_id", member.map(|m| m.to_string())),
                    ("unassigned", Some(yes(args, "unassigned").to_string())),
                    ("priority", priority_number(args).map(|p| p.to_string())),
                    (
                        "completed",
                        args["completed"].as_bool().map(|b| b.to_string())
                    ),
                    ("due_before", due_before.map(rfc3339)),
                    ("due_after", due_after.map(rfc3339)),
                    ("archived", Some(yes(args, "archived").to_string())),
                    ("limit", Some(want.max(1).to_string())),
                    ("offset", Some(skip.to_string())),
                ])
            ))
            .await?;
        let here = v["total"].as_u64().unwrap_or(0) as usize;
        total += here;
        rows.extend(
            array(&v, "cards")
                .iter()
                .take(want)
                .map(|c| found(ctx, w, c)),
        );
        skip = skip.saturating_sub(here);
    }
    let shown = offset + rows.len();
    let mut out = json!({ "cards": rows, "total": total });
    if shown < total {
        out["next_offset"] = json!(shown);
    }
    Ok(out)
}

pub async fn card(ctx: &Ctx, args: &Value) -> R {
    let at = ctx.the_card(args).await?;
    let v = ctx.detail(&at).await?;
    let more = ctx.get(&format!("{}/more", at.path())).await?;
    let (c, x) = (&v["card"], &v["extras"]);
    let dates = &x["dates"];
    let done = dates["due_complete"] == true;
    let people = |key: &str| -> Vec<Value> { array(x, key).iter().map(person_row).collect() };
    let checklists: Vec<Value> = array(x, "checklists").iter().map(checklist_row).collect();
    let attachments: Vec<Value> = array(x, "attachments")
        .iter()
        .map(|a| {
            tidy(json!({
                "id": a["id"],
                "kind": a["kind"],
                "name": a["name"],
                "url": a["url"],
                "content_type": a["content_type"],
                "bytes": a["size_bytes"],
                "added_by": a["uploader_name"],
                "added_at": a["created_at"],
            }))
        })
        .collect();
    let all: Vec<&Value> = array(x, "comments")
        .iter()
        .filter(|m| m["deleted"] != true)
        .collect();
    let comments: Vec<Value> = all
        .iter()
        .rev()
        .take(count(args, "comments", 20))
        .map(|m| {
            tidy(json!({
                "id": m["id"],
                "author_id": m["author_id"],
                "author": m["author_name"],
                "text": m["body"],
                "at": m["created_at"],
                "edited_at": m["edited_at"],
                "reply_to": m["parent_id"],
            }))
        })
        .collect();
    let mut fields = Map::new();
    if let Some(values) = more["fields"].as_object().filter(|f| !f.is_empty()) {
        let board = ctx.load_board(at.ws, at.board).await?;
        for f in board.rows("fields") {
            let id = f["id"].as_str().unwrap_or("");
            if let Some(value) = values.get(id) {
                fields.insert(
                    f["name"].as_str().unwrap_or(id).to_owned(),
                    super::describe::field_value(f, value),
                );
            }
        }
    }
    let due = when(&dates["due_at"]);
    let zero = |v: &Value| if v == 0 { Value::Null } else { v.clone() };
    let mut out = json!({
        "id": at.id,
        "title": c["title"],
        "url": ctx.card_url(at.ws, at.board, at.id),
        "workspace_id": at.ws,
        "board_id": at.board,
        "board": c["board_title"],
        "list_id": c["list_id"],
        "list": c["list_title"],
        "description": c["description"],
        "priority": priority_name(&c["priority"]),
        "completed": done,
        "start": dates["start_at"],
        "start_is_whole_day": if dates["start_at"].is_string() && dates["start_has_time"] != true { json!(true) } else { Value::Null },
        "due": dates["due_at"],
        "overdue": if !done && due.is_some_and(|d| d < OffsetDateTime::now_utc()) { json!(true) } else { Value::Null },
        "reminder_minutes": dates["reminder_minutes"],
        "labels": array(x, "labels").iter().map(|l| json!({ "id": l["id"], "name": l["name"], "color": l["color"] })).collect::<Vec<_>>(),
        "members": people("assignees"),
        "checklists": checklists,
        "attachments": attachments,
        "comments": comments,
        "older_comments": if all.len() > comments.len() { json!(all.len() - comments.len()) } else { Value::Null },
        "custom_fields": if fields.is_empty() { Value::Null } else { Value::Object(fields) },
        "location": more["location"],
        "estimate_minutes": more["estimate_minutes"],
        "spent_minutes": zero(&more["spent_minutes"]),
        "votes": zero(&more["votes"]),
        "repeats": more["recurrence"],
        "archived": if c["archived"] == true { json!(true) } else { Value::Null },
        "you_can_edit": v["can_edit"],
        "version": c["version"],
        "created_at": c["created_at"],
        "updated_at": c["updated_at"],
    });
    for (key, v) in super::links::relations(ctx, at.ws, &more) {
        out[key] = v;
    }
    Ok(tidy(out))
}

pub async fn card_activity(ctx: &Ctx, args: &Value) -> R {
    let at = ctx.the_card(args).await?;
    let v = ctx.detail(&at).await?;
    let rows: Vec<Value> = array(&v["extras"], "activity")
        .iter()
        .take(count(args, "limit", 30))
        .map(|e| {
            tidy(json!({
                "at": e["created_at"],
                "who": e["actor_name"],
                "what": e["kind"],
                "details": e["data"],
                "automation": e["automation_name"],
                "via": e["via"],
            }))
        })
        .collect();
    Ok(json!({ "card_id": at.id, "card": v["card"]["title"], "entries": rows }))
}

// ---------------------------------------------------- deadlines and own work

fn soonest_first(rows: &mut [Value]) {
    rows.sort_by_key(|r| {
        let due = when(&r["due"]);
        (due.is_none(), due)
    });
}

pub async fn deadlines(ctx: &Ctx, args: &Value) -> R {
    let (spaces, board) = where_to_look(ctx, args).await?;
    let member = match s(args, "member") {
        Some(raw) => Some(ctx.person_in(&spaces, raw).await?),
        None => None,
    };
    let now = OffsetDateTime::now_utc();
    let until = now + Duration::days(count(args, "days", 7) as i64);
    let overdue = args["overdue"].as_bool() != Some(false);
    let limit = count(args, "limit", 50);
    let mut rows = Vec::new();
    let mut total = 0;
    for w in &spaces {
        let ws = id_of(&w["id"]);
        let shared = [
            ("board_id", board.map(|b| b.to_string())),
            ("assignee_id", member.map(|m| m.to_string())),
            ("due_before", Some(rfc3339(until))),
            // Overdue ones must not push the coming ones off the page.
            ("limit", Some(if overdue { limit } else { 500 }.to_string())),
        ];
        let mut only_cards = shared.to_vec();
        only_cards.push(("completed", Some("false".into())));
        only_cards.push(("due_after", (!overdue).then(|| rfc3339(now))));
        let cards = ctx
            .get(&format!("/workspaces/{ws}/cards{}", query(&only_cards)))
            .await?;
        total += cards["total"].as_u64().unwrap_or(0) as usize;
        for c in array(&cards, "cards") {
            let mut v = found(ctx, w, c);
            v["type"] = json!("card");
            rows.push(v);
        }
        let items = ctx
            .get(&format!(
                "/workspaces/{ws}/checklist-items{}",
                query(&shared)
            ))
            .await?;
        for i in array(&items, "items") {
            let late = when(&i["due_at"]).is_some_and(|d| d < now);
            if late && !overdue {
                continue;
            }
            total += 1;
            let mut v = item_row(ctx, i);
            v["type"] = json!("checklist_item");
            if late {
                v["overdue"] = json!(true);
            }
            rows.push(v);
        }
    }
    soonest_first(&mut rows);
    let more = total.max(rows.len()) > limit;
    rows.truncate(limit);
    if let Some(tz) = s(args, "timezone") {
        let moments: Vec<OffsetDateTime> = rows.iter().filter_map(|r| when(&r["due"])).collect();
        for (r, text) in rows.iter_mut().zip(ctx.local_texts(&moments, tz).await?) {
            r["due_local"] = json!(text);
        }
    }
    Ok(json!({ "as_of": rfc3339(now), "until": rfc3339(until), "deadlines": rows, "more": more }))
}

pub async fn my_work(ctx: &Ctx, args: &Value) -> R {
    let spaces = ctx.spaces(args).await?;
    let v = ctx.get("/my-work").await?;
    let limit = count(args, "limit", 50);
    let now = OffsetDateTime::now_utc();
    let mut cards = Vec::new();
    let mut items = Vec::new();
    for w in &spaces {
        let mine = |x: &&Value| x["workspace_id"] == w["id"];
        cards.extend(
            array(&v, "cards")
                .iter()
                .filter(mine)
                .map(|c| found(ctx, w, c)),
        );
        items.extend(array(&v, "items").iter().filter(mine).map(|i| {
            let mut row = item_row(ctx, i);
            if when(&i["due_at"]).is_some_and(|d| d < now) {
                row["overdue"] = json!(true);
            }
            row
        }));
    }
    soonest_first(&mut cards);
    soonest_first(&mut items);
    let totals = json!({ "cards": cards.len(), "checklist_items": items.len() });
    cards.truncate(limit);
    items.truncate(limit);
    Ok(json!({ "cards": cards, "checklist_items": items, "totals": totals }))
}

// ---------------------------------------------------- buttons and templates

pub async fn buttons(ctx: &Ctx, args: &Value) -> R {
    let board = ctx.board(args).await?;
    let v = ctx.get(&format!("{}/automations", board.path())).await?;
    let rows: Vec<Value> = array(&v, "automations")
        .iter()
        .filter(|a| {
            a["enabled"] == true && a["kind"].as_str().is_some_and(|k| k.ends_with("_button"))
        })
        .map(|a| super::describe::button(&board, a))
        .collect();
    Ok(json!({
        "board_id": board.id,
        "board": board.title(),
        "buttons": rows,
        "you_can_run_them": v["can_edit"] == true && ctx.identity.allows("automation"),
    }))
}

/// Templates and starters of a workspace: id, kind and name.
pub async fn template_rows(ctx: &Ctx, ws: Uuid, kind: Option<&str>) -> R<Vec<Value>> {
    let v = ctx
        .get(&format!(
            "/workspaces/{ws}/templates{}",
            query(&[("kind", kind.map(str::to_owned))])
        ))
        .await?;
    let row = |t: &Value, from: Value| {
        tidy(json!({
            "id": t["id"],
            "kind": t["kind"],
            "name": t["name"],
            "description": t["description"],
            "category": t["category"],
            "from": from,
        }))
    };
    let own = array(&v, "templates").iter().map(|t| {
        let personal = t["scope"] == "personal";
        row(t, json!(if personal { "personal" } else { "workspace" }))
    });
    let built_in = array(&v, "starters")
        .iter()
        .map(|t| row(t, json!("built-in")));
    Ok(own.chain(built_in).collect())
}

pub async fn templates(ctx: &Ctx, args: &Value) -> R {
    let w = ctx.workspace(args).await?;
    let rows = template_rows(ctx, id_of(&w["id"]), s(args, "kind")).await?;
    Ok(json!({ "workspace": w["name"], "templates": rows }))
}
