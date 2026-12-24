//! v0.3.0 over HTTP: Kanban Craft Extensions (catalogue, per-board switches
//! and settings, workspace allow/block list), the calendar export, and
//! workspace branding (theme and logo).

use crate::boards::require_board;
use crate::collab::commit;
use crate::session::AuthUser;
use crate::workspaces::require;
use crate::{ApiError, AppState};
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use tc_core::permissions::{Action, BoardAction};
use tc_store::extensions::{catalog, INTERFACE_VERSION};
use time::OffsetDateTime;
use uuid::Uuid;

pub async fn catalogue(AuthUser(_user): AuthUser) -> Result<Response, ApiError> {
    Ok(Json(json!({ "interface": INTERFACE_VERSION, "extensions": catalog() })).into_response())
}

pub async fn board_list(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id)): Path<(Uuid, Uuid)>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::View).await?;
    let extensions = ws.board_extensions(board_id).await?;
    ws.commit().await?;
    Ok(Json(json!({ "extensions": extensions })).into_response())
}

#[derive(Deserialize)]
pub struct BoardBody {
    enabled: Option<bool>,
    settings: Option<Value>,
}

/// Board managers turn extensions on or off and change their settings.
pub async fn board_set(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, ext)): Path<(Uuid, Uuid, String)>,
    Json(body): Json<BoardBody>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::Manage).await?;
    let ext = ws
        .set_board_extension(board_id, &ext, body.enabled, body.settings.as_ref())
        .await?;
    commit(&state, ws).await?;
    Ok(Json(json!({ "extension": ext })).into_response())
}

pub async fn workspace_list(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ws_id): Path<Uuid>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    let rows = ws.workspace_extensions().await?;
    ws.commit().await?;
    let list: Vec<Value> = rows
        .into_iter()
        .map(|(m, allowed, boards)| {
            let mut v = json!(m);
            v["allowed"] = json!(allowed);
            v["boards"] = json!(boards);
            v
        })
        .collect();
    Ok(Json(json!({ "extensions": list })).into_response())
}

#[derive(Deserialize)]
pub struct AllowBody {
    allowed: bool,
}

/// Owners and admins allow or block an extension for the whole workspace.
pub async fn workspace_set(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, ext)): Path<(Uuid, String)>,
    Json(body): Json<AllowBody>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require(&ws, Action::EditWorkspace)?;
    ws.set_workspace_extension(&ext, body.allowed).await?;
    ws.commit().await?;
    state.hub.access(ws_id, None);
    Ok(StatusCode::NO_CONTENT.into_response())
}

// ------------------------------------------------------------ calendar file

fn ics_text(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace(';', "\\;")
        .replace(',', "\\,")
        .replace(['\r', '\n'], " ")
}

fn ics_time(t: OffsetDateTime) -> String {
    let t = t.to_offset(time::UtcOffset::UTC);
    format!(
        "{:04}{:02}{:02}T{:02}{:02}{:02}Z",
        t.year(),
        u8::from(t.month()),
        t.day(),
        t.hour(),
        t.minute(),
        t.second()
    )
}

/// The board's dated cards as an iCalendar file (made on request, for the
/// person asking; nothing is published).
pub async fn calendar_file(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id)): Path<(Uuid, Uuid)>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    let board = require_board(&mut ws, board_id, BoardAction::View).await?;
    let settings = ws.require_extension(board_id, "calendar-export").await?;
    let include_done = settings
        .get("include_completed")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let detail = ws.board_detail(board_id).await?;
    ws.commit().await?;
    let now = ics_time(OffsetDateTime::now_utc());
    let mut out = String::from("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Kanban Craft//Calendar export//EN\r\nCALSCALE:GREGORIAN\r\n");
    out.push_str(&format!("X-WR-CALNAME:{}\r\n", ics_text(&board.title)));
    for card in detail
        .cards
        .iter()
        .filter(|c| c.due_at.is_some() || c.start_at.is_some())
    {
        if card.due_complete && !include_done {
            continue;
        }
        let list = detail
            .lists
            .iter()
            .find(|l| l.id == card.list_id)
            .map(|l| l.title.as_str())
            .unwrap_or("");
        let start = card
            .start_at
            .or(card.due_at)
            .unwrap_or_else(OffsetDateTime::now_utc);
        let end = card
            .due_at
            .filter(|d| *d > start)
            .unwrap_or(start + time::Duration::minutes(30));
        out.push_str("BEGIN:VEVENT\r\n");
        out.push_str(&format!("UID:{}@kanban-craft\r\n", card.id));
        out.push_str(&format!(
            "DTSTAMP:{now}\r\nDTSTART:{}\r\nDTEND:{}\r\n",
            ics_time(start),
            ics_time(end)
        ));
        out.push_str(&format!("SUMMARY:{}\r\n", ics_text(&card.title)));
        out.push_str(&format!(
            "DESCRIPTION:{}\r\n",
            ics_text(&format!("{} · {}", board.title, list))
        ));
        if card.due_complete {
            out.push_str("STATUS:COMPLETED\r\n");
        }
        out.push_str("END:VEVENT\r\n");
    }
    out.push_str("END:VCALENDAR\r\n");
    let mut res = out.into_response();
    let h = res.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/calendar; charset=utf-8"),
    );
    h.insert(
        header::CONTENT_DISPOSITION,
        HeaderValue::from_static("attachment; filename=\"kanban-craft-board.ics\""),
    );
    Ok(res)
}

// ------------------------------------------------------------------ branding

#[derive(Deserialize)]
pub struct ThemeBody {
    theme: Value,
}

pub async fn set_theme(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ws_id): Path<Uuid>,
    Json(body): Json<ThemeBody>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require(&ws, Action::EditWorkspace)?;
    let theme = ws.set_workspace_theme(&body.theme).await?;
    ws.commit().await?;
    state.hub.access(ws_id, None);
    Ok(Json(json!({ "theme": theme })).into_response())
}

pub async fn set_logo(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ws_id): Path<Uuid>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require(&ws, Action::EditWorkspace)?;
    ws.set_logo(&body).await?;
    ws.commit().await?;
    state.hub.access(ws_id, None);
    Ok(StatusCode::NO_CONTENT.into_response())
}

pub async fn delete_logo(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ws_id): Path<Uuid>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require(&ws, Action::EditWorkspace)?;
    ws.delete_logo().await?;
    ws.commit().await?;
    state.hub.access(ws_id, None);
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// The logo (members only), served with its proven image type.
pub async fn logo(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ws_id): Path<Uuid>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    let (ct, bytes) = ws.logo().await?;
    ws.commit().await?;
    let mut res = bytes.into_response();
    let h = res.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(&ct).map_err(|_| ApiError::internal())?,
    );
    h.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=86400"),
    );
    h.insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    Ok(res)
}
