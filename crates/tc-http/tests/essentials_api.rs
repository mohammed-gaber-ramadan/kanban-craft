//! Phase 1B API integration tests: card details/edit/duplicate/archive/restore,
//! list and board management, workspace editing and archiving, role-based
//! authorisation, cross-workspace denial and invalid cross-board references.

mod common;

use axum::http::{Method, StatusCode};
use common::*;
use serde_json::json;

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn card_details_edit_duplicate_move_archive_restore() {
    let h = Harness::new().await;
    let (c, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &c, &["To do", "Done"]).await;
    let (todo, done) = (&b.lists[0], &b.lists[1]);
    let card = add_card(&h, &c, &b, todo, "Draft").await;
    let id = card["id"].as_str().unwrap();
    add_card(&h, &c, &b, todo, "Other").await;

    let r = h.get(&format!("{}/cards/{id}", b.base()), &c).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.body["card"]["list_title"], "To do");
    assert_eq!(r.body["card"]["board_title"], "Launch");
    assert_eq!(r.body["card"]["description"], "");
    assert!(r.body["card"]["created_at"].is_string() && r.body["card"]["updated_at"].is_string());

    let r = h
        .patch(
            &format!("{}/cards/{id}", b.base()),
            json!({"title": "Final", "description": "# Notes\n**bold**", "expected_version": 1}),
            &c,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(
        (
            r.body["card"]["title"].as_str(),
            r.body["card"]["version"].as_i64()
        ),
        (Some("Final"), Some(2))
    );
    let r = h
        .patch(
            &format!("{}/cards/{id}", b.base()),
            json!({"title": "Stale", "expected_version": 1}),
            &c,
        )
        .await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::CONFLICT, "version_conflict")
    );
    let r = h
        .patch(
            &format!("{}/cards/{id}", b.base()),
            json!({"title": "   ", "expected_version": 2}),
            &c,
        )
        .await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::UNPROCESSABLE_ENTITY, "required")
    );
    let long = "x".repeat(20_001);
    let r = h
        .patch(
            &format!("{}/cards/{id}", b.base()),
            json!({"description": long, "expected_version": 2}),
            &c,
        )
        .await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::UNPROCESSABLE_ENTITY, "too_long")
    );

    let r = h
        .post(
            &format!("{}/cards/{id}/duplicate", b.base()),
            json!({"to_list_id": todo, "title": "Copy of Final"}),
            &c,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED);
    assert_ne!(r.body["card"]["id"], id);
    assert_eq!(
        titles_in(&h, &c, &b, todo).await,
        ["Final", "Copy of Final", "Other"]
    );

    let r = h
        .post(
            &format!("{}/cards/{id}/move", b.base()),
            json!({"to_list_id": done, "position": "top"}),
            &c,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(titles_in(&h, &c, &b, done).await, ["Final"]);
    let r = h
        .post(
            &format!("{}/cards/{id}/move", b.base()),
            json!({"to_list_id": todo, "position": "middle"}),
            &c,
        )
        .await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::UNPROCESSABLE_ENTITY, "invalid_position")
    );

    let r = h
        .post(&format!("{}/cards/{id}/archive", b.base()), json!({}), &c)
        .await;
    assert_eq!(r.status, StatusCode::OK);
    assert!(titles_in(&h, &c, &b, done).await.is_empty());
    let r = h.get(&format!("{}/archived", b.base()), &c).await;
    assert_eq!(r.body["archived"]["cards"][0]["id"], id);
    let r = h
        .post(&format!("{}/cards/{id}/archive", b.base()), json!({}), &c)
        .await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::CONFLICT, "already_archived")
    );
    let r = h
        .call(
            Method::POST,
            &format!("{}/cards/{id}/restore", b.base()),
            None,
            Some(&c),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(titles_in(&h, &c, &b, done).await, ["Final"]);
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn list_and_board_management() {
    let h = Harness::new().await;
    let (c, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &c, &["A", "B", "C"]).await;
    let base = b.base();
    let r = h
        .patch(
            &format!("{base}/lists/{}", b.lists[0]),
            json!({"title": "Alpha", "expected_version": 1}),
            &c,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK);
    let r = h
        .post(
            &format!("{base}/lists/{}/move", b.lists[2]),
            json!({"next_list_id": b.lists[0]}),
            &c,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK);
    let r = h.get(&base, &c).await;
    let titles: Vec<&str> = r.body["board"]["lists"]
        .as_array()
        .unwrap()
        .iter()
        .map(|l| l["title"].as_str().unwrap())
        .collect();
    assert_eq!(titles, ["C", "Alpha", "B"]);
    add_card(&h, &c, &b, &b.lists[1], "kept").await;
    let r = h
        .post(
            &format!("{base}/lists/{}/archive", b.lists[1]),
            json!({}),
            &c,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(
        h.get(&format!("{base}/archived",), &c).await.body["archived"]["lists"][0]["card_count"],
        1
    );
    let r = h
        .post(
            &format!("{base}/lists/{}/restore", b.lists[1]),
            json!({}),
            &c,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(titles_in(&h, &c, &b, &b.lists[1]).await, ["kept"]);

    // Board settings, background validation, favourites, search.
    let r = h.patch(&base, json!({"title": "Launch v2", "description": "Plan", "background": "teal", "expected_version": 1}), &c).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["board"]["can_manage"], true);
    let r = h
        .patch(
            &base,
            json!({"background": "url(evil)", "expected_version": 2}),
            &c,
        )
        .await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::UNPROCESSABLE_ENTITY, "invalid_background")
    );
    assert_eq!(
        h.call(Method::PUT, &format!("{base}/favorite"), None, Some(&c))
            .await
            .status,
        StatusCode::OK
    );
    let r = h
        .get(&format!("/api/workspaces/{}/boards?q=v2", b.ws), &c)
        .await;
    assert_eq!(r.body["boards"].as_array().unwrap().len(), 1);
    assert_eq!(r.body["boards"][0]["favorite"], true);
    assert_eq!(
        h.get(&format!("/api/workspaces/{}/boards?q=nothing", b.ws), &c)
            .await
            .body["boards"]
            .as_array()
            .unwrap()
            .len(),
        0
    );
    assert_eq!(
        h.call(Method::DELETE, &format!("{base}/favorite"), None, Some(&c))
            .await
            .status,
        StatusCode::OK
    );

    // Delete rules: archive first, then exact title.
    let r = h
        .call(
            Method::DELETE,
            &base,
            Some(json!({"confirm_title": "Launch v2"})),
            Some(&c),
        )
        .await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::CONFLICT, "board_not_archived")
    );
    assert_eq!(
        h.post(&format!("{base}/archive"), json!({}), &c)
            .await
            .status,
        StatusCode::OK
    );
    assert_eq!(
        h.get(&format!("/api/workspaces/{}/boards", b.ws), &c)
            .await
            .body["boards"]
            .as_array()
            .unwrap()
            .len(),
        0
    );
    assert_eq!(
        h.get(
            &format!("/api/workspaces/{}/boards?archived=true", b.ws),
            &c
        )
        .await
        .body["boards"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(h.get(&base, &c).await.status, StatusCode::NOT_FOUND);
    let r = h
        .call(
            Method::DELETE,
            &base,
            Some(json!({"confirm_title": "launch"})),
            Some(&c),
        )
        .await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::UNPROCESSABLE_ENTITY, "confirmation_mismatch")
    );
    assert_eq!(
        h.post(&format!("{base}/restore"), json!({}), &c)
            .await
            .status,
        StatusCode::OK
    );
    assert_eq!(h.get(&base, &c).await.status, StatusCode::OK);
    assert_eq!(
        h.post(&format!("{base}/archive"), json!({}), &c)
            .await
            .status,
        StatusCode::OK
    );
    let r = h
        .call(
            Method::DELETE,
            &base,
            Some(json!({"confirm_title": "Launch v2"})),
            Some(&c),
        )
        .await;
    assert_eq!(r.status, StatusCode::NO_CONTENT);
    assert_eq!(
        h.get(
            &format!("/api/workspaces/{}/boards?archived=true", b.ws),
            &c
        )
        .await
        .body["boards"]
            .as_array()
            .unwrap()
            .len(),
        0
    );
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn workspace_edit_archive_restore_and_read_only() {
    let h = Harness::new().await;
    let (c, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &c, &["A"]).await;
    let ws = format!("/api/workspaces/{}", b.ws);
    let r = h.get(&ws, &c).await;
    assert_eq!(r.body["permissions"]["archive_workspace"], true);
    let r = h
        .patch(
            &ws,
            json!({"name": "Northwind", "description": "Team", "expected_version": 1}),
            &c,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["workspace"]["description"], "Team");
    assert_eq!(
        h.post(&format!("{ws}/archive"), json!({}), &c).await.status,
        StatusCode::OK
    );
    let r = h.get("/api/workspaces", &c).await;
    assert_eq!(r.body["workspaces"][0]["archived"], true);
    // Read-only: reads work, writes answer 403 workspace_archived.
    assert_eq!(h.get(&b.base(), &c).await.status, StatusCode::OK);
    let r = h
        .post(&format!("{}/lists", b.base()), json!({"title": "x"}), &c)
        .await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::FORBIDDEN, "workspace_archived")
    );
    let r = h
        .post(&format!("{ws}/boards"), json!({"title": "x"}), &c)
        .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    let r = h
        .patch(&ws, json!({"name": "x", "expected_version": 3}), &c)
        .await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::FORBIDDEN, "workspace_archived")
    );
    assert_eq!(
        h.post(&format!("{ws}/restore"), json!({}), &c).await.status,
        StatusCode::OK
    );
    assert_eq!(
        h.post(&format!("{}/lists", b.base()), json!({"title": "x"}), &c)
            .await
            .status,
        StatusCode::CREATED
    );
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn roles_are_enforced_server_side() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["A"]).await;
    let card = add_card(&h, &owner, &b, &b.lists[0], "Card").await;
    let card_id = card["id"].as_str().unwrap();
    let ws_id = b.ws.parse().unwrap();
    let (viewer, viewer_id) = h.user("viewer@example.com", Some(&owner)).await;
    let (member, member_id) = h.user("member@example.com", None).await;
    let (admin, admin_id) = h.user("admin@example.com", None).await;
    h.t.add_member(ws_id, viewer_id, "viewer").await;
    h.t.add_member(ws_id, member_id, "member").await;
    h.t.add_member(ws_id, admin_id, "admin").await;
    let base = b.base();
    let ws = format!("/api/workspaces/{}", b.ws);

    // Viewer: can read and star, nothing else.
    assert_eq!(
        h.get(&format!("{base}/cards/{card_id}"), &viewer)
            .await
            .status,
        StatusCode::OK
    );
    assert_eq!(
        h.call(
            Method::PUT,
            &format!("{base}/favorite"),
            None,
            Some(&viewer)
        )
        .await
        .status,
        StatusCode::OK
    );
    for (m, p, body) in [
        (
            Method::PATCH,
            format!("{base}/cards/{card_id}"),
            json!({"title": "x", "expected_version": 1}),
        ),
        (
            Method::POST,
            format!("{base}/cards/{card_id}/archive"),
            json!({}),
        ),
        (
            Method::POST,
            format!("{base}/cards/{card_id}/duplicate"),
            json!({"to_list_id": b.lists[0], "title": "x"}),
        ),
        (Method::POST, format!("{base}/lists"), json!({"title": "x"})),
        (
            Method::POST,
            format!("{base}/lists/{}/archive", b.lists[0]),
            json!({}),
        ),
        (
            Method::PATCH,
            base.clone(),
            json!({"title": "x", "expected_version": 1}),
        ),
        (Method::POST, format!("{base}/archive"), json!({})),
        (
            Method::PATCH,
            ws.clone(),
            json!({"name": "x", "expected_version": 1}),
        ),
        (Method::POST, format!("{ws}/archive"), json!({})),
        (Method::POST, format!("{ws}/boards"), json!({"title": "x"})),
    ] {
        let r = h.call(m.clone(), &p, Some(body), Some(&viewer)).await;
        assert_eq!(
            (r.status, r.code()),
            (StatusCode::FORBIDDEN, "forbidden"),
            "viewer {m} {p}"
        );
    }

    // Member: edits content but cannot manage a board they did not create.
    assert_eq!(
        h.patch(
            &format!("{base}/cards/{card_id}"),
            json!({"title": "Edited", "expected_version": 1}),
            &member
        )
        .await
        .status,
        StatusCode::OK
    );
    assert_eq!(
        h.patch(&base, json!({"title": "x", "expected_version": 1}), &member)
            .await
            .status,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        h.post(&format!("{base}/archive"), json!({}), &member)
            .await
            .status,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        h.patch(&ws, json!({"name": "x", "expected_version": 1}), &member)
            .await
            .status,
        StatusCode::FORBIDDEN
    );
    let own = board_in(&h, &member, &b.ws, &[]).await;
    let r = h
        .patch(
            &own.base(),
            json!({"title": "Mine", "expected_version": 1}),
            &member,
        )
        .await;
    assert_eq!(
        r.status,
        StatusCode::OK,
        "member manages a board they created"
    );
    assert_eq!(r.body["board"]["can_manage"], true);
    let r = h.get(&base, &member).await;
    assert_eq!(r.body["board"]["can_manage"], false);

    // Admin: manages boards and edits the workspace, but only the owner archives it.
    assert_eq!(
        h.patch(
            &base,
            json!({"title": "By admin", "expected_version": 1}),
            &admin
        )
        .await
        .status,
        StatusCode::OK
    );
    assert_eq!(
        h.patch(
            &ws,
            json!({"name": "Admin edit", "expected_version": 1}),
            &admin
        )
        .await
        .status,
        StatusCode::OK
    );
    assert_eq!(
        h.post(&format!("{ws}/archive"), json!({}), &admin)
            .await
            .status,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        h.post(&format!("{ws}/archive"), json!({}), &owner)
            .await
            .status,
        StatusCode::OK
    );
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn new_endpoints_deny_cross_workspace_and_unauthenticated_access() {
    let h = Harness::new().await;
    let (a, _) = h.user("a@example.com", None).await;
    let (bc, _) = h.user("b@example.com", Some(&a)).await;
    let ab = board_with_lists(&h, &a, &["A"]).await;
    let card = add_card(&h, &a, &ab, &ab.lists[0], "Secret").await;
    let cid = card["id"].as_str().unwrap().to_string();
    let bb = board_with_lists(&h, &bc, &["B"]).await;
    let (abase, ws) = (ab.base(), format!("/api/workspaces/{}", ab.ws));
    let via_b = format!("/api/workspaces/{}/boards/{}", bb.ws, bb.board);
    let attempts = vec![
        (Method::GET, format!("{abase}/cards/{cid}"), None),
        (Method::GET, format!("{via_b}/cards/{cid}"), None),
        (
            Method::PATCH,
            format!("{via_b}/cards/{cid}"),
            Some(json!({"title": "x", "expected_version": 1})),
        ),
        (
            Method::POST,
            format!("{via_b}/cards/{cid}/duplicate"),
            Some(json!({"to_list_id": bb.lists[0], "title": "x"})),
        ),
        (
            Method::POST,
            format!("{via_b}/cards/{cid}/archive"),
            Some(json!({})),
        ),
        (
            Method::POST,
            format!("{via_b}/cards/{cid}/restore"),
            Some(json!({})),
        ),
        (
            Method::PATCH,
            format!("{abase}/lists/{}", ab.lists[0]),
            Some(json!({"title": "x", "expected_version": 1})),
        ),
        (
            Method::PATCH,
            format!("{via_b}/lists/{}", ab.lists[0]),
            Some(json!({"title": "x", "expected_version": 1})),
        ),
        (
            Method::POST,
            format!("{via_b}/lists/{}/move", ab.lists[0]),
            Some(json!({})),
        ),
        (
            Method::POST,
            format!("{via_b}/lists/{}/archive", ab.lists[0]),
            Some(json!({})),
        ),
        (
            Method::PATCH,
            abase.clone(),
            Some(json!({"title": "x", "expected_version": 1})),
        ),
        (Method::POST, format!("{abase}/archive"), Some(json!({}))),
        (
            Method::DELETE,
            abase.clone(),
            Some(json!({"confirm_title": "Launch"})),
        ),
        (Method::PUT, format!("{abase}/favorite"), None),
        (Method::GET, format!("{abase}/archived"), None),
        (Method::GET, ws.clone(), None),
        (
            Method::PATCH,
            ws.clone(),
            Some(json!({"name": "x", "expected_version": 1})),
        ),
        (Method::POST, format!("{ws}/archive"), Some(json!({}))),
        (Method::GET, format!("{ws}/boards?archived=true"), None),
    ];
    for (m, p, body) in &attempts {
        let r = h.call(m.clone(), p, body.clone(), Some(&bc)).await;
        assert_eq!(
            (r.status, r.code()),
            (StatusCode::NOT_FOUND, "not_found"),
            "B {m} {p} → {}",
            r.body
        );
        let r = h.call(m.clone(), p, body.clone(), None).await;
        assert_eq!(r.status, StatusCode::UNAUTHORIZED, "anonymous {m} {p}");
    }
    assert_eq!(titles_in(&h, &a, &ab, &ab.lists[0]).await, ["Secret"]);
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn invalid_cross_board_references_are_rejected() {
    let h = Harness::new().await;
    let (c, _) = h.user("owner@example.com", None).await;
    let one = board_with_lists(&h, &c, &["One"]).await;
    let two = board_in(&h, &c, &one.ws, &["Two"]).await;
    let card = add_card(&h, &c, &one, &one.lists[0], "Card").await;
    let cid = card["id"].as_str().unwrap();
    let base = one.base();
    let r = h
        .post(
            &format!("{base}/cards/{cid}/duplicate"),
            json!({"to_list_id": two.lists[0], "title": "x"}),
            &c,
        )
        .await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    let r = h
        .post(
            &format!("{base}/cards/{cid}/move"),
            json!({"to_list_id": two.lists[0]}),
            &c,
        )
        .await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    h.post(&format!("{base}/cards/{cid}/archive"), json!({}), &c)
        .await;
    let r = h
        .post(
            &format!("{base}/cards/{cid}/restore"),
            json!({"to_list_id": two.lists[0]}),
            &c,
        )
        .await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    let r = h
        .post(
            &format!("{}/lists/{}/move", two.base(), two.lists[0]),
            json!({"next_list_id": one.lists[0]}),
            &c,
        )
        .await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::CONFLICT, "stale_neighbour")
    );
    // The card is still archived on its own board, untouched.
    let r = h.get(&format!("{base}/archived"), &c).await;
    assert_eq!(r.body["archived"]["cards"][0]["id"], cid);
    h.t.cleanup().await;
}
