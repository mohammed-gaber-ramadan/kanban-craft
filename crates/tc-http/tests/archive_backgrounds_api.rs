//! Phase 1B update over HTTP: archived items, restoration authorisation and
//! board backgrounds (the real router, restricted `tc_app` role).

mod common;

use axum::http::{Method, StatusCode};
use common::*;
use serde_json::json;
use tc_core::validation::{BOARD_BACKGROUNDS, DEFAULT_BOARD_BACKGROUND};

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn archived_items_and_restoration_over_http() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Doing", "Done"]).await;
    let base = b.base();
    let (doing, done) = (&b.lists[0], &b.lists[1]);
    let one = add_card(&h, &owner, &b, doing, "one").await;
    let two = add_card(&h, &owner, &b, doing, "two").await;
    let two_id = two["id"].as_str().unwrap();
    let one_id = one["id"].as_str().unwrap();

    // Archive "two" individually, then the whole "Doing" list.
    let r = h
        .post(&format!("{base}/cards/{two_id}/archive"), json!({}), &owner)
        .await;
    assert_eq!(r.status, StatusCode::OK);
    let r = h
        .post(&format!("{base}/lists/{doing}/archive"), json!({}), &owner)
        .await;
    assert_eq!(r.status, StatusCode::OK);

    let r = h.get(&format!("{base}/archived"), &owner).await;
    assert_eq!(r.status, StatusCode::OK);
    let lists = r.body["archived"]["lists"].as_array().unwrap();
    let cards = r.body["archived"]["cards"].as_array().unwrap();
    assert_eq!(lists.len(), 1);
    assert_eq!(lists[0]["title"], "Doing");
    assert_eq!(lists[0]["card_count"], 1);
    assert!(lists[0]["archived_at"].is_string());
    assert_eq!(cards.len(), 1);
    assert_eq!(cards[0]["title"], "two");
    assert_eq!(cards[0]["list_title"], "Doing");
    assert_eq!(cards[0]["list_archived"], true);
    assert!(cards[0]["archived_at"].is_string());

    // The board hides the archived list and its cards.
    let r = h.get(&base, &owner).await;
    assert!(r.body["board"]["lists"]
        .as_array()
        .unwrap()
        .iter()
        .all(|l| l["id"] != *doing));
    assert!(r.body["board"]["cards"].as_array().unwrap().is_empty());

    // Restore "two" into "Done" while its list is archived.
    let r = h
        .post(
            &format!("{base}/cards/{two_id}/restore"),
            json!({"to_list_id": done}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["card"]["list_id"], *done);
    // A repeated restore is refused (409), it never duplicates.
    let r = h
        .post(
            &format!("{base}/cards/{two_id}/restore"),
            json!({"to_list_id": done}),
            &owner,
        )
        .await;
    assert_eq!((r.status, r.code()), (StatusCode::CONFLICT, "not_archived"));

    // Restore the list: "one" comes back with it.
    let r = h
        .post(&format!("{base}/lists/{doing}/restore"), json!({}), &owner)
        .await;
    assert_eq!(r.status, StatusCode::OK);
    let r = h
        .post(&format!("{base}/lists/{doing}/restore"), json!({}), &owner)
        .await;
    assert_eq!((r.status, r.code()), (StatusCode::CONFLICT, "not_archived"));
    let r = h.get(&base, &owner).await;
    let cards = r.body["board"]["cards"].as_array().unwrap();
    assert!(cards
        .iter()
        .any(|c| c["id"] == one_id && c["list_id"] == *doing));
    assert!(cards
        .iter()
        .any(|c| c["id"] == two_id && c["list_id"] == *done));
    let r = h.get(&format!("{base}/archived"), &owner).await;
    assert!(r.body["archived"]["lists"].as_array().unwrap().is_empty());
    assert!(r.body["archived"]["cards"].as_array().unwrap().is_empty());
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn unauthorised_restoration_is_rejected() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Doing", "Done"]).await;
    let base = b.base();
    let card = add_card(&h, &owner, &b, &b.lists[1], "secret").await;
    let card_id = card["id"].as_str().unwrap().to_string();
    h.post(
        &format!("{base}/cards/{card_id}/archive"),
        json!({}),
        &owner,
    )
    .await;
    h.post(
        &format!("{base}/lists/{}/archive", b.lists[0]),
        json!({}),
        &owner,
    )
    .await;

    let (viewer, viewer_id) = h.user("viewer@example.com", Some(&owner)).await;
    let (stranger, _) = h.user("stranger@example.com", None).await;
    h.t.add_member(b.ws.parse().unwrap(), viewer_id, "viewer")
        .await;
    let other = board_with_lists(&h, &stranger, &["Mine"]).await;

    let attempts = [
        format!("{base}/lists/{}/restore", b.lists[0]),
        format!("{base}/cards/{card_id}/restore"),
    ];
    for path in &attempts {
        // A viewer can read the board but not restore.
        let r = h.post(path, json!({}), &viewer).await;
        assert_eq!(r.status, StatusCode::FORBIDDEN, "{path}");
        // A non-member learns nothing.
        let r = h.post(path, json!({}), &stranger).await;
        assert_eq!(r.status, StatusCode::NOT_FOUND, "{path}");
        // Without a session.
        let r = h.call(Method::POST, path, Some(json!({})), None).await;
        assert_eq!(r.status, StatusCode::UNAUTHORIZED, "{path}");
    }
    // The viewer may list archived items; the stranger may not.
    assert_eq!(
        h.get(&format!("{base}/archived"), &viewer).await.status,
        StatusCode::OK
    );
    assert_eq!(
        h.get(&format!("{base}/archived"), &stranger).await.status,
        StatusCode::NOT_FOUND
    );
    // The owner cannot restore into a list of another tenant's board.
    let r = h
        .post(
            &format!("{base}/cards/{card_id}/restore"),
            json!({"to_list_id": other.lists[0]}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    // Nothing was restored by any of the attempts.
    let r = h.get(&format!("{base}/archived"), &owner).await;
    assert_eq!(r.body["archived"]["lists"].as_array().unwrap().len(), 1);
    assert_eq!(r.body["archived"]["cards"].as_array().unwrap().len(), 1);
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn board_backgrounds_are_validated_saved_per_board_and_backward_compatible() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let a = board_with_lists(&h, &owner, &[]).await;
    let b = board_in(&h, &owner, &a.ws, &[]).await;

    // New boards get the default.
    let r = h.get(&a.base(), &owner).await;
    assert_eq!(r.body["board"]["background"], DEFAULT_BOARD_BACKGROUND);
    let mut version = r.body["board"]["version"].as_i64().unwrap();

    // Every preset is accepted, including the classic Phase 1B values.
    for bg in BOARD_BACKGROUNDS {
        let r = h
            .patch(
                &a.base(),
                json!({"background": bg, "expected_version": version}),
                &owner,
            )
            .await;
        assert_eq!(r.status, StatusCode::OK, "{bg}: {}", r.body);
        assert_eq!(r.body["board"]["background"], *bg);
        version = r.body["board"]["version"].as_i64().unwrap();
    }
    // Unknown values and CSS injection attempts are refused.
    for bad in ["neon", "Indigo", "url(x)", "linear-gradient(red, blue)", ""] {
        let r = h
            .patch(
                &a.base(),
                json!({"background": bad, "expected_version": version}),
                &owner,
            )
            .await;
        assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{bad}");
        assert_eq!(r.code(), "invalid_background");
    }
    // Creating with an explicit preset works; the other board is unaffected.
    let r = h
        .post(
            &format!("/api/workspaces/{}/boards", a.ws),
            json!({"title": "Patterned", "background": "blueprint"}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED);
    assert_eq!(r.body["board"]["background"], "blueprint");
    let r = h.get(&b.base(), &owner).await;
    assert_eq!(r.body["board"]["background"], DEFAULT_BOARD_BACKGROUND);
    // The saved choice survives a fresh read (persistence).
    let r = h.get(&a.base(), &owner).await;
    assert_eq!(
        r.body["board"]["background"],
        *BOARD_BACKGROUNDS.last().unwrap()
    );
    h.t.cleanup().await;
}

/// The web app compares this with what it needs, to tell a user whose server is
/// still the previous build to restart instead of failing silently.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn instance_reports_the_api_version_the_web_app_needs() {
    let h = Harness::new().await;
    let r = h.call(Method::GET, "/api/instance", None, None).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.body["api_version"], tc_http::auth::API_VERSION);
    assert!(r.body["api_version"].as_u64().unwrap() >= 2);
    assert!(r.body["version"].is_string());
    assert_eq!(r.body["initialized"], false);
    // The web app's constant matches the server's.
    let api_ts = include_str!("../../../web/src/lib/api.ts");
    assert!(api_ts.contains(&format!(
        "REQUIRED_API_VERSION = {}",
        tc_http::auth::API_VERSION
    )));
    h.t.cleanup().await;
}
