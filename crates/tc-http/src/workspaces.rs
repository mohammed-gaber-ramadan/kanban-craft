//! Workspace endpoints (list, create, detail, edit, archive, restore) and the
//! shared request helpers used by the board and card modules.
//!
//! Every workspace-scoped handler opens its transaction through
//! `Db::begin_workspace`, which verifies membership before setting the tenant
//! context; ids from other workspaces therefore resolve to 404. Permissions are
//! checked here, server-side, with the pure rules in `tc_core::permissions`.

use crate::session::{Agent, AuthUser};
use crate::{ApiError, AppState};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tc_core::permissions::{can, Action};
use tc_core::validation;
use tc_store::workspaces::WorkspaceChanges;
use tc_store::WorkspaceTx;
use uuid::Uuid;

pub(crate) fn require(ws: &WorkspaceTx, action: Action) -> Result<(), ApiError> {
    if can(ws.role, action) {
        Ok(())
    } else {
        Err(ApiError::forbidden())
    }
}

/// What the caller may do in a workspace, so the web app can show only the
/// controls that will work. The server re-checks every request regardless.
#[derive(Serialize)]
pub(crate) struct WorkspacePermissions {
    edit_workspace: bool,
    archive_workspace: bool,
    create_board: bool,
    /// Baseline for workspace-visible boards; each board also reports `can_edit`.
    edit_content: bool,
    view_members: bool,
    /// Invite, revoke invitations, change roles and remove members.
    manage_members: bool,
    transfer_ownership: bool,
    /// Also in an archived workspace.
    export_workspace: bool,
}

pub(crate) fn workspace_permissions(ws: &WorkspaceTx) -> WorkspacePermissions {
    let writable = !ws.archived;
    WorkspacePermissions {
        edit_workspace: writable && can(ws.role, Action::EditWorkspace),
        archive_workspace: can(ws.role, Action::ArchiveWorkspace),
        create_board: writable && can(ws.role, Action::CreateBoard),
        edit_content: writable && can(ws.role, Action::EditBoardContent),
        view_members: can(ws.role, Action::ViewMembers),
        manage_members: writable && can(ws.role, Action::ManageMembers),
        transfer_ownership: writable && can(ws.role, Action::TransferOwnership),
        export_workspace: can(ws.role, Action::ExportWorkspace),
    }
}

#[derive(Deserialize)]
pub struct CreateBody {
    name: String,
    #[serde(default)]
    description: String,
}

#[derive(Deserialize)]
pub struct UpdateBody {
    name: Option<String>,
    description: Option<String>,
    expected_version: i32,
}

pub async fn list(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    agent: Option<Extension<Agent>>,
) -> Result<Response, ApiError> {
    let mut workspaces = state.db.list_workspaces(user.id).await?;
    if let Some(Extension(agent)) = agent {
        workspaces.retain(|w| agent.allows(w.id));
    }
    Ok(Json(json!({ "workspaces": workspaces })).into_response())
}

pub async fn create(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    agent: Option<Extension<Agent>>,
    Json(body): Json<CreateBody>,
) -> Result<Response, ApiError> {
    if agent.is_some_and(|a| a.workspaces.is_some()) {
        return Err(ApiError::new(StatusCode::FORBIDDEN, "restricted_token"));
    }
    let name = validation::workspace_name(&body.name)?;
    let description = validation::workspace_description(&body.description)?;
    let ws = state
        .db
        .create_workspace(user.id, &name, &description)
        .await?;
    tracing::info!(workspace_id = %ws.id, user_id = %user.id, "workspace created");
    Ok((StatusCode::CREATED, Json(json!({ "workspace": ws }))).into_response())
}

pub async fn detail(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ws_id): Path<Uuid>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    let workspace = ws.workspace().await?;
    let permissions = workspace_permissions(&ws);
    ws.commit().await?;
    Ok(Json(json!({ "workspace": workspace, "permissions": permissions })).into_response())
}

pub async fn update(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ws_id): Path<Uuid>,
    Json(body): Json<UpdateBody>,
) -> Result<Response, ApiError> {
    let changes = WorkspaceChanges {
        name: body
            .name
            .as_deref()
            .map(validation::workspace_name)
            .transpose()?,
        description: body
            .description
            .as_deref()
            .map(validation::workspace_description)
            .transpose()?,
    };
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require(&ws, Action::EditWorkspace)?;
    let workspace = ws.update_workspace(changes, body.expected_version).await?;
    ws.commit().await?;
    Ok(Json(json!({ "workspace": workspace })).into_response())
}

async fn set_archived(
    state: AppState,
    user: Uuid,
    ws_id: Uuid,
    archived: bool,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user, ws_id).await?;
    require(&ws, Action::ArchiveWorkspace)?;
    let workspace = ws.set_workspace_archived(archived).await?;
    let permissions = workspace_permissions(&ws);
    ws.commit().await?;
    tracing::info!(workspace_id = %ws_id, user_id = %user, archived, "workspace archive state changed");
    Ok(Json(json!({ "workspace": workspace, "permissions": permissions })).into_response())
}

pub async fn archive(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ws_id): Path<Uuid>,
) -> Result<Response, ApiError> {
    set_archived(state, user.id, ws_id, true).await
}

pub async fn restore(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ws_id): Path<Uuid>,
) -> Result<Response, ApiError> {
    set_archived(state, user.id, ws_id, false).await
}
