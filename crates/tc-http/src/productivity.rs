//! Phase 1E over HTTP: search, "My work", the personal dashboard, the board
//! activity feed, saved filters, card priority and bulk card changes.
//!
//! Reads need board view rights; changes to cards need board edit rights.
//! Saved filters are personal until their owner shares one with the board.

use crate::boards::require_board;
use crate::collab::commit;
use crate::session::{Agent, AuthUser};
use crate::{ApiError, AppState};
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use serde::Deserialize;
use serde_json::json;
use tc_core::permissions::BoardAction;
use tc_store::agents::CardQuery;
use tc_store::productivity::{activity_kinds, BulkOp};
use time::OffsetDateTime;
use uuid::Uuid;

fn invalid(code: &'static str, field: &'static str) -> ApiError {
    ApiError {
        status: StatusCode::UNPROCESSABLE_ENTITY,
        code,
        field: Some(field),
    }
}

#[derive(Deserialize)]
pub struct SearchQuery {
    #[serde(default)]
    q: String,
    #[serde(default)]
    limit: Option<i64>,
}

/// Workspaces, boards, cards, and comments, attachment names and checklist items
/// of cards the caller can see, matching `q`.
pub async fn search(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    agent: Option<Extension<Agent>>,
    Query(query): Query<SearchQuery>,
) -> Result<Response, ApiError> {
    let q: String = query.q.trim().chars().take(100).collect();
    let limit = query.limit.unwrap_or(20).clamp(1, 50);
    let results = state.db.search(user.id, &q, limit, only(&agent)).await?;
    Ok(Json(json!({ "query": q, "results": results })).into_response())
}

/// Ids of the cards of one board whose title or description match (board filter).
pub async fn board_search(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id)): Path<(Uuid, Uuid)>,
    Query(query): Query<SearchQuery>,
) -> Result<Response, ApiError> {
    let q: String = query.q.trim().chars().take(100).collect();
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::View).await?;
    let ids = if q.is_empty() {
        Vec::new()
    } else {
        ws.board_search(board_id, &q).await?
    };
    ws.commit().await?;
    Ok(Json(json!({ "card_ids": ids })).into_response())
}

/// Open cards and checklist items assigned to the caller.
pub async fn my_work(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    agent: Option<Extension<Agent>>,
) -> Result<Response, ApiError> {
    let cards = state.db.my_work(user.id, only(&agent)).await?;
    let items = state.db.my_items(user.id, only(&agent)).await?;
    Ok(Json(json!({ "cards": cards, "items": items, "me": user.id })).into_response())
}

/// The workspaces a request may look into, when its token is limited to some.
fn only(agent: &Option<Extension<Agent>>) -> Option<&[Uuid]> {
    agent
        .as_ref()
        .and_then(|Extension(a)| a.workspaces.as_deref())
}

#[derive(Deserialize)]
pub struct CardsQuery {
    q: Option<String>,
    board_id: Option<Uuid>,
    list_id: Option<Uuid>,
    label: Option<String>,
    assignee_id: Option<Uuid>,
    #[serde(default)]
    unassigned: bool,
    priority: Option<i16>,
    completed: Option<bool>,
    #[serde(default, with = "time::serde::rfc3339::option")]
    due_before: Option<OffsetDateTime>,
    #[serde(default, with = "time::serde::rfc3339::option")]
    due_after: Option<OffsetDateTime>,
    #[serde(default)]
    archived: bool,
    limit: Option<i64>,
    offset: Option<i64>,
}

/// One page of a workspace's cards matching every given filter.
pub async fn find_cards(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ws_id): Path<Uuid>,
    Query(q): Query<CardsQuery>,
) -> Result<Response, ApiError> {
    let limit = q.limit.unwrap_or(50).clamp(1, 200);
    let offset = q.offset.unwrap_or(0).clamp(0, 10_000);
    let query = CardQuery {
        text: q.q.map(|t| t.trim().chars().take(100).collect()),
        board_id: q.board_id,
        list_id: q.list_id,
        label: q.label,
        assignee: q.assignee_id,
        unassigned: q.unassigned,
        priority: q.priority,
        completed: q.completed,
        due_before: q.due_before,
        due_after: q.due_after,
        archived: q.archived,
    };
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    let (cards, mut total) = ws.find_cards(&query, limit, offset).await?;
    if cards.is_empty() && offset > 0 {
        // Past the last match there is no row to read the count from.
        total = ws.find_cards(&query, 1, 0).await?.1;
    }
    ws.commit().await?;
    Ok(Json(json!({ "cards": cards, "total": total })).into_response())
}

#[derive(Deserialize)]
pub struct ItemsQuery {
    board_id: Option<Uuid>,
    assignee_id: Option<Uuid>,
    #[serde(with = "time::serde::rfc3339")]
    due_before: OffsetDateTime,
    limit: Option<i64>,
}

/// Open checklist items of a workspace with a deadline before a moment.
pub async fn items_due(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ws_id): Path<Uuid>,
    Query(q): Query<ItemsQuery>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    let items = ws
        .items_due(
            q.board_id,
            q.assignee_id,
            q.due_before,
            q.limit.unwrap_or(100).clamp(1, 500),
        )
        .await?;
    ws.commit().await?;
    Ok(Json(json!({ "items": items })).into_response())
}

pub async fn dashboard(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
) -> Result<Response, ApiError> {
    let dashboard = state.db.dashboard(user.id).await?;
    let items = state.db.my_items(user.id, None).await?;
    Ok(Json(json!({ "dashboard": dashboard, "items": items, "me": user.id })).into_response())
}

#[derive(Deserialize)]
pub struct ActivityQuery {
    /// RFC 3339 time and id of the last entry already shown.
    #[serde(default, with = "time::serde::rfc3339::option")]
    before: Option<OffsetDateTime>,
    #[serde(default)]
    before_id: Option<Uuid>,
    #[serde(default)]
    filter: Option<String>,
    #[serde(default)]
    limit: Option<i64>,
}

/// One page of a board's history, newest first.
pub async fn board_activity(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id)): Path<(Uuid, Uuid)>,
    Query(query): Query<ActivityQuery>,
) -> Result<Response, ApiError> {
    let kinds: &[&str] = match query.filter.as_deref() {
        None | Some("") | Some("all") => &[],
        Some(f) => activity_kinds(f).ok_or_else(|| invalid("invalid_filter", "filter"))?,
    };
    let limit = query.limit.unwrap_or(30).clamp(1, 100);
    let before = match (query.before, query.before_id) {
        (Some(t), Some(id)) => Some((t, id)),
        (None, None) => None,
        _ => return Err(invalid("invalid_cursor", "before")),
    };
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::View).await?;
    // One extra entry tells whether another page exists.
    let mut entries = ws
        .board_activity(board_id, before, kinds, limit + 1)
        .await?;
    ws.commit().await?;
    let more = entries.len() as i64 > limit;
    entries.truncate(limit as usize);
    Ok(Json(json!({ "entries": entries, "more": more })).into_response())
}

// ------------------------------------------------------------ saved filters

#[derive(Deserialize)]
pub struct FilterBody {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    query: Option<String>,
    #[serde(default)]
    is_default: Option<bool>,
    #[serde(default)]
    shared: Option<bool>,
}

fn filter_name(raw: &str) -> Result<String, ApiError> {
    let name = raw.trim();
    if name.is_empty() || name.chars().count() > 60 {
        return Err(invalid("invalid_name", "name"));
    }
    Ok(name.to_string())
}

fn filter_query(raw: &str) -> Result<String, ApiError> {
    if raw.chars().count() > 2000 || raw.chars().any(char::is_control) {
        return Err(invalid("invalid_query", "query"));
    }
    Ok(raw.to_string())
}

pub async fn list_filters(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id)): Path<(Uuid, Uuid)>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::View).await?;
    let filters = ws.saved_filters(board_id).await?;
    ws.commit().await?;
    Ok(Json(json!({ "filters": filters })).into_response())
}

pub async fn create_filter(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id)): Path<(Uuid, Uuid)>,
    Json(body): Json<FilterBody>,
) -> Result<Response, ApiError> {
    let name = filter_name(body.name.as_deref().unwrap_or(""))?;
    let query = filter_query(body.query.as_deref().unwrap_or(""))?;
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::View).await?;
    let filter = ws
        .create_saved_filter(
            board_id,
            &name,
            &query,
            body.is_default.unwrap_or(false),
            body.shared.unwrap_or(false),
        )
        .await?;
    ws.commit().await?;
    Ok((StatusCode::CREATED, Json(json!({ "filter": filter }))).into_response())
}

pub async fn update_filter(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, id)): Path<(Uuid, Uuid, Uuid)>,
    Json(body): Json<FilterBody>,
) -> Result<Response, ApiError> {
    let name = body.name.as_deref().map(filter_name).transpose()?;
    let query = body.query.as_deref().map(filter_query).transpose()?;
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::View).await?;
    let filter = ws
        .update_saved_filter(
            board_id,
            id,
            name.as_deref(),
            query.as_deref(),
            body.is_default,
            body.shared,
        )
        .await?;
    ws.commit().await?;
    Ok(Json(json!({ "filter": filter })).into_response())
}

pub async fn delete_filter(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, id)): Path<(Uuid, Uuid, Uuid)>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::View).await?;
    ws.delete_saved_filter(board_id, id).await?;
    ws.commit().await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

// ------------------------------------------------------ priority and bulk

#[derive(Deserialize)]
pub struct PriorityBody {
    priority: i16,
}

pub async fn set_priority(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, card_id)): Path<(Uuid, Uuid, Uuid)>,
    Json(body): Json<PriorityBody>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::Edit).await?;
    ws.set_priority(board_id, card_id, body.priority).await?;
    commit(&state, ws).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

#[derive(Deserialize)]
pub struct BulkBody {
    operations: Vec<BulkOp>,
}

/// Several cards changed at once, all or nothing. Returns the operations that
/// undo it.
pub async fn bulk(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id)): Path<(Uuid, Uuid)>,
    Json(body): Json<BulkBody>,
) -> Result<Response, ApiError> {
    let ops = body.operations;
    if ops.is_empty() || ops.len() > 250 {
        return Err(invalid("invalid_operations", "operations"));
    }
    if ops.iter().any(|op| op.card_ids.len() > 200) {
        return Err(invalid("too_many_cards", "card_ids"));
    }
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::Edit).await?;
    let result = ws.bulk(board_id, &ops).await?;
    commit(&state, ws).await?;
    tracing::info!(board = %board_id, actor = %user.id, changed = result.changed, "bulk card change");
    Ok(Json(json!(result)).into_response())
}
