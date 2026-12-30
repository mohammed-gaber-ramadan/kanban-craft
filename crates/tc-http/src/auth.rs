//! Registration, sign-in/out, current user and the registration policy.

use crate::security::client_ip_from_parts;
use crate::session::{self, AuthUser};
use crate::{ApiError, AppState};
use axum::extract::{FromRequestParts, State};
use axum::http::{header, request::Parts, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::json;
use std::time::Duration;
use tc_core::validation;
use tc_store::identity::{NewSession, NewUser, User};
use tc_store::security::NewEvent;

/// Client facts used for rate limiting and the session record.
pub struct ClientInfo {
    pub ip: String,
    pub user_agent: Option<String>,
}

impl ClientInfo {
    /// The browser and system in words, for the security log.
    pub fn device(&self) -> Option<String> {
        tc_core::device::phrase(self.user_agent.as_deref())
    }
}

/// Adds to the security log. What was done stays done if that fails.
pub(crate) async fn note(state: &AppState, event: NewEvent<'_>) {
    if let Err(e) = state.db.record_event(&event).await {
        tracing::error!(kind = event.kind, error = %e, "security event not recorded");
    }
}

/// A session for `user`, and the secret for its cookie.
pub(crate) fn new_session<'a>(
    state: &AppState,
    user: uuid::Uuid,
    client: &'a ClientInfo,
    token_hash: &'a [u8],
) -> Result<NewSession<'a>, ApiError> {
    let s = &state.settings;
    Ok(NewSession {
        user_id: user,
        token_hash,
        idle: time::Duration::try_from(s.session_idle).map_err(|_| ApiError::internal())?,
        absolute: time::Duration::try_from(s.session_absolute).map_err(|_| ApiError::internal())?,
        user_agent: client.user_agent.as_deref(),
        ip: Some(&client.ip),
    })
}

impl FromRequestParts<AppState> for ClientInfo {
    type Rejection = std::convert::Infallible;
    async fn from_request_parts(parts: &mut Parts, _: &AppState) -> Result<Self, Self::Rejection> {
        Ok(ClientInfo {
            ip: client_ip_from_parts(parts),
            user_agent: parts
                .headers
                .get(header::USER_AGENT)
                .and_then(|v| v.to_str().ok())
                .map(str::to_owned),
        })
    }
}

/// What the web app this server ships with may rely on. Raised whenever the
/// web app needs something older servers lack, so a newer web app talking to an
/// older, still-running server can say "restart to finish the update" instead of
/// failing quietly. 2 = Phase 1B update (32 board backgrounds); 3 = Phase 1C
/// (members, invitations, private boards); 4 = Phase 1D (card essentials and
/// real-time collaboration); 7 = Card Details V2 (checklist item assignees and
/// due times); 8 = Phase 1G (exact start times, moving a card to another board,
/// checklist items in "My work", access tokens for AI clients); 9 = ChatGPT
/// sign-in and tunnel, workspace export; 10 = v0.5.0 (accounts, security log,
/// retention); 11 = v0.6.0 (links between cards, reminders of checklist items,
/// deeper search, imports); 12 = v0.6.0 Part 1 (approvals, import references,
/// AI connections, Crafty).
pub const API_VERSION: u32 = 13;

pub async fn instance(State(state): State<AppState>) -> Result<Response, ApiError> {
    instance_response(&state).await
}

/// The complete public state of this installation; every endpoint that returns it uses this.
async fn instance_response(state: &AppState) -> Result<Response, ApiError> {
    let s = state.db.instance_state().await?;
    Ok(Json(json!({
        "initialized": s.initialized,
        "open_registration": s.open_registration,
        "api_version": API_VERSION,
        "version": env!("CARGO_PKG_VERSION"),
        // How a forgotten password is recovered here: by email, or through the
        // administrator of the server.
        "password_reset": if state.settings.mail.is_some() { "email" } else { "administrator" },
        "map_tiles": state.settings.map_tiles.as_deref().filter(|t| crate::security::tile_origin(t).is_some()),
    }))
    .into_response())
}

#[derive(Deserialize)]
pub struct RegisterBody {
    email: String,
    display_name: String,
    password: String,
    /// A workspace invitation: registration is allowed with it even when open
    /// registration is off, and the new account joins the workspace at once.
    #[serde(default)]
    invite_token: Option<String>,
}

pub async fn register(
    State(state): State<AppState>,
    client: ClientInfo,
    Json(body): Json<RegisterBody>,
) -> Result<Response, ApiError> {
    let limits = &state.settings.rate_limits;
    if !state.limiter.check(
        &format!("register-ip:{}", client.ip),
        limits.register_per_hour_ip,
        Duration::from_secs(3600),
    ) {
        return Err(ApiError::new(StatusCode::TOO_MANY_REQUESTS, "rate_limited"));
    }
    let email = validation::normalize_email(&body.email)?;
    let display_name = validation::display_name(&body.display_name)?;
    validation::validate_password(&body.password)?;
    let invitation = body
        .invite_token
        .as_deref()
        .map(crate::members::invitation_token_hash)
        .transpose()?;
    if invitation.is_none() {
        // Fail fast before the expensive hash when registration is closed.
        let instance = state.db.instance_state().await?;
        if instance.initialized && !instance.open_registration {
            return Err(ApiError::new(StatusCode::FORBIDDEN, "registration_closed"));
        }
    }
    let password_hash = session::hash_password(body.password).await?;
    let new = NewUser {
        email: &email,
        display_name: &display_name,
        password_hash: &password_hash,
    };
    let (user, workspace) = match invitation {
        Some(hash) => {
            let (user, ws) = state.db.register_invited_user(new, &hash).await?;
            (user, Some(ws))
        }
        None => (state.db.register_user(new).await?, None),
    };
    tracing::info!(user_id = %user.id, admin = user.is_instance_admin, invited = workspace.is_some(), "user registered");
    note(
        &state,
        NewEvent::own("account_created", user.id)
            .from_device(client.device())
            .with(json!({ "admin": user.is_instance_admin })),
    )
    .await;
    let mut res = start_session(&state, user.clone(), &client, StatusCode::CREATED).await?;
    if let Some(ws) = workspace {
        // Same body as without an invitation, plus the workspace just joined.
        let body = json!({ "user": user, "workspace": ws });
        let cookie = res.headers().get(header::SET_COOKIE).cloned();
        res = (StatusCode::CREATED, Json(body)).into_response();
        if let Some(c) = cookie {
            res.headers_mut().insert(header::SET_COOKIE, c);
        }
    }
    Ok(res)
}

#[derive(Deserialize)]
pub struct SignInBody {
    email: String,
    password: String,
}

pub async fn sign_in(
    State(state): State<AppState>,
    client: ClientInfo,
    Json(body): Json<SignInBody>,
) -> Result<Response, ApiError> {
    let limits = &state.settings.rate_limits;
    let minute = Duration::from_secs(60);
    let email = body.email.trim().to_lowercase();
    let ip_ok = state.limiter.check(
        &format!("signin-ip:{}", client.ip),
        limits.signin_per_minute_ip,
        minute,
    );
    let account_ok = state.limiter.check(
        &format!("signin-account:{email}"),
        limits.signin_per_minute_account,
        minute,
    );
    if !ip_ok || !account_ok {
        return Err(ApiError::new(StatusCode::TOO_MANY_REQUESTS, "rate_limited"));
    }
    let invalid = || ApiError::new(StatusCode::UNAUTHORIZED, "invalid_credentials");
    if email.is_empty() || body.password.is_empty() || body.password.len() > 1024 {
        return Err(invalid());
    }
    let creds = state.db.credentials_by_email(&email).await?;
    let ok = session::verify_password(
        body.password,
        creds.as_ref().map(|c| c.password_hash.clone()),
    )
    .await;
    let known = creds.as_ref().map(|c| c.id);
    let Some(creds) = creds.filter(|_| ok) else {
        tracing::info!("sign-in failed");
        // The account it was tried on, if there is one; never what was typed.
        let mut event = NewEvent {
            kind: "sign_in",
            ok: false,
            user: known,
            actor: None,
            workspace: None,
            device: client.device(),
            data: json!({}),
        };
        if known.is_none() {
            event.data = json!({ "unknown": true });
        }
        note(&state, event).await;
        return Err(invalid());
    };
    let user = state.db.user_by_id(creds.id).await?.ok_or_else(invalid)?;
    tracing::info!(user_id = %user.id, "signed in");
    note(
        &state,
        NewEvent::own("sign_in", user.id).from_device(client.device()),
    )
    .await;
    start_session(&state, user, &client, StatusCode::OK).await
}

async fn start_session(
    state: &AppState,
    user: User,
    client: &ClientInfo,
    status: StatusCode,
) -> Result<Response, ApiError> {
    let token = session::new_token();
    let hash = session::hash_token(&token);
    state
        .db
        .create_session(new_session(state, user.id, client, &hash)?)
        .await?;
    let mut res = (status, Json(json!({ "user": user }))).into_response();
    res.headers_mut()
        .insert(header::SET_COOKIE, session::session_cookie(state, &token));
    Ok(res)
}

pub async fn sign_out(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    if let Some(token) = session::token_from_headers(&headers, state.settings.cookie_secure) {
        if let Some(user) = state
            .db
            .delete_session(&session::hash_token(&token))
            .await?
        {
            state.sessions_changed(user);
        }
    }
    let mut res = StatusCode::NO_CONTENT.into_response();
    res.headers_mut()
        .insert(header::SET_COOKIE, session::clear_cookie(&state));
    Ok(res)
}

pub async fn me(AuthUser(user): AuthUser) -> Json<serde_json::Value> {
    Json(json!({ "user": user }))
}

#[derive(Deserialize)]
pub struct RegistrationBody {
    open_registration: bool,
}

pub async fn set_registration(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(body): Json<RegistrationBody>,
) -> Result<Response, ApiError> {
    if !user.is_instance_admin {
        return Err(ApiError::forbidden());
    }
    state
        .db
        .set_open_registration(body.open_registration)
        .await?;
    tracing::info!(user_id = %user.id, open = body.open_registration, "registration policy changed");
    note(
        &state,
        NewEvent::own("registration_changed", user.id)
            .with(json!({ "open": body.open_registration })),
    )
    .await;
    instance_response(&state).await
}
