//! Shared harness for API integration tests: the real router against a throwaway
//! database accessed through the restricted `tc_app` role.
#![allow(dead_code)]

pub mod exporting;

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

pub const ORIGIN: &str = "http://localhost:8787";

pub struct Harness {
    pub app: Router,
    pub t: TestDb,
    /// The real-time hub of this app (to observe published events).
    pub hub: std::sync::Arc<tc_http::realtime::Hub>,
    /// The app state (to drive the automation scheduler in tests).
    pub state: AppState,
}

pub struct Resp {
    pub status: StatusCode,
    pub headers: HeaderMap,
    pub body: Value,
}

impl Resp {
    pub fn code(&self) -> &str {
        self.body["error"]["code"].as_str().unwrap_or("")
    }
}

impl Harness {
    pub async fn new() -> Self {
        Self::with(|_| {}).await
    }

    /// With a data folder of its own.
    pub async fn in_dir(dir: std::path::PathBuf) -> Self {
        Self::with(|s| s.data_dir = dir).await
    }

    pub async fn with(change: impl FnOnce(&mut HttpSettings)) -> Self {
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
        change(&mut settings);
        let state = AppState::new(t.db.clone(), settings);
        let hub = state.hub.clone();
        let app =
            router(state.clone()).layer(MockConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40000))));
        Self { app, t, hub, state }
    }

    pub async fn call(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
        cookie: Option<&str>,
    ) -> Resp {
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
        Resp {
            status,
            headers,
            body,
        }
    }

    /// A request with a raw body (file uploads); the response body is kept as bytes
    /// in `Resp::body` only when it is JSON, otherwise as a string.
    pub async fn raw(
        &self,
        method: Method,
        path: &str,
        bytes: Vec<u8>,
        content_type: &str,
        cookie: &str,
    ) -> (StatusCode, HeaderMap, Vec<u8>) {
        let req = Request::builder()
            .method(method)
            .uri(path)
            .header("x-tc-request", "1")
            .header(header::ORIGIN, ORIGIN)
            .header(header::COOKIE, cookie)
            .header(header::CONTENT_TYPE, content_type)
            .body(Body::from(bytes))
            .unwrap();
        let res = self.app.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let headers = res.headers().clone();
        let body = res.into_body().collect().await.unwrap().to_bytes().to_vec();
        (status, headers, body)
    }

    pub async fn get(&self, path: &str, cookie: &str) -> Resp {
        self.call(Method::GET, path, None, Some(cookie)).await
    }
    pub async fn post(&self, path: &str, body: Value, cookie: &str) -> Resp {
        self.call(Method::POST, path, Some(body), Some(cookie))
            .await
    }
    pub async fn patch(&self, path: &str, body: Value, cookie: &str) -> Resp {
        self.call(Method::PATCH, path, Some(body), Some(cookie))
            .await
    }

    /// Registers a user (opening registration with `admin_cookie` when needed)
    /// and returns `(cookie, user id)`.
    pub async fn user(&self, email: &str, admin_cookie: Option<&str>) -> (String, uuid::Uuid) {
        if let Some(admin) = admin_cookie {
            let r = self
                .call(
                    Method::PUT,
                    "/api/admin/registration",
                    Some(json!({"open_registration": true})),
                    Some(admin),
                )
                .await;
            assert_eq!(r.status, StatusCode::OK);
        }
        let r = self
            .call(
                Method::POST,
                "/api/auth/register",
                Some(json!({"email": email, "display_name": "User", "password": "correct horse battery"})),
                None,
            )
            .await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
        let cookie = r
            .headers
            .get(header::SET_COOKIE)
            .unwrap()
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_string();
        let id = r.body["user"]["id"].as_str().unwrap().parse().unwrap();
        (cookie, id)
    }
}

/// Workspace → board → lists; returns ids.
pub struct Board {
    pub ws: String,
    pub board: String,
    pub lists: Vec<String>,
}

impl Board {
    pub fn base(&self) -> String {
        format!("/api/workspaces/{}/boards/{}", self.ws, self.board)
    }
}

pub async fn board_with_lists(h: &Harness, cookie: &str, names: &[&str]) -> Board {
    let r = h
        .post("/api/workspaces", json!({"name": "Studio"}), cookie)
        .await;
    assert_eq!(r.status, StatusCode::CREATED);
    let ws = r.body["workspace"]["id"].as_str().unwrap().to_string();
    board_in(h, cookie, &ws, names).await
}

pub async fn board_in(h: &Harness, cookie: &str, ws: &str, names: &[&str]) -> Board {
    let r = h
        .post(
            &format!("/api/workspaces/{ws}/boards"),
            json!({"title": "Launch"}),
            cookie,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let board = r.body["board"]["id"].as_str().unwrap().to_string();
    let mut lists = Vec::new();
    for n in names {
        let r = h
            .post(
                &format!("/api/workspaces/{ws}/boards/{board}/lists"),
                json!({"title": n}),
                cookie,
            )
            .await;
        assert_eq!(r.status, StatusCode::CREATED);
        lists.push(r.body["list"]["id"].as_str().unwrap().to_string());
    }
    Board {
        ws: ws.to_string(),
        board,
        lists,
    }
}

pub async fn add_card(h: &Harness, cookie: &str, b: &Board, list: &str, title: &str) -> Value {
    let r = h
        .post(
            &format!("{}/lists/{list}/cards", b.base()),
            json!({"title": title}),
            cookie,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    r.body["card"].clone()
}

pub async fn titles_in(h: &Harness, cookie: &str, b: &Board, list: &str) -> Vec<String> {
    let r = h.get(&b.base(), cookie).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    r.body["board"]["cards"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| c["list_id"] == list)
        .map(|c| c["title"].as_str().unwrap().to_string())
        .collect()
}
