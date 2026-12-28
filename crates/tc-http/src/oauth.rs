//! OAuth 2.1 sign-in for AI clients that can't be given a token, above all
//! ChatGPT (ADR-0031): authorization code with PKCE (S256) for public clients,
//! dynamic registration, renewal with changing refresh secrets, and revocation.
//!
//! * The person approves on a page of the web app, with their own session, and
//!   chooses rights, workspaces and duration there, exactly as for a personal
//!   access token. The result is listed and revoked in the same place.
//! * Answers only ever go to ChatGPT (or another host the administrator named)
//!   or to a program on the person's own computer.
//! * Through the Secure MCP Tunnel the client reaches registration, exchange
//!   and renewal; the approval page is opened by the person's own browser.

use crate::security::client_ip_from_parts;
use crate::session::{self, AuthUser};
use crate::{ApiError, AppState};
use axum::extract::{FromRequestParts, RawQuery, State};
use axum::http::{header, request::Parts, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Form, Json, Router};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::time::Duration;
use tc_core::validation;
use tc_store::agents::SCOPES;
use tc_store::oauth::{Grant, NewCode, NewSecrets, OauthClient, ACCESS_LIFETIME};
use tc_store::security::NewEvent;
use tc_store::StoreError;
use uuid::Uuid;

const RESOURCE_METADATA: &str = "/.well-known/oauth-protected-resource/mcp";
/// Marks these secrets, so people (and secret scanners) recognise them.
const ACCESS_MARK: &str = "kc_oat_";
const REFRESH_MARK: &str = "kc_ort_";

/// Outside `/api`: these are called by programs, never with a session cookie.
pub fn router(state: &AppState) -> Router<AppState> {
    if !state.settings.mcp {
        return Router::new();
    }
    Router::new()
        .route(
            "/.well-known/oauth-protected-resource",
            get(protected_resource),
        )
        .route(RESOURCE_METADATA, get(protected_resource))
        .route(
            "/.well-known/oauth-authorization-server",
            get(authorization_server),
        )
        .route("/oauth/authorize", get(authorize))
        .route("/oauth/register", post(register))
        .route("/oauth/token", post(token))
        .route("/oauth/revoke", post(revoke))
}

// ------------------------------------------------------------- addresses

fn host_of(origin: &str) -> &str {
    let host = origin.split_once("://").map_or(origin, |(_, h)| h);
    match host.strip_prefix('[') {
        Some(v6) => v6.split(']').next().unwrap_or(v6),
        None => host.split(':').next().unwrap_or(host),
    }
}

fn is_loopback(host: &str) -> bool {
    matches!(host, "localhost" | "127.0.0.1" | "::1")
}

/// The address a client uses for this server: one of the server's own, or
/// another loopback name for it. Anything else gets the first of its own.
fn base(headers: &HeaderMap, allowed: &[String]) -> String {
    let own = crate::mcp::base_url(headers, allowed);
    let Some(host) = headers.get(header::HOST).and_then(|v| v.to_str().ok()) else {
        return own;
    };
    let port = |h: &str| {
        h.rsplit_once(':')
            .map(|(_, p)| p.to_owned())
            .unwrap_or_default()
    };
    let same = allowed.iter().any(|o| {
        o.starts_with("http://")
            && is_loopback(host_of(o))
            && port(host) == port(o.trim_start_matches("http://"))
    });
    if same && is_loopback(host_of(host)) {
        format!("http://{host}")
    } else {
        own
    }
}

/// What a refused request to `/mcp` says, so that clients can find the sign-in.
pub fn challenge(headers: &HeaderMap, allowed: &[String], error: Option<(&str, &str)>) -> String {
    let base = base(headers, allowed);
    let mut out =
        format!("Bearer realm=\"Kanban Craft\", resource_metadata=\"{base}{RESOURCE_METADATA}\"");
    if let Some((code, description)) = error {
        out.push_str(&format!(
            ", error=\"{code}\", error_description=\"{description}\""
        ));
    }
    out
}

/// Whether an approval may be sent to this address: a page of an allowed host
/// (`chatgpt.com`), or a program on the person's own computer.
fn redirect_allowed(uri: &str, hosts: &[String]) -> bool {
    if uri.len() > 1000
        || !uri.bytes().all(|b| b.is_ascii_graphic())
        || uri.contains(['#', '\\', '"', '<', '>'])
    {
        return false;
    }
    let Ok(parsed) = uri.parse::<axum::http::Uri>() else {
        return false;
    };
    let (Some(scheme), Some(authority)) = (parsed.scheme_str(), parsed.authority()) else {
        return false;
    };
    if authority.as_str().contains('@') {
        return false;
    }
    let host = authority.host().trim_matches(['[', ']']);
    match scheme {
        "https" => authority.port().is_none() && hosts.iter().any(|h| h == host),
        "http" => is_loopback(host),
        _ => false,
    }
}

/// Exact, except that a program on this computer picks its port when it starts
/// (RFC 8252 §7.3).
fn same_redirect(registered: &str, asked: &str) -> bool {
    fn without_port(uri: &str) -> Option<(String, String)> {
        let u = uri.parse::<axum::http::Uri>().ok()?;
        let host = u.host()?.trim_matches(['[', ']']).to_owned();
        (u.scheme_str() == Some("http") && is_loopback(&host)).then(|| {
            (
                host,
                u.path_and_query()
                    .map(|p| p.to_string())
                    .unwrap_or_default(),
            )
        })
    }
    registered == asked
        || without_port(registered).is_some_and(|r| without_port(asked).is_some_and(|a| a == r))
}

/// The server a client wants to use (RFC 8707): this one, by its own address or
/// by the one the Secure MCP Tunnel gives it. The secrets handed out open
/// nothing but this server's database either way.
fn resource_allowed(resource: &str, base: &str, allowed: &[String]) -> bool {
    let asked = resource.trim_end_matches('/');
    let asked = asked.strip_suffix(crate::mcp::PATH).unwrap_or(asked);
    if asked == base || allowed.iter().any(|o| o == asked) {
        return true;
    }
    let host = host_of(
        resource
            .split('/')
            .take(3)
            .collect::<Vec<_>>()
            .join("/")
            .as_str(),
    )
    .to_owned();
    resource.starts_with("https://")
        && (host == "chatgpt.com" || host == "openai.com" || host.ends_with(".openai.com"))
        && resource.contains("/tunnel_")
}

// -------------------------------------------------------------- metadata

async fn protected_resource(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let base = base(&headers, &state.settings.allowed_origins);
    Json(json!({
        "resource": format!("{base}{}", crate::mcp::PATH),
        "resource_name": "Kanban Craft",
        "authorization_servers": [base],
        "scopes_supported": scopes_offered(),
        "bearer_methods_supported": ["header"],
    }))
    .into_response()
}

fn scopes_offered() -> Vec<&'static str> {
    std::iter::once("read")
        .chain(SCOPES.iter().copied())
        .collect()
}

/// Answers name their sender only at a public address: a tunnel shows the
/// client another issuer than the one this server knows (RFC 9207).
fn names_issuer(base: &str) -> bool {
    base.starts_with("https://") && !is_loopback(host_of(base))
}

async fn authorization_server(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let allowed = &state.settings.allowed_origins;
    let base = base(&headers, allowed);
    // The page needs an address the web app accepts requests from.
    let page = crate::mcp::base_url(&headers, allowed);
    Json(json!({
        "issuer": base,
        "authorization_endpoint": format!("{page}/oauth/authorize"),
        "token_endpoint": format!("{base}/oauth/token"),
        "registration_endpoint": format!("{base}/oauth/register"),
        "revocation_endpoint": format!("{base}/oauth/revoke"),
        "response_types_supported": ["code"],
        "response_modes_supported": ["query"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "code_challenge_methods_supported": ["S256"],
        "token_endpoint_auth_methods_supported": ["none"],
        "revocation_endpoint_auth_methods_supported": ["none"],
        "authorization_response_iss_parameter_supported": names_issuer(&base),
        "scopes_supported": scopes_offered(),
    }))
    .into_response()
}

// ------------------------------------------------ registration and tokens

/// An error in the form OAuth clients understand (RFC 6749 §5.2, RFC 7591).
struct OauthError(StatusCode, &'static str, &'static str);

impl IntoResponse for OauthError {
    fn into_response(self) -> Response {
        no_store((
            self.0,
            Json(json!({ "error": self.1, "error_description": self.2 })),
        ))
    }
}

impl From<StoreError> for OauthError {
    fn from(e: StoreError) -> Self {
        tracing::error!(error = %e, "OAuth storage error");
        OauthError(
            StatusCode::INTERNAL_SERVER_ERROR,
            "server_error",
            "The server couldn't do this. Try again.",
        )
    }
}

fn no_store(res: impl IntoResponse) -> Response {
    let mut res = res.into_response();
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res
}

/// Refuses an address that asks too often.
struct Limited<const PER_MINUTE: u32>;

impl<const PER_MINUTE: u32> FromRequestParts<AppState> for Limited<PER_MINUTE> {
    type Rejection = OauthError;
    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let key = format!("oauth{}:{}", parts.uri.path(), client_ip_from_parts(parts));
        if state
            .limiter
            .check(&key, PER_MINUTE, Duration::from_secs(60))
        {
            Ok(Self)
        } else {
            Err(OauthError(
                StatusCode::TOO_MANY_REQUESTS,
                "temporarily_unavailable",
                "Too many requests. Wait a minute.",
            ))
        }
    }
}

#[derive(Deserialize)]
struct RegisterBody {
    #[serde(default)]
    client_name: Option<String>,
    #[serde(default)]
    redirect_uris: Vec<String>,
}

async fn register(
    State(state): State<AppState>,
    _: Limited<10>,
    Json(body): Json<RegisterBody>,
) -> Result<Response, OauthError> {
    let refused = OauthError(
        StatusCode::BAD_REQUEST,
        "invalid_redirect_uri",
        "Only ChatGPT and programs on the person's own computer can connect here.",
    );
    let uris = body.redirect_uris;
    if uris.is_empty()
        || uris.len() > 10
        || !uris
            .iter()
            .all(|u| redirect_allowed(u, &state.settings.oauth_hosts))
    {
        return Err(refused);
    }
    let name: String = body
        .client_name
        .unwrap_or_default()
        .chars()
        .filter(|c| !c.is_control())
        .take(80)
        .collect();
    let name = match name.trim() {
        "" => "AI client",
        n => n,
    };
    let client = match state.db.create_oauth_client(name, &uris).await {
        Err(StoreError::Conflict(_)) => {
            return Err(OauthError(
                StatusCode::SERVICE_UNAVAILABLE,
                "temporarily_unavailable",
                "Too many clients registered without connecting. Try again tomorrow.",
            ))
        }
        other => other?,
    };
    tracing::info!(client = %client.id, "OAuth client registered");
    Ok(no_store((
        StatusCode::CREATED,
        Json(json!({
            "client_id": client.id,
            "client_name": client.name,
            "redirect_uris": client.redirect_uris,
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
            "token_endpoint_auth_method": "none",
        })),
    )))
}

#[derive(Deserialize)]
struct TokenBody {
    grant_type: Option<String>,
    client_id: Option<String>,
    code: Option<String>,
    redirect_uri: Option<String>,
    code_verifier: Option<String>,
    refresh_token: Option<String>,
    resource: Option<String>,
}

fn known_client(id: Option<&str>) -> Result<Uuid, OauthError> {
    id.and_then(|v| v.parse().ok()).ok_or(OauthError(
        StatusCode::BAD_REQUEST,
        "invalid_client",
        "Unknown client. Connect again.",
    ))
}

async fn token(
    State(state): State<AppState>,
    _: Limited<120>,
    headers: HeaderMap,
    Form(body): Form<TokenBody>,
) -> Result<Response, OauthError> {
    let client_id = known_client(body.client_id.as_deref())?;
    let allowed = &state.settings.allowed_origins;
    if body
        .resource
        .as_deref()
        .is_some_and(|r| !resource_allowed(r, &base(&headers, allowed), allowed))
    {
        return Err(OauthError(
            StatusCode::BAD_REQUEST,
            "invalid_target",
            "This server doesn't serve that resource.",
        ));
    }
    let access = format!("{ACCESS_MARK}{}", session::new_token());
    let refresh = format!("{REFRESH_MARK}{}", session::new_token());
    let (access_hash, refresh_hash) = (session::hash_token(&access), session::hash_token(&refresh));
    let new = NewSecrets {
        access: &access_hash,
        refresh: &refresh_hash,
    };
    let missing = OauthError(
        StatusCode::BAD_REQUEST,
        "invalid_request",
        "Something is missing from the request.",
    );
    let grant: Option<Grant> = match body.grant_type.as_deref() {
        Some("authorization_code") => {
            let (Some(code), Some(redirect), Some(verifier)) =
                (&body.code, &body.redirect_uri, &body.code_verifier)
            else {
                return Err(missing);
            };
            let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
            state
                .db
                .exchange_oauth_code(
                    &session::hash_token(code),
                    client_id,
                    redirect,
                    &challenge,
                    new,
                )
                .await?
        }
        Some("refresh_token") => {
            let Some(secret) = &body.refresh_token else {
                return Err(missing);
            };
            state
                .db
                .refresh_oauth(&session::hash_token(secret), client_id, new)
                .await?
        }
        _ => {
            return Err(OauthError(
                StatusCode::BAD_REQUEST,
                "unsupported_grant_type",
                "Use authorization_code or refresh_token.",
            ))
        }
    };
    let Some(grant) = grant else {
        return Err(OauthError(
            StatusCode::BAD_REQUEST,
            "invalid_grant",
            "This approval is no longer valid. Connect again.",
        ));
    };
    tracing::info!(token = %grant.token_id, grant = body.grant_type, "OAuth secrets issued");
    let scope: Vec<&str> = std::iter::once("read")
        .chain(grant.scopes.iter().map(String::as_str))
        .collect();
    Ok(no_store(Json(json!({
        "access_token": access,
        "token_type": "Bearer",
        "expires_in": ACCESS_LIFETIME.whole_seconds(),
        "refresh_token": refresh,
        "scope": scope.join(" "),
    }))))
}

#[derive(Deserialize)]
struct RevokeBody {
    token: String,
    client_id: Option<String>,
}

async fn revoke(
    State(state): State<AppState>,
    _: Limited<60>,
    Form(body): Form<RevokeBody>,
) -> Result<Response, OauthError> {
    let client_id = known_client(body.client_id.as_deref())?;
    if let Some((user, name)) = state
        .db
        .revoke_oauth(&session::hash_token(&body.token), client_id)
        .await?
    {
        // The app gave it up itself, so nobody at a browser did it.
        let mut event = NewEvent::own("app_disconnected", user).with(json!({ "name": name }));
        event.actor = None;
        crate::auth::note(&state, event).await;
    }
    // Also when it was unknown: the client has nothing left to do (RFC 7009).
    Ok(no_store(Json(json!({}))))
}

// ---------------------------------------------------------------- approval

/// The browser arrives here; the web app takes over (it signs the person in
/// first when needed, and keeps the address).
async fn authorize(RawQuery(query): RawQuery) -> Response {
    let to = format!("/#/authorize?{}", query.unwrap_or_default());
    match HeaderValue::from_str(&to) {
        Ok(to) => no_store((StatusCode::SEE_OTHER, [(header::LOCATION, to)])),
        Err(_) => StatusCode::BAD_REQUEST.into_response(),
    }
}

/// What the client asked for in the address of the approval page.
#[derive(Deserialize)]
pub struct Asked {
    client_id: String,
    redirect_uri: String,
    response_type: String,
    #[serde(default)]
    code_challenge: String,
    #[serde(default)]
    code_challenge_method: String,
    #[serde(default)]
    scope: String,
    #[serde(default)]
    state: Option<String>,
    #[serde(default)]
    resource: Option<String>,
}

/// Checks a request before the person sees it, and again before anything is
/// granted. Problems are shown on the page: an unchecked address gets nothing.
async fn check(
    state: &AppState,
    headers: &HeaderMap,
    asked: &Asked,
) -> Result<OauthClient, ApiError> {
    let bad = |code| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, code);
    if !state.settings.mcp {
        return Err(ApiError::not_found());
    }
    let id: Uuid = asked
        .client_id
        .parse()
        .map_err(|_| bad("oauth_unknown_client"))?;
    let client = state
        .db
        .oauth_client(id)
        .await?
        .ok_or(bad("oauth_unknown_client"))?;
    if !redirect_allowed(&asked.redirect_uri, &state.settings.oauth_hosts)
        || !client
            .redirect_uris
            .iter()
            .any(|u| same_redirect(u, &asked.redirect_uri))
    {
        return Err(bad("oauth_bad_redirect"));
    }
    let allowed = &state.settings.allowed_origins;
    let challenge_ok = asked.code_challenge.len() == 43
        && asked
            .code_challenge
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if asked.response_type != "code"
        || asked.code_challenge_method != "S256"
        || !challenge_ok
        || asked.state.as_ref().is_some_and(|s| s.len() > 4000)
        || asked
            .resource
            .as_deref()
            .is_some_and(|r| !resource_allowed(r, &base(headers, allowed), allowed))
    {
        return Err(bad("oauth_bad_request"));
    }
    Ok(client)
}

/// `POST /api/oauth/review`: who is asking, for the approval page.
pub async fn review(
    State(state): State<AppState>,
    AuthUser(_): AuthUser,
    headers: HeaderMap,
    Json(asked): Json<Asked>,
) -> Result<Response, ApiError> {
    let client = check(&state, &headers, &asked).await?;
    let local = asked.redirect_uri.starts_with("http://");
    let host = host_of(asked.redirect_uri.split('/').nth(2).unwrap_or("")).to_owned();
    let wanted: Vec<&str> = asked
        .scope
        .split_whitespace()
        .filter(|s| SCOPES.contains(s))
        .collect();
    Ok(Json(json!({
        "app": client.name,
        "sends_to": host,
        "local": local,
        // A client that asks for nothing in particular leaves it to the person.
        "wanted": if wanted.is_empty() { SCOPES.to_vec() } else { wanted },
        "scopes": SCOPES,
    }))
    .into_response())
}

#[derive(Deserialize)]
pub struct Decision {
    request: Asked,
    approve: bool,
    #[serde(default)]
    name: String,
    #[serde(default)]
    scopes: Vec<String>,
    #[serde(default)]
    workspace_ids: Option<Vec<Uuid>>,
    #[serde(default)]
    expires_in_days: Option<i64>,
}

fn encoded(value: &str) -> String {
    value
        .bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
                char::from(b).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}

/// `POST /api/oauth/decision`: the person's answer; returns where to go next.
pub async fn decide(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    headers: HeaderMap,
    Json(body): Json<Decision>,
) -> Result<Json<Value>, ApiError> {
    let asked = &body.request;
    let client = check(&state, &headers, asked).await?;
    let mut answer: Vec<(&str, String)> = Vec::new();
    if body.approve {
        if !state.limiter.check(
            &format!("token-create:{}", user.id),
            30,
            Duration::from_secs(3600),
        ) {
            return Err(ApiError::new(StatusCode::TOO_MANY_REQUESTS, "rate_limited"));
        }
        let name = validation::token_name(&body.name)?;
        let chosen = crate::tokens::choices(
            &state,
            user.id,
            body.scopes,
            body.workspace_ids,
            body.expires_in_days,
        )
        .await?;
        let code = session::new_token();
        state
            .db
            .create_oauth_code(NewCode {
                code_hash: &session::hash_token(&code),
                client_id: client.id,
                user_id: user.id,
                redirect_uri: &asked.redirect_uri,
                code_challenge: &asked.code_challenge,
                name: &name,
                scopes: &chosen.scopes,
                workspace_ids: chosen.workspace_ids.as_deref(),
                token_expires_at: chosen.expires_at,
            })
            .await?;
        tracing::info!(user_id = %user.id, client = %client.id, "OAuth connection approved");
        crate::auth::note(
            &state,
            NewEvent::own("app_connected", user.id)
                .with(json!({ "name": name, "scopes": chosen.scopes })),
        )
        .await;
        answer.push(("code", code));
    } else {
        answer.push(("error", "access_denied".into()));
        answer.push((
            "error_description",
            "The person said no in Kanban Craft.".into(),
        ));
    }
    if let Some(s) = &asked.state {
        answer.push(("state", s.clone()));
    }
    let base = base(&headers, &state.settings.allowed_origins);
    if names_issuer(&base) {
        answer.push(("iss", base));
    }
    let query = answer
        .iter()
        .map(|(k, v)| format!("{k}={}", encoded(v)))
        .collect::<Vec<_>>()
        .join("&");
    let mark = if asked.redirect_uri.contains('?') {
        '&'
    } else {
        '?'
    };
    Ok(Json(
        json!({ "redirect": format!("{}{mark}{query}", asked.redirect_uri) }),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with_host(host: &str) -> HeaderMap {
        let mut h = HeaderMap::new();
        h.insert(header::HOST, host.parse().unwrap());
        h
    }

    #[test]
    fn answers_only_go_to_chatgpt_or_this_computer() {
        let hosts = vec!["chatgpt.com".to_owned()];
        for good in [
            "https://chatgpt.com/connector/oauth/abc_123",
            "https://chatgpt.com/connector_platform_oauth_redirect",
            "http://127.0.0.1:49152/callback",
            "http://localhost:1455/callback?x=1",
            "http://[::1]:9/cb",
        ] {
            assert!(redirect_allowed(good, &hosts), "{good}");
        }
        for bad in [
            "https://evil.example/cb",
            "https://chatgpt.com.evil.example/cb",
            "https://chatgpt.com@evil.example/cb",
            "https://chatgpt.com:444/cb",
            "http://chatgpt.com/connector",
            "http://192.168.1.5/cb",
            "http://localhost.evil.example/cb",
            "javascript:alert(1)",
            "myapp://callback",
            "https://chatgpt.com/cb#x",
            "https://chatgpt.com\\@evil.example/",
            "/relative",
            "",
        ] {
            assert!(!redirect_allowed(bad, &hosts), "{bad}");
        }
    }

    #[test]
    fn only_the_port_of_a_local_program_may_change() {
        assert!(same_redirect(
            "http://127.0.0.1:1/callback",
            "http://127.0.0.1:2/callback"
        ));
        assert!(!same_redirect(
            "http://127.0.0.1:1/callback",
            "http://127.0.0.1:1/other"
        ));
        assert!(!same_redirect(
            "https://chatgpt.com/connector/oauth/a",
            "https://chatgpt.com/connector/oauth/b"
        ));
    }

    #[test]
    fn resources_are_this_server_or_its_tunnel() {
        let own = vec!["http://localhost:8787".to_owned()];
        let base = "http://127.0.0.1:8787";
        for good in [
            "http://localhost:8787/mcp",
            "http://localhost:8787/",
            "http://127.0.0.1:8787/mcp",
            "https://api.openai.com/v1/mcp/tunnel_0123456789abcdef0123456789abcdef",
        ] {
            assert!(resource_allowed(good, base, &own), "{good}");
        }
        for bad in [
            "https://other.example/mcp",
            "https://openai.com.evil.example/v1/mcp/tunnel_1",
            "http://api.openai.com/v1/mcp/tunnel_1",
            "https://api.openai.com/v1/responses",
        ] {
            assert!(!resource_allowed(bad, base, &own), "{bad}");
        }
    }

    #[test]
    fn loopback_names_of_this_server_are_kept() {
        let own = vec!["http://localhost:8787".to_owned()];
        assert_eq!(
            base(&with_host("127.0.0.1:8787"), &own),
            "http://127.0.0.1:8787"
        );
        assert_eq!(
            base(&with_host("localhost:8787"), &own),
            "http://localhost:8787"
        );
        assert_eq!(
            base(&with_host("127.0.0.1:9"), &own),
            "http://localhost:8787"
        );
        assert_eq!(
            base(&with_host("evil.example"), &own),
            "http://localhost:8787"
        );
        let public = vec!["https://boards.example".to_owned()];
        assert_eq!(
            base(&with_host("boards.example"), &public),
            "https://boards.example"
        );
        assert!(names_issuer("https://boards.example"));
        assert!(!names_issuer("http://localhost:8787"));
    }
}
