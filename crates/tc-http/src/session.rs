//! Opaque server-side sessions (ADR-0007) and Argon2id password hashing.
//!
//! The browser holds a random 256-bit token in an HttpOnly cookie; the database
//! stores only its SHA-256. Tokens never appear in response bodies or logs.

use crate::{ApiError, AppState};
use argon2::password_hash::{
    rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString,
};
use argon2::Argon2;
use axum::extract::FromRequestParts;
use axum::http::{header, request::Parts, HeaderMap, HeaderValue};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand::RngCore;
use sha2::{Digest, Sha256};
use std::sync::{Arc, Mutex, OnceLock};
use tc_store::identity::User;
use uuid::Uuid;

pub const COOKIE_SECURE: &str = "__Host-tc_session";
pub const COOKIE_DEV: &str = "tc_session";

pub fn cookie_name(secure: bool) -> &'static str {
    if secure {
        COOKIE_SECURE
    } else {
        COOKIE_DEV
    }
}

pub fn new_token() -> String {
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn hash_token(token: &str) -> [u8; 32] {
    Sha256::digest(token.as_bytes()).into()
}

pub fn session_cookie(state: &AppState, token: &str) -> HeaderValue {
    let s = &state.settings;
    let secure = if s.cookie_secure { "; Secure" } else { "" };
    let value = format!(
        "{}={}; Path=/; HttpOnly; SameSite=Lax; Max-Age={}{}",
        cookie_name(s.cookie_secure),
        token,
        s.session_absolute.as_secs(),
        secure
    );
    HeaderValue::from_str(&value).expect("cookie value is ascii")
}

pub fn clear_cookie(state: &AppState) -> HeaderValue {
    let secure = if state.settings.cookie_secure {
        "; Secure"
    } else {
        ""
    };
    let value = format!(
        "{}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0{}",
        cookie_name(state.settings.cookie_secure),
        secure
    );
    HeaderValue::from_str(&value).expect("cookie value is ascii")
}

pub fn token_from_headers(headers: &HeaderMap, secure: bool) -> Option<String> {
    let name = cookie_name(secure);
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find(|(k, _)| *k == name)
        .map(|(_, v)| v.to_string())
        .filter(|v| {
            v.len() == 43
                && v.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        })
}

/// A changed board, and the card when the change stayed within one.
type Touched = (Uuid, Option<Uuid>);

/// Marks a request the server itself makes for a person's AI client (the MCP
/// endpoint, after checking its token). Request extensions can't be set from
/// the network, so this never comes from outside.
#[derive(Clone)]
pub struct Agent {
    pub user: User,
    /// The only workspaces its token may touch; `None` = all of the person's.
    pub workspaces: Option<Arc<[Uuid]>>,
    /// Boards and cards changed so far, announced together when a tool ends.
    touched: Arc<Mutex<Vec<Touched>>>,
}

impl Agent {
    pub fn new(user: User, workspaces: Option<Arc<[Uuid]>>) -> Self {
        Self {
            user,
            workspaces,
            touched: Arc::default(),
        }
    }

    /// Remembers a change; `card` when it stayed within one card.
    pub fn touch(&self, board: Uuid, card: Option<Uuid>) {
        let mut touched = self.touched.lock().expect("touched lock");
        if !touched.contains(&(board, card)) {
            touched.push((board, card));
        }
    }

    /// The boards changed since the last call, each with what changed on it.
    pub fn take_touched(&self) -> Vec<(Uuid, Vec<Option<Uuid>>)> {
        let mut out: Vec<(Uuid, Vec<Option<Uuid>>)> = Vec::new();
        for (board, card) in std::mem::take(&mut *self.touched.lock().expect("touched lock")) {
            match out.iter_mut().find(|(b, _)| *b == board) {
                Some((_, cards)) => cards.push(card),
                None => out.push((board, vec![card])),
            }
        }
        out
    }

    pub fn allows(&self, workspace: Uuid) -> bool {
        self.workspaces
            .as_ref()
            .is_none_or(|ids| ids.contains(&workspace))
    }

    /// Whether a request path stays inside the token's workspaces. Everything
    /// about the account itself (tokens, sign-in, administration) is closed.
    fn allows_path(&self, path: &str) -> bool {
        match path.strip_prefix("/workspaces/") {
            // Both list only what is in its workspaces.
            None => matches!(path, "/workspaces" | "/my-work" | "/search"),
            Some(rest) => rest
                .split('/')
                .next()
                .and_then(|id| id.parse().ok())
                .is_some_and(|id| self.allows(id)),
        }
    }
}

/// The signed-in user, resolved from the session cookie (401 otherwise), or the
/// person an [`Agent`] request is made for.
pub struct AuthUser(pub User);

/// A person at a browser, and which of their sessions this is. For what only
/// they themselves may do: an [`Agent`] is never one.
pub struct AtBrowser {
    pub user: User,
    pub session: Uuid,
}

async fn from_cookie(headers: &HeaderMap, state: &AppState) -> Result<(User, Uuid), ApiError> {
    let token = token_from_headers(headers, state.settings.cookie_secure)
        .ok_or_else(ApiError::unauthorized)?;
    let idle =
        time::Duration::try_from(state.settings.session_idle).unwrap_or(time::Duration::days(14));
    state
        .db
        .user_for_session(&hash_token(&token), idle)
        .await?
        .ok_or_else(ApiError::unauthorized)
}

impl FromRequestParts<AppState> for AtBrowser {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        if parts.extensions.get::<Agent>().is_some() {
            return Err(ApiError::not_found());
        }
        let (user, session) = from_cookie(&parts.headers, state).await?;
        Ok(AtBrowser { user, session })
    }
}

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        if let Some(agent) = parts.extensions.get::<Agent>() {
            // Outside the token's workspaces nothing exists.
            return if agent.allows_path(parts.uri.path()) {
                Ok(AuthUser(agent.user.clone()))
            } else {
                Err(ApiError::not_found())
            };
        }
        Ok(AuthUser(from_cookie(&parts.headers, state).await?.0))
    }
}

fn argon2() -> Argon2<'static> {
    // Argon2id, 19 MiB memory, 2 iterations, 1 lane (OWASP recommended baseline).
    Argon2::default()
}

pub async fn hash_password(password: String) -> Result<String, ApiError> {
    tokio::task::spawn_blocking(move || {
        let salt = SaltString::generate(&mut OsRng);
        argon2()
            .hash_password(password.as_bytes(), &salt)
            .map(|h| h.to_string())
    })
    .await
    .map_err(|_| ApiError::internal())?
    .map_err(|_| ApiError::internal())
}

/// Verifies a password. With no stored hash (unknown account) a dummy hash is
/// checked so response time does not reveal whether the account exists.
pub async fn verify_password(password: String, stored: Option<String>) -> bool {
    tokio::task::spawn_blocking(move || {
        let dummy = dummy_hash();
        let hash_str = stored.as_deref().unwrap_or(dummy);
        let Ok(parsed) = PasswordHash::new(hash_str) else {
            return false;
        };
        let ok = argon2()
            .verify_password(password.as_bytes(), &parsed)
            .is_ok();
        ok && stored.is_some()
    })
    .await
    .unwrap_or(false)
}

fn dummy_hash() -> &'static str {
    static DUMMY: OnceLock<String> = OnceLock::new();
    DUMMY.get_or_init(|| {
        let salt = SaltString::generate(&mut OsRng);
        argon2()
            .hash_password(new_token().as_bytes(), &salt)
            .expect("argon2")
            .to_string()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_are_random_and_cookie_safe() {
        let a = new_token();
        let b = new_token();
        assert_ne!(a, b);
        assert_eq!(a.len(), 43);
        let mut h = HeaderMap::new();
        h.insert(
            header::COOKIE,
            HeaderValue::from_str(&format!("theme=dark; tc_session={a}")).unwrap(),
        );
        assert_eq!(token_from_headers(&h, false).as_deref(), Some(a.as_str()));
        assert_eq!(token_from_headers(&h, true), None);
        h.insert(header::COOKIE, HeaderValue::from_static("tc_session=short"));
        assert_eq!(token_from_headers(&h, false), None);
    }

    fn somebody() -> User {
        User {
            id: Uuid::now_v7(),
            email: "a@example.com".into(),
            display_name: "A".into(),
            is_instance_admin: false,
            locale: "en".into(),
            avatar_color: None,
            avatar_initials: None,
            format_locale: None,
            time_zone: None,
        }
    }

    #[test]
    fn agents_reach_their_workspaces_and_nothing_about_the_account() {
        let user = somebody();
        let (mine, other) = (Uuid::now_v7(), Uuid::now_v7());
        let limited = Agent::new(user.clone(), Some(Arc::from([mine])));
        let free = Agent::new(user, None);
        for path in ["/workspaces", "/my-work"] {
            assert!(limited.allows_path(path) && free.allows_path(path));
        }
        assert!(limited.allows_path(&format!("/workspaces/{mine}/boards")));
        assert!(!limited.allows_path(&format!("/workspaces/{other}/boards")));
        assert!(free.allows_path(&format!("/workspaces/{other}/boards")));
        assert!(limited.allows_path("/search") && free.allows_path("/search"));
        for path in [
            "/me",
            "/me/tokens",
            "/me/password",
            "/me/sessions",
            "/me/deletion",
            "/me/security-events",
            "/admin/registration",
            "/admin/security-events",
            "/ws",
            "/notifications",
            "/me/approvals",
            "/me/handoffs/x",
            "/workspaces/x",
        ] {
            assert!(
                !limited.allows_path(path) && !free.allows_path(path),
                "{path}"
            );
        }
    }

    #[test]
    fn changes_are_announced_once_per_board() {
        let agent = Agent::new(somebody(), None);
        let (b1, b2, c) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
        agent.touch(b1, Some(c));
        agent.clone().touch(b1, Some(c));
        agent.touch(b2, None);
        agent.touch(b1, None);
        assert_eq!(
            agent.take_touched(),
            vec![(b1, vec![Some(c), None]), (b2, vec![None])]
        );
        assert!(agent.take_touched().is_empty());
    }

    #[tokio::test]
    async fn argon2id_round_trip() {
        let hash = hash_password("correct horse battery".into()).await.unwrap();
        assert!(hash.starts_with("$argon2id$"));
        assert!(verify_password("correct horse battery".into(), Some(hash.clone())).await);
        assert!(!verify_password("wrong password!!".into(), Some(hash)).await);
        assert!(!verify_password("anything at all".into(), None).await);
    }
}
