//! API integration tests: the real Axum router against a throwaway PostgreSQL
//! database accessed through the restricted `tc_app` role.

use axum::body::Body;
use axum::extract::connect_info::MockConnectInfo;
use axum::http::{header, HeaderMap, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::net::SocketAddr;
use tc_http::{router, AppState, HttpSettings, RateLimits};
use tc_store::testing::TestDb;
use tower::ServiceExt;

const ORIGIN: &str = "http://localhost:8787";

struct Harness {
    app: Router,
    t: TestDb,
}

impl Harness {
    async fn new() -> Self {
        Self::with(|_| {}).await
    }

    async fn with(tweak: impl FnOnce(&mut HttpSettings)) -> Self {
        let t = TestDb::new().await;
        let mut settings = HttpSettings {
            allowed_origins: vec![ORIGIN.into()],
            rate_limits: RateLimits {
                signin_per_minute_ip: 1000,
                signin_per_minute_account: 1000,
                register_per_hour_ip: 1000,
                reset_per_hour_ip: 1000,
                reset_per_hour_account: 1000,
            },
            ..HttpSettings::default()
        };
        tweak(&mut settings);
        let app = router(AppState::new(t.db.clone(), settings))
            .layer(MockConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40000))));
        Self { app, t }
    }

    async fn send(&self, req: Request<Body>) -> (StatusCode, HeaderMap, Value) {
        let res = self.app.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let headers = res.headers().clone();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let body = if bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes)
                .unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&bytes).into()))
        };
        (status, headers, body)
    }

    /// A same-origin request from the web app (CSRF header + Origin), optionally signed in.
    async fn call(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
        cookie: Option<&str>,
    ) -> (StatusCode, HeaderMap, Value) {
        let mut b = Request::builder()
            .method(method)
            .uri(path)
            .header("x-tc-request", "1")
            .header(header::ORIGIN, ORIGIN);
        if let Some(c) = cookie {
            b = b.header(header::COOKIE, c);
        }
        let req = match body {
            Some(v) => b
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(v.to_string()))
                .unwrap(),
            None => b.body(Body::empty()).unwrap(),
        };
        self.send(req).await
    }

    async fn register(&self, email: &str) -> (StatusCode, Option<String>, Value) {
        let (s, h, b) = self
            .call(Method::POST, "/api/auth/register", Some(json!({"email": email, "display_name": "Ada", "password": "correct horse battery"})), None)
            .await;
        (s, cookie_from(&h), b)
    }

    async fn open_registration(&self, admin_cookie: &str) {
        let (s, _, _) = self
            .call(
                Method::PUT,
                "/api/admin/registration",
                Some(json!({"open_registration": true})),
                Some(admin_cookie),
            )
            .await;
        assert_eq!(s, StatusCode::OK);
    }
}

fn cookie_from(h: &HeaderMap) -> Option<String> {
    h.get(header::SET_COOKIE)
        .and_then(|v| v.to_str().ok())
        .map(|v| v.split(';').next().unwrap().to_string())
}

fn code(b: &Value) -> &str {
    b["error"]["code"].as_str().unwrap_or("")
}

/// Creates a workspace → board → lists `names` for a signed-in user.
async fn board_with_lists(
    h: &Harness,
    cookie: &str,
    names: &[&str],
) -> (String, String, Vec<String>) {
    let (s, _, b) = h
        .call(
            Method::POST,
            "/api/workspaces",
            Some(json!({"name": "Studio"})),
            Some(cookie),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED);
    let ws = b["workspace"]["id"].as_str().unwrap().to_string();
    let (s, _, b) = h
        .call(
            Method::POST,
            &format!("/api/workspaces/{ws}/boards"),
            Some(json!({"title": "Launch"})),
            Some(cookie),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED);
    let board = b["board"]["id"].as_str().unwrap().to_string();
    let mut lists = Vec::new();
    for n in names {
        let (s, _, b) = h
            .call(
                Method::POST,
                &format!("/api/workspaces/{ws}/boards/{board}/lists"),
                Some(json!({"title": n})),
                Some(cookie),
            )
            .await;
        assert_eq!(s, StatusCode::CREATED);
        lists.push(b["list"]["id"].as_str().unwrap().to_string());
    }
    (ws, board, lists)
}

async fn add_card(
    h: &Harness,
    cookie: &str,
    ws: &str,
    board: &str,
    list: &str,
    title: &str,
) -> String {
    let (s, _, b) = h
        .call(
            Method::POST,
            &format!("/api/workspaces/{ws}/boards/{board}/lists/{list}/cards"),
            Some(json!({"title": title})),
            Some(cookie),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{b}");
    b["card"]["id"].as_str().unwrap().to_string()
}

async fn card_titles(h: &Harness, cookie: &str, ws: &str, board: &str, list: &str) -> Vec<String> {
    let (s, _, b) = h
        .call(
            Method::GET,
            &format!("/api/workspaces/{ws}/boards/{board}"),
            None,
            Some(cookie),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    b["board"]["cards"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| c["list_id"] == list)
        .map(|c| c["title"].as_str().unwrap().to_string())
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn health_and_readiness() {
    let h = Harness::new().await;
    let (s, _, b) = h.call(Method::GET, "/healthz", None, None).await;
    assert_eq!((s, b), (StatusCode::OK, Value::String("ok".into())));
    let (s, _, b) = h.call(Method::GET, "/readyz", None, None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(b["status"], "ready");
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn responses_are_compressed_when_accepted() {
    let h = Harness::new().await;
    let req = Request::builder()
        .uri("/api/instance")
        .header(header::ACCEPT_ENCODING, "br, gzip")
        .body(Body::empty())
        .unwrap();
    let (s, hdrs, _) = h.send(req).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(hdrs.get(header::CONTENT_ENCODING).unwrap(), "br");
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn first_admin_registration_and_registration_policy() {
    let h = Harness::new().await;
    let (_, _, b) = h.call(Method::GET, "/api/instance", None, None).await;
    assert_eq!(
        b,
        json!({"initialized": false, "open_registration": false, "api_version": tc_http::auth::API_VERSION, "version": env!("CARGO_PKG_VERSION"), "map_tiles": null, "password_reset": "administrator"})
    );

    let (s, hdrs, b) = h
        .call(Method::POST, "/api/auth/register", Some(json!({"email": "Admin@Example.com", "display_name": "Ada", "password": "correct horse battery"})), None)
        .await;
    assert_eq!(s, StatusCode::CREATED);
    assert_eq!(b["user"]["is_instance_admin"], true);
    assert_eq!(b["user"]["email"], "admin@example.com");
    let set_cookie = hdrs
        .get(header::SET_COOKIE)
        .unwrap()
        .to_str()
        .unwrap()
        .to_string();
    assert!(set_cookie.starts_with("tc_session="));
    assert!(
        set_cookie.contains("HttpOnly")
            && set_cookie.contains("SameSite=Lax")
            && set_cookie.contains("Path=/")
    );
    let token = set_cookie
        .split(';')
        .next()
        .unwrap()
        .trim_start_matches("tc_session=")
        .to_string();
    assert!(
        !b.to_string().contains(&token),
        "session token must never appear in a response body"
    );
    assert!(b["user"].get("password_hash").is_none());
    let admin = format!("tc_session={token}");

    // Invite-only after initialisation (D1).
    let (_, _, b) = h.call(Method::GET, "/api/instance", None, None).await;
    assert_eq!(
        b,
        json!({"initialized": true, "open_registration": false, "api_version": tc_http::auth::API_VERSION, "version": env!("CARGO_PKG_VERSION"), "map_tiles": null, "password_reset": "administrator"})
    );
    let (s, _, b) = h.register("second@example.com").await;
    assert_eq!(
        (s, code(&b)),
        (StatusCode::FORBIDDEN, "registration_closed")
    );

    // Changing the setting answers with the complete state, like GET /instance.
    let (s, _, changed) = h
        .call(
            Method::PUT,
            "/api/admin/registration",
            Some(json!({"open_registration": true})),
            Some(&admin),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    let (_, _, state) = h.call(Method::GET, "/api/instance", None, None).await;
    assert_eq!(changed, state);
    assert_eq!(changed["open_registration"], true);
    assert_eq!(changed["api_version"], tc_http::auth::API_VERSION);
    let (s, cookie, b) = h.register("second@example.com").await;
    assert_eq!(s, StatusCode::CREATED);
    assert_eq!(b["user"]["is_instance_admin"], false);
    let (s, _, b) = h.register("second@example.com").await;
    assert_eq!((s, code(&b)), (StatusCode::CONFLICT, "email_taken"));

    // Only the administrator may change the policy.
    let (s, _, _) = h
        .call(
            Method::PUT,
            "/api/admin/registration",
            Some(json!({"open_registration": false})),
            cookie.as_deref(),
        )
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_first_registrations_create_one_admin() {
    let h = Harness::new().await;
    let mut handles = Vec::new();
    for i in 0..8 {
        let app = h.app.clone();
        handles.push(tokio::spawn(async move {
            let body = json!({"email": format!("u{i}@example.com"), "display_name": "U", "password": "correct horse battery"});
            let req = Request::builder()
                .method(Method::POST)
                .uri("/api/auth/register")
                .header("x-tc-request", "1")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap();
            app.oneshot(req).await.unwrap().status()
        }));
    }
    let mut statuses = Vec::new();
    for hd in handles {
        statuses.push(hd.await.unwrap());
    }
    assert_eq!(
        statuses
            .iter()
            .filter(|s| **s == StatusCode::CREATED)
            .count(),
        1,
        "{statuses:?}"
    );
    assert_eq!(
        statuses
            .iter()
            .filter(|s| **s == StatusCode::FORBIDDEN)
            .count(),
        7,
        "{statuses:?}"
    );
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn sign_in_sign_out_and_session_persistence() {
    let h = Harness::new().await;
    let (_, _, _) = h.register("ada@example.com").await;

    let (s, _, wrong) = h
        .call(
            Method::POST,
            "/api/auth/sign-in",
            Some(json!({"email": "ada@example.com", "password": "not the password"})),
            None,
        )
        .await;
    assert_eq!(
        (s, code(&wrong)),
        (StatusCode::UNAUTHORIZED, "invalid_credentials")
    );
    let (s, _, unknown) = h
        .call(
            Method::POST,
            "/api/auth/sign-in",
            Some(json!({"email": "nobody@example.com", "password": "not the password"})),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
    assert_eq!(
        wrong, unknown,
        "responses must not reveal whether an account exists"
    );

    let (s, _, _) = h.call(Method::GET, "/api/me", None, None).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
    let (s, _, _) = h
        .call(
            Method::GET,
            "/api/me",
            None,
            Some("tc_session=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"),
        )
        .await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);

    let (s, hdrs, b) = h
        .call(
            Method::POST,
            "/api/auth/sign-in",
            Some(json!({"email": " ADA@example.com ", "password": "correct horse battery"})),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(b["user"]["email"], "ada@example.com");
    let cookie = cookie_from(&hdrs).unwrap();

    // The same cookie keeps working across requests (as after a page refresh).
    for _ in 0..3 {
        let (s, _, b) = h.call(Method::GET, "/api/me", None, Some(&cookie)).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(b["user"]["email"], "ada@example.com");
    }

    let (s, hdrs, _) = h
        .call(Method::POST, "/api/auth/sign-out", None, Some(&cookie))
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    assert!(hdrs
        .get(header::SET_COOKIE)
        .unwrap()
        .to_str()
        .unwrap()
        .contains("Max-Age=0"));
    let (s, _, _) = h.call(Method::GET, "/api/me", None, Some(&cookie)).await;
    assert_eq!(
        s,
        StatusCode::UNAUTHORIZED,
        "session must be invalid after sign-out"
    );
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn unauthenticated_requests_are_rejected() {
    let h = Harness::new().await;
    let id = uuid::Uuid::now_v7();
    for (m, p) in [
        (Method::GET, "/api/workspaces".to_string()),
        (Method::POST, "/api/workspaces".to_string()),
        (Method::GET, format!("/api/workspaces/{id}/boards")),
        (Method::GET, format!("/api/workspaces/{id}/boards/{id}")),
        (
            Method::POST,
            format!("/api/workspaces/{id}/boards/{id}/cards/{id}/move"),
        ),
    ] {
        let body = if m == Method::POST {
            Some(json!({"name": "x", "to_list_id": id}))
        } else {
            None
        };
        let (s, _, b) = h.call(m.clone(), &p, body, None).await;
        assert_eq!(
            (s, code(&b)),
            (StatusCode::UNAUTHORIZED, "unauthenticated"),
            "{m} {p}"
        );
    }
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn csrf_protection() {
    let h = Harness::new().await;
    let body = json!({"email": "ada@example.com", "display_name": "Ada", "password": "correct horse battery"}).to_string();
    let base = || {
        Request::builder()
            .method(Method::POST)
            .uri("/api/auth/register")
            .header(header::CONTENT_TYPE, "application/json")
    };

    let (s, _, b) = h.send(base().body(Body::from(body.clone())).unwrap()).await;
    assert_eq!(
        (s, code(&b)),
        (StatusCode::FORBIDDEN, "csrf_rejected"),
        "missing header"
    );
    let (s, _, b) = h
        .send(
            base()
                .header("x-tc-request", "1")
                .header(header::ORIGIN, "https://evil.example")
                .body(Body::from(body.clone()))
                .unwrap(),
        )
        .await;
    assert_eq!(
        (s, code(&b)),
        (StatusCode::FORBIDDEN, "csrf_rejected"),
        "foreign origin"
    );
    let (s, _, b) = h
        .send(
            base()
                .header("x-tc-request", "1")
                .header("sec-fetch-site", "cross-site")
                .body(Body::from(body.clone()))
                .unwrap(),
        )
        .await;
    assert_eq!(
        (s, code(&b)),
        (StatusCode::FORBIDDEN, "csrf_rejected"),
        "cross-site fetch"
    );
    let (s, _, _) = h
        .send(
            base()
                .header("x-tc-request", "1")
                .header(header::ORIGIN, ORIGIN)
                .body(Body::from(body))
                .unwrap(),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED);
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn sign_in_is_rate_limited() {
    let h = Harness::with(|s| s.rate_limits.signin_per_minute_account = 3).await;
    h.register("ada@example.com").await;
    for _ in 0..3 {
        let (s, _, _) = h
            .call(
                Method::POST,
                "/api/auth/sign-in",
                Some(json!({"email": "ada@example.com", "password": "wrong password!"})),
                None,
            )
            .await;
        assert_eq!(s, StatusCode::UNAUTHORIZED);
    }
    let (s, _, b) = h
        .call(
            Method::POST,
            "/api/auth/sign-in",
            Some(json!({"email": "ada@example.com", "password": "correct horse battery"})),
            None,
        )
        .await;
    assert_eq!(
        (s, code(&b)),
        (StatusCode::TOO_MANY_REQUESTS, "rate_limited")
    );
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn registration_is_rate_limited_per_ip() {
    let h = Harness::with(|s| s.rate_limits.register_per_hour_ip = 2).await;
    let (s, _, _) = h.register("bad-email").await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    let (s, _, _) = h.register("also-bad").await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    let (s, _, b) = h.register("ada@example.com").await;
    assert_eq!(
        (s, code(&b)),
        (StatusCode::TOO_MANY_REQUESTS, "rate_limited")
    );
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn input_validation() {
    let h = Harness::new().await;
    let cases = [
        (
            json!({"email": "nope", "display_name": "Ada", "password": "correct horse battery"}),
            "email",
            "invalid_email",
        ),
        (
            json!({"email": "a@example.com", "display_name": "Ada", "password": "short"}),
            "password",
            "password_too_short",
        ),
        (
            json!({"email": "a@example.com", "display_name": "Ada", "password": "1234567890"}),
            "password",
            "password_too_common",
        ),
        (
            json!({"email": "a@example.com", "display_name": "   ", "password": "correct horse battery"}),
            "display_name",
            "required",
        ),
    ];
    for (body, field, c) in cases {
        let (s, _, b) = h
            .call(Method::POST, "/api/auth/register", Some(body), None)
            .await;
        assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            (b["error"]["field"].as_str().unwrap(), code(&b)),
            (field, c)
        );
    }
    let (_, cookie, _) = h.register("ada@example.com").await;
    let cookie = cookie.unwrap();
    let (s, _, b) = h
        .call(
            Method::POST,
            "/api/workspaces",
            Some(json!({"name": "x".repeat(101)})),
            Some(&cookie),
        )
        .await;
    assert_eq!(
        (s, code(&b)),
        (StatusCode::UNPROCESSABLE_ENTITY, "too_long")
    );
    let (s, _, _) = h
        .call(
            Method::POST,
            "/api/workspaces",
            Some(json!({"wrong": 1})),
            Some(&cookie),
        )
        .await;
    assert!(s.is_client_error());
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn vertical_slice_persists_order() {
    let h = Harness::new().await;
    let (_, cookie, _) = h.register("ada@example.com").await;
    let cookie = cookie.unwrap();
    let (ws, board, lists) = board_with_lists(&h, &cookie, &["To do", "Doing", "Done"]).await;
    let (todo, doing) = (&lists[0], &lists[1]);
    let brief = add_card(&h, &cookie, &ws, &board, todo, "Brief").await;
    let draft = add_card(&h, &cookie, &ws, &board, todo, "Draft").await;
    let review = add_card(&h, &cookie, &ws, &board, todo, "Review").await;

    // Workspace and board listings.
    let (_, _, b) = h
        .call(Method::GET, "/api/workspaces", None, Some(&cookie))
        .await;
    assert_eq!(b["workspaces"][0]["role"], "owner");
    let (_, _, b) = h
        .call(
            Method::GET,
            &format!("/api/workspaces/{ws}/boards"),
            None,
            Some(&cookie),
        )
        .await;
    assert_eq!(b["boards"][0]["title"], "Launch");

    // Lists keep creation order.
    let (_, _, b) = h
        .call(
            Method::GET,
            &format!("/api/workspaces/{ws}/boards/{board}"),
            None,
            Some(&cookie),
        )
        .await;
    let titles: Vec<&str> = b["board"]["lists"]
        .as_array()
        .unwrap()
        .iter()
        .map(|l| l["title"].as_str().unwrap())
        .collect();
    assert_eq!(titles, ["To do", "Doing", "Done"]);

    // Move "Draft" to "Doing" (empty list).
    let mv = |card: &str, body: Value| {
        let path = format!("/api/workspaces/{ws}/boards/{board}/cards/{card}/move");
        let cookie = cookie.clone();
        let h = &h;
        async move { h.call(Method::POST, &path, Some(body), Some(&cookie)).await }
    };
    let (s, _, b) = mv(&draft, json!({"to_list_id": doing})).await;
    assert_eq!(s, StatusCode::OK, "{b}");
    assert_eq!(b["card"]["list_id"], doing.as_str());
    // Reorder within "To do": Review before Brief.
    let (s, _, _) = mv(&review, json!({"to_list_id": todo, "next_card_id": brief})).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(
        card_titles(&h, &cookie, &ws, &board, todo).await,
        ["Review", "Brief"]
    );
    assert_eq!(
        card_titles(&h, &cookie, &ws, &board, doing).await,
        ["Draft"]
    );
    // Move Brief into Doing before Draft.
    let (s, _, _) = mv(&brief, json!({"to_list_id": doing, "next_card_id": draft})).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(
        card_titles(&h, &cookie, &ws, &board, doing).await,
        ["Brief", "Draft"]
    );
    // A neighbour from another list is rejected as stale.
    let (s, _, b) = mv(
        &review,
        json!({"to_list_id": doing, "prev_card_id": review}),
    )
    .await;
    assert_eq!((s, code(&b)), (StatusCode::CONFLICT, "invalid_neighbour"));
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn cross_workspace_access_is_denied() {
    let h = Harness::new().await;
    let (_, a_cookie, _) = h.register("a@example.com").await;
    let a_cookie = a_cookie.unwrap();
    h.open_registration(&a_cookie).await;
    let (_, b_cookie, _) = h.register("b@example.com").await;
    let b_cookie = b_cookie.unwrap();

    let (a_ws, a_board, a_lists) = board_with_lists(&h, &a_cookie, &["A list"]).await;
    let a_card = add_card(&h, &a_cookie, &a_ws, &a_board, &a_lists[0], "Secret").await;
    let (b_ws, b_board, b_lists) = board_with_lists(&h, &b_cookie, &["B list"]).await;
    let a_list = &a_lists[0];

    let attempts: Vec<(Method, String, Option<Value>)> = vec![
        (Method::GET, format!("/api/workspaces/{a_ws}/boards"), None),
        (
            Method::POST,
            format!("/api/workspaces/{a_ws}/boards"),
            Some(json!({"title": "x"})),
        ),
        (
            Method::GET,
            format!("/api/workspaces/{a_ws}/boards/{a_board}"),
            None,
        ),
        (
            Method::GET,
            format!("/api/workspaces/{b_ws}/boards/{a_board}"),
            None,
        ),
        (
            Method::POST,
            format!("/api/workspaces/{a_ws}/boards/{a_board}/lists"),
            Some(json!({"title": "x"})),
        ),
        (
            Method::POST,
            format!("/api/workspaces/{b_ws}/boards/{a_board}/lists"),
            Some(json!({"title": "x"})),
        ),
        (
            Method::POST,
            format!("/api/workspaces/{a_ws}/boards/{a_board}/lists/{a_list}/cards"),
            Some(json!({"title": "x"})),
        ),
        (
            Method::POST,
            format!("/api/workspaces/{b_ws}/boards/{b_board}/lists/{a_list}/cards"),
            Some(json!({"title": "x"})),
        ),
        (
            Method::POST,
            format!("/api/workspaces/{a_ws}/boards/{a_board}/cards/{a_card}/move"),
            Some(json!({"to_list_id": a_list})),
        ),
        (
            Method::POST,
            format!("/api/workspaces/{b_ws}/boards/{b_board}/cards/{a_card}/move"),
            Some(json!({"to_list_id": b_lists[0]})),
        ),
        (
            Method::POST,
            format!("/api/workspaces/{b_ws}/boards/{b_board}/cards/{a_card}/move"),
            Some(json!({"to_list_id": a_list})),
        ),
    ];
    for (m, p, body) in attempts {
        let (s, _, b) = h.call(m.clone(), &p, body, Some(&b_cookie)).await;
        assert_eq!(
            (s, code(&b)),
            (StatusCode::NOT_FOUND, "not_found"),
            "{m} {p} → {b}"
        );
    }
    let (_, _, b) = h
        .call(Method::GET, "/api/workspaces", None, Some(&b_cookie))
        .await;
    assert_eq!(b["workspaces"].as_array().unwrap().len(), 1);
    // A's data is unchanged.
    assert_eq!(
        card_titles(&h, &a_cookie, &a_ws, &a_board, a_list).await,
        ["Secret"]
    );
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn security_headers_and_secure_cookie_mode() {
    let h = Harness::with(|s| s.cookie_secure = true).await;
    let (s, hdrs, b) = h
        .call(Method::POST, "/api/auth/register", Some(json!({"email": "ada@example.com", "display_name": "Ada", "password": "correct horse battery"})), None)
        .await;
    assert_eq!(s, StatusCode::CREATED, "{b}");
    let set_cookie = hdrs.get(header::SET_COOKIE).unwrap().to_str().unwrap();
    assert!(set_cookie.starts_with("__Host-tc_session="));
    assert!(set_cookie.contains("; Secure"));
    for name in [
        "content-security-policy",
        "x-content-type-options",
        "referrer-policy",
        "x-frame-options",
        "strict-transport-security",
    ] {
        assert!(hdrs.contains_key(name), "missing {name}");
    }
    assert_eq!(hdrs.get(header::CACHE_CONTROL).unwrap(), "no-store");
    assert!(hdrs["content-security-policy"]
        .to_str()
        .unwrap()
        .contains("frame-ancestors 'none'"));
    // The dev cookie name is not accepted in secure mode.
    let token = set_cookie
        .split(';')
        .next()
        .unwrap()
        .split_once('=')
        .unwrap()
        .1;
    let (s, _, _) = h
        .call(
            Method::GET,
            "/api/me",
            None,
            Some(&format!("tc_session={token}")),
        )
        .await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
    let (s, _, _) = h
        .call(
            Method::GET,
            "/api/me",
            None,
            Some(&format!("__Host-tc_session={token}")),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    h.t.cleanup().await;
}
