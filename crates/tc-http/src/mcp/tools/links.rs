//! How cards relate: related cards, duplicates, and what waits for what. The
//! REST API decides which links are allowed and what the other card is called
//! for people who can't see it; nothing here says more than it does.

use super::cards::answer;
use super::find::CardAt;
use super::*;

/// Another card in an answer about this one.
pub fn linked(ctx: &Ctx, ws: Uuid, c: &Value) -> Value {
    tidy(json!({
        "id": c["id"],
        "title": c["title"],
        "board": c["board_title"],
        "list": c["list_title"],
        "completed": c["due_complete"],
        "archived": if c["archived"] == true { json!(true) } else { Value::Null },
        "due": c["due_at"],
        "url": ctx.card_url(ws, id_of(&c["board_id"]), id_of(&c["id"])),
    }))
}

/// Every relation of a card, by the names the website uses.
pub fn relations(ctx: &Ctx, ws: Uuid, more: &Value) -> Vec<(&'static str, Value)> {
    let many = |key: &str| -> Value {
        json!(array(more, key)
            .iter()
            .map(|c| linked(ctx, ws, c))
            .collect::<Vec<_>>())
    };
    let original = match &more["duplicate_of"] {
        Value::Null => Value::Null,
        c => linked(ctx, ws, c),
    };
    vec![
        ("related", many("related")),
        ("duplicate_of", original),
        ("duplicates", many("duplicates")),
        ("blocked_by", many("blocked_by")),
        ("blocks", many("blocking")),
        ("was_checklist_item_of", many("item_of")),
    ]
}

async fn with_relations(ctx: &Ctx, at: CardAt, status: &str) -> R {
    let (ws, path) = (at.ws, at.path());
    let mut out = answer(ctx, at, status, Vec::new()).await;
    let more = ctx.get(&format!("{path}/more")).await?;
    for (key, v) in relations(ctx, ws, &more) {
        if v.as_array().is_some_and(|a| !a.is_empty()) || v.is_object() {
            out[key] = v;
        }
    }
    Ok(out)
}

/// The two cards of a call. Both must be visible, in the same workspace.
async fn pair(ctx: &Ctx, args: &Value) -> R<(CardAt, CardAt)> {
    let at = ctx.the_card(args).await?;
    let raw = s(args, "other_card").unwrap_or("");
    // By id or address it may be on any board; a title alone means this board.
    let there = match s(args, "other_board") {
        Some(b) => json!({ "workspace": at.ws, "board": b }),
        None => json!({ "workspace": at.ws, "board": at.board }),
    };
    let other = ctx
        .card(&there, raw)
        .await
        .map_err(|e| e.with("argument", json!("other_card")))?;
    if other.ws != at.ws {
        // The same words as for a card that doesn't exist: which workspace a
        // card is in is nothing to tell.
        return Err(ToolError::new(
            "not_found",
            format!("The card {raw:?} doesn't exist in this workspace, or this token can't see it. Cards can only be linked within one workspace."),
        )
        .with("argument", json!("other_card")));
    }
    Ok((at, other))
}

pub async fn add(ctx: &Ctx, args: &Value) -> R {
    let (at, other) = pair(ctx, args).await?;
    // "Has the duplicate X" is "X is a duplicate of this", as on the website.
    let (from, to, kind) = match s(args, "relation").unwrap_or("") {
        "has_duplicate" => (&other, &at, "duplicate_of"),
        "duplicate_of" => (&at, &other, "duplicate_of"),
        _ => (&at, &other, "related"),
    };
    ctx.call(
        Method::POST,
        &format!("{}/links", from.path()),
        json!({ "kind": kind, "card_id": to.id }),
    )
    .await?;
    with_relations(ctx, at, "linked").await
}

pub async fn remove(ctx: &Ctx, args: &Value) -> R {
    let (at, other) = pair(ctx, args).await?;
    let more = ctx.get(&format!("{}/more", at.path())).await?;
    let there = |key: &str| {
        array(&more, key)
            .iter()
            .any(|c| id_of(&c["id"]) == other.id)
    };
    let was =
        there("related") || there("duplicates") || id_of(&more["duplicate_of"]["id"]) == other.id;
    ctx.call(
        Method::DELETE,
        &format!("{}/links/{}", at.path(), other.id),
        Value::Null,
    )
    .await?;
    with_relations(ctx, at, if was { "unlinked" } else { "not_linked" }).await
}

pub async fn dependency(ctx: &Ctx, args: &Value) -> R {
    let (at, other) = pair(ctx, args).await?;
    let (waits, blocker) = match s(args, "direction") {
        Some("blocks") => (&other, &at),
        _ => (&at, &other),
    };
    let remove = yes(args, "remove");
    ctx.call(
        if remove { Method::DELETE } else { Method::PUT },
        &format!("{}/blockers/{}", waits.path(), blocker.id),
        Value::Null,
    )
    .await?;
    with_relations(ctx, at, if remove { "removed" } else { "set" }).await
}
