//! What a person has to approve themselves before it happens, and the check
//! that an approval still fits.
//!
//! A model saying "the person agreed" (`confirm: true`) is never consent. The
//! person sees, on a page of Kanban Craft where they are signed in, what would
//! happen in words the server wrote; only then the client may repeat the very
//! same call. The approval counts for that person, that client, those arguments
//! and things that haven't changed since.

use super::automations;
use super::describe;
use super::find::pick;
use super::write::{all_items, checklists};
use super::*;
use tc_store::approvals::{Approval, NewApproval};
use tc_store::StoreError;

/// What would happen, for the person to read, and what it depends on.
pub struct Plan {
    /// "Delete the label “Bug”"
    pub title: String,
    pub place: String,
    pub ws: Uuid,
    pub url: String,
    /// What it means, one sentence each.
    pub effects: Vec<String>,
    /// The things concerned as they are now; when this changes, the person is
    /// asked again.
    pub state: Value,
}

fn hash(v: &Value) -> [u8; 32] {
    Sha256::digest(v.to_string()).into()
}

fn quoted(v: &Value) -> String {
    let text: String = v.as_str().unwrap_or("").chars().take(120).collect();
    format!("“{text}”")
}

fn how_many(n: usize, one: &str) -> String {
    format!("{n} {one}{}", if n == 1 { "" } else { "s" })
}

const GONE: &str = "This can't be undone.";

/// The question for the person, or `None` when this call needs no approval.
pub async fn plan(ctx: &Ctx, tool: &str, args: &Value) -> R<Option<Plan>> {
    Ok(match tool {
        "delete_label" => {
            let board = ctx.board(args).await?;
            let label = board.label(s(args, "label").unwrap_or(""))?;
            let on = board
                .rows("cards")
                .iter()
                .filter(|c| array(c, "labels").contains(&label["id"]))
                .count();
            Some(Plan {
                title: format!("Delete the label {}", quoted(&label["name"])),
                place: board.title().into(),
                ws: board.ws,
                url: ctx.board_url(board.ws, board.id),
                effects: vec![
                    format!("It is taken off {}.", how_many(on, "open card")),
                    GONE.into(),
                ],
                state: json!({ "label": label, "on": on }),
            })
        }
        "delete_custom_field" => {
            let board = ctx.board(args).await?;
            let field = pick(
                board.rows("fields"),
                s(args, "field").unwrap_or(""),
                "name",
                "custom field",
            )?;
            let n = field["value_count"].as_u64().unwrap_or(0) as usize;
            Some(Plan {
                title: format!("Delete the custom field {}", quoted(&field["name"])),
                place: board.title().into(),
                ws: board.ws,
                url: ctx.board_url(board.ws, board.id),
                effects: vec![
                    format!("What is entered in it on {} is lost.", how_many(n, "card")),
                    GONE.into(),
                ],
                state: json!({ "field": field }),
            })
        }
        "delete_filter" => {
            let (board, filter) = super::filters::the_filter(ctx, args).await?;
            let mut effects = Vec::new();
            if filter["shared"] == true {
                effects.push("It is shared: nobody on the board will see it any more.".to_owned());
            }
            effects.push("Cards don't change.".into());
            Some(Plan {
                title: format!("Delete the saved filter {}", quoted(&filter["name"])),
                place: board.title().into(),
                ws: board.ws,
                url: ctx.board_url(board.ws, board.id),
                effects,
                state: json!({ "filter": filter }),
            })
        }
        "delete_template" => {
            let (w, template) = super::copies::own_template(ctx, args).await?;
            let mut effects = Vec::new();
            if template["scope"] == "workspace" {
                effects.push("Everybody in the workspace can use it now.".to_owned());
            }
            effects.push("Boards and cards made from it stay.".into());
            effects.push(GONE.into());
            Some(Plan {
                title: format!("Delete the template {}", quoted(&template["name"])),
                place: w["name"].as_str().unwrap_or("").into(),
                ws: id_of(&w["id"]),
                url: ctx.workspace_url(id_of(&w["id"])),
                effects,
                state: json!({ "id": template["id"], "at": template["updated_at"] }),
            })
        }
        "delete_checklist" | "delete_checklist_item" | "delete_comment" | "delete_attachment" => {
            Some(on_card(ctx, tool, args).await?)
        }
        "delete_automation" | "set_automation_enabled" | "update_automation" => {
            automation(ctx, tool, args).await?
        }
        _ => None,
    })
}

async fn on_card(ctx: &Ctx, tool: &str, args: &Value) -> R<Plan> {
    let at = ctx.the_card(args).await?;
    let v = ctx.detail(&at).await?;
    let x = &v["extras"];
    let (title, what, state) = match tool {
        "delete_checklist" => {
            let raw = s(args, "checklist").unwrap_or("");
            let list = pick(checklists(&v), raw, "title", "checklist")?;
            let n = array(list, "items").len();
            (
                format!("Delete the checklist {}", quoted(&list["title"])),
                format!("With its {}.", how_many(n, "item")),
                list.clone(),
            )
        }
        "delete_checklist_item" => {
            let items = all_items(&v);
            let raw = s(args, "item").unwrap_or("");
            let item = pick(&items, raw, "text", "checklist item")?;
            (
                format!("Delete the checklist item {}", quoted(&item["text"])),
                String::new(),
                item.clone(),
            )
        }
        "delete_comment" => {
            let raw = s(args, "comment").unwrap_or("");
            let comment = array(x, "comments")
                .iter()
                .find(|c| c["deleted"] != true && c["id"] == raw)
                .ok_or_else(|| {
                    ToolError::new(
                        "not_found",
                        format!("The card has no comment with the id {raw:?}. get_card lists its comments."),
                    )
                })?;
            (
                "Delete a comment".into(),
                format!(
                    "{} wrote: {}",
                    comment["author_name"].as_str().unwrap_or("Somebody"),
                    quoted(&comment["body"])
                ),
                json!({ "id": comment["id"], "body": comment["body"] }),
            )
        }
        _ => {
            let row = pick(
                array(x, "attachments"),
                s(args, "attachment").unwrap_or(""),
                "name",
                "attachment",
            )?;
            (
                format!("Delete the attachment {}", quoted(&row["name"])),
                String::new(),
                json!({ "id": row["id"], "name": row["name"] }),
            )
        }
    };
    let mut effects: Vec<String> = [what].into_iter().filter(|t| !t.is_empty()).collect();
    effects.push(GONE.into());
    Ok(Plan {
        title,
        place: format!(
            "{} · {}",
            v["card"]["title"].as_str().unwrap_or(""),
            v["card"]["board_title"].as_str().unwrap_or("")
        ),
        ws: at.ws,
        url: ctx.card_url(at.ws, at.board, at.id),
        effects,
        state,
    })
}

async fn automation(ctx: &Ctx, tool: &str, args: &Value) -> R<Option<Plan>> {
    let (board, now) = automations::the_automation(ctx, args).await?;
    let on = now["enabled"] == true;
    let name = quoted(&now["name"]);
    let describe = |a: &Value| describe::automation_lines(&board, a);
    let me = ctx.identity.user.display_name.clone();
    let (title, effects) = match tool {
        "delete_automation" => {
            let mut e = describe(&now);
            e.push("Its run history goes with it.".into());
            e.push(GONE.into());
            (format!("Delete the automation {name}"), e)
        }
        "set_automation_enabled" => {
            let want = yes(args, "enabled");
            if want == on {
                return Ok(None);
            }
            let mut e = describe(&now);
            if want {
                e.push(format!(
                    "From then on it does this by itself, with the rights of {me}."
                ));
                (format!("Turn on the automation {name}"), e)
            } else {
                e.push("It stops doing this until somebody turns it on again.".into());
                (format!("Turn off the automation {name}"), e)
            }
        }
        // What is off does nothing: only its next "turn on" needs a person.
        _ if !on => return Ok(None),
        _ => {
            let next = automations::changed(ctx, &board, &now, args).await?;
            let mut e = vec!["Now:".to_owned()];
            e.extend(describe(&now));
            e.push("After the change:".into());
            e.extend(describe(&next));
            e.push(format!(
                "It stays on, and from then on it runs with the rights of {me}."
            ));
            (format!("Change the automation {name}, which is on"), e)
        }
    };
    Ok(Some(Plan {
        title,
        place: board.title().into(),
        ws: board.ws,
        url: ctx.board_url(board.ws, board.id),
        effects,
        state: json!({
            "id": now["id"], "version": now["version"], "enabled": now["enabled"], "name": now["name"],
            "trigger": now["trigger"], "conditions": now["conditions"], "actions": now["actions"],
            "schedule": now["schedule"],
        }),
    }))
}

// ------------------------------------------------------------------ the gate

fn storage(e: StoreError) -> ToolError {
    let e = crate::ApiError::from(e);
    if e.code == "too_many_approvals" {
        return ToolError::new(
            e.code,
            "Too many requests are waiting for this person's approval. Ask them to answer those first.",
        );
    }
    explain(e.code, None, e.status.as_u16())
}

fn waiting(ctx: &Ctx, a: &Approval) -> ToolError {
    let url = format!("{}/#/approve/{}", ctx.base, a.id);
    let (code, message) = if a.status == "approved" {
        (
            "approval_ready",
            "Nothing was changed yet. The person has approved this: send the very same call again with this `approval_id`.",
        )
    } else {
        (
            "approval_needed",
            "Nothing was changed. The person has to approve this in Kanban Craft themselves: give them the `approval_url`. When they have, send the very same call again with this `approval_id`. You can't approve it for them.",
        )
    };
    ToolError::new(code, message)
        .with("approval_id", json!(a.id))
        .with("approval_url", json!(url))
        .with("expires_at", json!(rfc3339(a.expires_at)))
        .with("what_would_happen", a.summary.0.clone())
}

fn refuse(code: &str, message: &str) -> ToolError {
    ToolError::new(code, format!("Nothing was changed. {message}"))
}

const ASK_AGAIN: &str = "Send the call without `approval_id` to ask the person again.";

fn declined() -> ToolError {
    refuse(
        "approval_declined",
        "The person declined this. Don't ask for the same thing again.",
    )
}

fn outdated() -> ToolError {
    refuse(
        "approval_outdated",
        &format!("What it is about has changed since the person was asked. {ASK_AGAIN}"),
    )
}

fn unknown() -> ToolError {
    refuse(
        "approval_unknown",
        &format!("This approval doesn't exist or belongs to someone else. {ASK_AGAIN}"),
    )
}

/// Runs a tool that needs the person's own approval, or asks for it.
pub async fn gate(ctx: &Ctx, tool: &'static Tool, args: &Value) -> R {
    let db = ctx.app.db.clone();
    let (me, token) = (ctx.me(), ctx.identity.token_id);
    let mut content = args.clone();
    if let Some(o) = content.as_object_mut() {
        o.remove("approval_id");
        o.remove("confirm");
    }
    let request: [u8; 32] = Sha256::digest(format!("{}\n{content}", tool.name)).into();
    let Some(raw) = s(args, "approval_id") else {
        let Some(plan) = plan(ctx, tool.name, args).await? else {
            return dispatch(ctx, tool, args).await;
        };
        let asked = db
            .ask_approval(NewApproval {
                user_id: me,
                token_id: token,
                client: &ctx.via(),
                tool: tool.name,
                request_hash: &request,
                state_hash: &hash(&plan.state),
                workspace_id: Some(plan.ws),
                summary: &json!({
                    "title": plan.title,
                    "where": plan.place,
                    "url": plan.url,
                    "effects": plan.effects,
                }),
            })
            .await
            .map_err(storage)?;
        return Err(if asked.status == "declined" {
            declined()
        } else {
            waiting(ctx, &asked)
        });
    };
    let id: Uuid = raw.parse().map_err(|_| unknown())?;
    let a = match db.approval_for_token(me, token, id).await {
        Err(StoreError::NotFound) => return Err(unknown()),
        other => other.map_err(storage)?,
    };
    if a.tool != tool.name || a.request_hash != request {
        return Err(refuse(
            "approval_mismatch",
            &format!("This approval was given for different arguments. {ASK_AGAIN}"),
        ));
    }
    match a.status.as_str() {
        "used" => {
            let mut v = a.result.map_or(Value::Null, |r| r.0);
            v["replayed"] = json!(true);
            return Ok(v);
        }
        "declined" => return Err(declined()),
        "running" => {
            return Err(ToolError::new(
                "still_running",
                "This is being carried out, or was cut off. Look at what is there now before trying anything else.",
            ))
        }
        "stale" => return Err(outdated()),
        _ if a.expired => {
            return Err(refuse(
                "approval_expired",
                &format!("The approval wasn't used in time. {ASK_AGAIN}"),
            ))
        }
        "pending" => return Err(waiting(ctx, &a)),
        _ => {}
    }
    if !db.take_approval(me, id).await.map_err(storage)? {
        return Err(ToolError::new(
            "still_running",
            "The same request is being carried out right now. Wait a moment, then send it again to get its result.",
        ));
    }
    // What was approved must still be what it is about.
    match plan(ctx, tool.name, args).await {
        Ok(Some(now)) if hash(&now.state)[..] == a.state_hash[..] => {}
        other => {
            db.outdate_approval(me, id).await.map_err(storage)?;
            return Err(other.err().unwrap_or_else(outdated));
        }
    }
    let out = dispatch(ctx, tool, args).await;
    if let Err(e) = db.finish_approval(me, id, out.as_ref().ok()).await {
        tracing::error!(error = %e, "could not remember a used approval");
    }
    out
}
