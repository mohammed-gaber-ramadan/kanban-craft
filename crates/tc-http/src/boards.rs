//! Board and list endpoints: listing/search, create, detail, settings,
//! favourites, archive/restore, permanent deletion, archived items, and list
//! rename/move/archive/restore.

use crate::session::{Agent, AuthUser};
use crate::workspaces::{require, workspace_permissions};
use crate::{ApiError, AppState};
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use tc_core::permissions::{can_board, Action, BoardAction, BoardRole, BoardVisibility};
use tc_core::validation;
use tc_store::boards::{BoardChanges, BoardSummary, ListTarget};
use tc_store::WorkspaceTx;
use uuid::Uuid;

/// Whether the caller may perform `action` on `board` (archived workspaces are
/// read-only for every write).
pub(crate) fn board_allows(ws: &WorkspaceTx, board: &BoardSummary, action: BoardAction) -> bool {
    (!ws.archived || action == BoardAction::View) && role_allows(ws, board, action)
}

/// The role-based decision alone, ignoring whether the workspace is archived.
fn role_allows(ws: &WorkspaceTx, board: &BoardSummary, action: BoardAction) -> bool {
    can_board(
        ws.role,
        board.visibility == BoardVisibility::Private.as_str(),
        board.board_role.as_deref().and_then(BoardRole::parse),
        action,
    )
}

/// A board as JSON plus what the caller may do with it.
pub(crate) fn board_json(ws: &WorkspaceTx, board: &BoardSummary) -> Value {
    let mut v = serde_json::to_value(board).unwrap_or(Value::Null);
    v["can_edit"] = Value::Bool(board_allows(ws, board, BoardAction::Edit));
    v["can_manage"] = Value::Bool(board_allows(ws, board, BoardAction::Manage));
    v
}

/// Loads a board the caller can see (others answer 404, like missing ones) and
/// requires `action` on it (403 otherwise).
pub(crate) async fn require_board(
    ws: &mut WorkspaceTx,
    board_id: Uuid,
    action: BoardAction,
) -> Result<BoardSummary, ApiError> {
    let board = ws.board(board_id).await?;
    if !role_allows(ws, &board, BoardAction::View) {
        return Err(ApiError::not_found());
    }
    if !role_allows(ws, &board, action) {
        return Err(ApiError::forbidden());
    }
    if action != BoardAction::View {
        ws.require_writable()?;
    }
    Ok(board)
}

/// Settings, visibility, membership, archive, restore and deletion.
async fn require_manage(ws: &mut WorkspaceTx, board_id: Uuid) -> Result<BoardSummary, ApiError> {
    require_board(ws, board_id, BoardAction::Manage).await
}

fn parse_visibility(raw: &str) -> Result<BoardVisibility, ApiError> {
    BoardVisibility::parse(raw).ok_or(ApiError {
        status: StatusCode::UNPROCESSABLE_ENTITY,
        code: "invalid_visibility",
        field: Some("visibility"),
    })
}

#[derive(Deserialize)]
pub struct ListQuery {
    #[serde(default)]
    archived: bool,
    q: Option<String>,
}

#[derive(Deserialize)]
pub struct CreateBody {
    title: String,
    #[serde(default)]
    description: String,
    background: Option<String>,
    visibility: Option<String>,
}

#[derive(Deserialize)]
pub struct UpdateBody {
    title: Option<String>,
    description: Option<String>,
    background: Option<String>,
    visibility: Option<String>,
    expected_version: i32,
}

#[derive(Deserialize)]
pub struct DeleteBody {
    confirm_title: String,
}

#[derive(Deserialize)]
pub struct TitleBody {
    title: String,
}

#[derive(Deserialize)]
pub struct RenameBody {
    title: String,
    expected_version: i32,
}

#[derive(Deserialize)]
pub struct MoveListBody {
    prev_list_id: Option<Uuid>,
    next_list_id: Option<Uuid>,
}

pub async fn list(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ws_id): Path<Uuid>,
    Query(query): Query<ListQuery>,
) -> Result<Response, ApiError> {
    if query.q.as_deref().is_some_and(|q| q.chars().count() > 120) {
        return Err(ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, "too_long"));
    }
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require(&ws, Action::ViewWorkspace)?;
    let boards = ws.list_boards(query.archived, query.q.as_deref()).await?;
    let boards: Vec<Value> = boards.iter().map(|b| board_json(&ws, b)).collect();
    let workspace = ws.workspace().await?;
    let permissions = workspace_permissions(&ws);
    let role = ws.role;
    ws.commit().await?;
    Ok(Json(json!({ "boards": boards, "role": role, "workspace": workspace, "permissions": permissions }))
        .into_response())
}

pub async fn create(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ws_id): Path<Uuid>,
    Json(body): Json<CreateBody>,
) -> Result<Response, ApiError> {
    let title = validation::board_title(&body.title)?;
    let description = validation::board_description(&body.description)?;
    let background = validation::board_background(
        body.background
            .as_deref()
            .unwrap_or(validation::DEFAULT_BOARD_BACKGROUND),
    )?;
    let private = match body.visibility.as_deref() {
        Some(v) => parse_visibility(v)? == BoardVisibility::Private,
        None => false,
    };
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require(&ws, Action::CreateBoard)?;
    let board = ws
        .create_board_with(&title, &description, &background, private)
        .await?;
    let v = board_json(&ws, &board);
    ws.commit().await?;
    Ok((StatusCode::CREATED, Json(json!({ "board": v }))).into_response())
}

pub async fn detail(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    agent: Option<Extension<Agent>>,
    Path((ws_id, board_id)): Path<(Uuid, Uuid)>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::View).await?;
    let detail = ws.board_detail(board_id).await?;
    let mut v = serde_json::to_value(&detail).unwrap_or(Value::Null);
    let access = board_json(&ws, &detail.board);
    v["can_manage"] = access["can_manage"].clone();
    v["can_edit"] = access["can_edit"].clone();
    let permissions = workspace_permissions(&ws);
    let role = ws.role;
    let workspace_archived = ws.archived;
    // "Recently viewed" on the personal dashboard: what the person opened, not
    // what their AI client read.
    if agent.is_none() {
        ws.record_visit(board_id).await?;
    }
    ws.commit().await?;
    Ok(Json(json!({
        "board": v,
        "role": role,
        "permissions": permissions,
        "workspace_archived": workspace_archived,
    }))
    .into_response())
}

pub async fn update(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id)): Path<(Uuid, Uuid)>,
    Json(body): Json<UpdateBody>,
) -> Result<Response, ApiError> {
    let changes = BoardChanges {
        title: body
            .title
            .as_deref()
            .map(validation::board_title)
            .transpose()?,
        description: body
            .description
            .as_deref()
            .map(validation::board_description)
            .transpose()?,
        background: body
            .background
            .as_deref()
            .map(validation::board_background)
            .transpose()?,
        visibility: body
            .visibility
            .as_deref()
            .map(|v| parse_visibility(v).map(|v| v.as_str().to_string()))
            .transpose()?,
    };
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_manage(&mut ws, board_id).await?;
    let board = ws
        .update_board(board_id, changes, body.expected_version)
        .await?;
    let v = board_json(&ws, &board);
    ws.commit().await?;
    Ok(Json(json!({ "board": v })).into_response())
}

async fn set_archived(
    state: AppState,
    user: Uuid,
    ws_id: Uuid,
    board_id: Uuid,
    archived: bool,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user, ws_id).await?;
    require_manage(&mut ws, board_id).await?;
    let board = ws.set_board_archived(board_id, archived).await?;
    let v = board_json(&ws, &board);
    ws.commit().await?;
    Ok(Json(json!({ "board": v })).into_response())
}

pub async fn archive(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id)): Path<(Uuid, Uuid)>,
) -> Result<Response, ApiError> {
    set_archived(state, user.id, ws_id, board_id, true).await
}

pub async fn restore(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id)): Path<(Uuid, Uuid)>,
) -> Result<Response, ApiError> {
    set_archived(state, user.id, ws_id, board_id, false).await
}

pub async fn delete(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id)): Path<(Uuid, Uuid)>,
    Json(body): Json<DeleteBody>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_manage(&mut ws, board_id).await?;
    ws.delete_board(board_id, &body.confirm_title).await?;
    ws.commit().await?;
    tracing::info!(board_id = %board_id, user_id = %user.id, "board permanently deleted");
    let cleaner = state.clone();
    tokio::spawn(async move { crate::retention::remove_files(&cleaner).await });
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn set_favorite(
    state: AppState,
    user: Uuid,
    ws_id: Uuid,
    board_id: Uuid,
    favorite: bool,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user, ws_id).await?;
    require(&ws, Action::FavoriteBoard)?;
    ws.set_favorite(board_id, favorite).await?;
    ws.commit().await?;
    Ok(Json(json!({ "favorite": favorite })).into_response())
}

pub async fn favorite(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id)): Path<(Uuid, Uuid)>,
) -> Result<Response, ApiError> {
    set_favorite(state, user.id, ws_id, board_id, true).await
}

pub async fn unfavorite(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id)): Path<(Uuid, Uuid)>,
) -> Result<Response, ApiError> {
    set_favorite(state, user.id, ws_id, board_id, false).await
}

pub async fn archived_items(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id)): Path<(Uuid, Uuid)>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::View).await?;
    let items = ws.archived_items(board_id).await?;
    ws.commit().await?;
    Ok(Json(json!({ "archived": items })).into_response())
}

// ---------------------------------------------------------------------- lists

pub async fn create_list(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id)): Path<(Uuid, Uuid)>,
    Json(body): Json<TitleBody>,
) -> Result<Response, ApiError> {
    let title = validation::list_title(&body.title)?;
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::Edit).await?;
    let list = ws.create_list(board_id, &title).await?;
    ws.commit().await?;
    Ok((StatusCode::CREATED, Json(json!({ "list": list }))).into_response())
}

pub async fn rename_list(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, list_id)): Path<(Uuid, Uuid, Uuid)>,
    Json(body): Json<RenameBody>,
) -> Result<Response, ApiError> {
    let title = validation::list_title(&body.title)?;
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::Edit).await?;
    let list = ws
        .rename_list(board_id, list_id, &title, body.expected_version)
        .await?;
    ws.commit().await?;
    Ok(Json(json!({ "list": list })).into_response())
}

pub async fn move_list(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, list_id)): Path<(Uuid, Uuid, Uuid)>,
    Json(body): Json<MoveListBody>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::Edit).await?;
    let list = ws
        .move_list(
            board_id,
            list_id,
            ListTarget {
                prev_list_id: body.prev_list_id,
                next_list_id: body.next_list_id,
            },
        )
        .await?;
    ws.commit().await?;
    Ok(Json(json!({ "list": list })).into_response())
}

async fn set_list_archived(
    state: AppState,
    user: Uuid,
    ids: (Uuid, Uuid, Uuid),
    archived: bool,
) -> Result<Response, ApiError> {
    let (ws_id, board_id, list_id) = ids;
    let mut ws = state.db.begin_workspace(user, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::Edit).await?;
    let list = ws.set_list_archived(board_id, list_id, archived).await?;
    ws.commit().await?;
    Ok(Json(json!({ "list": list })).into_response())
}

pub async fn archive_list(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ids): Path<(Uuid, Uuid, Uuid)>,
) -> Result<Response, ApiError> {
    set_list_archived(state, user.id, ids, true).await
}

pub async fn restore_list(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ids): Path<(Uuid, Uuid, Uuid)>,
) -> Result<Response, ApiError> {
    set_list_archived(state, user.id, ids, false).await
}
