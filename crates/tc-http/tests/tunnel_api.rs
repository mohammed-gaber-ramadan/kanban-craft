//! Who may control OpenAI's tunnel, and what its settings give away (nothing).
//! The program itself is exercised by `scripts/verify-chatgpt-tunnel.mjs`.

mod common;

use axum::extract::ConnectInfo;
use axum::http::{Method, StatusCode};
use axum::{Extension, Router};
use common::*;
use serde_json::json;
use std::net::SocketAddr;
use tc_http::{router, AppState};

const PATH: &str = "/api/chatgpt/tunnel";
const ID: &str = "tunnel_0123456789abcdef0123456789abcdef";

/// The same server, able to run a tunnel, asked from `peer`.
fn with_tunnel(h: &Harness, folder: &std::path::Path, peer: [u8; 4]) -> Router {
    let mut settings = (*h.state.settings).clone();
    settings.data_dir = folder.to_owned();
    settings.tunnel = Some(tc_http::tunnel::Setup {
        mcp_url: "http://localhost:8787/mcp".into(),
        program: None,
        control_plane: None,
    });
    let state = AppState::new(h.t.db.clone(), settings);
    router(state).layer(Extension(ConnectInfo(SocketAddr::from((peer, 40000)))))
}

#[tokio::test]
async fn only_the_administrator_at_this_computer_controls_it() {
    let mut h = Harness::new().await;
    let (admin, _) = h.user("admin@example.com", None).await;
    let (member, _) = h.user("member@example.com", Some(&admin)).await;
    let folder = std::env::temp_dir().join(format!("kc-tunnel-{}", uuid::Uuid::new_v4()));

    // A server that can't run it says so, and has no controls.
    let r = h.get(PATH, &admin).await;
    assert_eq!(
        (r.body["available"].clone(), r.body["reason"].clone()),
        (json!(false), json!("server"))
    );
    assert_eq!(
        h.post(&format!("{PATH}/start"), json!({}), &admin)
            .await
            .status,
        StatusCode::FORBIDDEN
    );

    let near = with_tunnel(&h, &folder, [127, 0, 0, 1]);
    let far = with_tunnel(&h, &folder, [192, 168, 1, 20]);
    h.app = far.clone();
    assert_eq!(h.get(PATH, &admin).await.body["reason"], "elsewhere");
    h.app = near.clone();
    assert_eq!(h.get(PATH, &admin).await.body["available"], true);
    assert_eq!(h.get(PATH, &member).await.body["reason"], "admin");
    assert_eq!(
        h.call(Method::GET, PATH, None, None).await.status,
        StatusCode::UNAUTHORIZED
    );
    for (server, who) in [(near, &member), (far, &admin)] {
        h.app = server;
        for (method, path) in [
            (Method::PUT, PATH.to_owned()),
            (Method::DELETE, PATH.to_owned()),
            (Method::POST, format!("{PATH}/install")),
            (Method::POST, format!("{PATH}/start")),
            (Method::POST, format!("{PATH}/stop")),
        ] {
            let r = h
                .call(method, &path, Some(json!({ "tunnel_id": ID })), Some(who))
                .await;
            assert_eq!(r.status, StatusCode::FORBIDDEN, "{path}");
        }
    }
    h.t.cleanup().await;
}

#[cfg(windows)]
#[tokio::test]
async fn settings_are_checked_and_the_key_stays_secret() {
    let mut h = Harness::new().await;
    let (admin, _) = h.user("admin@example.com", None).await;
    let folder = std::env::temp_dir().join(format!("kc-tunnel-{}", uuid::Uuid::new_v4()));
    h.app = with_tunnel(&h, &folder, [127, 0, 0, 1]);
    let s = &h;
    let save = |body: serde_json::Value| s.call(Method::PUT, PATH, Some(body), Some(&admin));
    for (body, code) in [
        (
            json!({ "tunnel_id": "tunnel_1", "api_key": "sk-x" }),
            "invalid_tunnel_id",
        ),
        (json!({ "tunnel_id": ID }), "api_key_required"),
        (
            json!({ "tunnel_id": ID, "api_key": "kc_pat_wrong" }),
            "invalid_api_key",
        ),
        (
            json!({ "tunnel_id": ID, "api_key": "sk-admin-too-much" }),
            "invalid_api_key",
        ),
    ] {
        let r = save(body).await;
        assert_eq!(r.code(), code);
    }
    let start = format!("{PATH}/start");
    assert_eq!(
        s.post(&start, json!({}), &admin).await.code(),
        "tunnel_not_installed"
    );

    let r = save(json!({ "tunnel_id": ID, "api_key": "sk-proj-very-secret" })).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(
        (r.body["tunnel_id"].clone(), r.body["has_key"].clone()),
        (json!(ID), json!(true))
    );
    assert_eq!(
        (r.body["on"].clone(), r.body["state"].clone()),
        (json!(false), json!("off"))
    );
    // Neither an answer nor a file holds it.
    assert!(!r.body.to_string().contains("very-secret"));
    for file in std::fs::read_dir(folder.join("chatgpt")).unwrap() {
        let text = std::fs::read(file.unwrap().path()).unwrap();
        assert!(!String::from_utf8_lossy(&text).contains("very-secret"));
    }
    // The id can change without giving the key again.
    let other = ID.replace('0', "9");
    assert_eq!(
        save(json!({ "tunnel_id": other })).await.body["tunnel_id"],
        other
    );

    let r = s.call(Method::DELETE, PATH, None, Some(&admin)).await;
    assert_eq!(
        (r.body["tunnel_id"].clone(), r.body["has_key"].clone()),
        (serde_json::Value::Null, json!(false))
    );
    let left = std::fs::read_dir(folder.join("chatgpt")).unwrap().count();
    assert_eq!(left, 0, "nothing stays behind");
    let _ = std::fs::remove_dir_all(folder);
    h.t.cleanup().await;
}
