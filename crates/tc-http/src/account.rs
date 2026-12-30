//! "My account" and the administrator's security pages (I9, ADR-0034): password,
//! recovery, profile, sessions, security log, deleting an account.
//!
//! Everything here is for the person at the browser themselves ([`AtBrowser`]);
//! an AI client's token opens none of it. Recovery links are never logged,
//! returned by an endpoint or shown in the security log.

use crate::auth::{new_session, note, ClientInfo};
use crate::session::{self, AtBrowser};
use crate::{ApiError, AppState};
use axum::extract::{Path, Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Duration;
use tc_core::validation::{self, SECURITY_LOG_DAYS};
use tc_core::{device, ValidationError};
use tc_store::accounts::{PasswordProof, Profile, ResetState};
use tc_store::identity::User;
use tc_store::security::{EventFilter, NewEvent};
use time::format_description::well_known::Rfc3339;
use time::OffsetDateTime;
use uuid::Uuid;

const MINUTE: Duration = Duration::from_secs(60);
const HOUR: Duration = Duration::from_secs(3600);

fn invalid(code: &'static str, field: &'static str) -> ApiError {
    ValidationError::new(field, code).into()
}

fn too_many() -> ApiError {
    ApiError::new(StatusCode::TOO_MANY_REQUESTS, "rate_limited")
}

fn text(at: OffsetDateTime) -> String {
    at.format(&Rfc3339).unwrap_or_default()
}

/// Checks the password of somebody who is signed in, as strictly limited as
/// signing in. Returns the hash it matched.
pub(crate) async fn check_password(
    state: &AppState,
    user: &User,
    password: String,
    field: &'static str,
) -> Result<String, ApiError> {
    if !state.limiter.check(
        &format!("password-check:{}", user.id),
        state.settings.rate_limits.signin_per_minute_account,
        MINUTE,
    ) {
        return Err(too_many());
    }
    let stored = state.db.password_hash(user.id).await?;
    if password.is_empty()
        || password.len() > 1024
        || !session::verify_password(password, Some(stored.clone())).await
    {
        return Err(invalid("wrong_password", field));
    }
    Ok(stored)
}

fn new_password(raw: &str) -> Result<(), ApiError> {
    validation::validate_password(raw).map_err(|e| invalid(e.code, "new_password"))
}

// ------------------------------------------------------------------- password

#[derive(Deserialize)]
pub struct PasswordBody {
    current_password: String,
    new_password: String,
    /// Also end every access token and connected app.
    #[serde(default)]
    revoke_integrations: bool,
}

pub async fn change_password(
    State(state): State<AppState>,
    AtBrowser { user, .. }: AtBrowser,
    client: ClientInfo,
    Json(body): Json<PasswordBody>,
) -> Result<Response, ApiError> {
    new_password(&body.new_password)?;
    let same = body.current_password == body.new_password;
    let checked =
        match check_password(&state, &user, body.current_password, "current_password").await {
            Ok(hash) => hash,
            Err(e) => {
                if e.code == "wrong_password" {
                    note(
                        &state,
                        NewEvent::own("password_changed", user.id)
                            .failed()
                            .from_device(client.device()),
                    )
                    .await;
                }
                return Err(e);
            }
        };
    if same {
        return Err(invalid("password_unchanged", "new_password"));
    }
    let hash = session::hash_password(body.new_password).await?;
    let token = session::new_token();
    let token_hash = session::hash_token(&token);
    state
        .db
        .set_password(
            PasswordProof::CurrentHash(&checked),
            Some(user.id),
            &hash,
            body.revoke_integrations,
            Some(new_session(&state, user.id, &client, &token_hash)?),
            client.device(),
        )
        .await?
        .ok_or_else(|| ApiError::new(StatusCode::CONFLICT, "password_changed_meanwhile"))?;
    state.sessions_changed(user.id);
    tracing::info!(user_id = %user.id, "password changed");
    let mut res = StatusCode::NO_CONTENT.into_response();
    res.headers_mut()
        .insert(header::SET_COOKIE, session::session_cookie(&state, &token));
    Ok(res)
}

// ------------------------------------------------------------------- recovery

#[derive(Deserialize)]
pub struct ResetRequest {
    email: String,
}

/// "Forgot password?". The answer is the same whether or not the account
/// exists, and is given before anything is looked up, so its timing says
/// nothing either.
pub async fn request_reset(
    State(state): State<AppState>,
    client: ClientInfo,
    Json(body): Json<ResetRequest>,
) -> Result<Response, ApiError> {
    let limits = &state.settings.rate_limits;
    if !state.limiter.check(
        &format!("reset-ip:{}", client.ip),
        limits.reset_per_hour_ip,
        HOUR,
    ) {
        return Err(too_many());
    }
    let email = validation::normalize_email(&body.email)?;
    // Past the account's own limit nothing is sent, and nothing gives it away.
    if state.limiter.check(
        &format!("reset-account:{email}"),
        limits.reset_per_hour_account,
        HOUR,
    ) {
        let state = state.clone();
        tokio::spawn(async move { send_reset(&state, &email, client.device()).await });
    }
    Ok((StatusCode::ACCEPTED, Json(json!({ "accepted": true }))).into_response())
}

/// Emails a link, or, without an email server, lets the administrators know
/// (in the security log) that somebody is waiting for one.
async fn send_reset(state: &AppState, email: &str, device: Option<String>) {
    let requested = |user: Uuid, ok: bool, method: &str| {
        let mut event = NewEvent::own("password_reset_requested", user)
            .from_device(device.clone())
            .with(json!({ "method": method }));
        // Whoever asked wasn't signed in: it may not have been this person.
        event.actor = None;
        event.ok = ok;
        event
    };
    let Some(mail) = &state.settings.mail else {
        match state.db.credentials_by_email(email).await {
            Ok(Some(c)) => note(state, requested(c.id, true, "administrator")).await,
            Ok(None) => {}
            Err(e) => tracing::error!(error = %e, "password recovery failed"),
        }
        return;
    };
    let token = session::new_token();
    match state
        .db
        .create_reset(email, &session::hash_token(&token), false)
        .await
    {
        Ok(None) => {}
        Ok(Some((user, _))) => {
            let site = &state.settings.public_url;
            let sent = mail
                .send(
                    &user.email,
                    crate::mail::recovery(site, &reset_link(site, &token)),
                )
                .await;
            if let Err(e) = &sent {
                tracing::error!(user_id = %user.id, error = %e, "recovery email not sent");
            }
            note(state, requested(user.id, sent.is_ok(), "email")).await;
        }
        Err(e) => tracing::error!(error = %e, "password recovery failed"),
    }
}

/// The part after `#` never reaches a server, so it can't end up in its logs.
pub fn reset_link(site: &str, token: &str) -> String {
    format!("{site}/#/reset-password/{token}")
}

/// A link made by the administrator, on the command line only.
pub async fn administrator_link(
    db: &tc_store::Db,
    site: &str,
    email: &str,
) -> Result<Option<String>, tc_store::StoreError> {
    let token = session::new_token();
    Ok(db
        .create_reset(email, &session::hash_token(&token), true)
        .await?
        .map(|_| reset_link(site, &token)))
}

#[derive(Deserialize)]
pub struct ResetToken {
    token: String,
}

fn reset_hash(token: &str) -> Option<[u8; 32]> {
    let ok = token.len() == 43
        && token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    ok.then(|| session::hash_token(token))
}

fn limit_reset_attempts(state: &AppState, client: &ClientInfo) -> Result<(), ApiError> {
    // Guessing 256 random bits is hopeless; this only keeps the server quiet.
    if state.limiter.check(
        &format!("reset-use:{}", client.ip),
        state.settings.rate_limits.signin_per_minute_ip.max(1) * 3,
        MINUTE,
    ) {
        Ok(())
    } else {
        Err(too_many())
    }
}

/// Whether a link works, so its page can say so before asking for a password.
pub async fn check_reset(
    State(state): State<AppState>,
    client: ClientInfo,
    Json(body): Json<ResetToken>,
) -> Result<Response, ApiError> {
    limit_reset_attempts(&state, &client)?;
    let found = match reset_hash(&body.token) {
        Some(hash) => state.db.reset_state(&hash).await?,
        None => ResetState::Unknown,
    };
    Ok(Json(json!({ "state": found })).into_response())
}

#[derive(Deserialize)]
pub struct ResetBody {
    token: String,
    new_password: String,
    #[serde(default)]
    revoke_integrations: bool,
}

pub async fn complete_reset(
    State(state): State<AppState>,
    client: ClientInfo,
    Json(body): Json<ResetBody>,
) -> Result<Response, ApiError> {
    limit_reset_attempts(&state, &client)?;
    new_password(&body.new_password)?;
    let gone = |s: ResetState| {
        ApiError::new(
            StatusCode::GONE,
            match s {
                ResetState::Expired => "reset_expired",
                ResetState::Used => "reset_used",
                ResetState::Superseded => "reset_superseded",
                _ => "reset_unknown",
            },
        )
    };
    let hash = reset_hash(&body.token).ok_or_else(|| gone(ResetState::Unknown))?;
    // Fail fast before the expensive hash; whether it counts is decided below.
    let found = state.db.reset_state(&hash).await?;
    if found != ResetState::Valid {
        return Err(gone(found));
    }
    let password = session::hash_password(body.new_password).await?;
    let Some(user) = state
        .db
        .set_password(
            PasswordProof::ResetToken(&hash),
            None,
            &password,
            body.revoke_integrations,
            None,
            client.device(),
        )
        .await?
    else {
        return Err(gone(state.db.reset_state(&hash).await?));
    };
    state.sessions_changed(user);
    tracing::info!(user_id = %user, "password recovered");
    Ok(StatusCode::NO_CONTENT.into_response())
}

// -------------------------------------------------------------------- profile

pub async fn profile(
    State(state): State<AppState>,
    AtBrowser { user, .. }: AtBrowser,
) -> Result<Response, ApiError> {
    let (created, changed) = state.db.account_dates(user.id).await?;
    Ok(Json(json!({
        "user": user,
        "created_at": text(created),
        "password_changed_at": changed.map(text),
    }))
    .into_response())
}

#[derive(Deserialize)]
pub struct ProfileBody {
    display_name: String,
    // `null` goes back to how it was before choosing.
    avatar_color: Option<String>,
    avatar_initials: Option<String>,
    format_locale: Option<String>,
    time_zone: Option<String>,
}

pub async fn update_profile(
    State(state): State<AppState>,
    AtBrowser { user, .. }: AtBrowser,
    Json(body): Json<ProfileBody>,
) -> Result<Response, ApiError> {
    let name = validation::display_name(&body.display_name)?;
    let color = body
        .avatar_color
        .as_deref()
        .map(validation::avatar_color)
        .transpose()?;
    let initials = body
        .avatar_initials
        .as_deref()
        .map(validation::avatar_initials)
        .transpose()?;
    let locale = body
        .format_locale
        .as_deref()
        .map(validation::format_locale)
        .transpose()?;
    if body.time_zone.as_deref().is_some_and(|z| z.len() > 64) {
        return Err(invalid("invalid_time_zone", "time_zone"));
    }
    let updated = state
        .db
        .update_profile(
            user.id,
            Profile {
                display_name: &name,
                avatar_color: color.as_deref(),
                avatar_initials: initials.as_deref(),
                format_locale: locale.as_deref(),
                time_zone: body.time_zone.as_deref(),
            },
        )
        .await
        .map_err(|e| match e {
            tc_store::StoreError::Invalid("invalid_time_zone") => {
                invalid("invalid_time_zone", "time_zone")
            }
            other => other.into(),
        })?;
    Ok(Json(json!({ "user": updated })).into_response())
}

// ------------------------------------------------------------------- sessions

pub async fn sessions(
    State(state): State<AppState>,
    AtBrowser {
        user,
        session: here,
    }: AtBrowser,
) -> Result<Response, ApiError> {
    let rows: Vec<Value> = state
        .db
        .sessions(user.id)
        .await?
        .into_iter()
        .map(|s| {
            let (browser, system) = device::describe(s.user_agent.as_deref().unwrap_or_default());
            json!({
                "id": s.id,
                "browser": browser,
                "system": system,
                "created_at": text(s.created_at),
                "last_seen_at": text(s.last_seen_at),
                "expires_at": text(s.expires_at),
                "current": s.id == here,
            })
        })
        .collect();
    Ok(Json(json!({ "sessions": rows })).into_response())
}

/// Signs out one browser; the one that asks loses its cookie too.
pub async fn end_session(
    State(state): State<AppState>,
    AtBrowser {
        user,
        session: here,
    }: AtBrowser,
    client: ClientInfo,
    Path(id): Path<Uuid>,
) -> Result<Response, ApiError> {
    state.db.end_session(user.id, id, client.device()).await?;
    state.sessions_changed(user.id);
    tracing::info!(user_id = %user.id, "session ended by its owner");
    let mut res = StatusCode::NO_CONTENT.into_response();
    if id == here {
        res.headers_mut()
            .insert(header::SET_COOKIE, session::clear_cookie(&state));
    }
    Ok(res)
}

#[derive(Deserialize)]
pub struct EndBody {
    /// `true` signs this browser out as well.
    everywhere: bool,
}

pub async fn end_sessions(
    State(state): State<AppState>,
    AtBrowser {
        user,
        session: here,
    }: AtBrowser,
    client: ClientInfo,
    Json(body): Json<EndBody>,
) -> Result<Response, ApiError> {
    let keep = (!body.everywhere).then_some(here);
    let ended = state
        .db
        .end_sessions(user.id, keep, client.device())
        .await?;
    state.sessions_changed(user.id);
    tracing::info!(user_id = %user.id, ended, everywhere = body.everywhere, "sessions ended");
    let mut res = Json(json!({ "ended": ended })).into_response();
    if body.everywhere {
        res.headers_mut()
            .insert(header::SET_COOKIE, session::clear_cookie(&state));
    }
    Ok(res)
}

// --------------------------------------------------------------- security log

#[derive(Deserialize)]
pub struct EventQuery {
    #[serde(default)]
    group: Option<String>,
    /// RFC 3339 moments: from (included) to (not included).
    #[serde(default)]
    from: Option<String>,
    #[serde(default)]
    to: Option<String>,
    #[serde(default)]
    before: Option<Uuid>,
}

const EVENTS_PER_PAGE: i64 = 30;

async fn events(
    state: &AppState,
    reader: Uuid,
    everyone: bool,
    q: EventQuery,
) -> Result<Response, ApiError> {
    let moment = |s: Option<String>, field| match s.filter(|s| !s.is_empty()) {
        None => Ok(None),
        Some(s) => OffsetDateTime::parse(&s, &Rfc3339)
            .map(Some)
            .map_err(|_| invalid("invalid_date", field)),
    };
    let mut rows = state
        .db
        .security_events(
            reader,
            everyone,
            &EventFilter {
                group: q.group.filter(|g| !g.is_empty()),
                from: moment(q.from, "from")?,
                to: moment(q.to, "to")?,
                before: q.before,
                limit: EVENTS_PER_PAGE + 1,
            },
        )
        .await?;
    let more = rows.len() as i64 > EVENTS_PER_PAGE;
    rows.truncate(EVENTS_PER_PAGE as usize);
    let next = more.then(|| rows.last().map(|e| e.id)).flatten();
    Ok(Json(json!({
        "events": rows,
        "next": next,
        "kept_days": state.db.security_log_days().await?,
    }))
    .into_response())
}

pub async fn my_events(
    State(state): State<AppState>,
    AtBrowser { user, .. }: AtBrowser,
    Query(q): Query<EventQuery>,
) -> Result<Response, ApiError> {
    events(&state, user.id, false, q).await
}

pub async fn all_events(
    State(state): State<AppState>,
    AtBrowser { user, .. }: AtBrowser,
    Query(q): Query<EventQuery>,
) -> Result<Response, ApiError> {
    if !user.is_instance_admin {
        return Err(ApiError::forbidden());
    }
    events(&state, user.id, true, q).await
}

// ------------------------------------------------- installation administration

async fn installation(state: &AppState) -> Result<Response, ApiError> {
    let mail = state.settings.mail.as_ref();
    Ok(Json(json!({
        "security_log_days": state.db.security_log_days().await?,
        "security_log_range": [SECURITY_LOG_DAYS.start(), SECURITY_LOG_DAYS.end()],
        "recovery": {
            "method": if mail.is_some() { "email" } else { "administrator" },
            "from": mail.map(|m| m.from.to_string()),
            "site": state.settings.public_url,
        },
        "personal_ai": {
            "allowed": state.db.personal_ai_allowed().await?,
            // Why nobody can use one here, whatever is allowed.
            "impossible": state.ai.impossible(),
        },
    }))
    .into_response())
}

pub async fn show_installation(
    State(state): State<AppState>,
    AtBrowser { user, .. }: AtBrowser,
) -> Result<Response, ApiError> {
    if !user.is_instance_admin {
        return Err(ApiError::forbidden());
    }
    installation(&state).await
}

#[derive(Deserialize)]
pub struct InstallationBody {
    security_log_days: i32,
}

pub async fn update_installation(
    State(state): State<AppState>,
    AtBrowser { user, .. }: AtBrowser,
    client: ClientInfo,
    Json(body): Json<InstallationBody>,
) -> Result<Response, ApiError> {
    if !user.is_instance_admin {
        return Err(ApiError::forbidden());
    }
    let days = validation::days_within(
        "security_log_days",
        body.security_log_days,
        SECURITY_LOG_DAYS,
    )?;
    let before = state.db.security_log_days().await?;
    if before != days {
        state.db.set_security_log_days(days).await?;
        note(
            &state,
            NewEvent::own("security_log_changed", user.id)
                .from_device(client.device())
                .with(json!({ "from": before, "to": days })),
        )
        .await;
    }
    installation(&state).await
}

// -------------------------------------------------------- deleting an account

pub async fn assess(
    State(state): State<AppState>,
    AtBrowser { user, .. }: AtBrowser,
) -> Result<Response, ApiError> {
    Ok(Json(state.db.assess_deletion(&user).await?).into_response())
}

#[derive(Deserialize)]
pub struct DeletionBody {
    password: String,
    /// The person read what will happen and agreed.
    acknowledged: bool,
    /// Workspaces nobody else is in, to delete together with the account.
    #[serde(default)]
    delete_workspaces: Vec<Uuid>,
}

pub async fn delete_account(
    State(state): State<AppState>,
    AtBrowser { user, .. }: AtBrowser,
    Json(body): Json<DeletionBody>,
) -> Result<Response, ApiError> {
    if !body.acknowledged {
        return Err(invalid("not_acknowledged", "acknowledged"));
    }
    if body.delete_workspaces.len() > 1000 {
        return Err(invalid("invalid_workspaces", "delete_workspaces"));
    }
    let checked = check_password(&state, &user, body.password, "password").await?;
    let ai = state.ai.leaving(&state.db, user.id).await;
    let workspaces = state
        .db
        .delete_account(user.id, &checked, &body.delete_workspaces)
        .await?;
    tracing::info!(user_id = %user.id, "account deleted");
    state.sessions_changed(user.id);
    for ws in workspaces {
        state.hub.access(ws, None);
    }
    let cleaner = state.clone();
    tokio::spawn(async move {
        cleaner.ai.left(user.id, ai).await;
        crate::retention::remove_files(&cleaner).await
    });
    let mut res = StatusCode::NO_CONTENT.into_response();
    res.headers_mut()
        .insert(header::SET_COOKIE, session::clear_cookie(&state));
    Ok(res)
}
