//! Personal access tokens for AI clients (ADR-0029): list, create, revoke.
//!
//! Only a signed-in person manages tokens (never a token itself), and only
//! their own. The secret is returned once, by `create`; the database keeps its
//! SHA-256 and first characters. Tokens open the MCP endpoint, not this API.

use crate::auth::{note, ClientInfo};
use crate::session::{self, AuthUser};
use crate::{ApiError, AppState};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::json;
use std::time::Duration;
use tc_core::validation;
use tc_store::agents::{NewToken, MAX_TOKENS, SCOPES};
use tc_store::security::NewEvent;
use time::OffsetDateTime;
use uuid::Uuid;

/// Marks a Kanban Craft secret, so people (and secret scanners) recognise it.
pub const TOKEN_MARK: &str = "kc_pat_";
/// Days a token may last; no expiry is a separate, explicit choice.
const LIFETIMES: &[i64] = &[1, 7, 30, 90, 180, 365];

fn invalid(code: &'static str, field: &'static str) -> ApiError {
    ApiError {
        status: StatusCode::UNPROCESSABLE_ENTITY,
        code,
        field: Some(field),
    }
}

pub async fn list(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
) -> Result<Response, ApiError> {
    let tokens = state.db.access_tokens(user.id).await?;
    Ok(Json(json!({
        "tokens": tokens,
        "scopes": SCOPES,
        "limit": MAX_TOKENS,
        "mcp": {
            "enabled": state.settings.mcp,
            "path": crate::mcp::PATH,
            "transport": "streamable-http",
            "protocol_versions": crate::mcp::PROTOCOL_VERSIONS,
            "tools": crate::mcp::tool_count(),
        },
    }))
    .into_response())
}

#[derive(Deserialize)]
pub struct CreateBody {
    name: String,
    #[serde(default)]
    scopes: Vec<String>,
    /// `null` or left out: every workspace of the person, now and later.
    #[serde(default)]
    workspace_ids: Option<Vec<Uuid>>,
    /// One of the offered lifetimes; `null` never expires.
    expires_in_days: Option<i64>,
}

pub async fn create(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    client: ClientInfo,
    Json(body): Json<CreateBody>,
) -> Result<Response, ApiError> {
    if !state.limiter.check(
        &format!("token-create:{}", user.id),
        30,
        Duration::from_secs(3600),
    ) {
        return Err(ApiError::new(StatusCode::TOO_MANY_REQUESTS, "rate_limited"));
    }
    let name = validation::token_name(&body.name)?;
    let chosen = choices(
        &state,
        user.id,
        body.scopes,
        body.workspace_ids,
        body.expires_in_days,
    )
    .await?;
    let secret = format!("{TOKEN_MARK}{}", session::new_token());
    let token = state
        .db
        .create_access_token(NewToken {
            user_id: user.id,
            name: &name,
            token_hash: &session::hash_token(&secret),
            token_prefix: &secret[..TOKEN_MARK.len() + 4],
            scopes: &chosen.scopes,
            workspace_ids: chosen.workspace_ids.as_deref(),
            expires_at: chosen.expires_at,
        })
        .await?;
    tracing::info!(user_id = %user.id, token = %token.id, "access token created");
    note(
        &state,
        NewEvent::own("token_created", user.id)
            .from_device(client.device())
            .with(json!({ "name": token.name, "scopes": token.scopes })),
    )
    .await;
    Ok((
        StatusCode::CREATED,
        Json(json!({ "token": token, "secret": secret })),
    )
        .into_response())
}

/// What a person allows a client, checked.
pub(crate) struct Choices {
    pub scopes: Vec<String>,
    pub workspace_ids: Option<Vec<Uuid>>,
    pub expires_at: Option<OffsetDateTime>,
}

/// Checks the rights, workspaces and lifetime chosen for a token or an OAuth
/// connection: known rights, the person's own workspaces, an offered lifetime.
pub(crate) async fn choices(
    state: &AppState,
    user: Uuid,
    mut scopes: Vec<String>,
    workspace_ids: Option<Vec<Uuid>>,
    expires_in_days: Option<i64>,
) -> Result<Choices, ApiError> {
    scopes.sort();
    scopes.dedup();
    if scopes.iter().any(|s| !SCOPES.contains(&s.as_str())) {
        return Err(invalid("invalid_scope", "scopes"));
    }
    let workspace_ids = match workspace_ids {
        None => None,
        Some(mut ids) => {
            ids.sort();
            ids.dedup();
            let mine = state.db.list_workspaces(user).await?;
            if ids.is_empty()
                || ids.len() > 50
                || ids.iter().any(|id| !mine.iter().any(|w| w.id == *id))
            {
                return Err(invalid("invalid_workspaces", "workspace_ids"));
            }
            Some(ids)
        }
    };
    let expires_at = match expires_in_days {
        None => None,
        Some(d) if LIFETIMES.contains(&d) => {
            Some(OffsetDateTime::now_utc() + time::Duration::days(d))
        }
        Some(_) => return Err(invalid("invalid_lifetime", "expires_in_days")),
    };
    Ok(Choices {
        scopes,
        workspace_ids,
        expires_at,
    })
}

pub async fn revoke(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    client: ClientInfo,
    Path(id): Path<Uuid>,
) -> Result<Response, ApiError> {
    let token = state.db.revoke_access_token(user.id, id).await?;
    state.handoffs.forget_token(id);
    tracing::info!(user_id = %user.id, token = %id, "access token revoked");
    let kind = if token.app.is_some() {
        "app_disconnected"
    } else {
        "token_revoked"
    };
    note(
        &state,
        NewEvent::own(kind, user.id)
            .from_device(client.device())
            .with(json!({ "name": token.name })),
    )
    .await;
    Ok(Json(json!({ "token": token })).into_response())
}
