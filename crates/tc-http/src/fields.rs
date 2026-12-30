//! v0.3.0 over HTTP: custom field definitions and values, card location, and
//! the card data of built-in extensions (estimates and time, dependencies,
//! votes, repetition, list WIP limits).
//!
//! Reads need board view rights; changes need board edit rights. Extension
//! endpoints also need the extension turned on for the board
//! (`409 extension_disabled` otherwise).

use crate::boards::require_board;
use crate::collab::commit;
use crate::session::AuthUser;
use crate::{ApiError, AppState};
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use tc_core::permissions::BoardAction;
use tc_store::fields::{FieldInput, Location};
use tc_store::relations::LinkKind;
use tc_store::WorkspaceTx;
use uuid::Uuid;

type Ids3 = (Uuid, Uuid, Uuid);
type Ids4 = (Uuid, Uuid, Uuid, Uuid);

async fn edit(
    state: &AppState,
    user: Uuid,
    ws_id: Uuid,
    board_id: Uuid,
) -> Result<WorkspaceTx, ApiError> {
    let mut ws = state.db.begin_workspace(user, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::Edit).await?;
    Ok(ws)
}

async fn edit_with(
    state: &AppState,
    user: Uuid,
    ws_id: Uuid,
    board_id: Uuid,
    ext: &str,
) -> Result<WorkspaceTx, ApiError> {
    let mut ws = edit(state, user, ws_id, board_id).await?;
    ws.require_extension(board_id, ext).await?;
    Ok(ws)
}

// ------------------------------------------------------------ definitions

pub async fn list(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id)): Path<(Uuid, Uuid)>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::View).await?;
    let fields = ws.board_fields(board_id).await?;
    ws.commit().await?;
    Ok(Json(json!({ "fields": fields })).into_response())
}

pub async fn create(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id)): Path<(Uuid, Uuid)>,
    Json(input): Json<FieldInput>,
) -> Result<Response, ApiError> {
    let mut ws = edit(&state, user.id, ws_id, board_id).await?;
    let field = ws.create_field(board_id, &input).await?;
    commit(&state, ws).await?;
    Ok((StatusCode::CREATED, Json(json!({ "field": field }))).into_response())
}

pub async fn update(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, field_id)): Path<Ids3>,
    Json(input): Json<FieldInput>,
) -> Result<Response, ApiError> {
    let mut ws = edit(&state, user.id, ws_id, board_id).await?;
    let field = ws.update_field(board_id, field_id, &input).await?;
    commit(&state, ws).await?;
    Ok(Json(json!({ "field": field })).into_response())
}

#[derive(Deserialize, Default)]
pub struct DeleteQuery {
    #[serde(default)]
    confirm: bool,
}

/// Removing a field that cards use needs `?confirm=true` (409 `field_in_use`).
pub async fn delete(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, field_id)): Path<Ids3>,
    Query(q): Query<DeleteQuery>,
) -> Result<Response, ApiError> {
    let mut ws = edit(&state, user.id, ws_id, board_id).await?;
    let removed = ws.delete_field(board_id, field_id, q.confirm).await?;
    commit(&state, ws).await?;
    Ok(Json(json!({ "values_removed": removed })).into_response())
}

#[derive(Deserialize)]
pub struct OrderBody {
    ids: Vec<Uuid>,
}

pub async fn reorder(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id)): Path<(Uuid, Uuid)>,
    Json(body): Json<OrderBody>,
) -> Result<Response, ApiError> {
    if body.ids.len() > 100 {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "invalid_order",
        ));
    }
    let mut ws = edit(&state, user.id, ws_id, board_id).await?;
    let fields = ws.reorder_fields(board_id, &body.ids).await?;
    commit(&state, ws).await?;
    Ok(Json(json!({ "fields": fields })).into_response())
}

// ------------------------------------------------------------------ values

#[derive(Deserialize)]
pub struct ValueBody {
    #[serde(default)]
    value: Value,
}

pub async fn set_value(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id, field_id)): Path<Ids4>,
    Json(body): Json<ValueBody>,
) -> Result<Response, ApiError> {
    let mut ws = edit(&state, user.id, ws_id, board_id).await?;
    ws.set_field_value(board_id, card_id, field_id, &body.value)
        .await?;
    commit(&state, ws).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// Custom field values, location and extension data of one card.
pub async fn card_more(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id)): Path<Ids3>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::View).await?;
    let more = ws.card_more(board_id, card_id).await?;
    let extensions: serde_json::Map<String, Value> =
        ws.enabled_extensions(board_id).await?.into_iter().collect();
    ws.commit().await?;
    let mut v = json!(more);
    v["extensions"] = Value::Object(extensions);
    Ok(Json(v).into_response())
}

// --------------------------------------------------------------- location

pub async fn set_location(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id)): Path<Ids3>,
    Json(body): Json<Location>,
) -> Result<Response, ApiError> {
    if !body.lat.is_finite() || !body.lng.is_finite() {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "invalid_location",
        ));
    }
    let mut ws = edit(&state, user.id, ws_id, board_id).await?;
    ws.set_location(board_id, card_id, Some(&body)).await?;
    commit(&state, ws).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

pub async fn clear_location(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id)): Path<Ids3>,
) -> Result<Response, ApiError> {
    let mut ws = edit(&state, user.id, ws_id, board_id).await?;
    ws.set_location(board_id, card_id, None).await?;
    commit(&state, ws).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

// ------------------------------------------------------------- extensions

#[derive(Deserialize)]
pub struct EstimateBody {
    minutes: Option<i32>,
}

pub async fn set_estimate(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id)): Path<Ids3>,
    Json(body): Json<EstimateBody>,
) -> Result<Response, ApiError> {
    let mut ws = edit_with(&state, user.id, ws_id, board_id, "time-tracking").await?;
    ws.set_estimate(board_id, card_id, body.minutes).await?;
    commit(&state, ws).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

#[derive(Deserialize)]
pub struct TimeBody {
    minutes: i32,
    #[serde(default)]
    note: String,
    #[serde(default)]
    spent_on: Option<String>,
}

pub async fn add_time(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id)): Path<Ids3>,
    Json(body): Json<TimeBody>,
) -> Result<Response, ApiError> {
    let fmt = time::macros::format_description!("[year]-[month]-[day]");
    let spent_on = match body.spent_on.as_deref().filter(|s| !s.is_empty()) {
        Some(s) => Some(
            time::Date::parse(s, &fmt)
                .map_err(|_| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, "invalid_date"))?,
        ),
        None => None,
    };
    let mut ws = edit_with(&state, user.id, ws_id, board_id, "time-tracking").await?;
    let id = ws
        .add_time_entry(board_id, card_id, body.minutes, &body.note, spent_on)
        .await?;
    commit(&state, ws).await?;
    Ok((StatusCode::CREATED, Json(json!({ "id": id }))).into_response())
}

pub async fn delete_time(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id, entry)): Path<Ids4>,
) -> Result<Response, ApiError> {
    let mut ws = edit_with(&state, user.id, ws_id, board_id, "time-tracking").await?;
    ws.delete_time_entry(board_id, card_id, entry).await?;
    commit(&state, ws).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn dependency(
    state: AppState,
    user: Uuid,
    ids: Ids4,
    on: bool,
) -> Result<Response, ApiError> {
    let (ws_id, board_id, card_id, blocker) = ids;
    let mut ws = edit_with(&state, user, ws_id, board_id, "dependencies").await?;
    ws.set_dependency(board_id, card_id, blocker, on).await?;
    commit(&state, ws).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

pub async fn add_blocker(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ids): Path<Ids4>,
) -> Result<Response, ApiError> {
    dependency(state, user.id, ids, true).await
}

pub async fn remove_blocker(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ids): Path<Ids4>,
) -> Result<Response, ApiError> {
    dependency(state, user.id, ids, false).await
}

/// How the cards of a board relate: linked cards, and with the Dependencies
/// extension what waits for what. For the Timeline's lines and the Table.
pub async fn board_dependencies(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id)): Path<(Uuid, Uuid)>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::View).await?;
    let blocking = ws
        .enabled_extensions(board_id)
        .await?
        .into_iter()
        .any(|(id, _)| id == "dependencies");
    let found = ws.board_dependencies(board_id, blocking).await?;
    ws.commit().await?;
    Ok(Json(found).into_response())
}

// ---------------------------------------------------------------- links

#[derive(Deserialize)]
pub struct LinkBody {
    /// related, or duplicate_of (the other card is the original)
    kind: String,
    card_id: Uuid,
}

/// Links this card to another one of the workspace.
pub async fn add_link(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id)): Path<Ids3>,
    Json(body): Json<LinkBody>,
) -> Result<Response, ApiError> {
    let kind = LinkKind::parse(&body.kind).ok_or(ApiError::new(
        StatusCode::UNPROCESSABLE_ENTITY,
        "invalid_link",
    ))?;
    let mut ws = edit(&state, user.id, ws_id, board_id).await?;
    let other = ws.link_cards(board_id, card_id, body.card_id, kind).await?;
    commit(&state, ws).await?;
    if other != board_id {
        state.hub.board(other, "card", Some(body.card_id), None);
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

pub async fn remove_link(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id, other_id)): Path<Ids4>,
) -> Result<Response, ApiError> {
    let mut ws = edit(&state, user.id, ws_id, board_id).await?;
    let other = ws.unlink_cards(board_id, card_id, other_id).await?;
    commit(&state, ws).await?;
    if other != board_id {
        state.hub.board(other, "card", Some(other_id), None);
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// A small look at a card from anywhere in the workspace. Asked for each time
/// it is shown, so lost access counts at once.
pub async fn card_preview(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, card_id)): Path<(Uuid, Uuid)>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    let preview = ws.card_preview(card_id).await?;
    require_board(&mut ws, preview.card.board_id, BoardAction::View).await?;
    ws.commit().await?;
    Ok(Json(preview).into_response())
}

async fn vote(state: AppState, user: Uuid, ids: Ids3, on: bool) -> Result<Response, ApiError> {
    let (ws_id, board_id, card_id) = ids;
    let mut ws = edit_with(&state, user, ws_id, board_id, "voting").await?;
    ws.set_vote(board_id, card_id, on).await?;
    commit(&state, ws).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

pub async fn add_vote(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ids): Path<Ids3>,
) -> Result<Response, ApiError> {
    vote(state, user.id, ids, true).await
}

pub async fn remove_vote(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ids): Path<Ids3>,
) -> Result<Response, ApiError> {
    vote(state, user.id, ids, false).await
}

#[derive(Deserialize)]
pub struct RecurrenceBody {
    #[serde(default)]
    rule: Value,
}

pub async fn set_recurrence(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id)): Path<Ids3>,
    Json(body): Json<RecurrenceBody>,
) -> Result<Response, ApiError> {
    let mut ws = edit_with(&state, user.id, ws_id, board_id, "repeating-tasks").await?;
    ws.set_recurrence(board_id, card_id, &body.rule).await?;
    commit(&state, ws).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

#[derive(Deserialize)]
pub struct WipBody {
    limit: Option<i32>,
}

pub async fn set_wip(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, list_id)): Path<Ids3>,
    Json(body): Json<WipBody>,
) -> Result<Response, ApiError> {
    let mut ws = edit_with(&state, user.id, ws_id, board_id, "wip-limits").await?;
    ws.set_wip_limit(board_id, list_id, body.limit).await?;
    commit(&state, ws).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}
