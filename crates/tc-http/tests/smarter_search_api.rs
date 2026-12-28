//! Smarter Kanban, part 2 (v0.6.0, ADR-0038) over HTTP: search inside cards
//! (comments, attachment names, checklist items), what it never shows, and
//! filters shared with the people of a board.

mod common;

use axum::http::{Method, StatusCode};
use common::*;
use serde_json::{json, Value};
use uuid::Uuid;

fn id(v: &Value) -> String {
    v["id"].as_str().unwrap().to_string()
}

async fn delete(h: &Harness, path: &str, cookie: &str) -> Resp {
    h.call(Method::DELETE, path, None, Some(cookie)).await
}

async fn search(h: &Harness, q: &str, cookie: &str) -> Value {
    let q: String = q.bytes().map(|b| format!("%{b:02X}")).collect();
    let r = h.get(&format!("/api/search?q={q}"), cookie).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    r.body["results"].clone()
}

fn texts(list: &Value) -> Vec<String> {
    list.as_array()
        .unwrap()
        .iter()
        .map(|x| {
            x["text"]
                .as_str()
                .unwrap()
                .replace('\u{E000}', "[")
                .replace('\u{E001}', "]")
        })
        .collect()
}

async fn comment(h: &Harness, b: &Board, card: &str, body: Value, cookie: &str) -> String {
    let r = h
        .post(&format!("{}/cards/{card}/comments", b.base()), body, cookie)
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    id(&r.body)
}

async fn link(h: &Harness, b: &Board, card: &str, name: &str, cookie: &str) -> String {
    let r = h
        .post(
            &format!("{}/cards/{card}/attachments", b.base()),
            json!({"name": name, "url": "https://files.example/x"}),
            cookie,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    id(&r.body)
}

async fn items(h: &Harness, b: &Board, card: &str, texts: &[&str], cookie: &str) -> Vec<String> {
    let path = format!("{}/cards/{card}/checklists", b.base());
    let list = id(&h
        .post(&path, json!({"title": "Launch steps"}), cookie)
        .await
        .body);
    let mut out = Vec::new();
    for text in texts {
        let r = h
            .post(
                &format!("{path}/{list}/items"),
                json!({ "text": text }),
                cookie,
            )
            .await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
        out.push(id(&r.body));
    }
    out
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn search_finds_what_is_inside_cards() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let card = id(&add_card(&h, &owner, &b, &b.lists[0], "Launch").await);

    let first = comment(
        &h,
        &b,
        &card,
        json!({"body": "The **supplier** sent [the new quote](https://secret.example/q?token=abc) for the brochures"}),
        &owner,
    )
    .await;
    let reply = comment(
        &h,
        &b,
        &card,
        json!({"body": "I asked about brochure paper", "parent_id": first}),
        &owner,
    )
    .await;

    // A comment and its reply, by the beginning of a word, with the words marked.
    let r = search(&h, "brochure", &owner).await;
    let found = r["comments"].as_array().unwrap();
    assert_eq!(found.len(), 2);
    let ids: Vec<&str> = found.iter().map(|c| c["id"].as_str().unwrap()).collect();
    assert!(ids.contains(&first.as_str()) && ids.contains(&reply.as_str()));
    assert_eq!(found[0]["card_id"], card.as_str());
    assert_eq!(found[0]["card_title"], "Launch");
    assert_eq!(found[0]["list_title"], "Todo");
    assert!(found[0]["workspace_name"].is_string() && found[0]["board_title"].is_string());
    assert!(found[0]["person"].is_string());
    assert!(texts(&r["comments"])
        .iter()
        .all(|t| t.contains("[brochure")));
    // As people read it: no Markdown, no address behind a link.
    let r = search(&h, "supplier quote", &owner).await;
    let text = &texts(&r["comments"])[0];
    assert!(text.contains("[supplier] sent the new [quote]"), "{text}");
    for hidden in ["token", "secret.example", "abc"] {
        assert_eq!(
            search(&h, hidden, &owner).await["comments"],
            json!([]),
            "{hidden}"
        );
    }

    // An edited comment is found by what it says now, a deleted one not at all.
    let one = format!("{}/cards/{card}/comments/{reply}", b.base());
    let r = h
        .patch(&one, json!({"body": "I asked about envelopes"}), &owner)
        .await;
    assert!(r.status.is_success(), "{}", r.body);
    assert_eq!(
        search(&h, "brochure paper", &owner).await["comments"],
        json!([])
    );
    assert_eq!(
        search(&h, "envelopes", &owner).await["comments"][0]["id"],
        reply.as_str()
    );
    assert!(delete(&h, &one, &owner).await.status.is_success());
    assert_eq!(search(&h, "envelopes", &owner).await["comments"], json!([]));

    // Attachments by any part of their name, in any order of words.
    for name in [
        "Contract.pdf",
        "Product-Roadmap.xlsx",
        "Invoice-2026",
        "Design-v3.png",
    ] {
        link(&h, &b, &card, name, &owner).await;
    }
    for (q, want) in [
        ("contract", "[Contract].pdf"),
        ("Contract.pdf", "[Contract.pdf]"),
        ("roadmap product", "[Product]-[Roadmap].xlsx"),
        ("invoice-2026", "[Invoice-2026]"),
        ("v3", "Design-[v3].png"),
    ] {
        let r = search(&h, q, &owner).await;
        assert_eq!(texts(&r["files"]), [want], "{q}");
        assert_eq!(r["files"][0]["is_link"], true);
        assert_eq!(r["files"][0]["card_id"], card.as_str());
    }

    // Checklist items: open ones first, at most three rows per card.
    let ids = items(
        &h,
        &b,
        &card,
        &[
            "Print poster A",
            "Print poster B",
            "Print poster C",
            "Print poster D",
        ],
        &owner,
    )
    .await;
    let r = h
        .patch(
            &format!("{}/cards/{card}/checklist-items/{}", b.base(), ids[3]),
            json!({"done": true}),
            &owner,
        )
        .await;
    assert!(r.status.is_success(), "{}", r.body);
    let r = search(&h, "poster", &owner).await;
    let found = r["items"].as_array().unwrap();
    assert_eq!(found.len(), 3);
    assert!(found
        .iter()
        .all(|i| i["done"] == false && i["checklist_title"] == "Launch steps"));
    assert_eq!(found[2]["more"], 1);
    assert_eq!(found[0]["more"], 0);
    let r = search(&h, "poster d", &owner).await;
    assert_eq!(r["items"][0]["done"], true);

    // Nothing typed is read as a pattern or a query.
    for q in ["%", "_", "a|b:*!(", "\\", "'"] {
        search(&h, q, &owner).await;
    }
    assert_eq!(search(&h, "%", &owner).await["files"], json!([]));

    // Archived cards aren't searched, as before.
    let r = h
        .post(
            &format!("{}/cards/{card}/archive", b.base()),
            json!({}),
            &owner,
        )
        .await;
    assert!(r.status.is_success(), "{}", r.body);
    let r = search(&h, "poster", &owner).await;
    assert_eq!(r["items"], json!([]));
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn search_never_shows_anything_of_a_board_without_access() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let ws: Uuid = b.ws.parse().unwrap();
    let (member, member_id) = h.user("member@example.com", Some(&owner)).await;
    let (viewer, viewer_id) = h.user("viewer@example.com", Some(&owner)).await;
    let (stranger, _) = h.user("stranger@example.com", Some(&owner)).await;
    h.t.add_member(ws, member_id, "member").await;
    h.t.add_member(ws, viewer_id, "viewer").await;

    let card = id(&add_card(&h, &owner, &b, &b.lists[0], "Budget").await);
    comment(
        &h,
        &b,
        &card,
        json!({"body": "Confidential zebra numbers"}),
        &owner,
    )
    .await;
    link(&h, &b, &card, "zebra-salaries.pdf", &owner).await;
    items(&h, &b, &card, &["Hide the zebra"], &owner).await;

    let counts = |r: &Value| ["comments", "files", "items"].map(|k| r[k].as_array().unwrap().len());
    assert_eq!(counts(&search(&h, "zebra", &member).await), [1, 1, 1]);
    assert_eq!(counts(&search(&h, "zebra", &viewer).await), [1, 1, 1]);
    assert_eq!(counts(&search(&h, "zebra", &stranger).await), [0, 0, 0]);

    // The board turns private: gone for both at once, not even a number left.
    let r = h
        .patch(
            &b.base(),
            json!({"visibility": "private", "expected_version": 1}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    for who in [&member, &viewer, &stranger] {
        let r = search(&h, "zebra", who).await;
        assert_eq!(counts(&r), [0, 0, 0]);
        assert!(!r.to_string().contains("zebra") && !r.to_string().contains("Budget"));
    }
    assert_eq!(counts(&search(&h, "zebra", &owner).await), [1, 1, 1]);
    // Let in on the board: there again. Out of the workspace: gone.
    let r = h
        .call(
            Method::PUT,
            &format!("{}/members/{member_id}", b.base()),
            Some(json!({"role": "viewer"})),
            Some(&owner),
        )
        .await;
    assert!(r.status.is_success(), "{}", r.body);
    assert_eq!(counts(&search(&h, "zebra", &member).await), [1, 1, 1]);
    let r = delete(
        &h,
        &format!("/api/workspaces/{ws}/members/{member_id}"),
        &owner,
    )
    .await;
    assert!(r.status.is_success(), "{}", r.body);
    assert_eq!(counts(&search(&h, "zebra", &member).await), [0, 0, 0]);

    // The function itself, called as the application role without a person.
    use sqlx::Connection;
    let mut c = sqlx::PgConnection::connect_with(&h.t.app_options)
        .await
        .unwrap();
    let n: i64 =
        sqlx::query_scalar("select count(*) from tc_search_inside('zebra:*', '{%zebra%}', '', 50)")
            .fetch_one(&mut c)
            .await
            .unwrap();
    assert_eq!(n, 0);
    c.close().await.ok();
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn filters_can_be_shared_with_a_board() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let ws: Uuid = b.ws.parse().unwrap();
    let (ann, ann_id) = h.user("ann@example.com", Some(&owner)).await;
    let (ben, ben_id) = h.user("ben@example.com", Some(&owner)).await;
    let (viewer, viewer_id) = h.user("viewer@example.com", Some(&owner)).await;
    let (stranger, _) = h.user("stranger@example.com", Some(&owner)).await;
    h.t.add_member(ws, ann_id, "member").await;
    h.t.add_member(ws, ben_id, "member").await;
    h.t.add_member(ws, viewer_id, "viewer").await;
    let filters = format!("{}/filters", b.base());
    let names = |r: &Resp| -> Vec<String> {
        r.body["filters"]
            .as_array()
            .unwrap()
            .iter()
            .map(|f| f["name"].as_str().unwrap().to_string())
            .collect()
    };

    // Private unless shared.
    let r = h
        .post(
            &filters,
            json!({"name": "Hot", "query": "p=4", "is_default": true}),
            &ann,
        )
        .await;
    assert_eq!(r.body["filter"]["shared"], false);
    let hot = format!("{filters}/{}", id(&r.body["filter"]));
    assert!(names(&h.get(&filters, &ben).await).is_empty());
    assert_eq!(
        h.patch(&hot, json!({"shared": true}), &ben).await.status,
        StatusCode::NOT_FOUND
    );

    let r = h.patch(&hot, json!({"shared": true}), &ann).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["filter"]["shared"], true);
    // Everyone on the board sees it, with whose it is; it isn't their preferred one.
    for who in [&ben, &viewer, &owner] {
        let r = h.get(&filters, who).await;
        let f = &r.body["filters"][0];
        assert_eq!(f["name"], "Hot", "{} {}", r.status, r.body);
        assert_eq!(
            (&f["mine"], &f["is_default"]),
            (&json!(false), &json!(false))
        );
        assert_eq!(f["can_change"], json!(who == &owner));
        assert!(!f["owner_name"].as_str().unwrap().is_empty());
        assert!(f.get("user_id").is_none());
    }
    assert_eq!(
        h.get(&filters, &ann).await.body["filters"][0]["is_default"],
        true
    );
    // Only its owner and whoever manages the board change it.
    for who in [&ben, &viewer] {
        assert_eq!(
            h.patch(&hot, json!({"name": "x"}), who).await.status,
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            h.patch(&hot, json!({"shared": false}), who).await.status,
            StatusCode::FORBIDDEN
        );
        assert_eq!(delete(&h, &hot, who).await.status, StatusCode::FORBIDDEN);
    }
    assert_eq!(
        h.patch(&hot, json!({"is_default": true}), &owner)
            .await
            .status,
        StatusCode::FORBIDDEN
    );
    let r = h.patch(&hot, json!({"name": "Hot cards"}), &owner).await;
    assert_eq!(r.body["filter"]["name"], "Hot cards", "{}", r.body);
    // A copy of one's own, with the same name, private.
    let r = h
        .post(&filters, json!({"name": "Hot cards", "query": "p=4"}), &ben)
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    assert_eq!(
        names(&h.get(&filters, &ben).await),
        ["Hot cards", "Hot cards"]
    );
    assert_eq!(names(&h.get(&filters, &viewer).await), ["Hot cards"]);

    // The manager takes it off the board: its owner still has it.
    let r = h.patch(&hot, json!({"shared": false}), &owner).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["filter"], Value::Null);
    assert!(names(&h.get(&filters, &owner).await).is_empty());
    let r = h.get(&filters, &ann).await;
    assert_eq!(r.body["filters"][0]["shared"], false);
    assert_eq!(r.body["filters"][0]["is_default"], true);

    // Read-only people keep filters, but don't put them on everyone's screen.
    let r = h
        .post(
            &filters,
            json!({"name": "V", "query": "", "shared": true}),
            &viewer,
        )
        .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    let r = h
        .post(&filters, json!({"name": "V", "query": ""}), &viewer)
        .await;
    let v = format!("{filters}/{}", id(&r.body["filter"]));
    assert_eq!(
        h.patch(&v, json!({"shared": true}), &viewer).await.status,
        StatusCode::FORBIDDEN
    );

    // Without the board there is no filter either.
    h.patch(&hot, json!({"shared": true}), &ann).await;
    assert_eq!(
        h.get(&filters, &stranger).await.status,
        StatusCode::NOT_FOUND
    );
    let r = h
        .patch(
            &b.base(),
            json!({"visibility": "private", "expected_version": 1}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(h.get(&filters, &ben).await.status, StatusCode::NOT_FOUND);
    assert_eq!(names(&h.get(&filters, &owner).await), ["Hot cards"]);
    assert_eq!(
        delete(&h, &hot, &owner).await.status,
        StatusCode::NO_CONTENT
    );
    h.t.cleanup().await;
}
