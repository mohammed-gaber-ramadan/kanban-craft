//! Card endpoints: create, details, edit, move (drag and drop or details panel),
//! duplicate, archive and restore. All require `EditBoardContent` (except
//! reading details) and a writable workspace.

use crate::boards::require_board;
use crate::session::AuthUser;
use crate::{ApiError, AppState};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::json;
use tc_core::permissions::BoardAction;
use tc_core::validation;
use tc_store::cards::{CardChanges, MoveTarget};
use tc_store::copies::CopyParts;
use uuid::Uuid;

#[derive(Deserialize)]
pub struct TitleBody {
    title: String,
}

#[derive(Deserialize)]
pub struct UpdateBody {
    title: Option<String>,
    description: Option<String>,
    expected_version: i32,
}

#[derive(Deserialize)]
pub struct MoveBody {
    to_list_id: Uuid,
    prev_card_id: Option<Uuid>,
    next_card_id: Option<Uuid>,
    /// `"top"` puts the card first in the target list (details panel); otherwise
    /// the neighbours decide, or the end of the list when none are given.
    position: Option<String>,
}

#[derive(Deserialize)]
pub struct DuplicateBody {
    to_list_id: Uuid,
    title: String,
    /// What goes along; the card's content when left out.
    #[serde(default)]
    parts: CopyParts,
}

#[derive(Deserialize, Default)]
pub struct RestoreBody {
    to_list_id: Option<Uuid>,
}

pub async fn create(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, list_id)): Path<(Uuid, Uuid, Uuid)>,
    Json(body): Json<TitleBody>,
) -> Result<Response, ApiError> {
    let title = validation::card_title(&body.title)?;
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::Edit).await?;
    let card = ws.create_card(board_id, list_id, &title).await?;
    ws.commit().await?;
    Ok((StatusCode::CREATED, Json(json!({ "card": card }))).into_response())
}

pub async fn update(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id)): Path<(Uuid, Uuid, Uuid)>,
    Json(body): Json<UpdateBody>,
) -> Result<Response, ApiError> {
    let changes = CardChanges {
        title: body
            .title
            .as_deref()
            .map(validation::card_title)
            .transpose()?,
        description: body
            .description
            .as_deref()
            .map(validation::card_description)
            .transpose()?,
    };
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::Edit).await?;
    let card = ws
        .update_card(board_id, card_id, changes, body.expected_version)
        .await?;
    ws.commit().await?;
    Ok(Json(json!({ "card": card })).into_response())
}

pub async fn move_card(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id)): Path<(Uuid, Uuid, Uuid)>,
    Json(body): Json<MoveBody>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::Edit).await?;
    let card = match body.position.as_deref() {
        Some("top") => {
            ws.move_card_to_top(board_id, card_id, body.to_list_id)
                .await?
        }
        Some("bottom") | None => {
            ws.move_card(
                board_id,
                card_id,
                MoveTarget {
                    to_list_id: body.to_list_id,
                    prev_card_id: body.prev_card_id,
                    next_card_id: body.next_card_id,
                },
            )
            .await?
        }
        Some(_) => {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "invalid_position",
            ))
        }
    };
    crate::collab::commit(&state, ws).await?;
    Ok(Json(json!({ "card": card })).into_response())
}

pub async fn duplicate(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id)): Path<(Uuid, Uuid, Uuid)>,
    Json(body): Json<DuplicateBody>,
) -> Result<Response, ApiError> {
    let title = validation::card_title(&body.title)?;
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::Edit).await?;
    let mut copy = ws
        .duplicate_card_with(board_id, card_id, body.to_list_id, &title, &body.parts)
        .await?;
    let id = copy.card.id;
    let files = crate::collab::copy_files(&state, &mut ws, board_id, id, &copy.files).await?;
    copy.left_behind.files = files.missing;
    if !files.copied.is_empty() {
        if let Err(e) = ws.repoint_images(board_id, id, &files.copied, false).await {
            files.undo().await;
            return Err(e.into());
        }
    }
    files.commit(&state, ws).await?;
    for other in copy.boards {
        state.hub.board(other, "card", Some(id), None);
    }
    Ok((
        StatusCode::CREATED,
        Json(json!({ "card": copy.card, "left_behind": copy.left_behind })),
    )
        .into_response())
}

pub async fn archive(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id)): Path<(Uuid, Uuid, Uuid)>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::Edit).await?;
    let card = ws.archive_card(board_id, card_id).await?;
    crate::collab::commit(&state, ws).await?;
    Ok(Json(json!({ "card": card })).into_response())
}

pub async fn restore(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id)): Path<(Uuid, Uuid, Uuid)>,
    body: Option<Json<RestoreBody>>,
) -> Result<Response, ApiError> {
    let body = body.map(|Json(b)| b).unwrap_or_default();
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::Edit).await?;
    let card = ws.restore_card(board_id, card_id, body.to_list_id).await?;
    ws.commit().await?;
    Ok(Json(json!({ "card": card })).into_response())
}
