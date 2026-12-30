//! What a person's AI clients ask them to approve (ADR-0040).
//!
//! Only the person themselves, signed in at a browser, sees these and answers
//! them. An access token never can: every handler needs [`AtBrowser`].

use crate::error::ApiError;
use crate::session::AtBrowser;
use crate::AppState;
use axum::extract::{Path, State};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::json;
use uuid::Uuid;

pub async fn list(State(state): State<AppState>, who: AtBrowser) -> Result<Response, ApiError> {
    let waiting = state.db.waiting_approvals(who.user.id).await?;
    Ok(Json(json!({ "approvals": waiting })).into_response())
}

pub async fn show(
    State(state): State<AppState>,
    who: AtBrowser,
    Path(id): Path<Uuid>,
) -> Result<Response, ApiError> {
    let approval = state.db.approval(who.user.id, id).await?;
    Ok(Json(json!({ "approval": approval })).into_response())
}

async fn decide(
    state: AppState,
    who: AtBrowser,
    id: Uuid,
    yes: bool,
) -> Result<Response, ApiError> {
    let approval = state.db.decide_approval(who.user.id, id, yes).await?;
    tracing::info!(approval = %id, user = %who.user.id, tool = %approval.tool, yes, "approval answered");
    Ok(Json(json!({ "approval": approval })).into_response())
}

pub async fn approve(
    State(state): State<AppState>,
    who: AtBrowser,
    Path(id): Path<Uuid>,
) -> Result<Response, ApiError> {
    decide(state, who, id, true).await
}

pub async fn decline(
    State(state): State<AppState>,
    who: AtBrowser,
    Path(id): Path<Uuid>,
) -> Result<Response, ApiError> {
    decide(state, who, id, false).await
}
