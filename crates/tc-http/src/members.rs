//! Team management (Phase 1C, increment I3): workspace members and roles,
//! shareable invitation links, ownership transfer, and board membership and
//! visibility.
//!
//! Every decision uses the pure rules in `tc_core::permissions`; the database
//! policies of migration 4 enforce the same rules again. Invitation tokens are
//! random 256-bit values: only their SHA-256 is stored, the token is returned
//! once (when created) and only ever travels in request bodies, never in URLs
//! the server sees or logs.

use crate::auth::note;
use crate::boards::{board_json, require_board};
use crate::session::{self, AuthUser};
use crate::workspaces::{require, workspace_permissions};
use crate::{ApiError, AppState};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::json;
use tc_core::permissions::{
    board_role_allowed, can_change_role, can_invite, can_remove_member, Action, BoardAction,
    BoardRole, WorkspaceRole,
};
use tc_core::validation;
use tc_store::members::NewInvitation;
use tc_store::security::NewEvent;
use uuid::Uuid;

fn invalid(code: &'static str, field: &'static str) -> ApiError {
    ApiError {
        status: StatusCode::UNPROCESSABLE_ENTITY,
        code,
        field: Some(field),
    }
}

fn parse_role(raw: &str) -> Result<WorkspaceRole, ApiError> {
    WorkspaceRole::parse(raw).ok_or_else(|| invalid("invalid_role", "role"))
}

/// A token as issued by [`session::new_token`] (43 URL-safe characters); anything
/// else cannot match an invitation and answers 404 without a database lookup.
fn token_hash(token: &str) -> Result<[u8; 32], ApiError> {
    let ok = token.len() == 43
        && token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if ok {
        Ok(session::hash_token(token))
    } else {
        Err(ApiError::not_found())
    }
}

pub(crate) fn invitation_token_hash(token: &str) -> Result<[u8; 32], ApiError> {
    token_hash(token)
}

// ---------------------------------------------------------------- members

pub async fn list(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ws_id): Path<Uuid>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require(&ws, Action::ViewMembers)?;
    let members = ws.members().await?;
    let invitations = if ws.role.is_manager() {
        ws.invitations().await?
    } else {
        Vec::new()
    };
    let workspace = ws.workspace().await?;
    let permissions = workspace_permissions(&ws);
    let role = ws.role;
    ws.commit().await?;
    Ok(Json(json!({
        "workspace": workspace,
        "role": role,
        "me": user.id,
        "permissions": permissions,
        "members": members,
        "invitations": invitations,
    }))
    .into_response())
}

#[derive(Deserialize)]
pub struct RoleBody {
    role: String,
}

pub async fn change_role(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, member_id)): Path<(Uuid, Uuid)>,
    Json(body): Json<RoleBody>,
) -> Result<Response, ApiError> {
    let to = parse_role(&body.role)?;
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require(&ws, Action::ManageMembers)?;
    let from = ws.member_role(member_id).await?;
    if to == WorkspaceRole::Owner {
        // Owners are only made by a transfer, with its own confirmation.
        return Err(ApiError::new(StatusCode::FORBIDDEN, "use_transfer"));
    }
    if !can_change_role(ws.role, from, to) {
        return Err(ApiError::forbidden());
    }
    let member = ws.set_member_role(member_id, to).await?;
    ws.commit().await?;
    tracing::info!(workspace_id = %ws_id, actor = %user.id, member = %member_id,
        from = from.as_str(), to = to.as_str(), "member role changed");
    if from != to {
        note(
            &state,
            NewEvent::own("role_changed", user.id)
                .about(member_id)
                .within(ws_id)
                .with(json!({ "from": from.as_str(), "to": to.as_str() })),
        )
        .await;
    }
    Ok(Json(json!({ "member": member })).into_response())
}

/// Removes a member, or lets the caller leave (their own id).
pub async fn remove(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, member_id)): Path<(Uuid, Uuid)>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    let is_self = member_id == user.id;
    if !is_self {
        require(&ws, Action::ManageMembers)?;
    }
    let target = ws.member_role(member_id).await?;
    if !can_remove_member(ws.role, target, is_self) {
        return Err(ApiError::forbidden());
    }
    ws.remove_member(member_id).await?;
    ws.commit().await?;
    tracing::info!(workspace_id = %ws_id, actor = %user.id, member = %member_id, left = is_self,
        "member removed");
    note(
        &state,
        NewEvent::own("member_removed", user.id)
            .about(member_id)
            .within(ws_id)
            .with(json!({ "left": is_self })),
    )
    .await;
    Ok(StatusCode::NO_CONTENT.into_response())
}

#[derive(Deserialize)]
pub struct TransferBody {
    user_id: Uuid,
    /// The workspace name, typed by the owner as confirmation.
    confirm_name: String,
}

pub async fn transfer_ownership(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ws_id): Path<Uuid>,
    Json(body): Json<TransferBody>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require(&ws, Action::TransferOwnership)?;
    let workspace = ws.workspace().await?;
    if !validation::confirmation_matches(&workspace.name, &body.confirm_name) {
        return Err(invalid("confirmation_mismatch", "confirm_name"));
    }
    ws.transfer_ownership(body.user_id).await?;
    let members = ws.members().await?;
    let permissions = workspace_permissions(&ws);
    ws.commit().await?;
    tracing::info!(workspace_id = %ws_id, from = %user.id, to = %body.user_id, "ownership transferred");
    note(
        &state,
        NewEvent::own("ownership_transferred", user.id)
            .about(body.user_id)
            .within(ws_id),
    )
    .await;
    Ok(Json(json!({ "members": members, "permissions": permissions })).into_response())
}

// ------------------------------------------------------------ invitations

#[derive(Deserialize)]
pub struct InviteBody {
    #[serde(default)]
    email: Option<String>,
    role: String,
    #[serde(default)]
    expires_in_days: Option<i64>,
}

pub async fn invite(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ws_id): Path<Uuid>,
    Json(body): Json<InviteBody>,
) -> Result<Response, ApiError> {
    let role = parse_role(&body.role)?;
    let email = validation::invitation_email(body.email.as_deref())?;
    let days = validation::invitation_days(
        body.expires_in_days
            .unwrap_or(validation::DEFAULT_INVITATION_DAYS),
    )?;
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require(&ws, Action::ManageMembers)?;
    if !can_invite(ws.role, role) {
        return Err(ApiError::forbidden());
    }
    let token = session::new_token();
    let hash = session::hash_token(&token);
    let invitation = ws
        .create_invitation(NewInvitation {
            email: email.as_deref(),
            role,
            days,
            token_hash: &hash,
        })
        .await?;
    ws.commit().await?;
    tracing::info!(workspace_id = %ws_id, actor = %user.id, invitation = %invitation.id,
        role = role.as_str(), "invitation created");
    // The token is returned exactly once; the web app turns it into a link.
    Ok((
        StatusCode::CREATED,
        Json(json!({ "invitation": invitation, "token": token })),
    )
        .into_response())
}

pub async fn revoke(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, invitation_id)): Path<(Uuid, Uuid)>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require(&ws, Action::ManageMembers)?;
    let invitation = ws.revoke_invitation(invitation_id).await?;
    ws.commit().await?;
    tracing::info!(workspace_id = %ws_id, actor = %user.id, invitation = %invitation_id,
        "invitation revoked");
    Ok(Json(json!({ "invitation": invitation })).into_response())
}

#[derive(Deserialize)]
pub struct TokenBody {
    token: String,
}

/// What an invitation offers. Needs no session: the token itself is the secret.
pub async fn preview(
    State(state): State<AppState>,
    Json(body): Json<TokenBody>,
) -> Result<Response, ApiError> {
    let hash = token_hash(&body.token)?;
    let preview = state
        .db
        .invitation_preview(&hash)
        .await?
        .ok_or_else(ApiError::not_found)?;
    Ok(Json(json!({ "invitation": preview })).into_response())
}

pub async fn accept(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(body): Json<TokenBody>,
) -> Result<Response, ApiError> {
    let hash = token_hash(&body.token)?;
    let workspace = state
        .db
        .accept_invitation(user.id, &user.email, &hash)
        .await?;
    tracing::info!(workspace_id = %workspace.id, user_id = %user.id, "invitation accepted");
    Ok(Json(json!({ "workspace": workspace })).into_response())
}

// ------------------------------------------------------- board membership

/// Board members, the workspace members who could be added, and the caller's rights.
pub async fn board_members(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id)): Path<(Uuid, Uuid)>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    let board = require_board(&mut ws, board_id, BoardAction::View).await?;
    let members = ws.board_members(board_id).await?;
    let board_v = board_json(&ws, &board);
    let candidates = if board_v["can_manage"] == true {
        ws.members().await?
    } else {
        Vec::new()
    };
    let role = ws.role;
    ws.commit().await?;
    Ok(Json(json!({
        "board": board_v,
        "role": role,
        "members": members,
        "candidates": candidates,
    }))
    .into_response())
}

pub async fn set_board_member(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, member_id)): Path<(Uuid, Uuid, Uuid)>,
    Json(body): Json<RoleBody>,
) -> Result<Response, ApiError> {
    let role = BoardRole::parse(&body.role).ok_or_else(|| invalid("invalid_role", "role"))?;
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::Manage).await?;
    let workspace_role = ws.member_role(member_id).await?;
    if !board_role_allowed(workspace_role, role) {
        return Err(invalid("viewer_read_only", "role"));
    }
    ws.set_board_member(board_id, member_id, role.as_str())
        .await?;
    let members = ws.board_members(board_id).await?;
    ws.commit().await?;
    tracing::info!(board_id = %board_id, actor = %user.id, member = %member_id,
        role = role.as_str(), "board member set");
    Ok(Json(json!({ "members": members })).into_response())
}

/// Removes a board member, or lets the caller leave the board (their own id).
pub async fn remove_board_member(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, member_id)): Path<(Uuid, Uuid, Uuid)>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    let action = if member_id == user.id {
        BoardAction::View
    } else {
        BoardAction::Manage
    };
    require_board(&mut ws, board_id, action).await?;
    ws.require_writable()?;
    ws.remove_board_member(board_id, member_id).await?;
    ws.commit().await?;
    tracing::info!(board_id = %board_id, actor = %user.id, member = %member_id, "board member removed");
    Ok(StatusCode::NO_CONTENT.into_response())
}
