//! v0.3.0 over HTTP: the template gallery (workspace, personal and starter
//! templates), saving cards and boards as templates, and creating cards and
//! boards from them.
//!
//! Workspace viewers see shared templates but create nothing. Using a card
//! template needs edit rights on the destination board; a board template needs
//! the right to create boards. Personal templates never leave their owner
//! (row-level security).

use crate::boards::{board_json, require_board};
use crate::collab::{attachment_path, commit};
use crate::session::AuthUser;
use crate::workspaces::require;
use crate::{ApiError, AppState};
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use tc_core::permissions::{Action, BoardAction};
use tc_core::validation;
use tc_core::WorkspaceRole;
use tc_store::collab::NewFile;
use tc_store::templates::{
    starter_templates, ApplyOptions, TemplateBoard, TemplateCard, TemplateInput,
};
use uuid::Uuid;

fn not_viewer(role: WorkspaceRole) -> Result<(), ApiError> {
    if role == WorkspaceRole::Viewer {
        Err(ApiError::forbidden())
    } else {
        Ok(())
    }
}

#[derive(Deserialize, Default)]
pub struct KindQuery {
    kind: Option<String>,
}

pub async fn list(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ws_id): Path<Uuid>,
    Query(q): Query<KindQuery>,
) -> Result<Response, ApiError> {
    let kind = q.kind.as_deref().filter(|k| ["card", "board"].contains(k));
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    let templates = ws.templates(kind).await?;
    ws.commit().await?;
    let starters: Vec<_> = starter_templates()
        .into_iter()
        .filter(|t| kind.is_none_or_eq(t.kind))
        .collect();
    Ok(Json(json!({ "templates": templates, "starters": starters })).into_response())
}

trait KindFilter {
    fn is_none_or_eq(&self, k: &str) -> bool;
}

impl KindFilter for Option<&str> {
    fn is_none_or_eq(&self, k: &str) -> bool {
        self.map(|x| x == k).unwrap_or(true)
    }
}

/// Where a new template's content comes from.
#[derive(Deserialize)]
pub struct CreateBody {
    #[serde(flatten)]
    input: TemplateInput,
    /// Save this card as a template.
    #[serde(default)]
    from_card: Option<CardSource>,
    /// Save this board as a template.
    #[serde(default)]
    from_board: Option<BoardSource>,
}

#[derive(Deserialize)]
pub struct CardSource {
    board_id: Uuid,
    card_id: Uuid,
}

#[derive(Deserialize)]
pub struct BoardSource {
    board_id: Uuid,
    #[serde(default)]
    with_cards: bool,
}

pub async fn create(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ws_id): Path<Uuid>,
    Json(body): Json<CreateBody>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    not_viewer(ws.role)?;
    ws.require_writable()?;
    let mut input = body.input;
    if let Some(src) = body.from_card {
        require_board(&mut ws, src.board_id, BoardAction::View).await?;
        let card = ws.card_as_template(src.board_id, src.card_id).await?;
        input.kind = Some("card".into());
        input.payload = Some(json!(card));
    } else if let Some(src) = body.from_board {
        require_board(&mut ws, src.board_id, BoardAction::View).await?;
        let board = ws.board_as_template(src.board_id, src.with_cards).await?;
        input.kind = Some("board".into());
        input.payload = Some(json!(board));
    }
    if input.scope.as_deref() == Some("workspace") && ws.role == WorkspaceRole::Viewer {
        return Err(ApiError::forbidden());
    }
    let template = ws.create_template(&input).await?;
    ws.commit().await?;
    Ok((StatusCode::CREATED, Json(json!({ "template": template }))).into_response())
}

pub async fn update(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, id)): Path<(Uuid, Uuid)>,
    Json(input): Json<TemplateInput>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    not_viewer(ws.role)?;
    let template = ws.update_template(id, &input).await?;
    ws.commit().await?;
    Ok(Json(json!({ "template": template })).into_response())
}

pub async fn delete(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, id)): Path<(Uuid, Uuid)>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    not_viewer(ws.role)?;
    ws.delete_template(id).await?;
    ws.commit().await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// The kind and payload of a stored template or a starter (by its id).
async fn source(
    ws: &mut tc_store::WorkspaceTx,
    id: &str,
) -> Result<(String, Value, String, String, String), ApiError> {
    if let Ok(uuid) = id.parse::<Uuid>() {
        let t = ws.template(uuid).await?;
        Ok((t.kind, t.payload.0, t.name, t.category, t.description))
    } else {
        let t = starter_templates()
            .into_iter()
            .find(|t| t.id == id)
            .ok_or_else(ApiError::not_found)?;
        Ok((
            t.kind.into(),
            t.payload,
            t.name.into(),
            t.category.into(),
            t.description.into(),
        ))
    }
}

/// A personal copy of a template (or of a starter) to customise.
pub async fn duplicate(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, id)): Path<(Uuid, String)>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    not_viewer(ws.role)?;
    let (kind, payload, name, category, description) = source(&mut ws, &id).await?;
    let input = TemplateInput {
        kind: Some(kind),
        scope: Some("personal".into()),
        category: Some(category),
        name: Some(format!("{name} (copy)").chars().take(100).collect()),
        description: Some(description),
        payload: Some(payload),
    };
    let template = ws.create_template(&input).await?;
    ws.commit().await?;
    Ok((StatusCode::CREATED, Json(json!({ "template": template }))).into_response())
}

#[derive(Deserialize)]
pub struct UseBody {
    /// Card templates: where the card goes.
    board_id: Option<Uuid>,
    list_id: Option<Uuid>,
    /// The new card's or board's title (defaults to the template's).
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    options: ApplyOptions,
    /// Board templates.
    #[serde(default)]
    private: bool,
    #[serde(default = "yes")]
    with_cards: bool,
}

fn yes() -> bool {
    true
}

/// Creates a card (card template) or a board (board template).
pub async fn use_template(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, id)): Path<(Uuid, String)>,
    Json(body): Json<UseBody>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    let (kind, payload, name, ..) = source(&mut ws, &id).await?;
    let bad = || ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, "invalid_template");
    if kind == "card" {
        let (board_id, list_id) = body.board_id.zip(body.list_id).ok_or_else(bad)?;
        require_board(&mut ws, board_id, BoardAction::Edit).await?;
        let card: TemplateCard = serde_json::from_value(payload).map_err(|_| bad())?;
        let applied = ws
            .apply_card_template(
                board_id,
                list_id,
                &card,
                body.title.as_deref().filter(|t| !t.trim().is_empty()),
                body.options,
            )
            .await?;
        // Files are copied on disk first, then recorded; a file that is gone
        // or no longer visible is skipped.
        let mut copied = Vec::new();
        for file in &applied.files {
            let Some((fname, ct, size, sha)) = ws.file_attachment(*file).await? else {
                continue;
            };
            let new_id = Uuid::now_v7();
            let from = attachment_path(&state, ws_id, *file);
            let to = attachment_path(&state, ws_id, new_id);
            if let Some(dir) = to.parent() {
                let _ = tokio::fs::create_dir_all(dir).await;
            }
            if tokio::fs::copy(&from, &to).await.is_err() {
                continue;
            }
            copied.push(to);
            ws.add_file_attachment(
                board_id,
                applied.card_id,
                NewFile {
                    id: new_id,
                    name: &fname,
                    content_type: &ct,
                    size,
                    sha256: &sha,
                },
            )
            .await?;
        }
        if let Err(e) = commit(&state, ws).await {
            for p in copied {
                let _ = tokio::fs::remove_file(p).await;
            }
            return Err(e);
        }
        state
            .hub
            .board(board_id, "card", Some(applied.card_id), None);
        Ok((
            StatusCode::CREATED,
            Json(json!({ "card_id": applied.card_id, "board_id": board_id })),
        )
            .into_response())
    } else {
        require(&ws, Action::CreateBoard)?;
        let title = validation::board_title(body.title.as_deref().unwrap_or(&name))?;
        let board: TemplateBoard = serde_json::from_value(payload).map_err(|_| bad())?;
        let board_id = ws
            .apply_board_template(
                &board,
                &title,
                body.private,
                body.with_cards,
                body.options.timezone.as_deref(),
            )
            .await?;
        let summary = ws.board(board_id).await?;
        let v = board_json(&ws, &summary);
        ws.commit().await?;
        Ok((StatusCode::CREATED, Json(json!({ "board": v }))).into_response())
    }
}
