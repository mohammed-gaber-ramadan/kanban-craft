//! Phase 1G, who gets in: access tokens (create, list, revoke, expire, limits,
//! never shown again), the MCP protocol itself, scopes, workspace limits and
//! isolation between people.

mod common;
#[path = "common/mcp.rs"]
mod mcp;

use axum::http::{Method, StatusCode};
use common::{add_card, board_in, board_with_lists, Harness};
use mcp::{agent, create_token, send, ALL};
use serde_json::{json, Value};

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn tokens_are_shown_once_and_managed_only_by_their_owner() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let (other, _) = h.user("other@example.com", Some(&owner)).await;
    let r = create_token(
        &h,
        &owner,
        json!({ "name": "  Claude Code ", "scopes": ["write"], "expires_in_days": 30 }),
    )
    .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let secret = r.body["secret"].as_str().unwrap().to_owned();
    assert!(secret.starts_with("kc_pat_") && secret.len() == 50);
    let token = r.body["token"].clone();
    assert_eq!(token["name"], "Claude Code");
    assert!(secret.starts_with(token["token_prefix"].as_str().unwrap()));

    // Afterwards nothing contains the secret or its hash.
    let list = h.get("/api/me/tokens", &owner).await;
    let text = list.body.to_string();
    assert!(!text.contains(&secret) && !text.contains("hash"));
    assert_eq!(list.body["tokens"].as_array().unwrap().len(), 1);
    assert_eq!(list.body["mcp"]["path"], "/mcp");
    let stored: (Vec<u8>, String) =
        sqlx::query_as("select token_hash, access_tokens::text from access_tokens")
            .fetch_one(&h.t.owner)
            .await
            .unwrap();
    assert_eq!(stored.0.len(), 32);
    assert!(!stored.1.contains(&secret[12..]));

    // Someone else neither sees nor revokes it.
    let theirs = h.get("/api/me/tokens", &other).await;
    assert_eq!(theirs.body["tokens"], json!([]));
    let path = format!("/api/me/tokens/{}/revoke", token["id"].as_str().unwrap());
    assert_eq!(
        h.post(&path, json!({}), &other).await.status,
        StatusCode::NOT_FOUND
    );

    // A token opens /mcp and nothing else.
    let auth = format!("Bearer {secret}");
    let ping = json!({"jsonrpc": "2.0", "id": 1, "method": "ping"}).to_string();
    let ok = send(&h, &[("authorization", &auth)], &ping).await;
    assert_eq!(ok.body["result"], json!({}));
    let req = axum::http::Request::builder()
        .uri("/api/me")
        .header("authorization", &auth)
        .body(axum::body::Body::empty())
        .unwrap();
    let res = tower::ServiceExt::oneshot(h.app.clone(), req)
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);

    // Used, then revoked: it stops at once.
    let list = h.get("/api/me/tokens", &owner).await;
    assert!(list.body["tokens"][0]["last_used_at"].is_string());
    assert_eq!(
        h.post(&path, json!({}), &owner).await.status,
        StatusCode::OK
    );
    let gone = send(&h, &[("authorization", &auth)], &ping).await;
    assert_eq!(gone.status, StatusCode::UNAUTHORIZED);
    assert!(gone.headers.contains_key("www-authenticate"));
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn tokens_expire_and_unusable_requests_are_refused() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let (other, _) = h.user("other@example.com", Some(&owner)).await;
    let theirs = board_with_lists(&h, &other, &["Todo"]).await;
    for (body, field) in [
        (json!({ "name": " ", "scopes": [] }), "name"),
        (json!({ "name": "x", "scopes": ["admin"] }), "scopes"),
        (
            json!({ "name": "x", "expires_in_days": 5000 }),
            "expires_in_days",
        ),
        (json!({ "name": "x", "workspace_ids": [] }), "workspace_ids"),
        // Someone else's workspace.
        (
            json!({ "name": "x", "workspace_ids": [theirs.ws] }),
            "workspace_ids",
        ),
    ] {
        let r = create_token(&h, &owner, body.clone()).await;
        assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        assert_eq!(r.body["error"]["field"], field, "{body}");
    }
    let a = agent(&h, &owner, &[], None).await;
    assert_eq!(a.rpc("ping", json!({})).await.status, StatusCode::OK);
    sqlx::query("update access_tokens set created_at = now() - interval '2 days', expires_at = now() - interval '1 second'")
        .execute(&h.t.owner)
        .await
        .unwrap();
    assert_eq!(
        a.rpc("ping", json!({})).await.status,
        StatusCode::UNAUTHORIZED
    );
    let list = h.get("/api/me/tokens", &owner).await;
    assert_eq!(list.body["tokens"][0]["expired"], true);

    // At most 25 usable tokens; the expired one doesn't count.
    sqlx::query(
        "insert into access_tokens (id, user_id, name, token_hash, token_prefix)
         select gen_random_uuid(), user_id, 'x', sha256(n::text::bytea), 'kc_pat_x'
         from access_tokens, generate_series(1, 24) n",
    )
    .execute(&h.t.owner)
    .await
    .unwrap();
    let r = create_token(&h, &owner, json!({ "name": "x" })).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let r = create_token(&h, &owner, json!({ "name": "x" })).await;
    assert_eq!(r.code(), "too_many_tokens");
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_protocol_is_spoken_strictly() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let a = agent(&h, &owner, ALL, None).await;
    let auth = format!("Bearer {}", a.secret);
    let r = a
        .rpc(
            "initialize",
            json!({ "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "t", "version": "1" } }),
        )
        .await;
    let hello = &r.body["result"];
    assert_eq!(hello["protocolVersion"], "2025-06-18");
    assert_eq!(hello["serverInfo"]["name"], "kanban-craft");
    assert!(hello["capabilities"]["tools"].is_object());
    assert_eq!(r.headers["cache-control"], "no-store");

    // Notifications get no answer.
    let note = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }).to_string();
    let r = send(&h, &[("authorization", &auth)], &note).await;
    assert_eq!((r.status, r.body), (StatusCode::ACCEPTED, Value::Null));

    let ping = json!({ "jsonrpc": "2.0", "id": "a", "method": "ping" });
    // Without a token, with a wrong one, from a strange web page, in an unknown
    // protocol version, and not JSON at all.
    let text = ping.to_string();
    for (headers, body, status) in [
        (vec![], text.as_str(), StatusCode::UNAUTHORIZED),
        (
            vec![("authorization", "Bearer kc_pat_nope")],
            text.as_str(),
            StatusCode::UNAUTHORIZED,
        ),
        (
            vec![
                ("authorization", auth.as_str()),
                ("origin", "https://evil.example"),
            ],
            text.as_str(),
            StatusCode::FORBIDDEN,
        ),
        (
            vec![
                ("authorization", auth.as_str()),
                ("mcp-protocol-version", "1999-01-01"),
            ],
            text.as_str(),
            StatusCode::BAD_REQUEST,
        ),
        (
            vec![("authorization", auth.as_str())],
            "{nope",
            StatusCode::BAD_REQUEST,
        ),
    ] {
        let r = send(&h, &headers, body).await;
        assert_eq!(r.status, status, "{headers:?}");
        assert!(r.body["error"]["message"].is_string());
    }
    let r = send(
        &h,
        &[("authorization", &auth), ("origin", common::ORIGIN)],
        &text,
    )
    .await;
    assert_eq!(r.body["id"], "a");
    let batch = json!([ping, { "jsonrpc": "2.0", "id": 2, "method": "nope" }]).to_string();
    let r = send(&h, &[("authorization", &auth)], &batch).await;
    assert_eq!(r.body.as_array().unwrap().len(), 2);
    assert_eq!(r.body[1]["error"]["code"], -32601);

    // There is nothing to GET (no event stream), and no sign-in
    // service but our own (tests/oauth_api.rs).
    let r = h.call(Method::GET, "/mcp", None, None).await;
    assert_eq!(r.status, StatusCode::METHOD_NOT_ALLOWED);
    let r = h
        .call(Method::GET, "/.well-known/openid-configuration", None, None)
        .await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    assert_eq!(r.body["error"], "not_found");

    // Unknown tools are protocol errors; bad arguments are for the model.
    let r = a.rpc("tools/call", json!({ "name": "drop_tables" })).await;
    assert_eq!(r.body["error"]["code"], -32602);
    let e = a
        .refused("create_card", json!({ "board": "x", "colour": 1 }))
        .await;
    assert_eq!(e["code"], "invalid_arguments");
    let e = a.refused("get_board", json!({ "board": 5 })).await;
    assert_eq!(e["message"], "`board` must be a string.");
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn scopes_decide_which_tools_exist() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let card = add_card(&h, &owner, &b, &b.lists[0], "One").await;

    let reader = agent(&h, &owner, &[], None).await;
    let tools = reader.tools().await;
    assert!(tools.contains(&"get_card".to_string()));
    for t in [
        "create_card",
        "create_board",
        "run_card_button",
        "delete_label",
    ] {
        assert!(!tools.contains(&t.to_string()), "{t}");
    }
    // Calling one anyway is refused too, and nothing changes.
    let e = reader
        .refused("create_card", json!({ "board": b.board, "title": "Two" }))
        .await;
    assert_eq!(e["code"], "missing_scope");
    assert_eq!(e["needed_scope"], "write");
    let e = reader
        .refused("archive_cards", json!({ "cards": [card["id"]] }))
        .await;
    assert_eq!(e["code"], "missing_scope");

    let writer = agent(&h, &owner, &["write"], None).await;
    writer
        .call("create_card", json!({ "board": b.board, "title": "Two" }))
        .await;
    for (tool, args, scope) in [
        ("create_board", json!({ "title": "x" }), "boards"),
        (
            "run_card_button",
            json!({ "button": "x", "board": b.board }),
            "automation",
        ),
        (
            "delete_label",
            json!({ "board": b.board, "label": "x", "confirm": true }),
            "delete",
        ),
    ] {
        let e = writer.refused(tool, args).await;
        assert_eq!(
            (e["code"].as_str(), e["needed_scope"].as_str()),
            (Some("missing_scope"), Some(scope))
        );
    }
    // A board template makes a board: that needs the right to manage boards.
    let e = writer
        .refused(
            "create_from_template",
            json!({ "template": "starter-bugs" }),
        )
        .await;
    assert_eq!(e["needed_scope"], "boards");

    let full = agent(&h, &owner, ALL, None).await;
    let n = full.tools().await.len();
    let shown = h.get("/api/me/tokens", &owner).await.body["mcp"]["tools"].clone();
    assert_eq!(json!(n), shown);
    let info = reader.call("get_connection_info", json!({})).await;
    assert_eq!(info["token"]["allows"], json!(["read"]));
    assert_eq!(info["acting_for"]["email"], "owner@example.com");
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_token_never_reaches_beyond_its_owner_and_workspaces() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let (other, other_id) = h.user("other@example.com", Some(&owner)).await;
    let mine = board_with_lists(&h, &owner, &["Todo"]).await;
    let second = board_with_lists(&h, &owner, &["Todo"]).await;
    let theirs = board_with_lists(&h, &other, &["Todo"]).await;
    let card = add_card(&h, &owner, &second, &second.lists[0], "Second").await;
    let foreign = add_card(&h, &other, &theirs, &theirs.lists[0], "Foreign secret").await;

    // Someone else's things don't exist, by id, address or search.
    let a = agent(&h, &owner, ALL, None).await;
    let address = format!(
        "http://localhost:8787/#/w/{}/b/{}/c/{}",
        theirs.ws,
        theirs.board,
        foreign["id"].as_str().unwrap()
    );
    for (tool, args) in [
        ("get_board", json!({ "board": theirs.board })),
        ("get_card", json!({ "card": foreign["id"] })),
        ("get_card", json!({ "card": address })),
        ("get_workspace", json!({ "workspace": theirs.ws })),
        ("archive_cards", json!({ "cards": [address] })),
        (
            "move_cards",
            json!({ "cards": [card["id"]], "to_list": "Todo", "to_board": theirs.board }),
        ),
        (
            "create_card",
            json!({ "board": theirs.board, "title": "x" }),
        ),
    ] {
        let e = a.refused(tool, args.clone()).await;
        let code = e["code"].as_str().unwrap();
        assert!(
            ["not_found", "invalid_items"].contains(&code),
            "{tool} {args}: {e}"
        );
        assert!(!e.to_string().contains("Foreign secret"));
    }
    let found = a.call("search_cards", json!({ "query": "Foreign" })).await;
    assert_eq!(found["total"], 0);

    // A token for one workspace sees nothing of the other.
    let limited = agent(&h, &owner, ALL, Some(vec![&mine.ws])).await;
    let ws = limited.call("list_workspaces", json!({})).await;
    assert_eq!(ws["workspaces"].as_array().unwrap().len(), 1);
    for (tool, args) in [
        ("get_board", json!({ "board": second.board })),
        ("get_card", json!({ "card": card["id"] })),
        (
            "update_card",
            json!({ "card": format!("http://x/#/w/{}/b/{}/c/{}", second.ws, second.board, card["id"].as_str().unwrap()), "title": "x" }),
        ),
    ] {
        assert_eq!(limited.refused(tool, args).await["code"], "not_found");
    }
    assert_eq!(
        limited.call("search_cards", json!({})).await["total"],
        json!(0)
    );
    let e = limited
        .refused("create_workspace", json!({ "name": "New" }))
        .await;
    assert_eq!(e["code"], "restricted_token");

    // Roles count exactly as in the app: a viewer's token only reads.
    h.t.add_member(second.ws.parse().unwrap(), other_id, "viewer")
        .await;
    let viewer = agent(&h, &other, ALL, None).await;
    viewer.call("get_card", json!({ "card": card["id"] })).await;
    let e = viewer
        .refused(
            "update_card",
            json!({ "card": card["id"], "title": "Changed" }),
        )
        .await;
    assert_eq!(e["code"], "forbidden");
    let e = viewer
        .refused(
            "archive_board",
            json!({ "board": second.board, "confirm": true }),
        )
        .await;
    assert_eq!(e["code"], "forbidden");

    // A private board stays private for a member's token.
    let hidden = board_in(&h, &owner, &second.ws, &["Todo"]).await;
    let r = h
        .patch(
            &hidden.base(),
            json!({ "visibility": "private", "expected_version": 1 }),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(
        viewer
            .refused("get_board", json!({ "board": hidden.board }))
            .await["code"],
        "not_found"
    );
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn too_many_calls_and_guesses_are_slowed_down() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let ping = json!({"jsonrpc": "2.0", "id": 1, "method": "ping"}).to_string();
    let mut last = StatusCode::OK;
    for _ in 0..40 {
        last = send(&h, &[("authorization", "Bearer kc_pat_guess")], &ping)
            .await
            .status;
    }
    assert_eq!(last, StatusCode::TOO_MANY_REQUESTS);
    // A valid token still works from the same address, up to its own limit.
    let a = agent(&h, &owner, &[], None).await;
    let mut slowed = 0;
    for _ in 0..305 {
        let r = a.rpc("ping", json!({})).await;
        if r.status == StatusCode::TOO_MANY_REQUESTS {
            assert_eq!(r.headers["retry-after"], "60");
            slowed += 1;
        }
    }
    assert!((4..=5).contains(&slowed), "{slowed}");
    h.t.cleanup().await;
}

/// Signing out ends browsers, not assistants; deleting the account ends both.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_assistant_outlives_a_sign_out_but_not_the_account() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let ws = board_with_lists(&h, &owner, &["Doing"]).await.ws;
    let (ann, ann_id) = h.user("ann@example.com", Some(&owner)).await;
    h.t.add_member(ws.parse().unwrap(), ann_id, "member").await;
    let hers = agent(&h, &ann, ALL, None).await;
    let owners = agent(&h, &owner, ALL, None).await;
    let listed = hers.call("list_workspaces", json!({})).await;
    assert!(listed.to_string().contains(&ws));

    let r = h
        .post("/api/me/sessions/end", json!({ "everywhere": true }), &ann)
        .await;
    assert!(r.status.is_success(), "{}", r.body);
    assert_eq!(
        h.get("/api/me/sessions", &ann).await.status,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(hers.rpc("ping", json!({})).await.status, StatusCode::OK);

    let body = json!({ "email": "ann@example.com", "password": "correct horse battery" });
    let r = h
        .call(Method::POST, "/api/auth/sign-in", Some(body), None)
        .await;
    let ann = r.headers["set-cookie"]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_owned();
    let r = h
        .post(
            "/api/me/deletion",
            json!({ "password": "correct horse battery", "acknowledged": true, "delete_workspaces": [] }),
            &ann,
        )
        .await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);
    for method in ["ping", "tools/list", "initialize"] {
        assert_eq!(
            hers.rpc(method, json!({})).await.status,
            StatusCode::UNAUTHORIZED,
            "{method}"
        );
    }
    // Other people's assistants go on.
    let listed = owners.call("list_workspaces", json!({})).await;
    assert!(listed.to_string().contains(&ws));
}
