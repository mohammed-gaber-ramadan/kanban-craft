//! Crafty, the smart assistant of a board, with a person's own ChatGPT plan (ADR-0041) or with Claude
//! paid for by the organization (ADR-0042, in `organization`). Which of the two a
//! question uses is what the person chose; neither ever steps in for the other.
//!
//! About personal plans:
//!
//! * A connection belongs to one signed-in person. Which one is used is always
//!   worked out here from their session; no request can name an owner, a
//!   connection or a board's owner to use somebody else's.
//! * It exists only on somebody's own computer, as OpenAI offers it to
//!   open-source apps. Elsewhere it is off and the page says why.
//! * Nothing is sent to the provider unless its owner asks for it.

mod across;
mod actions;
mod agent;
mod board;
mod chatgpt;
mod claude;
mod events;
mod net;
pub mod organization;
mod provider;
mod vault;

use crate::security::client_ip_from_parts;
use crate::session::{new_token, AtBrowser};
use crate::{ApiError, AppState};
use axum::extract::{FromRequestParts, Query, State};
use axum::http::request::Parts;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use chatgpt::{ChatGpt, Problem, TokenError, Tokens};
use claude::Claude;
use provider::{Personal, Stop};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tc_store::ai::{Connection, NewConnection};
use tc_store::Db;
use time::format_description::well_known::Rfc3339;
use uuid::Uuid;

pub use actions::{act, Inside};
pub use agent::{ask, ask_across, look_across, preview};
pub use chatgpt::Service;
pub use claude::ClaudeService;

/// Where the provider sends the browser back to. Only the port may differ.
pub const CALLBACK: &str = "/auth/callback";
/// How long signing in at the provider may take, and coming back from it.
const ATTEMPT: Duration = Duration::from_secs(10 * 60);
const TICKET: Duration = Duration::from_secs(2 * 60);

/// What this installation can offer, decided when it starts.
#[derive(Debug, Clone, Default)]
pub enum Setup {
    /// Switched off in its settings (`TC_PERSONAL_AI=false`).
    #[default]
    Off,
    /// Other computers can reach it.
    NotLocal,
    Local {
        /// `http://127.0.0.1:<port>`: this server, as its own computer sees it.
        own: String,
        service: Box<Service>,
    },
}

/// Why personal plans can't be used right now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Reason {
    SwitchedOff,
    NotLocal,
    Proxied,
    Disabled,
    KeyStore,
}

impl Reason {
    fn code(self) -> &'static str {
        match self {
            Self::SwitchedOff => "ai_switched_off",
            Self::NotLocal => "ai_not_local",
            Self::Proxied => "ai_proxied",
            Self::Disabled => "ai_disabled",
            Self::KeyStore => "ai_key_store",
        }
    }
}

impl From<Reason> for ApiError {
    fn from(r: Reason) -> Self {
        ApiError::new(StatusCode::CONFLICT, r.code())
    }
}

impl From<Stop> for ApiError {
    fn from(s: Stop) -> Self {
        let status = match s {
            Stop::Offline
            | Stop::Interrupted
            | Stop::Refused
            | Stop::UsageUnavailable
            | Stop::Organization(_) => StatusCode::BAD_GATEWAY,
            _ => StatusCode::CONFLICT,
        };
        ApiError::new(status, s.code())
    }
}

/// Whether a request comes straight from this computer, not passed on by a
/// proxy or a tunnel that others may use.
pub struct Direct(bool);

impl<S: Send + Sync> FromRequestParts<S> for Direct {
    type Rejection = std::convert::Infallible;
    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self, Self::Rejection> {
        const PASSED_ON: [&str; 8] = [
            "forwarded",
            "via",
            "x-forwarded-for",
            "x-forwarded-host",
            "x-forwarded-proto",
            "x-real-ip",
            "cf-connecting-ip",
            "true-client-ip",
        ];
        let peer = client_ip_from_parts(parts)
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback());
        let host = parts
            .headers
            .get(header::HOST)
            .and_then(|h| h.to_str().ok())
            .map(|h| h.split(':').next().unwrap_or(""))
            .is_some_and(|h| h == "localhost" || h == "127.0.0.1");
        let passed_on = PASSED_ON.iter().any(|h| parts.headers.contains_key(*h));
        Ok(Self(peer && host && !passed_on))
    }
}

/// A sign-in at the provider that somebody started and hasn't finished.
struct Attempt {
    user: Uuid,
    session: Uuid,
    /// The client they were given before, when they connect the same account.
    client_id: Option<String>,
    nonce: String,
    verifier: String,
    /// The address of the page they started from.
    origin: String,
    credits_ok: bool,
    since: Instant,
}

/// Back from the provider, for the page that started it to pick up.
struct Arrived {
    attempt: Attempt,
    result: Result<(String, Option<String>), Problem>,
    since: Instant,
}

/// The connection a question goes through, chosen by the person who asks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Through {
    /// Their own, with its id.
    Own(Uuid),
    /// The organization's, with the name of its key.
    Organization(Uuid),
}

/// The parts of a request to the provider that others can end.
struct Run {
    id: Uuid,
    session: Uuid,
    through: Through,
    /// Everything it reads from.
    workspaces: Vec<Uuid>,
    stop: tokio::sync::watch::Sender<Option<&'static str>>,
}

pub struct Ai {
    /// This server's own address and the provider, where they can be used.
    here: Result<(String, ChatGpt), Reason>,
    /// Claude for the organization, unless this installation is set up without.
    organization: Option<Claude>,
    vault: vault::Vault,
    /// By `state`.
    attempts: Mutex<HashMap<String, Attempt>>,
    /// By ticket.
    arrived: Mutex<HashMap<String, Arrived>>,
    /// One renewal of a connection's tokens at a time.
    renewing: Mutex<HashMap<Uuid, Arc<tokio::sync::Mutex<()>>>>,
    /// By person: one request at a time.
    runs: Mutex<HashMap<Uuid, Run>>,
    chats: agent::Chats,
}

/// What is left to end at the provider after an account is gone.
pub struct Leaving {
    client_id: String,
    tokens: Tokens,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl Ai {
    pub fn new(setup: &Setup, claude: Option<&ClaudeService>, data_dir: &Path) -> Self {
        Self {
            organization: claude.cloned().map(Claude::new),
            here: match setup {
                Setup::Off => Err(Reason::SwitchedOff),
                Setup::NotLocal => Err(Reason::NotLocal),
                Setup::Local { own, service } => {
                    Ok((own.clone(), ChatGpt::new((**service).clone())))
                }
            },
            vault: vault::Vault::new(data_dir),
            attempts: Mutex::default(),
            arrived: Mutex::default(),
            renewing: Mutex::default(),
            runs: Mutex::default(),
            chats: agent::Chats::default(),
        }
    }

    /// The provider, if a personal plan may be used by this request.
    async fn usable(&self, db: &Db, direct: &Direct) -> Result<&(String, ChatGpt), ApiError> {
        let here = self.here.as_ref().map_err(|r| *r)?;
        if !direct.0 {
            return Err(Reason::Proxied.into());
        }
        if !db.personal_ai_allowed().await? {
            return Err(Reason::Disabled.into());
        }
        Ok(here)
    }

    fn provider(&self) -> Result<&ChatGpt, Stop> {
        self.here
            .as_ref()
            .map(|(_, p)| p)
            .map_err(|r| Stop::Cancelled(r.code()))
    }

    async fn keys(&self) -> Result<vault::Open<'_>, Reason> {
        self.vault.open().await.map_err(|_| Reason::KeyStore)
    }

    async fn tokens(&self, c: &Connection) -> Option<Tokens> {
        let keys = self.keys().await.ok()?;
        let plain = keys
            .unseal(c.user_id, c.id, c.sealed.as_deref()?)
            .map_err(|_| tracing::warn!("a personal AI connection could not be opened"))
            .ok()?;
        serde_json::from_slice(&plain).ok()
    }

    async fn connected(&self, db: &Db, user: Uuid) -> Result<(Connection, Tokens), Stop> {
        let c = db
            .ai_connection(user)
            .await
            .map_err(|_| Stop::Cancelled("internal_error"))?
            .filter(|c| c.state == "connected" && c.user_id == user)
            .ok_or(Stop::Cancelled("ai_not_connected"))?;
        // A key that changed, or a row that isn't theirs: nothing to use.
        let tokens = self.tokens(&c).await.ok_or(Stop::SignInAgain)?;
        Ok((c, tokens))
    }

    /// The signed-in person's own connection, ready to use: the only way to a
    /// [`Personal`]. Renews the tokens when they are about to end.
    async fn own_connection(state: &AppState, who: &AtBrowser) -> Result<Personal, Stop> {
        let user = who.user.id;
        let (c, mut tokens) = state.ai.connected(&state.db, user).await?;
        if !tokens.fresh() {
            tokens = Self::renewed(state, user, None).await?;
        }
        if !tokens.may_use_plan() {
            return Err(Stop::NoPermission);
        }
        Ok(Personal {
            user,
            connection: c.id,
            access: chatgpt::secret(&tokens),
        })
    }

    /// The provider turned away a token that looked good. Whether the sign-in
    /// is over shows when it is renewed, which spends nothing. The question
    /// isn't sent again either way.
    async fn refused(state: &AppState, owner: &Personal) -> Stop {
        let used = owner.access.expose().to_owned();
        match Self::renewed(state, owner.user, Some(used)).await {
            Ok(_) => Stop::Interrupted,
            Err(stop) => stop,
        }
    }

    /// Fresh tokens, renewed by one request at a time; `refused` is an access
    /// token that is no good whatever its date says. It goes on when nobody
    /// waits for it any more: an answer that got lost would end the sign-in.
    async fn renewed(
        state: &AppState,
        user: Uuid,
        refused: Option<String>,
    ) -> Result<Tokens, Stop> {
        let state = state.clone();
        let work = async move {
            let ai = &state.ai;
            let (c, _) = ai.connected(&state.db, user).await?;
            let turn = lock(&ai.renewing).entry(c.id).or_default().clone();
            let _turn = turn.lock().await;
            // Somebody else may just have done it.
            let (c, tokens) = ai.connected(&state.db, user).await?;
            if tokens.fresh() && refused.as_ref() != Some(&tokens.access) {
                return Ok(tokens);
            }
            ai.renew(&state.db, &c, &tokens).await
        };
        tokio::spawn(work)
            .await
            .unwrap_or(Err(Stop::Cancelled("internal_error")))
    }

    /// Why nobody can use a plan of their own on this installation, if so.
    pub fn impossible(&self) -> Option<&'static str> {
        self.here.as_ref().err().map(|r| r.code())
    }

    fn stand_in(&self) -> bool {
        self.here.as_ref().is_ok_and(|(_, p)| p.service().stand_in)
    }

    async fn renew(&self, db: &Db, c: &Connection, old: &Tokens) -> Result<Tokens, Stop> {
        let broken = |_| Stop::Cancelled("internal_error");
        let provider = self.provider()?;
        match provider.renew(&c.client_id, old).await {
            Ok(new) => {
                let keys = self.keys().await.map_err(|r| Stop::Cancelled(r.code()))?;
                let plain = serde_json::to_vec(&new).unwrap_or_default();
                let sealed = keys
                    .seal(c.user_id, c.id, &plain)
                    .map_err(|_| Stop::Cancelled(Reason::KeyStore.code()))?;
                let kept = db
                    .reseal_ai(
                        c.user_id,
                        c.id,
                        c.sealed.as_deref().unwrap_or_default(),
                        &sealed,
                    )
                    .await
                    .map_err(broken)?;
                if !kept {
                    // Disconnected meanwhile: these must not live on either.
                    provider.revoke(&c.client_id, &new.refresh).await;
                    return Err(Stop::Cancelled("ai_not_connected"));
                }
                Ok(new)
            }
            Err(TokenError::Over) => {
                db.end_ai(c.user_id, c.id, "ended").await.map_err(broken)?;
                Err(Stop::SignInAgain)
            }
            Err(TokenError::Unreachable) => Err(Stop::Offline),
            Err(TokenError::Invalid(_)) => Err(Stop::Refused),
        }
    }

    /// Whether this person may still use this connection, asked right before
    /// something is sent and again and again while an answer comes in.
    async fn still_allowed(
        &self,
        db: &Db,
        who: &AtBrowser,
        connection: Uuid,
    ) -> Result<(), &'static str> {
        let broken = |_| "internal_error";
        if !db.session_alive(who.session).await.map_err(broken)? {
            return Err("unauthenticated");
        }
        if !db.personal_ai_allowed().await.map_err(broken)? {
            return Err(Reason::Disabled.code());
        }
        let c = db.ai_connection(who.user.id).await.map_err(broken)?;
        match c {
            Some(c) if c.id == connection && c.state == "connected" => {
                if c.credits_ok_at.is_some() {
                    Ok(())
                } else {
                    Err("extra_spend_possible")
                }
            }
            _ => Err("ai_not_connected"),
        }
    }

    // --------------------------------------------------------------- ending

    fn stop_run(&self, user: Uuid, only: impl Fn(&Run) -> bool, code: &'static str) {
        if let Some(run) = lock(&self.runs).get(&user).filter(|r| only(r)) {
            let _ = run.stop.send(Some(code));
        }
    }

    /// Ends what this person has going on with their own plan, and only that.
    fn stop_own(&self, user: Uuid, code: &'static str) {
        self.stop_run(user, |r| matches!(r.through, Through::Own(_)), code);
    }

    /// Some of a person's sessions ended: what was going on in them ends too.
    pub async fn check_sessions(&self, db: &Db, user: Uuid) {
        let mut sessions = self.chats.sessions(user);
        sessions.extend(lock(&self.runs).get(&user).map(|r| r.session));
        sessions.extend(
            lock(&self.attempts)
                .values()
                .filter(|a| a.user == user)
                .map(|a| a.session),
        );
        sessions.sort_unstable();
        sessions.dedup();
        for s in sessions {
            if db.session_alive(s).await.unwrap_or(false) {
                continue;
            }
            self.stop_run(user, |r| r.session == s, "unauthenticated");
            self.chats.forget(|c| c.session == s);
            lock(&self.attempts).retain(|_, a| a.session != s);
            lock(&self.arrived).retain(|_, a| a.attempt.session != s);
        }
    }

    /// The administrator switched personal plans off. Nobody's connection is
    /// looked at for this.
    pub fn stop_all(&self) {
        let own = |t: &Through| matches!(t, Through::Own(_));
        for run in lock(&self.runs).values().filter(|r| own(&r.through)) {
            let _ = run.stop.send(Some(Reason::Disabled.code()));
        }
        lock(&self.attempts).clear();
        lock(&self.arrived).clear();
        self.chats.forget(|c| own(&c.through));
    }

    /// What to end at the provider when this person's account is deleted.
    pub async fn leaving(&self, db: &Db, user: Uuid) -> Option<Leaving> {
        let c = db.ai_connection(user).await.ok()??;
        let tokens = self.tokens(&c).await?;
        Some(Leaving {
            client_id: c.client_id,
            tokens,
        })
    }

    /// The account is gone: so is everything it had going on with a provider.
    pub async fn left(&self, user: Uuid, last: Option<Leaving>) {
        self.stop_run(user, |_| true, "unauthenticated");
        self.chats.forget(|c| c.user == user);
        lock(&self.attempts).retain(|_, a| a.user != user);
        lock(&self.arrived).retain(|_, a| a.attempt.user != user);
        if let (Some(l), Ok(provider)) = (last, self.provider()) {
            provider.revoke(&l.client_id, &l.tokens.refresh).await;
        }
    }
}

/// Enough to recognise one's own address, not enough to learn it.
fn masked(email: &str) -> String {
    let first = |s: &str| s.chars().next().map(String::from).unwrap_or_default();
    match email.rsplit_once('@') {
        Some((name, domain)) => {
            let end = domain.rsplit_once('.').map_or("", |(_, e)| e);
            format!("{}•••@{}•••.{end}", first(name), first(domain))
        }
        None => "•••".into(),
    }
}

async fn connection_json(ai: &Ai, c: Option<Connection>) -> Value {
    let Some(c) = c else { return Value::Null };
    let tokens = if c.state == "connected" {
        ai.tokens(&c).await
    } else {
        None
    };
    let time = |t: Option<time::OffsetDateTime>| t.and_then(|t| t.format(&Rfc3339).ok());
    json!({
        "provider": c.provider,
        // Sealed with a key that is gone: only a new sign-in helps.
        "state": if c.state == "connected" && tokens.is_none() { "ended" } else { &c.state },
        "account": tokens.map(|t| masked(t.email.as_deref().unwrap_or(""))),
        "credits_ok": c.credits_ok_at.is_some(),
        "connected_at": time(Some(c.connected_at)),
        "verified_at": time(c.verified_at),
    })
}

// ----------------------------------------------------------------- requests

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/", get(show))
        .route("/connect", post(connect))
        .route("/connect/finish", post(finish))
        .route("/test", post(test))
        .route("/credits", put(credits))
        .route("/disconnect", post(disconnect))
}

/// The signed-in person's connection, and whether there can be one.
async fn show(
    State(state): State<AppState>,
    who: AtBrowser,
    direct: Direct,
) -> Result<Json<Value>, ApiError> {
    let ai = &state.ai;
    let reason = match ai.usable(&state.db, &direct).await {
        Ok(_) => None,
        Err(e) if e.status == StatusCode::CONFLICT => Some(e.code),
        Err(e) => return Err(e),
    };
    let own = state.db.ai_connection(who.user.id).await?;
    Ok(Json(json!({
        "user_id": who.user.id,
        "available": reason.is_none(),
        "reason": reason,
        "stand_in": ai.stand_in(),
        "connection": connection_json(ai, own).await,
    })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ConnectBody {
    /// The person knows that requests can use credits they bought.
    credits_ok: bool,
    /// Sign in to another account than last time.
    #[serde(default)]
    other_account: bool,
}

pub(crate) fn limited(
    state: &AppState,
    what: &str,
    user: Uuid,
    per_minute: u32,
) -> Result<(), ApiError> {
    let key = format!("ai-{what}:{user}");
    if state
        .limiter
        .check(&key, per_minute, Duration::from_secs(60))
    {
        Ok(())
    } else {
        Err(ApiError::new(StatusCode::TOO_MANY_REQUESTS, "rate_limited"))
    }
}

/// Prepares a sign-in and says where the browser has to go for it.
async fn connect(
    State(state): State<AppState>,
    who: AtBrowser,
    direct: Direct,
    headers: HeaderMap,
    Json(body): Json<ConnectBody>,
) -> Result<Json<Value>, ApiError> {
    let ai = &state.ai;
    let (own, provider) = ai.usable(&state.db, &direct).await?;
    limited(&state, "connect", who.user.id, 10)?;
    let before = state.db.ai_connection(who.user.id).await?;
    if before.as_ref().is_some_and(|c| c.state == "connected") {
        // Unless its tokens can't be opened any more.
        let c = before.as_ref().expect("just checked");
        if ai.tokens(c).await.is_some() {
            return Err(ApiError::new(StatusCode::CONFLICT, "ai_already_connected"));
        }
        state.db.end_ai(who.user.id, c.id, "ended").await?;
    }
    let before = before.filter(|_| !body.other_account);
    let (verifier, nonce, name) = (new_token(), new_token(), new_token());
    // The guard for changes has checked that it is one of ours.
    let origin = headers
        .get(header::ORIGIN)
        .and_then(|o| o.to_str().ok())
        .filter(|o| state.settings.allowed_origins.iter().any(|a| a == o))
        .or(state.settings.allowed_origins.first().map(String::as_str))
        .ok_or_else(ApiError::internal)?
        .to_owned();
    let keys = ai.keys().await?;
    let url = provider.authorize_url(&chatgpt::Start {
        host_id: keys.host_id(),
        client_id: before.as_ref().map(|c| c.client_id.as_str()),
        redirect_uri: &format!("{own}{CALLBACK}"),
        state: &name,
        nonce: &nonce,
        verifier: &verifier,
        ask_again: before.as_ref().is_some_and(|c| c.state == "no_plan"),
    });
    let mut attempts = lock(&ai.attempts);
    attempts.retain(|_, a| a.since.elapsed() < ATTEMPT && a.user != who.user.id);
    attempts.insert(
        name,
        Attempt {
            user: who.user.id,
            session: who.session,
            client_id: before.map(|c| c.client_id),
            nonce,
            verifier,
            origin,
            credits_ok: body.credits_ok,
            since: Instant::now(),
        },
    );
    Ok(Json(json!({ "url": url })))
}

#[derive(Deserialize)]
pub struct Back {
    state: Option<String>,
    code: Option<String>,
    client_id: Option<String>,
    error: Option<String>,
    iss: Option<String>,
}

fn ended_page() -> Response {
    // No script, no address, nothing from the request.
    let page =
        "<!doctype html><html lang=\"en\"><meta charset=\"utf-8\"><title>Kanban Craft</title>\
        <body style=\"font-family:system-ui;max-width:32rem;margin:4rem auto;padding:0 1rem\">\
        <h1 style=\"font-size:1.25rem\">This sign-in has ended</h1>\
        <p>Nothing was connected. Go back to Kanban Craft, open My account and start again.</p>";
    (StatusCode::BAD_REQUEST, Html(page)).into_response()
}

/// The browser comes back from the provider, to 127.0.0.1 whatever address the
/// person uses. That address may not have their session, so nothing is
/// exchanged here: the result waits, once and shortly, for the page that
/// started it, and only for the same person in the same session.
pub async fn callback(
    State(state): State<AppState>,
    direct: Direct,
    headers: HeaderMap,
    back: Result<Query<Back>, axum::extract::rejection::QueryRejection>,
) -> Response {
    let ai = &state.ai;
    let (Ok((own, provider)), Ok(Query(back)), true) = (ai.here.as_ref(), back, direct.0) else {
        return ended_page();
    };
    let host = headers.get(header::HOST).and_then(|h| h.to_str().ok());
    if host != own.strip_prefix("http://") {
        return ended_page();
    }
    // Out of the list at once: a second visit finds nothing.
    let attempt = back
        .state
        .and_then(|s| lock(&ai.attempts).remove(&s))
        .filter(|a| a.since.elapsed() < ATTEMPT);
    let Some(attempt) = attempt else {
        return ended_page();
    };
    let result = match (&back.error, back.code) {
        _ if back
            .iss
            .as_ref()
            .is_some_and(|i| *i != provider.service().issuer) =>
        {
            Err(Problem::new("ai_identity_invalid", "issuer"))
        }
        (Some(e), _) => Err(Problem::new(
            match e.as_str() {
                "access_denied" => "ai_declined",
                "invalid_scope" => "ai_scope_refused",
                _ => "ai_provider_denied",
            },
            e,
        )),
        (None, Some(code)) if !code.is_empty() && code.len() < 4096 => Ok((code, back.client_id)),
        _ => Err(Problem::new("ai_answer_incomplete", "code")),
    };
    let ticket = new_token();
    let to = format!("{}/#/ai-connected/{ticket}", attempt.origin);
    let mut arrived = lock(&ai.arrived);
    arrived.retain(|_, a| a.since.elapsed() < TICKET);
    arrived.insert(
        ticket,
        Arrived {
            attempt,
            result,
            since: Instant::now(),
        },
    );
    drop(arrived);
    let mut res = StatusCode::SEE_OTHER.into_response();
    let h = res.headers_mut();
    if let Ok(to) = HeaderValue::from_str(&to) {
        h.insert(header::LOCATION, to);
    }
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FinishBody {
    ticket: String,
}

/// A failed sign-in, with which check or code it was.
struct Failed(ApiError, Option<String>);

impl From<ApiError> for Failed {
    fn from(e: ApiError) -> Self {
        Self(e, None)
    }
}

impl From<Problem> for Failed {
    fn from(p: Problem) -> Self {
        tracing::warn!(
            category = p.code,
            detail = p.detail,
            "nothing was connected after a sign-in at the AI provider"
        );
        Self(ApiError::new(StatusCode::CONFLICT, p.code), Some(p.detail))
    }
}

impl IntoResponse for Failed {
    fn into_response(self) -> Response {
        match self.1 {
            None => self.0.into_response(),
            Some(detail) => {
                let error = json!({ "error": { "code": self.0.code, "detail": detail } });
                (self.0.status, Json(error)).into_response()
            }
        }
    }
}

/// The page that started the sign-in picks up its result.
async fn finish(
    State(state): State<AppState>,
    who: AtBrowser,
    direct: Direct,
    Json(body): Json<FinishBody>,
) -> Result<Json<Value>, Failed> {
    let ai = &state.ai;
    let failed = |code| Failed::from(ApiError::new(StatusCode::CONFLICT, code));
    let (own, provider) = ai.usable(&state.db, &direct).await?;
    // Gone after this, whoever asks.
    let arrived = lock(&ai.arrived)
        .remove(&body.ticket)
        .filter(|a| a.since.elapsed() < TICKET)
        .ok_or_else(|| failed("ai_sign_in_ended"))?;
    let attempt = arrived.attempt;
    if attempt.user != who.user.id || attempt.session != who.session {
        tracing::warn!("a sign-in at the AI provider came back to somebody else and was dropped");
        return Err(failed("ai_sign_in_ended"));
    }
    let (code, issued) = arrived.result?;
    let client_id = match (attempt.client_id, issued) {
        // Another client than the one that was asked for is not the same account.
        (Some(known), Some(new)) if known != new => {
            return Err(Problem::new("ai_identity_invalid", "client").into())
        }
        (Some(known), _) => known,
        (None, Some(new))
            if new != "dynamic_agent_client"
                && (1..=200).contains(&new.len())
                && new.bytes().all(|b| b.is_ascii_graphic()) =>
        {
            new
        }
        _ => return Err(Problem::new("ai_registration_missing", "client_id").into()),
    };
    let tokens = provider
        .exchange(
            &client_id,
            &code,
            &attempt.verifier,
            &format!("{own}{CALLBACK}"),
            &attempt.nonce,
        )
        .await
        .map_err(|e| match e {
            TokenError::Unreachable => ApiError::from(Stop::Offline).into(),
            TokenError::Over => Failed::from(Problem::new("ai_token_refused", "invalid_grant")),
            TokenError::Invalid(p) => p.into(),
        })?;
    let saved = keep(&state, who.user.id, &client_id, &tokens, attempt.credits_ok).await;
    if !matches!(saved, Ok(true)) {
        // Nobody will use these tokens, so nobody should be able to.
        let (state, client_id) = (state.clone(), client_id.clone());
        let refresh = tokens.refresh.clone();
        tokio::spawn(async move {
            if let Ok(provider) = state.ai.provider() {
                provider.revoke(&client_id, &refresh).await;
            }
        });
    }
    if !saved? {
        return Err(Problem::new("no_plan_permission", "scope").into());
    }
    tracing::info!(user_id = %who.user.id, "personal AI plan connected");
    Ok(show(State(state), who, direct).await?)
}

/// Saves a checked sign-in for this person. `false`: it doesn't include the
/// use of their plan, and only the registration is remembered.
async fn keep(
    state: &AppState,
    user: Uuid,
    client_id: &str,
    tokens: &Tokens,
    credits_ok: bool,
) -> Result<bool, ApiError> {
    let keys = state.ai.keys().await?;
    let subject = keys.subject(&tokens.issuer, &tokens.subject);
    let known = state
        .db
        .ai_registration(user, chatgpt::ID, client_id)
        .await?;
    if known.is_some_and(|(_, before)| before != subject) {
        return Err(ApiError::new(StatusCode::CONFLICT, "ai_other_account"));
    }
    let new = NewConnection {
        user_id: user,
        provider: chatgpt::ID,
        client_id,
        subject_hash: &subject,
        credits_ok,
    };
    if !tokens.may_use_plan() {
        state.db.connect_ai(new, None).await?;
        return Ok(false);
    }
    let plain = serde_json::to_vec(tokens).map_err(|_| ApiError::internal())?;
    let seal = |id: Uuid| keys.seal(user, id, &plain).unwrap_or_default();
    state.db.connect_ai(new, Some(&seal)).await?;
    Ok(true)
}

/// Asks the provider which models this plan has. That spends nothing.
async fn test(
    State(state): State<AppState>,
    who: AtBrowser,
    direct: Direct,
) -> Result<Json<Value>, ApiError> {
    let (_, provider) = state.ai.usable(&state.db, &direct).await?;
    limited(&state, "test", who.user.id, 10)?;
    let owner = Ai::own_connection(&state, &who).await?;
    let models = match provider.models(&owner).await {
        Err(Stop::SignInAgain) => return Err(Ai::refused(&state, &owner).await.into()),
        other => other?,
    };
    state.db.ai_verified(owner.user, owner.connection).await?;
    Ok(Json(json!({ "ok": true, "model": models[0].name })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreditsBody {
    ok: bool,
}

async fn credits(
    State(state): State<AppState>,
    who: AtBrowser,
    Json(body): Json<CreditsBody>,
) -> Result<StatusCode, ApiError> {
    let c = state
        .db
        .ai_connection(who.user.id)
        .await?
        .filter(|c| c.state == "connected")
        .ok_or_else(|| ApiError::new(StatusCode::CONFLICT, "ai_not_connected"))?;
    state.db.set_ai_credits(who.user.id, c.id, body.ok).await?;
    if !body.ok {
        state.ai.stop_own(who.user.id, "extra_spend_possible");
    }
    Ok(StatusCode::NO_CONTENT)
}

/// Works however the installation is set up: getting out must always be possible.
async fn disconnect(
    State(state): State<AppState>,
    who: AtBrowser,
) -> Result<Json<Value>, ApiError> {
    let ai = &state.ai;
    let user = who.user.id;
    lock(&ai.attempts).retain(|_, a| a.user != user);
    lock(&ai.arrived).retain(|_, a| a.attempt.user != user);
    let c = state
        .db
        .ai_connection(user)
        .await?
        .filter(|c| c.state == "connected")
        .ok_or_else(|| ApiError::new(StatusCode::CONFLICT, "ai_not_connected"))?;
    let tokens = ai.tokens(&c).await;
    state.db.end_ai(user, c.id, "disconnected").await?;
    ai.stop_own(user, "ai_not_connected");
    ai.chats
        .forget(|x| x.user == user && matches!(x.through, Through::Own(_)));
    lock(&ai.renewing).remove(&c.id);
    let revoked = match (tokens, ai.here.as_ref()) {
        (Some(t), Ok((_, provider))) => provider.revoke(&c.client_id, &t.refresh).await,
        _ => false,
    };
    tracing::info!(user_id = %user, revoked, "personal AI plan disconnected");
    Ok(Json(json!({ "revoked": revoked })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AllowBody {
    allowed: bool,
}

/// The administrator's switch. It says whether, never who.
pub async fn set_allowed(
    State(state): State<AppState>,
    who: AtBrowser,
    Json(body): Json<AllowBody>,
) -> Result<StatusCode, ApiError> {
    if !who.user.is_instance_admin {
        return Err(ApiError::forbidden());
    }
    state.db.set_personal_ai(body.allowed).await?;
    if !body.allowed {
        state.ai.stop_all();
    }
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::masked;

    #[test]
    fn an_address_is_recognised_but_not_told() {
        assert_eq!(masked("alice.example@mail.example.com"), "a•••@m•••.com");
        assert_eq!(masked("not an address"), "•••");
    }
}
