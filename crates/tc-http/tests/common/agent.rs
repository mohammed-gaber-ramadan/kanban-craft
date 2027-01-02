//! What the tests of the Crafty share: a server with stand-ins for the
//! AI providers, people at browsers, and answers that come in piece by piece.
//!
//! Needs Node on the path, as building the web app does. Nothing here reaches
//! the internet, and nothing here proves that a real account works.

#![allow(dead_code)]

use crate::common::*;
use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::{header, Method, Request, StatusCode};
use axum::Extension;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::SocketAddr;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};
use tower::ServiceExt;
use uuid::Uuid;

// ------------------------------------------------------------ the stand-in

pub struct Standin {
    child: Child,
    pub port: u16,
}

impl Drop for Standin {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Standin {
    /// Starts `scripts/<script>`.
    pub fn start(script: &str) -> Self {
        let script = format!("{}/../../scripts/{script}", env!("CARGO_MANIFEST_DIR"));
        let mut child = Command::new("node")
            .arg(script)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .expect("these tests need Node (it also builds the web app)");
        let mut line = String::new();
        BufReader::new(child.stdout.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        let port = line.trim().rsplit(':').next().unwrap().parse().unwrap();
        Self { child, port }
    }

    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    pub fn http(&self, method: &str, path: &str, body: Value) -> Value {
        let body = if method == "GET" {
            String::new()
        } else {
            body.to_string()
        };
        let mut s = std::net::TcpStream::connect(("127.0.0.1", self.port)).unwrap();
        write!(
            s,
            "{method} {path} HTTP/1.0\r\nHost: 127.0.0.1\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
        let mut answer = String::new();
        s.read_to_string(&mut answer).unwrap();
        serde_json::from_str(answer.split_once("\r\n\r\n").unwrap().1).unwrap_or(Value::Null)
    }

    pub fn set(&self, v: Value) {
        self.http("POST", "/_set", v);
    }

    pub fn log(&self) -> Vec<Value> {
        self.http("GET", "/_log", Value::Null)
            .as_array()
            .unwrap()
            .clone()
    }

    /// How often `what` was asked for, by `account` if given.
    pub fn count(&self, what: &str, account: Option<&str>) -> usize {
        self.log()
            .iter()
            .filter(|l| l["what"] == what && account.is_none_or(|a| l["account"] == a))
            .count()
    }
}

// ---------------------------------------------------------------- the server

pub struct Lab {
    pub h: Harness,
    /// The provider this is about.
    pub s: Standin,
    /// The one that must not be asked instead.
    pub other: Option<Standin>,
}

/// One browser: a session, and how its requests arrive.
#[derive(Clone)]
pub struct Browser {
    pub cookie: String,
    pub id: Uuid,
}

/// An answer that is still coming in.
pub struct Stream {
    pub status: StatusCode,
    pub body: Body,
    pub rest: String,
}

impl Stream {
    /// The next line, or `None` at the end.
    pub async fn line(&mut self) -> Option<Value> {
        loop {
            if let Some((line, rest)) = self.rest.clone().split_once('\n') {
                self.rest = rest.into();
                return Some(serde_json::from_str(line).unwrap());
            }
            let frame = tokio::time::timeout(Duration::from_secs(15), self.body.frame())
                .await
                .expect("the answer neither goes on nor ends")?;
            let data = frame.unwrap().into_data().unwrap();
            self.rest.push_str(std::str::from_utf8(&data).unwrap());
        }
    }

    /// Reads until there is text.
    pub async fn until_text(&mut self) {
        while self.line().await.expect("an answer")["type"] != "text" {}
    }

    /// The last line, and all the text before it.
    pub async fn end(mut self) -> (Value, String) {
        let (mut last, mut text) = (Value::Null, String::new());
        while let Some(l) = self.line().await {
            text.push_str(l["text"].as_str().unwrap_or(""));
            last = l;
        }
        (last, text)
    }
}

pub fn data_dir() -> std::path::PathBuf {
    std::env::temp_dir().join(format!("kc-agent-{}", Uuid::new_v4()))
}
impl Lab {
    /// The same server, asked from this address.
    pub fn seen_from(h: &Harness, peer: [u8; 4]) -> axum::Router {
        tc_http::router(h.state.clone())
            .layer(Extension(ConnectInfo(SocketAddr::from((peer, 40000)))))
    }

    pub async fn send(&self, req: Request<Body>) -> axum::response::Response {
        self.h.app.clone().oneshot(req).await.unwrap()
    }

    pub fn request(
        method: Method,
        path: &str,
        who: &Browser,
        body: Option<Value>,
    ) -> Request<Body> {
        let b = Request::builder()
            .method(method)
            .uri(path)
            .header(header::HOST, "localhost:8787")
            .header("x-tc-request", "1")
            .header(header::ORIGIN, ORIGIN)
            .header(header::COOKIE, &who.cookie)
            .header(header::CONTENT_TYPE, "application/json");
        b.body(body.map_or(Body::empty(), |v| Body::from(v.to_string())))
            .unwrap()
    }

    pub async fn call(
        &self,
        method: Method,
        path: &str,
        who: &Browser,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let res = self.send(Self::request(method, path, who, body)).await;
        let status = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    pub async fn get(&self, path: &str, who: &Browser) -> Value {
        let (s, v) = self.call(Method::GET, path, who, None).await;
        assert_eq!(s, StatusCode::OK, "{path}: {v}");
        v
    }

    pub async fn post(&self, path: &str, who: &Browser, body: Value) -> Value {
        let (s, v) = self.call(Method::POST, path, who, Some(body)).await;
        assert!(s.is_success(), "{path}: {s} {v}");
        v
    }

    /// The code of a refusal.
    pub async fn refused(&self, method: Method, path: &str, who: &Browser, body: Value) -> String {
        let (s, v) = self.call(method, path, who, Some(body)).await;
        assert!(!s.is_success(), "{path} was not refused: {v}");
        v["error"]["code"].as_str().unwrap_or("").into()
    }

    pub async fn user(&self, email: &str, admin: Option<&Browser>) -> Browser {
        let (cookie, id) = self.h.user(email, admin.map(|a| a.cookie.as_str())).await;
        Browser { cookie, id }
    }

    /// The same person in another browser.
    pub async fn again(&self, email: &str) -> Browser {
        let r = self
            .h
            .call(
                Method::POST,
                "/api/auth/sign-in",
                Some(json!({ "email": email, "password": "correct horse battery" })),
                None,
            )
            .await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        let cookie = r.headers[header::SET_COOKIE].to_str().unwrap();
        Browser {
            cookie: cookie.split(';').next().unwrap().into(),
            id: r.body["user"]["id"].as_str().unwrap().parse().unwrap(),
        }
    }

    pub fn brief() -> Value {
        json!({ "request_id": Uuid::new_v4(), "kind": "brief", "tz": "UTC", "provider": "chatgpt_plan" })
    }

    pub async fn ask(&self, who: &Browser, b: &Board, mut body: Value) -> Stream {
        if body["signed_in_as"].is_null() {
            body["signed_in_as"] = json!(who.id);
        }
        if body["provider"].is_null() {
            body["provider"] = json!("chatgpt_plan");
        }
        let path = format!("{}/agent/ask", b.base());
        let res = self
            .send(Self::request(Method::POST, &path, who, Some(body)))
            .await;
        Stream {
            status: res.status(),
            body: res.into_body(),
            rest: String::new(),
        }
    }

    /// A question that is answered: the first line and the text.
    pub async fn answered(&self, who: &Browser, b: &Board, body: Value) -> (Value, String) {
        let mut s = self.ask(who, b, body).await;
        if s.status != StatusCode::OK {
            let v = s.body.collect().await.unwrap().to_bytes();
            panic!("{}: {}", s.status, String::from_utf8_lossy(&v));
        }
        let first = s.line().await.unwrap();
        assert_eq!(first["type"], "data");
        let (last, text) = s.end().await;
        assert_eq!(last["type"], "done", "{last}");
        (first, text)
    }

    /// A question that isn't: before anything starts, or on the way.
    pub async fn unanswered(&self, who: &Browser, b: &Board, body: Value) -> String {
        let s = self.ask(who, b, body).await;
        if s.status == StatusCode::OK {
            let (last, _) = s.end().await;
            assert_eq!(last["type"], "stopped", "{last}");
            return last["code"].as_str().unwrap().into();
        }
        let v: Value =
            serde_json::from_slice(&s.body.collect().await.unwrap().to_bytes()).unwrap_or_default();
        v["error"]["code"].as_str().unwrap_or("").into()
    }

    /// One value, read as the system.
    pub async fn db<T>(&self, sql: &str) -> T
    where
        T: Send + Unpin + sqlx::Type<sqlx::Postgres> + for<'a> sqlx::Decode<'a, sqlx::Postgres>,
    {
        let mut tx = self.h.t.owner.begin().await.unwrap();
        sqlx::query("set local application_name = 'tc_system'")
            .execute(&mut *tx)
            .await
            .unwrap();
        let v = sqlx::query_scalar(sql).fetch_one(&mut *tx).await.unwrap();
        tx.commit().await.unwrap();
        v
    }

    /// Waits for something that happens right after an answer was given.
    /// Something a person or the system did meanwhile.
    pub async fn sql(&self, sql: &str) {
        let mut tx = self.h.t.owner.begin().await.unwrap();
        for s in ["set local application_name = 'tc_system'", sql] {
            sqlx::raw_sql(s).execute(&mut *tx).await.unwrap();
        }
        tx.commit().await.unwrap();
    }

    pub async fn soon(&self, what: &str, f: impl Fn(&Standin) -> bool) {
        let start = Instant::now();
        while !f(&self.s) {
            assert!(
                start.elapsed() < Duration::from_secs(10),
                "not yet: {what}; {:?}",
                self.s.log().iter().map(|e| &e["what"]).collect::<Vec<_>>()
            );
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }
}
