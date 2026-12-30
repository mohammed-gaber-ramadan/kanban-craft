//! Imports: an assistant can start one and see how it went; the file is looked
//! at and the import confirmed by the person, on the website's own import
//! pages. No tool takes a path or an address to fetch from.

use super::*;
use crate::handoffs::{Kind as For, New, Started, MAX_CSV_BYTES, MINUTES};

fn shown(ctx: &Ctx, started: Started, what: Value) -> Value {
    let page = format!("{}/#/import/{}", ctx.base, started.id);
    let mut out = tidy(json!({
        "status": if started.has_file { "waiting_for_person" } else { "waiting_for_file" },
        "import_id": started.id,
        "import_url": page,
        "expires_at": rfc3339(started.expires_at),
        "into": what,
    }));
    if let Some(secret) = started.secret {
        out["upload"] = json!({
            "method": "POST",
            "url": format!("{}{}/uploads/{}?name=FILE_NAME", ctx.base, crate::mcp::PATH, started.id),
            "authorization": format!("Bearer {secret}"),
            "body": "The file's bytes.",
            "note": "Works once, for this import only. Only for a file the person chose for this. If you can't send files, the person picks it at import_url instead.",
        });
    }
    out["next"] = json!("Nothing is imported yet. Give the person import_url: there they see what the file would add, what is left out and what is wrong with it, and start the import themselves. get_import_status tells how it went.");
    out
}

/// Refused in the words of the tools.
fn refused(e: crate::ApiError) -> ToolError {
    match e.code {
        "too_many_handoffs" => ToolError::new(
            e.code,
            "Several imports are already waiting for this person. They can finish those first; each one ends by itself after a while.",
        ),
        code => explain(code, None, e.status.as_u16()),
    }
}

pub async fn cards(ctx: &Ctx, args: &Value) -> R {
    let board = ctx.board(args).await?;
    if board.field("can_edit") != &json!(true) {
        return Err(explain("forbidden", None, 403));
    }
    let list = match s(args, "list") {
        Some(raw) => Some(board.list(raw)?.clone()),
        None => None,
    };
    let file = match args["csv_text"].as_str().filter(|t| !t.trim().is_empty()) {
        Some(text) => {
            let name =
                tc_core::validation::attachment_name(s(args, "file_name").unwrap_or("cards.csv"))?;
            debug_assert!(text.len() <= MAX_CSV_BYTES);
            Some((name, text.as_bytes().to_vec()))
        }
        None => None,
    };
    let started = ctx
        .app
        .handoffs
        .start(New {
            user: ctx.me(),
            token: ctx.identity.token_id,
            via: ctx.via(),
            kind: For::Cards {
                workspace: board.ws,
                board: board.id,
                list: list.as_ref().map(|l| id_of(&l["id"])),
            },
            file,
        })
        .map_err(refused)?;
    Ok(shown(
        ctx,
        started,
        tidy(json!({
            "board_id": board.id, "board": board.title(),
            "list": list.map(|l| l["title"].clone()),
        })),
    ))
}

pub async fn workspace(ctx: &Ctx, _: &Value) -> R {
    // It becomes a workspace this token could never see.
    if ctx.identity.workspace_ids.is_some() {
        return Err(explain("restricted_token", None, 403));
    }
    let started = ctx
        .app
        .handoffs
        .start(New {
            user: ctx.me(),
            token: ctx.identity.token_id,
            via: ctx.via(),
            kind: For::Workspace,
            file: None,
        })
        .map_err(refused)?;
    Ok(shown(
        ctx,
        started,
        json!("a new workspace, with all imported automations off"),
    ))
}

pub async fn status(ctx: &Ctx, args: &Value) -> R {
    let id = s(args, "import_id")
        .and_then(|raw| raw.parse().ok())
        .unwrap_or_default();
    let gone = || {
        ToolError::new(
            "not_found",
            format!("There is no such import, or it ended: one waits {MINUTES} minutes, and a restart of the server ends it. Look at the board or the workspaces for what is there."),
        )
    };
    let h = ctx
        .app
        .handoffs
        .of_token(ctx.me(), ctx.identity.token_id, id)
        .ok_or_else(gone)?;
    let mut out = h.for_client(&ctx.app);
    out["import_id"] = json!(id);
    out["import_url"] = json!(format!("{}/#/import/{id}", ctx.base));
    if let Some(ws) = out["workspace_id"].as_str().and_then(|w| w.parse().ok()) {
        if out["status"] == "imported" {
            out["url"] = json!(ctx.workspace_url(ws));
        }
    }
    Ok(tidy(out))
}
