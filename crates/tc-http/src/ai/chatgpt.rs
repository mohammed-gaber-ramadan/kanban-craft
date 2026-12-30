//! "Sign in with ChatGPT" with plan usage, as OpenAI documents it for open-source
//! apps on one's own computer: https://developers.openai.com/siwc. Read on
//! 2026-12-28; ADR-0041 lists what was taken from where.
//!
//! A public client: no client secret, no API key, and none of another program's
//! credentials.

use super::events::Events;
use super::net::{self, Unreachable, Url};
use super::provider::{Ask, Model, Personal, Provider, Said, Secret, Stop, MAX_ANSWER};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use http::Method;
use ring::signature::{RsaPublicKeyComponents, RSA_PKCS1_2048_8192_SHA256};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use time::OffsetDateTime;

pub const ID: &str = "chatgpt_plan";
/// What a first registration calls itself; never the client that is kept.
const REGISTER: &str = "dynamic_agent_client";
const NAME: &str = "Kanban Craft";
pub const PLAN_SCOPE: &str = "chatgpt.tokens.use.direct";
/// Who it is, renewing it, and using the plan. Nothing else is asked for.
const SCOPES: &str =
    "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const RESOURCE: &str = "https://api.openai.com/v1";

const FORM: &str = "application/x-www-form-urlencoded";
const JSON: &str = "application/json";
const ANSWER: Duration = Duration::from_secs(30);
/// A model may think for a while before the first word.
const SILENCE: Duration = Duration::from_secs(120);
const MAX_JSON: usize = 1024 * 1024;

/// The provider's addresses. Only a stand-in on this computer replaces them.
#[derive(Debug, Clone)]
pub struct Service {
    pub issuer: String,
    authorize: String,
    token: Url,
    revoke: Url,
    keys: Url,
    models: Url,
    responses: Url,
    pub stand_in: bool,
}

impl Service {
    pub fn openai() -> Self {
        Self::at("https://auth.openai.com", "https://api.openai.com", false)
            .expect("fixed addresses are valid")
    }

    /// A stand-in for tests: `http://127.0.0.1:<port>`, nothing else.
    pub fn stand_in(base: &str) -> Option<Self> {
        let base = base.trim_end_matches('/');
        base.strip_prefix("http://127.0.0.1:")
            .filter(|port| port.parse::<u16>().is_ok_and(|p| p > 0))?;
        Self::at(base, base, true)
    }

    fn at(auth: &str, api: &str, stand_in: bool) -> Option<Self> {
        let url = |base: &str, path: &str| Url::parse(&format!("{base}{path}"));
        Some(Self {
            issuer: auth.to_owned(),
            authorize: format!("{auth}/api/accounts/authorize"),
            token: url(auth, "/api/accounts/oauth/token")?,
            revoke: url(auth, "/api/accounts/oauth/revoke")?,
            keys: url(auth, "/.well-known/jwks.json")?,
            models: url(api, "/v1/models")?,
            responses: url(api, "/v1/responses")?,
            stand_in,
        })
    }
}

/// What is sealed for one connection.
#[derive(Clone, Serialize, Deserialize)]
pub struct Tokens {
    pub access: String,
    pub refresh: String,
    /// Unix seconds.
    pub expires_at: i64,
    pub scopes: Vec<String>,
    pub issuer: String,
    pub subject: String,
    pub email: Option<String>,
}

impl Tokens {
    pub fn may_use_plan(&self) -> bool {
        self.scopes.iter().any(|s| s == PLAN_SCOPE)
    }

    /// Good for a request that starts now and takes a while.
    pub fn fresh(&self) -> bool {
        self.expires_at > OffsetDateTime::now_utc().unix_timestamp() + 120
    }
}

pub struct Start<'a> {
    pub host_id: &'a str,
    /// Issued earlier for this account, if it was connected before.
    pub client_id: Option<&'a str>,
    pub redirect_uri: &'a str,
    pub state: &'a str,
    pub nonce: &'a str,
    pub verifier: &'a str,
    /// The person said no to the plan before and wants to be asked again.
    pub ask_again: bool,
}

/// Why nothing was connected, in a form that can be shown and written down: a
/// category of ours, and the name of the check that failed or the provider's own
/// error code. Never a token, an address, a name or a text of the provider.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Problem {
    pub code: &'static str,
    pub detail: String,
}

impl Problem {
    pub fn new(code: &'static str, detail: &str) -> Self {
        // An error code looks like one; anything else isn't repeated.
        let plain = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit() || b"_.-".contains(&b);
        let named = !detail.is_empty() && detail.len() <= 60 && detail.bytes().all(plain);
        Self {
            code,
            detail: if named { detail } else { "unnamed" }.into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TokenError {
    /// The provider says this sign-in is over.
    Over,
    Unreachable,
    Invalid(Problem),
}

pub struct ChatGpt {
    service: Service,
    keys: Mutex<Option<(Instant, Value)>>,
}

fn encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn form(pairs: &[(&str, &str)]) -> String {
    pairs
        .iter()
        .map(|(k, v)| format!("{}={}", encode(k), encode(v)))
        .collect::<Vec<_>>()
        .join("&")
}

/// The provider's own code for what went wrong, wherever it put it.
fn error_code(v: &Value) -> &str {
    v["error"]["code"]
        .as_str()
        .or_else(|| v["error"].as_str())
        .or_else(|| v["response"]["error"]["code"].as_str())
        .or_else(|| v["code"].as_str())
        .unwrap_or("")
}

fn stop_for(status: u16, code: &str) -> Stop {
    match code.strip_prefix("subscription_sharing_").unwrap_or(code) {
        "usage_limit_exceeded" => Stop::UsageLimit,
        "usage_unavailable" | "user_unavailable" => Stop::UsageUnavailable,
        "user_not_eligible" => Stop::NotEligible,
        "unsupported_capability" | "route_not_supported" => Stop::Unsupported,
        "invalid_user" => Stop::SignInAgain,
        "chatpass_v2_scope_not_authorized" | "chatpass_v2_invalid_authorization_context" => {
            Stop::NoPermission
        }
        _ => match status {
            401 => Stop::SignInAgain,
            403 => Stop::NotEligible,
            429 => Stop::UsageLimit,
            503 => Stop::UsageUnavailable,
            _ => Stop::Refused,
        },
    }
}

impl ChatGpt {
    pub fn new(service: Service) -> Self {
        Self {
            service,
            keys: Mutex::new(None),
        }
    }

    pub fn service(&self) -> &Service {
        &self.service
    }

    /// Where the person's browser goes to sign in at OpenAI.
    pub fn authorize_url(&self, s: &Start<'_>) -> String {
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(s.verifier.as_bytes()));
        let mut pairs = vec![
            ("client_id", s.client_id.unwrap_or(REGISTER)),
            ("ext_agent_host_id", s.host_id),
            ("response_type", "code"),
            ("redirect_uri", s.redirect_uri),
            ("scope", SCOPES),
            ("resource", RESOURCE),
            ("state", s.state),
            ("nonce", s.nonce),
            ("code_challenge_method", "S256"),
            ("code_challenge", &challenge),
        ];
        if s.client_id.is_none() {
            pairs.push(("agent_name_hint", NAME));
        } else if s.ask_again {
            pairs.push(("prompt", "consent"));
        }
        format!("{}?{}", self.service.authorize, form(&pairs))
    }

    async fn post_form(
        &self,
        url: &Url,
        pairs: &[(&str, &str)],
    ) -> Result<(u16, Value), Unreachable> {
        let call = async {
            let mut r = net::send(Method::POST, url, FORM, None, form(pairs)).await?;
            let body = r.all(MAX_JSON).await?;
            Ok((
                r.status(),
                serde_json::from_slice(&body).unwrap_or(Value::Null),
            ))
        };
        tokio::time::timeout(ANSWER, call)
            .await
            .unwrap_or(Err(Unreachable))
    }

    fn token_error(status: u16, body: &Value) -> TokenError {
        match error_code(body) {
            "invalid_grant"
            | "invalid_refresh_token"
            | "token_expired"
            | "refresh_token_expired"
            | "refresh_token_invalidated"
            | "refresh_token_reused" => TokenError::Over,
            _ if status >= 500 || status == 429 => TokenError::Unreachable,
            code => {
                let p = Problem::new("ai_token_refused", code);
                tracing::warn!(status, code = p.detail, "the token was refused");
                TokenError::Invalid(p)
            }
        }
    }

    /// Exchanges the code, and believes the answer only after checking who
    /// signed it, for whom, and that it answers this very attempt.
    pub async fn exchange(
        &self,
        client_id: &str,
        code: &str,
        verifier: &str,
        redirect_uri: &str,
        nonce: &str,
    ) -> Result<Tokens, TokenError> {
        let (status, body) = self
            .post_form(
                &self.service.token,
                &[
                    ("grant_type", "authorization_code"),
                    ("client_id", client_id),
                    ("code", code),
                    ("code_verifier", verifier),
                    ("redirect_uri", redirect_uri),
                    ("resource", RESOURCE),
                ],
            )
            .await
            .map_err(|_| TokenError::Unreachable)?;
        if status != 200 {
            return Err(Self::token_error(status, &body));
        }
        let token = body["id_token"].as_str().unwrap_or("");
        let id = match self.identity(token, client_id, nonce).await {
            Ok(id) => id,
            Err(e) => {
                // Nobody will use this sign-in, so nobody should be able to.
                if let Some(refresh) = body["refresh_token"].as_str() {
                    let end = self.revoke(client_id, refresh);
                    let _ = tokio::time::timeout(Duration::from_secs(5), end).await;
                }
                return Err(e);
            }
        };
        Self::read_tokens(&body, |t| {
            t.issuer = self.service.issuer.clone();
            t.subject = id.0;
            t.email = id.1;
        })
    }

    fn read_tokens(body: &Value, who: impl FnOnce(&mut Tokens)) -> Result<Tokens, TokenError> {
        let text = |k: &str| {
            body[k]
                .as_str()
                .filter(|s| !s.is_empty() && s.len() < 20_000)
        };
        let missing = |what| TokenError::Invalid(Problem::new("ai_answer_incomplete", what));
        let access = text("access_token").ok_or_else(|| missing("access_token"))?;
        let refresh = text("refresh_token").ok_or_else(|| missing("refresh_token"))?;
        if !text("token_type").is_none_or(|t| t.eq_ignore_ascii_case("bearer")) {
            return Err(missing("token_type"));
        }
        let seconds = body["expires_in"].as_i64().unwrap_or(0).clamp(0, 86_400);
        let mut tokens = Tokens {
            access: access.into(),
            refresh: refresh.into(),
            expires_at: OffsetDateTime::now_utc().unix_timestamp() + seconds,
            scopes: text("scope")
                .unwrap_or("")
                .split_whitespace()
                .map(str::to_owned)
                .collect(),
            issuer: String::new(),
            subject: String::new(),
            email: None,
        };
        who(&mut tokens);
        Ok(tokens)
    }

    /// New tokens for old ones. The old refresh token is used up by this.
    pub async fn renew(&self, client_id: &str, old: &Tokens) -> Result<Tokens, TokenError> {
        let (status, body) = self
            .post_form(
                &self.service.token,
                &[
                    ("grant_type", "refresh_token"),
                    ("client_id", client_id),
                    ("refresh_token", &old.refresh),
                    ("resource", RESOURCE),
                ],
            )
            .await
            .map_err(|_| TokenError::Unreachable)?;
        if status != 200 {
            return Err(Self::token_error(status, &body));
        }
        Self::read_tokens(&body, |t| {
            // Left out means as before.
            if t.scopes.is_empty() {
                t.scopes = old.scopes.clone();
            }
            t.issuer = old.issuer.clone();
            t.subject = old.subject.clone();
            t.email = old.email.clone();
        })
    }

    /// Ends the sign-in at the provider. `false`: it couldn't be confirmed.
    pub async fn revoke(&self, client_id: &str, refresh: &str) -> bool {
        for pause in [0, 500, 1500] {
            tokio::time::sleep(Duration::from_millis(pause)).await;
            let r = self
                .post_form(
                    &self.service.revoke,
                    &[
                        ("token", refresh),
                        ("token_type_hint", "refresh_token"),
                        ("client_id", client_id),
                    ],
                )
                .await;
            match r {
                Ok((200, _)) => return true,
                Ok((status, _)) if status < 500 => return false,
                _ => {}
            }
        }
        false
    }

    async fn fetch_keys(&self) -> Result<Value, TokenError> {
        let call = async {
            let mut r =
                net::send(Method::GET, &self.service.keys, JSON, None, String::new()).await?;
            let body = r.all(MAX_JSON).await?;
            (r.status() == 200)
                .then(|| serde_json::from_slice::<Value>(&body).ok())
                .flatten()
                .ok_or(Unreachable)
        };
        tokio::time::timeout(ANSWER, call)
            .await
            .unwrap_or(Err(Unreachable))
            .map_err(|_| TokenError::Unreachable)
    }

    /// The provider's signing key with this name; asked again when it is new.
    async fn key(&self, kid: &str) -> Result<(Vec<u8>, Vec<u8>), TokenError> {
        let find = |keys: &Value| -> Option<(Vec<u8>, Vec<u8>)> {
            let k = keys["keys"].as_array()?.iter().find(|k| {
                k["kid"] == kid && k["kty"] == "RSA" && k["use"].as_str().is_none_or(|u| u == "sig")
            })?;
            let part = |n: &str| URL_SAFE_NO_PAD.decode(k[n].as_str()?).ok();
            Some((part("n")?, part("e")?))
        };
        let kept = self
            .keys
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .filter(|(at, _)| at.elapsed() < Duration::from_secs(3600))
            .and_then(|(_, v)| find(v));
        if let Some(k) = kept {
            return Ok(k);
        }
        let new = self.fetch_keys().await?;
        let found = find(&new).ok_or_else(|| Self::not_proven("key"));
        *self.keys.lock().unwrap_or_else(|e| e.into_inner()) = Some((Instant::now(), new));
        found
    }

    fn not_proven(check: &str) -> TokenError {
        tracing::warn!(check, "an identity from the AI provider was refused");
        TokenError::Invalid(Problem::new("ai_identity_invalid", check))
    }

    /// Who the ID token is about, and their email. RS256 only.
    async fn identity(
        &self,
        token: &str,
        client_id: &str,
        nonce: &str,
    ) -> Result<(String, Option<String>), TokenError> {
        let bad = Self::not_proven;
        let mut parts = token.split('.');
        let (Some(head), Some(body), Some(signature), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return Err(bad("format"));
        };
        let read = |s: &str| -> Option<Value> {
            serde_json::from_slice(&URL_SAFE_NO_PAD.decode(s).ok()?).ok()
        };
        let (Some(header), Some(claims), Ok(signature)) =
            (read(head), read(body), URL_SAFE_NO_PAD.decode(signature))
        else {
            return Err(bad("format"));
        };
        if header["alg"] != "RS256" {
            return Err(bad("algorithm"));
        }
        let (n, e) = self.key(header["kid"].as_str().unwrap_or("")).await?;
        RsaPublicKeyComponents { n: &n, e: &e }
            .verify(
                &RSA_PKCS1_2048_8192_SHA256,
                format!("{head}.{body}").as_bytes(),
                &signature,
            )
            .map_err(|_| bad("signature"))?;
        let now = OffsetDateTime::now_utc().unix_timestamp();
        let audience = match &claims["aud"] {
            Value::String(a) => a == client_id,
            // Several audiences must say which one it was made for.
            Value::Array(all) => {
                all.iter().any(|a| a == client_id) && (all.len() == 1 || claims["azp"] == client_id)
            }
            _ => false,
        };
        if claims["iss"] != self.service.issuer.as_str() {
            return Err(bad("issuer"));
        }
        if !audience {
            return Err(bad("audience"));
        }
        if claims["exp"].as_i64().is_none_or(|t| t < now - 60)
            || claims["iat"].as_i64().is_some_and(|t| t > now + 300)
        {
            return Err(bad("time"));
        }
        if claims["nonce"] != nonce {
            return Err(bad("nonce"));
        }
        let subject = claims["sub"]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 255)
            .ok_or_else(|| bad("subject"))?;
        let email = claims["email"].as_str().filter(|e| e.len() <= 254);
        Ok((subject.into(), email.map(str::to_owned)))
    }
}

impl ChatGpt {
    /// What this account can use, in the provider's order. Spends nothing.
    pub async fn models(&self, owner: &Personal) -> Result<Vec<Model>, Stop> {
        let call = async {
            let url = &self.service.models;
            let bearer = Some(owner.access.expose());
            let mut r = net::send(Method::GET, url, JSON, bearer, String::new()).await?;
            let body = r.all(4 * MAX_JSON).await?;
            Ok::<_, Unreachable>((
                r.status(),
                serde_json::from_slice(&body).unwrap_or(Value::Null),
            ))
        };
        let (status, body) = tokio::time::timeout(ANSWER, call)
            .await
            .unwrap_or(Err(Unreachable))
            .map_err(|_| Stop::Offline)?;
        if status != 200 {
            return Err(stop_for(status, error_code(&body)));
        }
        let models: Vec<Model> = body["models"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|m| m["visibility"] == "list")
            .filter_map(|m| {
                let id = m["slug"].as_str().filter(|s| s.len() <= 100)?;
                let name = m["display_name"].as_str().unwrap_or(id);
                Some(Model {
                    id: id.into(),
                    name: name.chars().take(60).collect(),
                })
            })
            .collect();
        if models.is_empty() {
            Err(Stop::NotEligible)
        } else {
            Ok(models)
        }
    }
}

impl Provider for ChatGpt {
    type Owner = Personal;

    async fn answer(
        &self,
        owner: &Personal,
        ask: Ask,
        on: &mut (dyn FnMut(Said<'_>) + Send),
    ) -> Result<(), Stop> {
        let input: Vec<Value> = ask
            .turns
            .iter()
            .map(|t| {
                let (role, kind) = if t.person {
                    ("user", "input_text")
                } else {
                    ("assistant", "output_text")
                };
                json!({ "role": role, "content": [{ "type": kind, "text": t.text }] })
            })
            .collect();
        let body = json!({
            "model": ask.model,
            "instructions": ask.instructions,
            "input": input,
            "store": false,
            "stream": true,
        })
        .to_string();
        let mut reply = tokio::time::timeout(
            SILENCE,
            net::send(
                Method::POST,
                &self.service.responses,
                JSON,
                Some(owner.access.expose()),
                body,
            ),
        )
        .await
        .unwrap_or(Err(Unreachable))
        .map_err(|_| Stop::Offline)?;
        let status = reply.status();
        if status != 200 {
            let body = tokio::time::timeout(ANSWER, reply.all(MAX_JSON))
                .await
                .unwrap_or(Err(Unreachable))
                .unwrap_or_default();
            let v = serde_json::from_slice(&body).unwrap_or(Value::Null);
            return Err(stop_for(status, error_code(&v)));
        }
        let mut events = Events::default();
        let mut length = 0;
        loop {
            let piece = tokio::time::timeout(SILENCE, reply.piece())
                .await
                .unwrap_or(Err(Unreachable))
                .map_err(|_| Stop::Interrupted)?;
            let Some(piece) = piece else {
                // Without "completed" it isn't an answer.
                return Err(Stop::Interrupted);
            };
            for e in events.push(&piece)? {
                match e["type"].as_str().unwrap_or("") {
                    "response.output_text.delta" => {
                        let text = e["delta"].as_str().unwrap_or("");
                        length += text.len();
                        if length > MAX_ANSWER {
                            return Err(Stop::TooLong);
                        }
                        on(Said::Text(text));
                    }
                    "response.completed" => return Ok(()),
                    "response.incomplete" => return Err(Stop::TooLong),
                    "response.failed" | "error" => return Err(stop_for(0, error_code(&e))),
                    _ => {}
                }
            }
        }
    }
}

pub fn secret(tokens: &Tokens) -> Secret {
    Secret::new(tokens.access.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_sign_in_address_asks_for_what_the_documentation_says() {
        let c = ChatGpt::new(Service::openai());
        let mut s = Start {
            host_id: "urn:uuid:1",
            client_id: None,
            redirect_uri: "http://127.0.0.1:8787/auth/callback",
            state: "st",
            nonce: "no",
            verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
            ask_again: false,
        };
        let url = c.authorize_url(&s);
        assert!(url.starts_with(
            "https://auth.openai.com/api/accounts/authorize?client_id=dynamic_agent_client&"
        ));
        for part in [
            "&ext_agent_host_id=urn%3Auuid%3A1",
            "&response_type=code",
            "&redirect_uri=http%3A%2F%2F127.0.0.1%3A8787%2Fauth%2Fcallback",
            "&scope=openid%20profile%20email%20offline_access%20resource.invoke%20chatgpt.tokens.use.direct",
            "&resource=https%3A%2F%2Fapi.openai.com%2Fv1",
            "&state=st",
            "&nonce=no",
            "&code_challenge_method=S256",
            // RFC 7636, appendix B.
            "&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
            "&agent_name_hint=Kanban%20Craft",
        ] {
            assert!(url.contains(part), "{part} in {url}");
        }
        s.client_id = Some("oaiapp_1");
        s.ask_again = true;
        let url = c.authorize_url(&s);
        assert!(url.contains("?client_id=oaiapp_1&") && url.contains("&prompt=consent"));
        assert!(!url.contains("agent_name_hint"));
    }

    #[test]
    fn only_a_stand_in_on_this_computer_replaces_openai() {
        assert!(Service::stand_in("http://127.0.0.1:4010").is_some_and(|s| s.stand_in));
        for bad in [
            "https://auth.example.com",
            "http://127.0.0.1",
            "http://127.0.0.1:0",
            "http://127.0.0.1:80/path",
            "http://localhost:4010",
            "http://127.0.0.1:4010@evil.example",
        ] {
            assert!(Service::stand_in(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn a_reason_never_repeats_what_isnt_a_code() {
        let p = |d: &str| Problem::new("ai_provider_denied", d).detail;
        let denied = "3p_delegated_access_policy_denied";
        assert_eq!(p(denied), denied);
        for text in ["", "Alice may not", "a@b.example", "<b>", &"x".repeat(61)] {
            assert_eq!(p(text), "unnamed");
        }
    }

    #[test]
    fn what_went_wrong_is_told_by_its_code_first() {
        let v = json!({ "error": { "code": "subscription_sharing_usage_limit_exceeded" } });
        assert_eq!(stop_for(429, error_code(&v)), Stop::UsageLimit);
        let v = json!({ "response": { "error": { "code": "subscription_sharing_usage_unavailable" } } });
        assert_eq!(stop_for(0, error_code(&v)), Stop::UsageUnavailable);
        assert_eq!(
            stop_for(401, error_code(&json!({ "detail": "no" }))),
            Stop::SignInAgain
        );
        assert_eq!(stop_for(500, ""), Stop::Refused);
    }
}
