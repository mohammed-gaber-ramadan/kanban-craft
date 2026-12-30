//! An AI client for tests: speaks JSON-RPC to `POST /mcp` with an access token,
//! over the same router as everything else.
#![allow(dead_code)]

use crate::common::{Harness, Resp};
use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;

pub const ALL: &[&str] = &["write", "boards", "automation", "delete"];

pub struct Agent<'a> {
    pub h: &'a Harness,
    pub secret: String,
    pub token_id: String,
}

/// Creates a token for a signed-in person; returns the raw answer.
pub async fn create_token(h: &Harness, cookie: &str, body: Value) -> Resp {
    h.post("/api/me/tokens", body, cookie).await
}

/// A client with a new token.
pub async fn agent<'a>(
    h: &'a Harness,
    cookie: &str,
    scopes: &[&str],
    workspaces: Option<Vec<&str>>,
) -> Agent<'a> {
    let r = create_token(
        h,
        cookie,
        json!({ "name": "Test client", "scopes": scopes, "workspace_ids": workspaces, "expires_in_days": 7 }),
    )
    .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    Agent {
        h,
        secret: r.body["secret"].as_str().unwrap().into(),
        token_id: r.body["token"]["id"].as_str().unwrap().into(),
    }
}

/// One raw request to `/mcp` with these headers.
pub async fn send(h: &Harness, headers: &[(&str, &str)], body: &str) -> Resp {
    let mut req = Request::builder()
        .method(Method::POST)
        .uri("/mcp")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::ACCEPT, "application/json, text/event-stream")
        .header(header::HOST, "localhost:8787");
    for (k, v) in headers {
        req = req.header(*k, *v);
    }
    let res = h
        .app
        .clone()
        .oneshot(req.body(Body::from(body.to_owned())).unwrap())
        .await
        .unwrap();
    let (parts, body) = res.into_parts();
    let bytes = body.collect().await.unwrap().to_bytes();
    Resp {
        status: parts.status,
        headers: parts.headers,
        body: serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    }
}

impl Agent<'_> {
    pub async fn rpc(&self, method: &str, params: Value) -> Resp {
        let auth = format!("Bearer {}", self.secret);
        let body = json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params });
        send(
            self.h,
            &[
                ("authorization", &auth),
                ("mcp-protocol-version", "2025-06-18"),
                ("user-agent", "test-client/1.0"),
            ],
            &body.to_string(),
        )
        .await
    }

    pub async fn tools(&self) -> Vec<String> {
        let r = self.rpc("tools/list", json!({})).await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        r.body["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["name"].as_str().unwrap().to_owned())
            .collect()
    }

    /// Calls a tool: `Ok` with its result or `Err` with its error object.
    pub async fn try_call(&self, tool: &str, args: Value) -> Result<Value, Value> {
        let r = self
            .rpc("tools/call", json!({ "name": tool, "arguments": args }))
            .await;
        assert_eq!(r.status, StatusCode::OK, "{tool}: {}", r.body);
        let result = &r.body["result"];
        let value = result["structuredContent"].clone();
        // Clients without structured content read the same thing as text.
        let text: Value =
            serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(text, value);
        if result["isError"] == true {
            Err(value["error"].clone())
        } else {
            Ok(value)
        }
    }

    pub async fn call(&self, tool: &str, args: Value) -> Value {
        self.try_call(tool, args.clone())
            .await
            .unwrap_or_else(|e| panic!("{tool} {args} failed: {e}"))
    }

    /// Calls a tool that needs the person's own approval: the client asks, the
    /// person says yes at their browser, and the client repeats the call.
    pub async fn approved(&self, cookie: &str, tool: &str, mut args: Value) -> Value {
        let e = self.refused(tool, args.clone()).await;
        assert_eq!(e["code"], "approval_needed", "{tool}: {e}");
        let id = e["approval_id"].as_str().unwrap();
        let r = self
            .h
            .post(
                &format!("/api/me/approvals/{id}/approve"),
                json!({}),
                cookie,
            )
            .await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        args["approval_id"] = json!(id);
        self.call(tool, args).await
    }

    pub async fn refused(&self, tool: &str, args: Value) -> Value {
        match self.try_call(tool, args.clone()).await {
            Err(e) => e,
            Ok(v) => panic!("{tool} {args} should fail but gave {v}"),
        }
    }
}
