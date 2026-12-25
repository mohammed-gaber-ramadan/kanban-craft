//! Signing in with OAuth 2.1 (ADR-0031), the way ChatGPT does it: discovery,
//! registration, approval by a person, exchange with PKCE, renewal, and every
//! way a connection must be refused or ended.

mod common;
#[path = "common/mcp.rs"]
mod mcp;

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use common::*;
use http_body_util::BodyExt;
use mcp::{send, Agent, ALL};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tower::ServiceExt;

const CHATGPT: &str = "https://chatgpt.com/connector/oauth/abc123";
const VERIFIER: &str = "a-verifier-that-is-long-enough-for-the-specification-0123";

fn challenge() -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(VERIFIER.as_bytes()))
}

/// A request like a program makes it: no cookie, no app header.
async fn outside(h: &Harness, method: Method, path: &str, form: Option<&[(&str, &str)]>) -> Resp {
    let body = form.map_or(String::new(), |pairs| {
        pairs
            .iter()
            .map(|(k, v)| format!("{k}={}", v.replace(':', "%3A").replace('/', "%2F")))
            .collect::<Vec<_>>()
            .join("&")
    });
    let req = Request::builder()
        .method(method)
        .uri(path)
        .header(header::HOST, "localhost:8787")
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .body(Body::from(body))
        .unwrap();
    let res = h.app.clone().oneshot(req).await.unwrap();
    let (parts, body) = res.into_parts();
    let bytes = body.collect().await.unwrap().to_bytes();
    Resp {
        status: parts.status,
        headers: parts.headers,
        body: serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    }
}

async fn register(h: &Harness, uris: &[&str]) -> Resp {
    let req = Request::builder()
        .method(Method::POST)
        .uri("/oauth/register")
        .header(header::HOST, "localhost:8787")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({ "client_name": "ChatGPT", "redirect_uris": uris }).to_string(),
        ))
        .unwrap();
    let res = h.app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let headers = res.headers().clone();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    Resp {
        status,
        headers,
        body: serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    }
}

async fn client(h: &Harness) -> String {
    let r = register(h, &[CHATGPT]).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    r.body["client_id"].as_str().unwrap().to_owned()
}

fn asked(client: &str) -> Value {
    json!({
        "client_id": client, "redirect_uri": CHATGPT, "response_type": "code",
        "code_challenge": challenge(), "code_challenge_method": "S256",
        "scope": "read write", "state": "st&te=1", "resource": "http://localhost:8787/mcp",
    })
}

/// A person approves; returns the code ChatGPT gets.
async fn approve(
    h: &Harness,
    cookie: &str,
    client: &str,
    scopes: &[&str],
    ws: Option<&str>,
) -> String {
    let r = h
        .post(
            "/api/oauth/decision",
            json!({ "request": asked(client), "approve": true, "name": "ChatGPT", "scopes": scopes,
                    "workspace_ids": ws.map(|w| vec![w]), "expires_in_days": 30 }),
            cookie,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let to = r.body["redirect"].as_str().unwrap();
    assert!(to.starts_with(&format!("{CHATGPT}?code=")), "{to}");
    assert!(to.ends_with("&state=st%26te%3D1"), "{to}");
    to.split("code=")
        .nth(1)
        .unwrap()
        .split('&')
        .next()
        .unwrap()
        .to_owned()
}

async fn exchange(h: &Harness, client: &str, code: &str, verifier: &str) -> Resp {
    let form = [
        ("grant_type", "authorization_code"),
        ("client_id", client),
        ("code", code),
        ("redirect_uri", CHATGPT),
        ("code_verifier", verifier),
        ("resource", "http://localhost:8787/mcp"),
    ];
    outside(h, Method::POST, "/oauth/token", Some(&form)).await
}

async fn renew(h: &Harness, client: &str, refresh: &str) -> Resp {
    let form = [
        ("grant_type", "refresh_token"),
        ("client_id", client),
        ("refresh_token", refresh),
    ];
    outside(h, Method::POST, "/oauth/token", Some(&form)).await
}

fn text(v: &Value, key: &str) -> String {
    v[key].as_str().unwrap_or_default().to_owned()
}

fn agent<'a>(h: &'a Harness, granted: &Value) -> Agent<'a> {
    Agent {
        h,
        secret: text(granted, "access_token"),
        token_id: String::new(),
    }
}

async fn opens(h: &Harness, granted: &Value) -> bool {
    agent(h, granted).rpc("ping", json!({})).await.status == StatusCode::OK
}

#[tokio::test]
async fn a_client_finds_the_sign_in_by_itself() {
    let h = Harness::new().await;
    // 1. A refused request says where to look.
    let ping = r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#;
    let r = send(&h, &[], ping).await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);
    let www = r.headers[header::WWW_AUTHENTICATE].to_str().unwrap();
    assert!(www.contains(
        r#"resource_metadata="http://localhost:8787/.well-known/oauth-protected-resource/mcp""#
    ));
    assert!(!www.contains("error="), "{www}");
    let r = send(&h, &[("authorization", "Bearer kc_oat_wrong")], ping).await;
    let www = r.headers[header::WWW_AUTHENTICATE].to_str().unwrap();
    assert!(www.contains(r#"error="invalid_token""#), "{www}");

    // 2. The server, its rights, and who signs people in.
    for path in [
        "/.well-known/oauth-protected-resource/mcp",
        "/.well-known/oauth-protected-resource",
    ] {
        let r = outside(&h, Method::GET, path, None).await;
        assert_eq!(r.status, StatusCode::OK);
        assert_eq!(r.body["resource"], "http://localhost:8787/mcp");
        assert_eq!(r.body["authorization_servers"][0], "http://localhost:8787");
        assert_eq!(r.body["scopes_supported"].as_array().unwrap().len(), 5);
    }
    // 3. What the sign-in supports; ChatGPT refuses servers without S256.
    let r = outside(
        &h,
        Method::GET,
        "/.well-known/oauth-authorization-server",
        None,
    )
    .await;
    assert_eq!(r.body["issuer"], "http://localhost:8787");
    assert_eq!(r.body["code_challenge_methods_supported"], json!(["S256"]));
    assert_eq!(
        r.body["token_endpoint_auth_methods_supported"],
        json!(["none"])
    );
    // A tunnel shows another issuer, so answers must not name this one.
    assert_eq!(
        r.body["authorization_response_iss_parameter_supported"],
        false
    );
    // Anything else there is still a plain "no".
    let r = outside(&h, Method::GET, "/.well-known/openid-configuration", None).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);

    // 4. The browser is handed to the web app with the request kept.
    let r = outside(
        &h,
        Method::GET,
        "/oauth/authorize?client_id=x&state=a%2Fb",
        None,
    )
    .await;
    assert_eq!(r.status, StatusCode::SEE_OTHER);
    assert_eq!(
        r.headers[header::LOCATION],
        "/#/authorize?client_id=x&state=a%2Fb"
    );
    h.t.cleanup().await;
}

#[tokio::test]
async fn a_public_address_is_described_as_itself() {
    let h = Harness::new().await;
    let mut state = h.state.clone();
    let mut settings = (*state.settings).clone();
    settings.allowed_origins = vec!["https://boards.example".into()];
    state.settings = std::sync::Arc::new(settings);
    let req = Request::get("/.well-known/oauth-authorization-server")
        .header(header::HOST, "boards.example")
        .body(Body::empty())
        .unwrap();
    let res = tc_http::router(state).oneshot(req).await.unwrap();
    let body: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(body["issuer"], "https://boards.example");
    assert_eq!(body["token_endpoint"], "https://boards.example/oauth/token");
    assert_eq!(body["authorization_response_iss_parameter_supported"], true);
    h.t.cleanup().await;
}

#[tokio::test]
async fn only_chatgpt_and_local_programs_register() {
    let h = Harness::new().await;
    assert_eq!(
        register(&h, &["http://127.0.0.1:5000/callback"])
            .await
            .status,
        StatusCode::CREATED
    );
    for bad in [
        vec!["https://evil.example/cb"],
        vec![CHATGPT, "https://evil.example/cb"],
        vec![],
    ] {
        let r = register(&h, &bad).await;
        assert_eq!(r.status, StatusCode::BAD_REQUEST);
        assert_eq!(r.body["error"], "invalid_redirect_uri");
    }
    // A browser page can't register one for a visitor (not a "simple" request).
    let form = [("client_name", "x")];
    let r = outside(&h, Method::POST, "/oauth/register", Some(&form)).await;
    assert_eq!(r.status, StatusCode::UNSUPPORTED_MEDIA_TYPE);
    h.t.cleanup().await;
}

#[tokio::test]
async fn the_person_decides_and_the_connection_works_like_a_token() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Ideas", "Done"]).await;
    let other = board_with_lists(&h, &owner, &["Secret"]).await;
    let id = client(&h).await;

    // Nobody approves without being signed in.
    let r = h
        .call(Method::POST, "/api/oauth/review", Some(asked(&id)), None)
        .await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);
    let r = h.post("/api/oauth/review", asked(&id), &owner).await;
    assert_eq!(r.body["app"], "ChatGPT");
    assert_eq!(r.body["sends_to"], "chatgpt.com");
    assert_eq!(r.body["local"], false);
    assert_eq!(r.body["wanted"], json!(["write"]));

    let code = approve(&h, &owner, &id, &["write"], Some(&b.ws)).await;
    let r = exchange(&h, &id, &code, VERIFIER).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.headers[header::CACHE_CONTROL], "no-store");
    assert_eq!(r.body["token_type"], "Bearer");
    assert_eq!(r.body["expires_in"], 3600);
    assert_eq!(r.body["scope"], "read write");
    let a = agent(&h, &r.body);

    // Only the chosen workspace, only the chosen rights.
    let seen = a.call("list_workspaces", json!({})).await;
    assert_eq!(seen["workspaces"].as_array().unwrap().len(), 1);
    a.call(
        "create_card",
        json!({ "board": b.board, "list": b.lists[0], "title": "From ChatGPT" }),
    )
    .await;
    a.refused("get_board", json!({ "board": other.board }))
        .await;
    let r = a
        .rpc(
            "tools/call",
            json!({ "name": "create_board", "arguments": { "workspace": b.ws, "name": "No" } }),
        )
        .await;
    assert_eq!(
        r.body["result"]["structuredContent"]["error"]["code"],
        "missing_scope"
    );
    // ChatGPT offers to connect again with more, from this.
    let again = r.body["result"]["_meta"]["mcp/www_authenticate"][0]
        .as_str()
        .unwrap();
    assert!(again.contains("insufficient_scope") && again.contains("resource_metadata"));

    // Every tool says what it needs and whether it reads, writes or destroys.
    let r = a.rpc("tools/list", json!({})).await;
    let tools = r.body["result"]["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 51);
    for t in tools {
        assert_eq!(t["_meta"]["securitySchemes"][0]["type"], "oauth2", "{t}");
        for hint in ["readOnlyHint", "destructiveHint", "openWorldHint"] {
            assert!(
                t["annotations"][hint].is_boolean(),
                "{hint} of {}",
                t["name"]
            );
        }
        let reads = t["_meta"]["securitySchemes"][0]["scopes"][0] == "read";
        assert_eq!(t["annotations"]["readOnlyHint"], reads, "{}", t["name"]);
    }

    // It's in the person's list like any token, named after its client.
    let list = h.get("/api/me/tokens", &owner).await;
    assert_eq!(list.body["tokens"][0]["app"], "ChatGPT");
    assert_eq!(list.body["tokens"][0]["scopes"], json!(["write"]));

    // Revoking it there ends it at once, renewal included.
    let token = text(&list.body["tokens"][0], "id");
    let r = h
        .post(&format!("/api/me/tokens/{token}/revoke"), json!({}), &owner)
        .await;
    assert!(r.status.is_success());
    assert_eq!(
        a.rpc("ping", json!({})).await.status,
        StatusCode::UNAUTHORIZED
    );
    h.t.cleanup().await;
}

#[tokio::test]
async fn saying_no_or_asking_wrongly_gives_nothing() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let id = client(&h).await;
    let decide = |request: Value, approve: bool, scopes: Value| json!({ "request": request, "approve": approve, "name": "ChatGPT", "scopes": scopes, "expires_in_days": 30 });
    let r = h
        .post(
            "/api/oauth/decision",
            decide(asked(&id), false, json!([])),
            &owner,
        )
        .await;
    let to = text(&r.body, "redirect");
    assert!(
        to.starts_with(&format!("{CHATGPT}?error=access_denied")),
        "{to}"
    );

    for (key, value, code) in [
        ("client_id", json!("nope"), "oauth_unknown_client"),
        (
            "client_id",
            json!(uuid::Uuid::new_v4()),
            "oauth_unknown_client",
        ),
        (
            "redirect_uri",
            json!("https://chatgpt.com/other"),
            "oauth_bad_redirect",
        ),
        (
            "redirect_uri",
            json!("https://evil.example/"),
            "oauth_bad_redirect",
        ),
        ("response_type", json!("token"), "oauth_bad_request"),
        ("code_challenge_method", json!("plain"), "oauth_bad_request"),
        ("code_challenge", json!(""), "oauth_bad_request"),
        (
            "resource",
            json!("https://evil.example/mcp"),
            "oauth_bad_request",
        ),
    ] {
        let mut request = asked(&id);
        request[key] = value;
        for r in [
            h.post("/api/oauth/review", request.clone(), &owner).await,
            h.post(
                "/api/oauth/decision",
                decide(request.clone(), true, json!([])),
                &owner,
            )
            .await,
        ] {
            assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{key}");
            assert_eq!(r.code(), code, "{key}");
        }
    }
    // The same limits as for a token: known rights, own workspaces.
    let r = h
        .post(
            "/api/oauth/decision",
            decide(asked(&id), true, json!(["admin"])),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY);
    let (_, _) = h.user("other@example.com", Some(&owner)).await;
    let mut foreign = decide(asked(&id), true, json!([]));
    foreign["workspace_ids"] = json!([uuid::Uuid::new_v4()]);
    let r = h.post("/api/oauth/decision", foreign, &owner).await;
    assert!(r.status.is_client_error());
    h.t.cleanup().await;
}

#[tokio::test]
async fn codes_work_once_for_the_right_client_only() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let id = client(&h).await;
    let stranger = client(&h).await;

    let code = approve(&h, &owner, &id, ALL, None).await;
    for r in [
        exchange(&h, &id, &code, "another-verifier").await,
        exchange(&h, &stranger, &code, VERIFIER).await,
        exchange(&h, &id, "made-up", VERIFIER).await,
    ] {
        assert_eq!(r.status, StatusCode::BAD_REQUEST);
        assert_eq!(r.body["error"], "invalid_grant");
    }
    let good = exchange(&h, &id, &code, VERIFIER).await;
    assert_eq!(good.status, StatusCode::OK, "{}", good.body);
    assert!(opens(&h, &good.body).await);
    // Someone replaying the code gets nothing, and the connection ends.
    assert_eq!(
        exchange(&h, &id, &code, VERIFIER).await.body["error"],
        "invalid_grant"
    );
    assert!(!opens(&h, &good.body).await);

    // An approval that waited too long is over.
    let late = approve(&h, &owner, &id, ALL, None).await;
    sqlx::query(
        "update oauth_codes set expires_at = now() - interval '1 minute' where token_id is null",
    )
    .execute(&h.t.owner)
    .await
    .unwrap();
    assert_eq!(
        exchange(&h, &id, &late, VERIFIER).await.body["error"],
        "invalid_grant"
    );
    // Secrets are stored only as hashes.
    let stored: Vec<String> = sqlx::query_scalar(
        "select oauth_codes::text from oauth_codes union all select oauth_secrets::text from oauth_secrets",
    )
    .fetch_all(&h.t.owner)
    .await
    .unwrap();
    for secret in [
        &code,
        &text(&good.body, "access_token"),
        &text(&good.body, "refresh_token"),
    ] {
        assert!(stored.iter().all(|row| !row.contains(secret.as_str())));
    }
    h.t.cleanup().await;
}

#[tokio::test]
async fn renewal_changes_the_secret_and_notices_copies() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let id = client(&h).await;
    let code = approve(&h, &owner, &id, &["write"], None).await;
    let first = exchange(&h, &id, &code, VERIFIER).await.body;

    // An hour later the access secret is over, the connection isn't.
    sqlx::query(
        "update oauth_secrets set expires_at = now() - interval '1 minute' where kind = 'access'",
    )
    .execute(&h.t.owner)
    .await
    .unwrap();
    assert!(!opens(&h, &first).await);
    let r = renew(&h, &id, &text(&first, "refresh_token")).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let second = r.body;
    assert!(opens(&h, &second).await);
    assert_ne!(
        text(&first, "refresh_token"),
        text(&second, "refresh_token")
    );
    // A lost answer: the same request again a moment later still works.
    assert_eq!(
        renew(&h, &id, &text(&first, "refresh_token")).await.status,
        StatusCode::OK
    );
    // Not for another client, and an access secret renews nothing.
    let stranger = client(&h).await;
    for (c, secret) in [
        (&stranger, text(&second, "refresh_token")),
        (&id, text(&second, "access_token")),
    ] {
        assert_eq!(renew(&h, c, &secret).await.body["error"], "invalid_grant");
    }
    // A refresh secret opens nothing by itself.
    let r = send(
        &h,
        &[(
            "authorization",
            &format!("Bearer {}", text(&second, "refresh_token")),
        )],
        r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#,
    )
    .await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);

    // Used again much later, it was copied: everything ends.
    sqlx::query("update oauth_secrets set replaced_at = now() - interval '10 minutes' where replaced_at is not null")
        .execute(&h.t.owner)
        .await
        .unwrap();
    assert_eq!(
        renew(&h, &id, &text(&first, "refresh_token")).await.body["error"],
        "invalid_grant"
    );
    assert!(!opens(&h, &second).await);
    assert_eq!(
        renew(&h, &id, &text(&second, "refresh_token")).await.body["error"],
        "invalid_grant"
    );
    h.t.cleanup().await;
}

#[tokio::test]
async fn connecting_again_replaces_and_disconnecting_ends() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let id = client(&h).await;
    let code = approve(&h, &owner, &id, &["write"], None).await;
    let old = exchange(&h, &id, &code, VERIFIER).await.body;
    let code = approve(&h, &owner, &id, ALL, None).await;
    let new = exchange(&h, &id, &code, VERIFIER).await.body;
    assert!(!opens(&h, &old).await, "one connection per client");
    assert!(opens(&h, &new).await);

    // The client gives it up (RFC 7009); a stranger can't.
    let stranger = client(&h).await;
    let refresh = text(&new, "refresh_token");
    let give_up = |c: String| {
        let refresh = refresh.clone();
        let h = &h;
        async move {
            let form = [("token", refresh.as_str()), ("client_id", c.as_str())];
            outside(h, Method::POST, "/oauth/revoke", Some(&form)).await
        }
    };
    assert_eq!(give_up(stranger).await.status, StatusCode::OK);
    assert!(opens(&h, &new).await);
    assert_eq!(give_up(id.clone()).await.status, StatusCode::OK);
    assert!(!opens(&h, &new).await);

    // The connection's own end date holds even when secrets are fresh.
    let code = approve(&h, &owner, &id, &["write"], None).await;
    let r = exchange(&h, &id, &code, VERIFIER).await.body;
    sqlx::query("update access_tokens set created_at = now() - interval '40 days', expires_at = now() - interval '1 minute' where revoked_at is null")
        .execute(&h.t.owner)
        .await
        .unwrap();
    assert!(!opens(&h, &r).await);
    assert_eq!(
        renew(&h, &id, &text(&r, "refresh_token")).await.body["error"],
        "invalid_grant"
    );
    h.t.cleanup().await;
}

#[tokio::test]
async fn turned_off_means_no_sign_in_either() {
    let h = Harness::new().await;
    let mut state = h.state.clone();
    let mut settings = (*state.settings).clone();
    settings.mcp = false;
    state.settings = std::sync::Arc::new(settings);
    let app = tc_http::router(state);
    for path in [
        "/.well-known/oauth-protected-resource/mcp",
        "/.well-known/oauth-authorization-server",
    ] {
        let req = Request::get(path).body(Body::empty()).unwrap();
        let res = app.clone().oneshot(req).await.unwrap();
        assert_eq!(res.status(), StatusCode::NOT_FOUND);
    }
    h.t.cleanup().await;
}
