//! Card essentials over HTTP (Phase 1D): assignments, labels, dates,
//! checklists, attachments (local files and links), comments with mentions and
//! replies, watching, list actions, notifications.
//!
//! Every write needs board edit rights (board admins, editors, and members on
//! workspace-visible boards; never viewers) and a writable workspace. Reading
//! needs board view rights. Deleting someone else's comment needs board manage
//! rights. Database policies enforce the same rules again.

use crate::boards::require_board;
use crate::session::AuthUser;
use crate::{ApiError, AppState};
use axum::body::{Body, Bytes};
use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use tc_core::permissions::BoardAction;
use tc_core::validation;
use tc_store::collab::{CardDates, ItemChange, ItemToCard, NewFile};
use tc_store::list_ops::SortBy;
use tc_store::WorkspaceTx;
use time::OffsetDateTime;
use uuid::Uuid;

type Ids3 = (Uuid, Uuid, Uuid);
type Ids4 = (Uuid, Uuid, Uuid, Uuid);

fn invalid(code: &'static str, field: &'static str) -> ApiError {
    ApiError {
        status: StatusCode::UNPROCESSABLE_ENTITY,
        code,
        field: Some(field),
    }
}

/// Commits and tells notified people (real-time) about their new notifications.
pub(crate) async fn commit(state: &AppState, ws: WorkspaceTx) -> Result<(), ApiError> {
    let notified = ws.notified.clone();
    ws.commit().await?;
    state.hub.notify(&notified);
    Ok(())
}

async fn edit_tx(
    state: &AppState,
    user: Uuid,
    ws_id: Uuid,
    board_id: Uuid,
) -> Result<WorkspaceTx, ApiError> {
    let mut ws = state.db.begin_workspace(user, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::Edit).await?;
    Ok(ws)
}

/// User ids mentioned as `@[Name](user:<uuid>)` in a Markdown body.
pub(crate) fn mentions(body: &str) -> Vec<Uuid> {
    let mut out = Vec::new();
    let mut rest = body;
    while let Some(i) = rest.find("](user:") {
        let tail = &rest[i + 7..];
        if let Some(id) = tail.get(..36).and_then(|s| s.parse::<Uuid>().ok()) {
            if !out.contains(&id) {
                out.push(id);
            }
        }
        rest = &rest[i + 7..];
        if out.len() >= 50 {
            break;
        }
    }
    out
}

// ------------------------------------------------------------------ details

/// Card details with everything around it (dates, people, labels, checklists,
/// attachments, comments, activity) and what the caller may do.
pub async fn card_detail(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id)): Path<Ids3>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    let board = require_board(&mut ws, board_id, BoardAction::View).await?;
    let card = ws.card_detail(board_id, card_id).await?;
    let extras = ws.card_extras(board_id, card_id).await?;
    let access = crate::boards::board_json(&ws, &board);
    ws.commit().await?;
    Ok(Json(json!({
        "card": card,
        "extras": extras,
        "can_edit": access["can_edit"],
        "can_moderate": access["can_manage"],
        "me": user.id,
    }))
    .into_response())
}

// -------------------------------------------------------------- assignments

pub async fn assign(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id, member)): Path<Ids4>,
) -> Result<Response, ApiError> {
    let mut ws = edit_tx(&state, user.id, ws_id, board_id).await?;
    ws.set_assignee(board_id, card_id, member, true).await?;
    commit(&state, ws).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

pub async fn unassign(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id, member)): Path<Ids4>,
) -> Result<Response, ApiError> {
    let mut ws = edit_tx(&state, user.id, ws_id, board_id).await?;
    ws.set_assignee(board_id, card_id, member, false).await?;
    commit(&state, ws).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

// ------------------------------------------------------------------- labels

#[derive(Deserialize)]
pub struct LabelBody {
    #[serde(default)]
    name: String,
    color: String,
}

pub async fn create_label(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id)): Path<(Uuid, Uuid)>,
    Json(body): Json<LabelBody>,
) -> Result<Response, ApiError> {
    let name = validation::label_name(&body.name)?;
    let color = validation::label_color(&body.color)?;
    let mut ws = edit_tx(&state, user.id, ws_id, board_id).await?;
    let label = ws.create_label(board_id, &name, &color).await?;
    ws.commit().await?;
    Ok((StatusCode::CREATED, Json(json!({ "label": label }))).into_response())
}

pub async fn update_label(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, label_id)): Path<Ids3>,
    Json(body): Json<LabelBody>,
) -> Result<Response, ApiError> {
    let name = validation::label_name(&body.name)?;
    let color = validation::label_color(&body.color)?;
    let mut ws = edit_tx(&state, user.id, ws_id, board_id).await?;
    let label = ws.update_label(board_id, label_id, &name, &color).await?;
    ws.commit().await?;
    Ok(Json(json!({ "label": label })).into_response())
}

pub async fn delete_label(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, label_id)): Path<Ids3>,
) -> Result<Response, ApiError> {
    let mut ws = edit_tx(&state, user.id, ws_id, board_id).await?;
    ws.delete_label(board_id, label_id).await?;
    ws.commit().await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn card_label(
    state: AppState,
    user: Uuid,
    ids: Ids4,
    on: bool,
) -> Result<Response, ApiError> {
    let (ws_id, board_id, card_id, label_id) = ids;
    let mut ws = edit_tx(&state, user, ws_id, board_id).await?;
    ws.set_card_label(board_id, card_id, label_id, on).await?;
    ws.commit().await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

pub async fn add_card_label(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ids): Path<Ids4>,
) -> Result<Response, ApiError> {
    card_label(state, user.id, ids, true).await
}

pub async fn remove_card_label(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ids): Path<Ids4>,
) -> Result<Response, ApiError> {
    card_label(state, user.id, ids, false).await
}

// -------------------------------------------------------------------- dates

#[derive(Deserialize)]
pub struct DatesBody {
    #[serde(default, with = "time::serde::rfc3339::option")]
    start_at: Option<OffsetDateTime>,
    /// `true`: the start is an exact moment; `false`: it stands for a whole day.
    /// Left out: as this card's start was (new starts are exact).
    #[serde(default)]
    start_has_time: Option<bool>,
    #[serde(default, with = "time::serde::rfc3339::option")]
    due_at: Option<OffsetDateTime>,
    #[serde(default)]
    due_complete: bool,
    #[serde(default)]
    reminder_minutes: Option<i32>,
}

pub async fn set_dates(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id)): Path<Ids3>,
    Json(body): Json<DatesBody>,
) -> Result<Response, ApiError> {
    let reminder = validation::reminder_minutes(body.reminder_minutes)?;
    let mut ws = edit_tx(&state, user.id, ws_id, board_id).await?;
    ws.set_card_dates(
        board_id,
        card_id,
        &CardDates {
            start_at: body.start_at,
            start_has_time: body.start_has_time,
            due_at: body.due_at,
            due_complete: body.due_complete,
            reminder_minutes: reminder,
        },
    )
    .await?;
    commit(&state, ws).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

// --------------------------------------------------------------- checklists

#[derive(Deserialize)]
pub struct TitleBody {
    title: String,
}

#[derive(Deserialize)]
pub struct ItemBody {
    text: String,
}

#[derive(Deserialize)]
pub struct ItemUpdate {
    text: Option<String>,
    done: Option<bool>,
    /// A person's id, or `null` to remove the assignee; left out: unchanged.
    #[serde(default, deserialize_with = "nullable")]
    assignee_id: Option<Option<String>>,
    /// An RFC 3339 moment (`2026-12-24T14:30:00Z`), or `null` to clear it.
    #[serde(default, deserialize_with = "nullable")]
    due_at: Option<Option<String>>,
    /// Minutes before the deadline, or `null` for no reminder.
    #[serde(default, deserialize_with = "nullable")]
    reminder_minutes: Option<Option<i32>>,
}

/// Tells `null` (clear it) from a missing field (leave it alone).
fn nullable<'de, D, T>(d: D) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Ok(Some(Option::deserialize(d)?))
}

/// An exact moment with its offset; dates alone and unlikely years are refused.
fn moment(raw: &str) -> Result<OffsetDateTime, ApiError> {
    OffsetDateTime::parse(raw, &time::format_description::well_known::Rfc3339)
        .ok()
        .filter(|t| (1970..=9999).contains(&t.year()))
        .ok_or(invalid("invalid_date", "due_at"))
}

pub async fn add_checklist(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id)): Path<Ids3>,
    Json(body): Json<TitleBody>,
) -> Result<Response, ApiError> {
    let title = validation::checklist_title(&body.title)?;
    let mut ws = edit_tx(&state, user.id, ws_id, board_id).await?;
    let id = ws.add_checklist(board_id, card_id, &title).await?;
    ws.commit().await?;
    Ok((StatusCode::CREATED, Json(json!({ "id": id }))).into_response())
}

pub async fn rename_checklist(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id, checklist)): Path<Ids4>,
    Json(body): Json<TitleBody>,
) -> Result<Response, ApiError> {
    let title = validation::checklist_title(&body.title)?;
    let mut ws = edit_tx(&state, user.id, ws_id, board_id).await?;
    ws.rename_checklist(board_id, card_id, checklist, &title)
        .await?;
    ws.commit().await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

pub async fn delete_checklist(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id, checklist)): Path<Ids4>,
) -> Result<Response, ApiError> {
    let mut ws = edit_tx(&state, user.id, ws_id, board_id).await?;
    ws.delete_checklist(board_id, card_id, checklist).await?;
    ws.commit().await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

pub async fn add_item(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id, checklist)): Path<Ids4>,
    Json(body): Json<ItemBody>,
) -> Result<Response, ApiError> {
    let text = validation::checklist_item(&body.text)?;
    let mut ws = edit_tx(&state, user.id, ws_id, board_id).await?;
    let id = ws
        .add_checklist_item(board_id, card_id, checklist, &text)
        .await?;
    ws.commit().await?;
    Ok((StatusCode::CREATED, Json(json!({ "id": id }))).into_response())
}

pub async fn update_item(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id, item)): Path<Ids4>,
    Json(body): Json<ItemUpdate>,
) -> Result<Response, ApiError> {
    let text = body
        .text
        .as_deref()
        .map(validation::checklist_item)
        .transpose()?;
    let assignee = match &body.assignee_id {
        None => None,
        Some(None) => Some(None),
        Some(Some(id)) => Some(Some(
            id.parse::<Uuid>()
                .map_err(|_| invalid("not_eligible", "assignee_id"))?,
        )),
    };
    let due_at = match &body.due_at {
        None => None,
        Some(None) => Some(None),
        Some(Some(raw)) => Some(Some(moment(raw)?)),
    };
    let reminder = match body.reminder_minutes {
        None => None,
        Some(m) => Some(validation::reminder_minutes(m)?),
    };
    let mut ws = edit_tx(&state, user.id, ws_id, board_id).await?;
    ws.update_checklist_item(
        board_id,
        card_id,
        item,
        ItemChange {
            text: text.as_deref(),
            done: body.done,
            assignee,
            due_at,
            reminder,
        },
    )
    .await?;
    commit(&state, ws).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

fn yes() -> bool {
    true
}

#[derive(Deserialize)]
pub struct ItemToCardBody {
    title: String,
    list_id: Uuid,
    #[serde(default = "yes")]
    keep_assignee: bool,
    #[serde(default = "yes")]
    keep_due: bool,
    #[serde(default)]
    keep_done: bool,
}

/// Turns a checklist item into a card. Asking again answers with the same card
/// (`200` instead of `201`), so a double click or a retry never makes two.
pub async fn item_to_card(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id, item)): Path<Ids4>,
    Json(body): Json<ItemToCardBody>,
) -> Result<Response, ApiError> {
    let title = validation::card_title(&body.title)?;
    let mut ws = edit_tx(&state, user.id, ws_id, board_id).await?;
    let (id, new) = ws
        .item_to_card(
            board_id,
            card_id,
            item,
            ItemToCard {
                title: &title,
                list_id: body.list_id,
                keep_assignee: body.keep_assignee,
                keep_due: body.keep_due,
                keep_done: body.keep_done,
            },
        )
        .await?;
    commit(&state, ws).await?;
    let status = if new {
        StatusCode::CREATED
    } else {
        StatusCode::OK
    };
    Ok((status, Json(json!({ "id": id }))).into_response())
}

pub async fn delete_item(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id, item)): Path<Ids4>,
) -> Result<Response, ApiError> {
    let mut ws = edit_tx(&state, user.id, ws_id, board_id).await?;
    ws.delete_checklist_item(board_id, card_id, item).await?;
    ws.commit().await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

// -------------------------------------------------------------- attachments

/// Images shown inline (previews); every other type is always downloaded.
const INLINE_TYPES: &[&str] = &["image/png", "image/jpeg", "image/gif", "image/webp"];

pub(crate) fn attachment_path(state: &AppState, workspace: Uuid, id: Uuid) -> PathBuf {
    state
        .settings
        .data_dir
        .join("attachments")
        .join(workspace.to_string())
        .join(id.to_string())
}

/// Files copied for new cards. They are on disk before the database knows them,
/// so a failure takes them away again.
#[derive(Default)]
pub(crate) struct CopiedFiles {
    /// Old and new attachment ids.
    pub copied: Vec<(Uuid, Uuid)>,
    pub missing: i64,
    paths: Vec<PathBuf>,
}

impl CopiedFiles {
    pub fn add(&mut self, other: CopiedFiles) {
        self.copied.extend(other.copied);
        self.paths.extend(other.paths);
        self.missing += other.missing;
    }

    pub async fn undo(self) {
        for p in self.paths {
            let _ = tokio::fs::remove_file(p).await;
        }
    }

    pub async fn commit(self, state: &AppState, ws: WorkspaceTx) -> Result<(), ApiError> {
        match commit(state, ws).await {
            Ok(()) => Ok(()),
            Err(e) => {
                self.undo().await;
                Err(e)
            }
        }
    }
}

/// Copies stored files to a card. A file that is gone, or that the caller
/// can't open, is counted as missing.
pub(crate) async fn copy_files(
    state: &AppState,
    ws: &mut WorkspaceTx,
    board_id: Uuid,
    card_id: Uuid,
    files: &[Uuid],
) -> Result<CopiedFiles, ApiError> {
    let ws_id = ws.workspace_id;
    let mut done = CopiedFiles::default();
    for file in files {
        let known = match ws.file_attachment(*file).await {
            Ok(k) => k,
            Err(e) => {
                done.undo().await;
                return Err(e.into());
            }
        };
        let Some((name, content_type, size, sha256)) = known else {
            done.missing += 1;
            continue;
        };
        let id = Uuid::now_v7();
        let to = attachment_path(state, ws_id, id);
        if let Some(dir) = to.parent() {
            let _ = tokio::fs::create_dir_all(dir).await;
        }
        if tokio::fs::copy(attachment_path(state, ws_id, *file), &to)
            .await
            .is_err()
        {
            let _ = tokio::fs::remove_file(&to).await;
            done.missing += 1;
            continue;
        }
        done.paths.push(to);
        let new = NewFile {
            id,
            name: &name,
            content_type: &content_type,
            size,
            sha256: &sha256,
        };
        if let Err(e) = ws.add_file_attachment(board_id, card_id, new).await {
            done.undo().await;
            return Err(e.into());
        }
        done.copied.push((*file, id));
    }
    Ok(done)
}

fn clean_content_type(headers: &HeaderMap) -> String {
    let raw = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let ok = raw.len() <= 100
        && raw.split_once('/').is_some_and(|(a, b)| {
            !a.is_empty()
                && !b.is_empty()
                && raw
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"/.+-".contains(&c))
        });
    if ok {
        raw
    } else {
        "application/octet-stream".into()
    }
}

/// The image type the file's first bytes prove, if any. A file only keeps an
/// image type (and so an inline preview) when its content really is that image.
fn sniff_image(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

fn checked_content_type(declared: String, bytes: &[u8]) -> String {
    match sniff_image(bytes) {
        Some(real) => real.into(),
        None if declared.starts_with("image/") => "application/octet-stream".into(),
        None => declared,
    }
}

#[cfg(test)]
mod sniff_tests {
    use super::*;

    #[test]
    fn image_types_follow_the_content() {
        let png = b"\x89PNG\r\n\x1a\nrest";
        assert_eq!(checked_content_type("text/html".into(), png), "image/png");
        assert_eq!(
            checked_content_type("image/png".into(), b"<html><script>"),
            "application/octet-stream"
        );
        assert_eq!(
            checked_content_type("application/pdf".into(), b"%PDF-1.7"),
            "application/pdf"
        );
    }
}

#[derive(Deserialize)]
pub struct UploadQuery {
    name: String,
}

/// Uploads a file (request body = file bytes; `?name=` the file name).
pub async fn upload(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id)): Path<Ids3>,
    Query(q): Query<UploadQuery>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    let name = validation::attachment_name(&q.name)?;
    if body.is_empty() {
        return Err(invalid("empty_file", "file"));
    }
    if body.len() as u64 > state.settings.attachment_max_bytes {
        return Err(ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "file_too_large",
        ));
    }
    let content_type = checked_content_type(clean_content_type(&headers), &body);
    let mut ws = edit_tx(&state, user.id, ws_id, board_id).await?;
    let used = ws.workspace_attachment_bytes().await?;
    if used as u64 + body.len() as u64 > state.settings.workspace_storage_bytes {
        return Err(ApiError::new(
            StatusCode::INSUFFICIENT_STORAGE,
            "storage_full",
        ));
    }
    let id = Uuid::now_v7();
    let path = attachment_path(&state, ws_id, id);
    let sha = format!("{:x}", Sha256::digest(&body));
    let dir = path.parent().map(PathBuf::from).unwrap_or_default();
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|_| ApiError::internal())?;
    let tmp = path.with_extension("part");
    tokio::fs::write(&tmp, &body)
        .await
        .map_err(|_| ApiError::internal())?;
    tokio::fs::rename(&tmp, &path)
        .await
        .map_err(|_| ApiError::internal())?;
    let saved = async {
        ws.add_file_attachment(
            board_id,
            card_id,
            NewFile {
                id,
                name: &name,
                content_type: &content_type,
                size: body.len() as i64,
                sha256: &sha,
            },
        )
        .await?;
        ws.commit().await?;
        Ok::<(), ApiError>(())
    }
    .await;
    if let Err(e) = saved {
        let _ = tokio::fs::remove_file(&path).await;
        return Err(e);
    }
    tracing::info!(attachment = %id, card = %card_id, bytes = body.len(), "attachment uploaded");
    Ok((StatusCode::CREATED, Json(json!({ "id": id }))).into_response())
}

#[derive(Deserialize)]
pub struct LinkBody {
    url: String,
    #[serde(default)]
    name: String,
}

pub async fn add_link(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id)): Path<Ids3>,
    Json(body): Json<LinkBody>,
) -> Result<Response, ApiError> {
    let url = validation::link_url(&body.url)?;
    let name = if body.name.trim().is_empty() {
        url.chars().take(255).collect()
    } else {
        validation::attachment_name(&body.name)?
    };
    let mut ws = edit_tx(&state, user.id, ws_id, board_id).await?;
    let id = ws
        .add_link_attachment(board_id, card_id, &name, &url)
        .await?;
    ws.commit().await?;
    Ok((StatusCode::CREATED, Json(json!({ "id": id }))).into_response())
}

/// A `Content-Disposition` that keeps a file's name in any language.
pub(crate) fn disposition(kind: &str, name: &str) -> String {
    let ascii: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || ".-_ ()".contains(c) {
                c
            } else {
                '_'
            }
        })
        .collect();
    let encoded: String = name
        .bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || b".-_".contains(&b) {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect();
    format!("{kind}; filename=\"{ascii}\"; filename*=UTF-8''{encoded}")
}

#[derive(Deserialize, Default)]
pub struct DownloadQuery {
    #[serde(default)]
    download: Option<String>,
}

/// Serves a stored file. Only common raster images are shown inline (for
/// previews); everything else is a download. Files are sandboxed by CSP.
pub async fn download(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id, id)): Path<Ids4>,
    Query(q): Query<DownloadQuery>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::View).await?;
    let file = ws.stored_file(board_id, card_id, id).await?;
    ws.commit().await?;
    if file.kind != "file" {
        return Err(ApiError::not_found());
    }
    let bytes = tokio::fs::read(attachment_path(&state, file.workspace_id, file.id))
        .await
        .map_err(|_| ApiError::not_found())?;
    let ct = file.content_type.unwrap_or_default();
    let inline = INLINE_TYPES.contains(&ct.as_str()) && q.download.is_none();
    let served = if inline {
        ct.as_str()
    } else {
        "application/octet-stream"
    };
    let disposition = disposition(if inline { "inline" } else { "attachment" }, &file.name);
    let mut res = Response::new(Body::from(bytes));
    let h = res.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(served)
            .unwrap_or(HeaderValue::from_static("application/octet-stream")),
    );
    if let Ok(v) = HeaderValue::from_str(&disposition) {
        h.insert(header::CONTENT_DISPOSITION, v);
    }
    h.insert(
        "content-security-policy",
        HeaderValue::from_static(
            "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
        ),
    );
    h.insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    Ok(res)
}

pub async fn delete_attachment(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id, id)): Path<Ids4>,
) -> Result<Response, ApiError> {
    let mut ws = edit_tx(&state, user.id, ws_id, board_id).await?;
    let file = ws.delete_attachment(board_id, card_id, id).await?;
    ws.commit().await?;
    if file.kind == "file" {
        let _ = tokio::fs::remove_file(attachment_path(&state, file.workspace_id, file.id)).await;
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

// ----------------------------------------------------------------- comments

#[derive(Deserialize)]
pub struct CommentBody {
    body: String,
    #[serde(default)]
    parent_id: Option<Uuid>,
}

#[derive(Deserialize)]
pub struct CommentEdit {
    body: String,
}

pub async fn add_comment(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id)): Path<Ids3>,
    Json(body): Json<CommentBody>,
) -> Result<Response, ApiError> {
    let text = validation::comment_body(&body.body)?;
    let mut ws = edit_tx(&state, user.id, ws_id, board_id).await?;
    let (id, _) = ws
        .add_comment(board_id, card_id, &text, body.parent_id, &mentions(&text))
        .await?;
    commit(&state, ws).await?;
    Ok((StatusCode::CREATED, Json(json!({ "id": id }))).into_response())
}

pub async fn edit_comment(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id, comment)): Path<Ids4>,
    Json(body): Json<CommentEdit>,
) -> Result<Response, ApiError> {
    let text = validation::comment_body(&body.body)?;
    let mut ws = edit_tx(&state, user.id, ws_id, board_id).await?;
    ws.edit_comment(board_id, card_id, comment, &text, &mentions(&text))
        .await?;
    commit(&state, ws).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

pub async fn delete_comment(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id, comment)): Path<Ids4>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    let board = require_board(&mut ws, board_id, BoardAction::View).await?;
    let moderator = crate::boards::board_allows(&ws, &board, BoardAction::Manage);
    ws.delete_comment(board_id, card_id, comment, moderator)
        .await?;
    ws.commit().await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

// ----------------------------------------------------------------- watching

async fn watch_card(
    state: AppState,
    user: Uuid,
    ids: Ids3,
    on: bool,
) -> Result<Response, ApiError> {
    let (ws_id, board_id, card_id) = ids;
    let mut ws = state.db.begin_workspace(user, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::View).await?;
    ws.set_card_watch(board_id, card_id, on).await?;
    ws.commit().await?;
    Ok(Json(json!({ "watching": on })).into_response())
}

pub async fn watch(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ids): Path<Ids3>,
) -> Result<Response, ApiError> {
    watch_card(state, user.id, ids, true).await
}

pub async fn unwatch(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ids): Path<Ids3>,
) -> Result<Response, ApiError> {
    watch_card(state, user.id, ids, false).await
}

async fn watch_list_impl(
    state: AppState,
    user: Uuid,
    ids: Ids3,
    on: bool,
) -> Result<Response, ApiError> {
    let (ws_id, board_id, list_id) = ids;
    let mut ws = state.db.begin_workspace(user, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::View).await?;
    ws.set_list_watch(board_id, list_id, on).await?;
    ws.commit().await?;
    Ok(Json(json!({ "watching": on })).into_response())
}

pub async fn watch_list(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ids): Path<Ids3>,
) -> Result<Response, ApiError> {
    watch_list_impl(state, user.id, ids, true).await
}

pub async fn unwatch_list(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ids): Path<Ids3>,
) -> Result<Response, ApiError> {
    watch_list_impl(state, user.id, ids, false).await
}

// ------------------------------------------------------------- list actions

#[derive(Deserialize)]
pub struct CopyListBody {
    title: String,
    to_board_id: Option<Uuid>,
}

/// Edit rights on the source board and (when different) on the target board.
async fn two_boards(
    state: &AppState,
    user: Uuid,
    ws_id: Uuid,
    board_id: Uuid,
    to_board: Uuid,
) -> Result<WorkspaceTx, ApiError> {
    let mut ws = edit_tx(state, user, ws_id, board_id).await?;
    if to_board != board_id {
        require_board(&mut ws, to_board, BoardAction::Edit).await?;
    }
    Ok(ws)
}

pub async fn copy_list(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    headers: HeaderMap,
    Path((ws_id, board_id, list_id)): Path<Ids3>,
    Json(body): Json<CopyListBody>,
) -> Result<Response, ApiError> {
    let title = validation::list_title(&body.title)?;
    let to = body.to_board_id.unwrap_or(board_id);
    let mut ws = two_boards(&state, user.id, ws_id, board_id, to).await?;
    let list = ws.copy_list(board_id, list_id, &title, to).await?;
    ws.commit().await?;
    if to != board_id {
        state.hub.board(
            to,
            "lists",
            None,
            crate::realtime::client_id(&headers).as_deref(),
        );
    }
    Ok((
        StatusCode::CREATED,
        Json(json!({ "list": list, "board_id": to })),
    )
        .into_response())
}

#[derive(Deserialize)]
pub struct TransferBody {
    to_board_id: Uuid,
}

pub async fn transfer_list(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    headers: HeaderMap,
    Path((ws_id, board_id, list_id)): Path<Ids3>,
    Json(body): Json<TransferBody>,
) -> Result<Response, ApiError> {
    let mut ws = two_boards(&state, user.id, ws_id, board_id, body.to_board_id).await?;
    let list = ws
        .transfer_list(board_id, list_id, body.to_board_id)
        .await?;
    ws.commit().await?;
    state.hub.board(
        body.to_board_id,
        "lists",
        None,
        crate::realtime::client_id(&headers).as_deref(),
    );
    Ok(Json(json!({ "list": list, "board_id": body.to_board_id })).into_response())
}

#[derive(Deserialize)]
pub struct MoveCardsBody {
    to_board_id: Option<Uuid>,
    to_list_id: Uuid,
}

pub async fn move_all_cards(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    headers: HeaderMap,
    Path((ws_id, board_id, list_id)): Path<Ids3>,
    Json(body): Json<MoveCardsBody>,
) -> Result<Response, ApiError> {
    let to = body.to_board_id.unwrap_or(board_id);
    let mut ws = two_boards(&state, user.id, ws_id, board_id, to).await?;
    let moved = ws
        .move_all_cards(board_id, list_id, to, body.to_list_id)
        .await?;
    ws.commit().await?;
    if to != board_id {
        state.hub.board(
            to,
            "lists",
            None,
            crate::realtime::client_id(&headers).as_deref(),
        );
    }
    Ok(Json(json!({ "moved": moved })).into_response())
}

#[derive(Deserialize)]
pub struct TransferCardBody {
    to_board_id: Uuid,
    to_list_id: Uuid,
}

/// Moves one card to the end of a list of another board of the workspace.
pub async fn transfer_card(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    headers: HeaderMap,
    Path((ws_id, board_id, card_id)): Path<Ids3>,
    Json(body): Json<TransferCardBody>,
) -> Result<Response, ApiError> {
    let to = body.to_board_id;
    let mut ws = two_boards(&state, user.id, ws_id, board_id, to).await?;
    ws.transfer_card(board_id, card_id, to, body.to_list_id)
        .await?;
    commit(&state, ws).await?;
    state.hub.board(
        to,
        "card",
        Some(card_id),
        crate::realtime::client_id(&headers).as_deref(),
    );
    Ok(Json(json!({ "board_id": to, "list_id": body.to_list_id })).into_response())
}

#[derive(Deserialize)]
pub struct SortBody {
    by: String,
}

pub async fn sort_list(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, list_id)): Path<Ids3>,
    Json(body): Json<SortBody>,
) -> Result<Response, ApiError> {
    let by = SortBy::parse(&body.by).ok_or_else(|| invalid("invalid_sort", "by"))?;
    let mut ws = edit_tx(&state, user.id, ws_id, board_id).await?;
    ws.sort_cards(board_id, list_id, by).await?;
    ws.commit().await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn pin_impl(
    state: AppState,
    user: Uuid,
    ids: Ids3,
    pinned: bool,
) -> Result<Response, ApiError> {
    let (ws_id, board_id, list_id) = ids;
    let mut ws = edit_tx(&state, user, ws_id, board_id).await?;
    let list = ws.set_list_pinned(board_id, list_id, pinned).await?;
    ws.commit().await?;
    Ok(Json(json!({ "list": list })).into_response())
}

pub async fn pin_list(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ids): Path<Ids3>,
) -> Result<Response, ApiError> {
    pin_impl(state, user.id, ids, true).await
}

pub async fn unpin_list(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ids): Path<Ids3>,
) -> Result<Response, ApiError> {
    pin_impl(state, user.id, ids, false).await
}

pub async fn archive_cards(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, list_id)): Path<Ids3>,
) -> Result<Response, ApiError> {
    let mut ws = edit_tx(&state, user.id, ws_id, board_id).await?;
    let n = ws.archive_all_cards(board_id, list_id).await?;
    ws.commit().await?;
    Ok(Json(json!({ "archived": n })).into_response())
}

// ------------------------------------------------------------ notifications

#[derive(Deserialize, Default)]
pub struct ReadBody {
    ids: Option<Vec<Uuid>>,
}

pub async fn notifications(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
) -> Result<Response, ApiError> {
    let (list, unread) = state.db.notifications(user.id, 50).await?;
    let checklist = state.db.checklist_notices(user.id).await?;
    Ok(Json(
        json!({ "notifications": list, "unread": unread, "preferences": { "checklist": checklist } }),
    )
    .into_response())
}

#[derive(Deserialize)]
pub struct NoticePreferences {
    checklist: bool,
}

/// Whether to be told about checklist items (assigned, due soon, overdue).
pub async fn set_notice_preferences(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(body): Json<NoticePreferences>,
) -> Result<Response, ApiError> {
    state
        .db
        .set_checklist_notices(user.id, body.checklist)
        .await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

pub async fn mark_read(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(body): Json<ReadBody>,
) -> Result<Response, ApiError> {
    if body.ids.as_ref().is_some_and(|ids| ids.len() > 200) {
        return Err(invalid("too_many", "ids"));
    }
    let n = state
        .db
        .mark_notifications_read(user.id, body.ids.as_deref())
        .await?;
    Ok(Json(json!({ "marked": n })).into_response())
}

/// Where a card is now (a notification's card may have moved to another board).
pub async fn locate_card(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, card_id)): Path<(Uuid, Uuid)>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    let board_id = ws.locate_card(card_id).await?;
    require_board(&mut ws, board_id, BoardAction::View).await?;
    ws.commit().await?;
    Ok(Json(json!({ "board_id": board_id })).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mentions_are_extracted_once() {
        let a = Uuid::now_v7();
        let b = Uuid::now_v7();
        let body = format!(
            "hi @[Ada](user:{a}) and @[Bo](user:{b}) again @[Ada](user:{a}) [x](user:nope)"
        );
        assert_eq!(mentions(&body), vec![a, b]);
        assert!(mentions("no mentions here").is_empty());
    }
}
