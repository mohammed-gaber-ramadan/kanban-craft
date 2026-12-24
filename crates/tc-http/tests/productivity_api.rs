//! Phase 1E over HTTP: priorities, search, "My work", the dashboard, the board
//! activity feed, saved filters and bulk changes — including who may see what.
//! The real router against throwaway databases through the restricted role.

mod common;

use axum::http::{Method, StatusCode};
use common::*;
use serde_json::{json, Value};
use tc_http::realtime::Topic;
use uuid::Uuid;

async fn put(h: &Harness, path: &str, body: Value, cookie: &str) -> Resp {
    h.call(Method::PUT, path, Some(body), Some(cookie)).await
}

async fn delete(h: &Harness, path: &str, cookie: &str) -> Resp {
    h.call(Method::DELETE, path, None, Some(cookie)).await
}

async fn tile(h: &Harness, b: &Board, card: &str, cookie: &str) -> Value {
    let r = h.get(&b.base(), cookie).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    r.body["board"]["cards"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == card)
        .cloned()
        .unwrap_or(Value::Null)
}

fn id(v: &Value) -> String {
    v["id"].as_str().unwrap().to_string()
}

async fn describe(h: &Harness, b: &Board, card: &str, text: &str, cookie: &str) {
    let r = h
        .patch(
            &format!("{}/cards/{card}", b.base()),
            json!({"description": text, "expected_version": 1}),
            cookie,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
}

async fn bulk(h: &Harness, b: &Board, ops: Value, cookie: &str) -> Resp {
    h.post(
        &format!("{}/cards/bulk", b.base()),
        json!({ "operations": ops }),
        cookie,
    )
    .await
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn priorities_default_to_none_and_are_recorded() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let (viewer, viewer_id) = h.user("viewer@example.com", Some(&owner)).await;
    h.t.add_member(b.ws.parse().unwrap(), viewer_id, "viewer")
        .await;
    let card = id(&add_card(&h, &owner, &b, &b.lists[0], "Ship").await);
    let path = format!("{}/cards/{card}/priority", b.base());

    // New cards have no priority (the field is left out of the board payload).
    assert!(tile(&h, &b, &card, &owner).await.get("priority").is_none());
    assert_eq!(
        put(&h, &path, json!({"priority": 4}), &owner).await.status,
        StatusCode::NO_CONTENT
    );
    assert_eq!(tile(&h, &b, &card, &owner).await["priority"], 4);
    let r = put(&h, &path, json!({"priority": 7}), &owner).await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::UNPROCESSABLE_ENTITY, "invalid_priority")
    );
    assert_eq!(
        put(&h, &path, json!({"priority": 1}), &viewer).await.status,
        StatusCode::FORBIDDEN
    );
    let d = h.get(&format!("{}/cards/{card}", b.base()), &owner).await;
    let kinds: Vec<&str> = d.body["extras"]["activity"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["kind"].as_str().unwrap())
        .collect();
    assert!(kinds.contains(&"priority_changed"));
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn search_only_finds_what_the_caller_may_see() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let ws: Uuid = b.ws.parse().unwrap();
    let (member, member_id) = h.user("member@example.com", Some(&owner)).await;
    let (stranger, _) = h.user("stranger@example.com", Some(&owner)).await;
    h.t.add_member(ws, member_id, "member").await;
    let road = id(&add_card(&h, &owner, &b, &b.lists[0], "Quarterly roadmap").await);
    describe(
        &h,
        &b,
        &road,
        "Needs budget approval from finance before the review",
        &owner,
    )
    .await;
    // A private board the member isn't on.
    let r = h
        .post(
            &format!("/api/workspaces/{}/boards", b.ws),
            json!({"title": "Leadership", "visibility": "private"}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let private = Board {
        ws: b.ws.clone(),
        board: r.body["board"]["id"].as_str().unwrap().to_string(),
        lists: Vec::new(),
    };
    let r = h
        .post(
            &format!("{}/lists", private.base()),
            json!({"title": "Plans"}),
            &owner,
        )
        .await;
    let plans = r.body["list"]["id"].as_str().unwrap().to_string();
    let secret = id(&add_card(&h, &owner, &private, &plans, "Salary review").await);

    let search = |q: &'static str, cookie: &str| {
        let cookie = cookie.to_string();
        let h = &h;
        async move {
            let r = h
                .get(&format!("/api/search?q={}", urlencode(q)), &cookie)
                .await;
            assert_eq!(r.status, StatusCode::OK, "{}", r.body);
            r.body["results"].clone()
        }
    };
    // Description words match, with a highlighted snippet; prefixes match.
    let r = search("budg", &member).await;
    let cards = r["cards"].as_array().unwrap();
    assert_eq!(cards.len(), 1);
    assert_eq!(cards[0]["id"], road.as_str());
    let snippet = cards[0]["snippet"].as_str().unwrap();
    assert!(snippet.contains('\u{E000}') && snippet.contains("budget"));
    assert_eq!(cards[0]["board_title"], "Launch");
    // Title words match anywhere in the word.
    assert_eq!(
        search("terly", &member).await["cards"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    // Private boards stay invisible to non-members: titles, cards and descriptions.
    let r = search("salary", &member).await;
    assert!(r["cards"].as_array().unwrap().is_empty());
    let r = search("leadership", &member).await;
    assert!(r["boards"].as_array().unwrap().is_empty());
    // ... but not to the owner.
    let r = search("salary", &owner).await;
    assert_eq!(r["cards"][0]["id"], secret.as_str());
    assert_eq!(
        search("leadership", &owner).await["boards"][0]["title"],
        "Leadership"
    );
    // Other workspaces are never searched.
    for q in ["roadmap", "budget", "salary", "studio", "launch"] {
        let r = search(q, &stranger).await;
        assert!(
            r["cards"].as_array().unwrap().is_empty()
                && r["boards"].as_array().unwrap().is_empty()
                && r["workspaces"].as_array().unwrap().is_empty(),
            "{q}: {r}"
        );
    }
    // Query syntax is never interpreted.
    for q in ["a|b:*!(", "%", "_", "'; drop table cards; --", "\\"] {
        let r = h
            .get(&format!("/api/search?q={}", urlencode(q)), &owner)
            .await;
        assert_eq!(r.status, StatusCode::OK, "{q}");
    }
    // The board filter's description search, and its permission check.
    let r = h
        .get(&format!("{}/search?q=approval", b.base()), &member)
        .await;
    assert_eq!(r.body["card_ids"], json!([road]));
    let r = h
        .get(&format!("{}/search?q=salary", private.base()), &member)
        .await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    h.t.cleanup().await;
}

fn urlencode(s: &str) -> String {
    s.bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn my_work_and_dashboard_follow_assignments_and_access() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let (member, member_id) = h.user("member@example.com", Some(&owner)).await;
    let a = board_with_lists(&h, &owner, &["Todo"]).await;
    let b = board_with_lists(&h, &owner, &["Doing"]).await;
    for board in [&a, &b] {
        h.t.add_member(board.ws.parse().unwrap(), member_id, "member")
            .await;
    }
    let c1 = id(&add_card(&h, &owner, &a, &a.lists[0], "Write copy").await);
    let c2 = id(&add_card(&h, &owner, &b, &b.lists[0], "Fix login").await);
    let _other = add_card(&h, &owner, &a, &a.lists[0], "Not mine").await;
    for (board, card) in [(&a, &c1), (&b, &c2)] {
        let r = put(
            &h,
            &format!("{}/cards/{card}/assignees/{member_id}", board.base()),
            json!({}),
            &owner,
        )
        .await;
        assert_eq!(r.status, StatusCode::NO_CONTENT);
    }
    let r = put(
        &h,
        &format!("{}/cards/{c2}/dates", b.base()),
        json!({"start_at": null, "due_at": "2030-01-02T10:00:00Z", "due_complete": false, "reminder_minutes": null}),
        &owner,
    )
    .await;
    assert_eq!(r.status, StatusCode::NO_CONTENT);

    // Across both workspaces, with where each card lives.
    let r = h.get("/api/my-work", &member).await;
    assert_eq!(r.status, StatusCode::OK);
    let cards = r.body["cards"].as_array().unwrap();
    assert_eq!(cards.len(), 2);
    assert_eq!(cards[0]["id"], c2.as_str(), "cards with a due date first");
    assert_eq!(cards[0]["workspace_name"], "Studio");
    assert_eq!(cards[0]["list_title"], "Doing");
    // The owner has nothing assigned.
    assert!(h.get("/api/my-work", &owner).await.body["cards"]
        .as_array()
        .unwrap()
        .is_empty());

    // Dashboard: recently opened and starred boards, others' changes to my cards.
    h.get(&a.base(), &member).await;
    put(&h, &format!("{}/favorite", b.base()), json!({}), &member).await;
    let r = h
        .patch(
            &format!("{}/cards/{c1}", a.base()),
            json!({"title": "Write launch copy", "expected_version": 1}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let d = h.get("/api/dashboard", &member).await.body["dashboard"].clone();
    assert_eq!(d["work"].as_array().unwrap().len(), 2);
    assert_eq!(d["recent_boards"][0]["id"], a.board.as_str());
    assert_eq!(d["favorites"][0]["id"], b.board.as_str());
    let activity = d["activity"].as_array().unwrap();
    assert!(activity
        .iter()
        .any(|e| e["kind"] == "card_renamed" && e["card_id"] == c1.as_str()));
    // The member's own actions aren't "news" to them.
    assert!(activity
        .iter()
        .all(|e| e["actor_id"] != member_id.to_string()));

    // Making a board private hides it (and unassigns) for non-members.
    let r = h
        .patch(
            &a.base(),
            json!({"visibility": "private", "expected_version": 1}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let d = h.get("/api/dashboard", &member).await.body["dashboard"].clone();
    assert!(d["recent_boards"]
        .as_array()
        .unwrap()
        .iter()
        .all(|x| x["id"] != a.board.as_str()));
    assert!(d["activity"]
        .as_array()
        .unwrap()
        .iter()
        .all(|x| x["board_id"] != a.board.as_str()));
    assert!(d["work"]
        .as_array()
        .unwrap()
        .iter()
        .all(|x| x["board_id"] != a.board.as_str()));
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn board_activity_feed_pages_filters_and_hides_private_boards() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo", "Done"]).await;
    let (member, member_id) = h.user("member@example.com", Some(&owner)).await;
    let (stranger, _) = h.user("stranger@example.com", Some(&owner)).await;
    h.t.add_member(b.ws.parse().unwrap(), member_id, "member")
        .await;
    let card = id(&add_card(&h, &owner, &b, &b.lists[0], "Draft").await);
    put(
        &h,
        &format!("{}/cards/{card}/assignees/{member_id}", b.base()),
        json!({}),
        &owner,
    )
    .await;
    put(
        &h,
        &format!("{}/cards/{card}/priority", b.base()),
        json!({"priority": 2}),
        &owner,
    )
    .await;
    let feed = format!("{}/activity", b.base());

    // Newest first, with who, what and where.
    let r = h.get(&format!("{feed}?limit=2"), &member).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let page1 = r.body["entries"].as_array().unwrap().clone();
    assert_eq!(page1.len(), 2);
    assert_eq!(r.body["more"], true);
    assert_eq!(page1[0]["kind"], "priority_changed");
    assert_eq!(page1[0]["card_title"], "Draft");
    assert_eq!(page1[0]["list_title"], "Todo");
    assert!(page1[0]["actor_name"].is_string());
    // The next page continues where the first ended, without repeats.
    let last = &page1[1];
    let r = h
        .get(
            &format!(
                "{feed}?limit=50&before={}&before_id={}",
                urlencode(last["created_at"].as_str().unwrap()),
                last["id"].as_str().unwrap()
            ),
            &member,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let page2 = r.body["entries"].as_array().unwrap();
    assert!(page2
        .iter()
        .all(|e| page1.iter().all(|p| p["id"] != e["id"])));
    let kinds: Vec<&str> = page2.iter().map(|e| e["kind"].as_str().unwrap()).collect();
    assert!(kinds.contains(&"card_created") && kinds.contains(&"list_created"));
    assert_eq!(r.body["more"], false);
    // Filters.
    let r = h.get(&format!("{feed}?filter=members"), &member).await;
    let entries = r.body["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0]["kind"], "member_assigned");
    assert_eq!(
        h.get(&format!("{feed}?filter=bogus"), &member).await.status,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    // No access, no history.
    assert_eq!(h.get(&feed, &stranger).await.status, StatusCode::NOT_FOUND);
    let r = h
        .patch(
            &b.base(),
            json!({"visibility": "private", "expected_version": 1}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(h.get(&feed, &member).await.status, StatusCode::NOT_FOUND);
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn saved_filters_are_personal() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let (member, member_id) = h.user("member@example.com", Some(&owner)).await;
    h.t.add_member(b.ws.parse().unwrap(), member_id, "viewer")
        .await;
    let filters = format!("{}/filters", b.base());

    let r = h
        .post(
            &filters,
            json!({"name": "Urgent", "query": "p=4", "is_default": true}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let urgent = id(&r.body["filter"]);
    let r = h
        .post(
            &filters,
            json!({"name": "Mine", "query": "mine=1", "is_default": true}),
            &owner,
        )
        .await;
    let mine = id(&r.body["filter"]);
    // Only one preferred filter per board and person.
    let list = h.get(&filters, &owner).await.body["filters"].clone();
    let defaults: Vec<&str> = list
        .as_array()
        .unwrap()
        .iter()
        .filter(|f| f["is_default"] == true)
        .map(|f| f["name"].as_str().unwrap())
        .collect();
    assert_eq!(defaults, vec!["Mine"]);
    // Names are unique per person and board.
    let r = h
        .post(&filters, json!({"name": "Urgent", "query": ""}), &owner)
        .await;
    assert_eq!(r.status, StatusCode::CONFLICT);
    assert_eq!(r.code(), "name_taken");
    // Rename and update.
    let r = h
        .patch(
            &format!("{filters}/{urgent}"),
            json!({"name": "Fire drills", "query": "p=4,3"}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.body["filter"]["query"], "p=4,3");
    // Someone else (even with board access, read-only) sees none of them and
    // can't touch them; they may keep their own.
    assert!(h.get(&filters, &member).await.body["filters"]
        .as_array()
        .unwrap()
        .is_empty());
    assert_eq!(
        h.patch(&format!("{filters}/{mine}"), json!({"name": "x"}), &member)
            .await
            .status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        delete(&h, &format!("{filters}/{mine}"), &member)
            .await
            .status,
        StatusCode::NOT_FOUND
    );
    let r = h
        .post(
            &filters,
            json!({"name": "Mine", "query": "mine=1"}),
            &member,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED);
    assert_eq!(
        delete(&h, &format!("{filters}/{mine}"), &owner)
            .await
            .status,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        h.get(&filters, &owner).await.body["filters"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn bulk_changes_are_all_or_nothing_and_undoable() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo", "Done"]).await;
    let other = board_in(&h, &owner, &b.ws, &["Elsewhere"]).await;
    let (viewer, viewer_id) = h.user("viewer@example.com", Some(&owner)).await;
    let (_, outsider_id) = h.user("outsider@example.com", Some(&owner)).await;
    h.t.add_member(b.ws.parse().unwrap(), viewer_id, "viewer")
        .await;
    let ids: Vec<String> = {
        let mut v = Vec::new();
        for t in ["A", "B", "C"] {
            v.push(id(&add_card(&h, &owner, &b, &b.lists[0], t).await));
        }
        v
    };
    let foreign = id(&add_card(&h, &owner, &other, &other.lists[0], "Not here").await);
    let label = h
        .post(
            &format!("{}/labels", b.base()),
            json!({"name": "Bug", "color": "red"}),
            &owner,
        )
        .await
        .body["label"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let mut events = h.hub.subscribe(Topic::Board(b.board.parse().unwrap()));

    // Several actions at once.
    let r = bulk(
        &h,
        &b,
        json!([
            {"card_ids": [ids[0], ids[1]], "action": {"type": "priority", "priority": 3}},
            {"card_ids": [ids[0], ids[1]], "action": {"type": "label", "label_id": label, "on": true}},
            {"card_ids": [ids[0], ids[1]], "action": {"type": "due", "due_at": "2031-05-01T09:00:00Z"}},
            {"card_ids": [ids[0]], "action": {"type": "complete", "done": true}},
            {"card_ids": [ids[0], ids[1]], "action": {"type": "move", "list_id": b.lists[1]}},
        ]),
        &owner,
    )
    .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["changed"], 2);
    let undo = r.body["undo"].clone();
    let a = tile(&h, &b, &ids[0], &owner).await;
    assert_eq!(
        (
            a["priority"].clone(),
            a["list_id"].clone(),
            a["due_complete"].clone()
        ),
        (json!(3), json!(b.lists[1]), json!(true))
    );
    assert_eq!(a["labels"], json!([label]));
    assert!(events.try_recv().is_ok(), "other people see it live");
    // Undo puts everything back.
    let r = bulk(&h, &b, undo, &owner).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let a = tile(&h, &b, &ids[0], &owner).await;
    assert!(a.get("priority").is_none() && a.get("labels").is_none() && a.get("due_at").is_none());
    assert_eq!(a["list_id"], b.lists[0].as_str());
    assert!(a.get("due_complete").is_none());

    // Archive and its undo.
    let r = bulk(
        &h,
        &b,
        json!([{"card_ids": [ids[2]], "action": {"type": "archive"}}]),
        &owner,
    )
    .await;
    assert!(tile(&h, &b, &ids[2], &owner).await.is_null());
    let r = bulk(&h, &b, r.body["undo"].clone(), &owner).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert!(!tile(&h, &b, &ids[2], &owner).await.is_null());

    // A card of another board: nothing at all changes.
    let r = bulk(
        &h,
        &b,
        json!([{"card_ids": [ids[0], foreign], "action": {"type": "priority", "priority": 4}}]),
        &owner,
    )
    .await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    assert!(tile(&h, &b, &ids[0], &owner)
        .await
        .get("priority")
        .is_none());
    // A refused step undoes the earlier steps of the same request.
    let r = bulk(
        &h,
        &b,
        json!([
            {"card_ids": [ids[0]], "action": {"type": "priority", "priority": 2}},
            {"card_ids": [ids[0]], "action": {"type": "assign", "user_id": outsider_id, "on": true}},
        ]),
        &owner,
    )
    .await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.body);
    assert!(tile(&h, &b, &ids[0], &owner)
        .await
        .get("priority")
        .is_none());
    // Start after the new due date: refused for all.
    let r = h
        .call(
            Method::PUT,
            &format!("{}/cards/{}/dates", b.base(), ids[1]),
            Some(json!({"start_at": "2031-06-01T00:00:00Z", "due_at": null, "due_complete": false, "reminder_minutes": null})),
            Some(&owner),
        )
        .await;
    assert_eq!(r.status, StatusCode::NO_CONTENT);
    let r = bulk(
        &h,
        &b,
        json!([{"card_ids": [ids[0], ids[1]], "action": {"type": "due", "due_at": "2031-01-01T00:00:00Z"}}]),
        &owner,
    )
    .await;
    assert_eq!(r.code(), "start_after_due");
    assert!(tile(&h, &b, &ids[0], &owner).await.get("due_at").is_none());
    // Viewers can't change anything.
    let r = bulk(
        &h,
        &b,
        json!([{"card_ids": [ids[0]], "action": {"type": "priority", "priority": 1}}]),
        &viewer,
    )
    .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    // Bad requests.
    assert_eq!(
        bulk(&h, &b, json!([]), &owner).await.status,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    assert_eq!(
        bulk(
            &h,
            &b,
            json!([{"card_ids": [ids[0]], "action": {"type": "priority", "priority": 9}}]),
            &owner
        )
        .await
        .code(),
        "invalid_priority"
    );
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn new_tables_are_isolated_by_row_level_security() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    h.get(&b.base(), &owner).await;
    h.post(
        &format!("{}/filters", b.base()),
        json!({"name": "Mine", "query": "mine=1"}),
        &owner,
    )
    .await;
    // Without a workspace and user context the application role sees nothing.
    let mut c = sqlx::PgConnection::connect_with(&h.t.app_options)
        .await
        .unwrap();
    for table in ["saved_filters", "board_visits"] {
        let n: i64 = sqlx::query_scalar(&format!("select count(*) from {table}"))
            .fetch_one(&mut c)
            .await
            .unwrap();
        assert_eq!(n, 0, "{table}");
    }
    use sqlx::Connection;
    c.close().await.ok();
    h.t.cleanup().await;
}
