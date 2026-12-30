//! v0.3.0 over HTTP: the template gallery (workspace, personal and starter
//! templates), saving cards and boards as templates, and creating cards and
//! boards from them.
//!
//! Workspace viewers see shared templates but create nothing. Using a card
//! template needs edit rights on the destination board; a board template needs
//! the right to create boards. Personal templates never leave their owner
//! (row-level security).

use crate::boards::{board_json, require_board};
use crate::collab::{copy_files, CopiedFiles};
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
use tc_store::templates::{
    board_preview, starter_templates, AppliedBoard, ApplyOptions, TemplateBoard, TemplateCard,
    TemplateContent, TemplateInput, TemplateSkipped,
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
    /// `preview`: board templates come with what the gallery shows of them
    /// instead of all their content.
    view: Option<String>,
}

/// A template as the gallery wants it.
fn for_gallery(mut t: Value) -> Value {
    if t["kind"] == "board" {
        t["preview"] = board_preview(&t["payload"]);
        t["payload"] = json!({});
    }
    t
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
    if q.view.as_deref() == Some("preview") {
        let templates: Vec<_> = templates.iter().map(|t| for_gallery(json!(t))).collect();
        let starters: Vec<_> = starters.iter().map(|t| for_gallery(json!(t))).collect();
        return Ok(Json(json!({ "templates": templates, "starters": starters })).into_response());
    }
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
    /// Exactly what goes in; without it, everything that isn't a person, a date
    /// or an attachment.
    #[serde(default)]
    include: Option<TemplateContent>,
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
    let mut cards_left_out = 0;
    if let Some(src) = body.from_card {
        require_board(&mut ws, src.board_id, BoardAction::View).await?;
        let card = ws.card_as_template(src.board_id, src.card_id).await?;
        input.kind = Some("card".into());
        input.payload = Some(json!(card));
    } else if let Some(src) = body.from_board {
        require_board(&mut ws, src.board_id, BoardAction::View).await?;
        let content = src.include.unwrap_or_else(|| {
            if src.with_cards {
                TemplateContent::with_cards()
            } else {
                TemplateContent::structure()
            }
        });
        let (board, more) = ws.board_as_template(src.board_id, &content).await?;
        cards_left_out = more;
        input.kind = Some("board".into());
        input.payload = Some(json!(board));
    }
    if input.scope.as_deref() == Some("workspace") && ws.role == WorkspaceRole::Viewer {
        return Err(ApiError::forbidden());
    }
    let template = ws.create_template(&input).await?;
    ws.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({ "template": template, "cards_left_out": cards_left_out })),
    )
        .into_response())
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
        let card_id = applied.card_id;
        let files =
            crate::collab::copy_files(&state, &mut ws, board_id, card_id, &applied.files).await?;
        if !files.copied.is_empty() {
            if let Err(e) = ws
                .repoint_images(board_id, card_id, &files.copied, false)
                .await
            {
                files.undo().await;
                return Err(e.into());
            }
        }
        files.commit(&state, ws).await?;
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
        let (v, skipped) = make_board(
            &state,
            ws,
            &board,
            &title,
            body.private,
            body.with_cards,
            &body.options,
        )
        .await?;
        Ok((
            StatusCode::CREATED,
            Json(json!({ "board": v, "skipped": skipped })),
        )
            .into_response())
    }
}

#[derive(Deserialize)]
pub struct CopyBody {
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    private: bool,
    #[serde(default)]
    include: TemplateContent,
    #[serde(default)]
    timezone: Option<String>,
}

/// Copies a board the caller can see to a new board of the same workspace: what
/// "Save as template" and "Create board from template" do, in one step and
/// without keeping a template. The rules and limits are theirs.
pub async fn copy_board(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id)): Path<(Uuid, Uuid)>,
    Json(body): Json<CopyBody>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    let source = require_board(&mut ws, board_id, BoardAction::View).await?;
    require(&ws, Action::CreateBoard)?;
    ws.require_writable()?;
    let title = match body.title.as_deref() {
        Some(t) => validation::board_title(t)?,
        None => format!("{} (copy)", source.title)
            .chars()
            .take(120)
            .collect(),
    };
    let with = &body.include;
    let (content, cards_left_out) = ws.board_as_template(board_id, with).await?;
    let options = ApplyOptions {
        assignees: Some(with.assignees),
        dates: Some(with.dates),
        attachments: Some(with.attachments),
        timezone: body.timezone,
    };
    let (v, skipped) =
        make_board(&state, ws, &content, &title, body.private, true, &options).await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({ "board": v, "skipped": skipped, "cards_left_out": cards_left_out })),
    )
        .into_response())
}

/// A new board from a template's content, with its files, committed.
async fn make_board(
    state: &AppState,
    mut ws: tc_store::WorkspaceTx,
    board: &TemplateBoard,
    title: &str,
    private: bool,
    with_cards: bool,
    options: &ApplyOptions,
) -> Result<(Value, TemplateSkipped), ApiError> {
    let mut made = ws
        .apply_board_template(board, title, private, with_cards, options)
        .await?;
    let mut files = CopiedFiles::default();
    let v = match finish_board(state, &mut ws, &made, &mut files).await {
        Ok(v) => v,
        Err(e) => {
            files.undo().await;
            return Err(e);
        }
    };
    made.skipped.files += files.missing;
    files.commit(state, ws).await?;
    Ok((v, made.skipped))
}

/// Copies the files of a new board's cards and points their descriptions at
/// the copies.
async fn finish_board(
    state: &AppState,
    ws: &mut tc_store::WorkspaceTx,
    made: &AppliedBoard,
    files: &mut CopiedFiles,
) -> Result<Value, ApiError> {
    for card in &made.files {
        let own = copy_files(state, ws, made.board_id, card.card_id, &card.files).await?;
        let copied = own.copied.clone();
        files.add(own);
        ws.repoint_images(made.board_id, card.card_id, &copied, true)
            .await?;
    }
    let summary = ws.board(made.board_id).await?;
    Ok(board_json(ws, &summary))
}
