//! Phase 1D over HTTP: assignments, labels, dates and reminders, checklists,
//! attachments, comments with mentions and replies, notifications, activity
//! history, list actions (including cross-board) and real-time events. The real
//! router against throwaway databases through the restricted `tc_app` role.

mod common;

use axum::http::{header, Method, StatusCode};
use common::*;
use serde_json::{json, Value};
use tc_http::realtime::Topic;
use uuid::Uuid;

async fn put(h: &Harness, path: &str, cookie: &str) -> Resp {
    h.call(Method::PUT, path, Some(json!({})), Some(cookie))
        .await
}

async fn delete(h: &Harness, path: &str, cookie: &str) -> Resp {
    h.call(Method::DELETE, path, None, Some(cookie)).await
}

fn ws_of(b: &Board) -> String {
    format!("/api/workspaces/{}", b.ws)
}

async fn detail(h: &Harness, b: &Board, card: &str, cookie: &str) -> Value {
    let r = h.get(&format!("{}/cards/{card}", b.base()), cookie).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    r.body
}

fn kinds(detail: &Value) -> Vec<String> {
    detail["extras"]["activity"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["kind"].as_str().unwrap().to_string())
        .collect()
}

async fn tile(h: &Harness, b: &Board, card: &str, cookie: &str) -> Value {
    let r = h.get(&b.base(), cookie).await;
    r.body["board"]["cards"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == card)
        .cloned()
        .unwrap_or(Value::Null)
}

async fn notifications(h: &Harness, cookie: &str) -> Value {
    let r = h.get("/api/notifications", cookie).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    r.body
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn assignments_follow_board_access() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let ws_id: Uuid = b.ws.parse().unwrap();
    let (member, member_id) = h.user("member@example.com", Some(&owner)).await;
    let (viewer, viewer_id) = h.user("viewer@example.com", None).await;
    let (_, stranger_id) = h.user("stranger@example.com", None).await;
    h.t.add_member(ws_id, member_id, "member").await;
    h.t.add_member(ws_id, viewer_id, "viewer").await;
    let card = add_card(&h, &owner, &b, &b.lists[0], "Task").await;
    let card_id = card["id"].as_str().unwrap();
    let assignee = |u: Uuid| format!("{}/cards/{card_id}/assignees/{u}", b.base());

    // Several eligible people can be assigned; strangers can't.
    assert_eq!(
        put(&h, &assignee(member_id), &owner).await.status,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        put(&h, &assignee(viewer_id), &owner).await.status,
        StatusCode::NO_CONTENT
    );
    let r = put(&h, &assignee(stranger_id), &owner).await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::UNPROCESSABLE_ENTITY, "not_eligible")
    );
    // Assigning twice is harmless.
    assert_eq!(
        put(&h, &assignee(member_id), &owner).await.status,
        StatusCode::NO_CONTENT
    );
    let t = tile(&h, &b, card_id, &owner).await;
    assert_eq!(t["assignees"].as_array().unwrap().len(), 2);
    let r = h.get(&b.base(), &owner).await;
    assert!(r.body["board"]["people"].as_array().unwrap().len() >= 3);

    // Workspace viewers can't assign anyone.
    let r = put(&h, &assignee(member_id), &viewer).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);

    // The assignee is notified; details list assignees and the history.
    let n = notifications(&h, &member).await;
    assert_eq!(n["notifications"][0]["kind"], "assigned");
    assert_eq!(n["unread"], 1);
    let d = detail(&h, &b, card_id, &owner).await;
    assert_eq!(d["extras"]["assignees"].as_array().unwrap().len(), 2);
    assert!(kinds(&d).iter().filter(|k| *k == "member_assigned").count() == 2);

    // A private board: only people who can see it are eligible, and making a
    // board private unassigns those who lose access.
    let r = h
        .patch(
            &b.base(),
            json!({"visibility": "private", "expected_version": 1}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let t = tile(&h, &b, card_id, &owner).await;
    assert!(
        t["assignees"].as_array().is_none_or(|a| a.is_empty()),
        "member and viewer lost access"
    );
    let r = put(&h, &assignee(member_id), &owner).await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::UNPROCESSABLE_ENTITY, "not_eligible")
    );
    let r = h
        .call(
            Method::PUT,
            &format!("{}/members/{member_id}", b.base()),
            Some(json!({"role": "editor"})),
            Some(&owner),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(
        put(&h, &assignee(member_id), &owner).await.status,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        delete(&h, &assignee(member_id), &member).await.status,
        StatusCode::NO_CONTENT
    );
    let d = detail(&h, &b, card_id, &owner).await;
    assert!(kinds(&d).contains(&"member_unassigned".to_string()));

    // Leaving a private board on your own removes your assignments there too,
    // for editors and for read-only board viewers.
    let board_member = |u: Uuid| format!("{}/members/{u}", b.base());
    let r = h
        .call(
            Method::PUT,
            &board_member(viewer_id),
            Some(json!({"role": "viewer"})),
            Some(&owner),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    for u in [member_id, viewer_id] {
        assert_eq!(
            put(&h, &assignee(u), &owner).await.status,
            StatusCode::NO_CONTENT
        );
    }
    assert_eq!(
        tile(&h, &b, card_id, &owner).await["assignees"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    for (cookie, u) in [(&member, member_id), (&viewer, viewer_id)] {
        let r = delete(&h, &board_member(u), cookie).await;
        assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);
    }
    let t = tile(&h, &b, card_id, &owner).await;
    assert!(
        t["assignees"].as_array().is_none_or(|a| a.is_empty()),
        "people who left are unassigned: {t}"
    );
    let d = detail(&h, &b, card_id, &owner).await;
    let left = d["extras"]["activity"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|a| a["kind"] == "member_unassigned" && a["data"]["reason"] == "no_access")
        .count();
    assert!(left >= 2, "history records both: {d}");

    // A workspace admin sees private boards without being a member; when
    // demoted, they are unassigned from the private boards they can't see.
    let (_, admin_id) = h.user("admin@example.com", None).await;
    h.t.add_member(ws_id, admin_id, "admin").await;
    assert_eq!(
        put(&h, &assignee(admin_id), &owner).await.status,
        StatusCode::NO_CONTENT
    );
    let r = h
        .patch(
            &format!("{}/members/{admin_id}", ws_of(&b)),
            json!({"role": "member"}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let t = tile(&h, &b, card_id, &owner).await;
    assert!(
        t["assignees"].as_array().is_none_or(|a| a.is_empty()),
        "demoted admin is unassigned: {t}"
    );
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn labels_dates_checklists_and_badges() {
    let h = Harness::new().await;
    let (owner, owner_id) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let other = board_in(&h, &owner, &b.ws, &["Elsewhere"]).await;
    let card = add_card(&h, &owner, &b, &b.lists[0], "Task").await;
    let card_id = card["id"].as_str().unwrap();
    let base = b.base();

    // Labels: board-level, reusable, validated colours.
    let r = h
        .post(
            &format!("{base}/labels"),
            json!({"name": "Urgent", "color": "red"}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let urgent = r.body["label"]["id"].as_str().unwrap().to_string();
    let r = h
        .post(
            &format!("{base}/labels"),
            json!({"name": "", "color": "#ff0000"}),
            &owner,
        )
        .await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::UNPROCESSABLE_ENTITY, "invalid_color")
    );
    let r = h
        .post(
            &format!("{}/labels", other.base()),
            json!({"name": "Foreign", "color": "blue"}),
            &owner,
        )
        .await;
    let foreign = r.body["label"]["id"].as_str().unwrap().to_string();
    assert_eq!(
        put(
            &h,
            &format!("{base}/cards/{card_id}/labels/{urgent}"),
            &owner
        )
        .await
        .status,
        StatusCode::NO_CONTENT
    );
    // A label of another board can't be put on this card.
    assert_eq!(
        put(
            &h,
            &format!("{base}/cards/{card_id}/labels/{foreign}"),
            &owner
        )
        .await
        .status,
        StatusCode::NOT_FOUND
    );
    let r = h
        .patch(
            &format!("{base}/labels/{urgent}"),
            json!({"name": "Very urgent", "color": "red-light"}),
            &owner,
        )
        .await;
    assert_eq!(r.body["label"]["name"], "Very urgent");

    // Dates: start must not be after due; completion; reminders.
    let r = h
        .call(
            Method::PUT,
            &format!("{base}/cards/{card_id}/dates"),
            Some(json!({"start_at": "2027-01-10T09:00:00Z", "due_at": "2027-01-01T09:00:00Z"})),
            Some(&owner),
        )
        .await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::UNPROCESSABLE_ENTITY, "start_after_due")
    );
    let r = h
        .call(
            Method::PUT,
            &format!("{base}/cards/{card_id}/dates"),
            Some(json!({"due_at": "2026-01-01T09:00:00Z", "reminder_minutes": 7})),
            Some(&owner),
        )
        .await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::UNPROCESSABLE_ENTITY, "invalid_reminder")
    );
    let due = (time::OffsetDateTime::now_utc() + time::Duration::minutes(10))
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap();
    let r = h
        .call(
            Method::PUT,
            &format!("{base}/cards/{card_id}/dates"),
            Some(
                json!({"start_at": "2026-01-01T09:00:00Z", "due_at": due, "reminder_minutes": 15}),
            ),
            Some(&owner),
        )
        .await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);
    // The reminder reaches people assigned (the owner assigns themself).
    put(
        &h,
        &format!("{base}/cards/{card_id}/assignees/{owner_id}"),
        &owner,
    )
    .await;
    let n = notifications(&h, &owner).await;
    assert!(n["notifications"]
        .as_array()
        .unwrap()
        .iter()
        .any(|x| x["kind"] == "due_soon"));
    let again = notifications(&h, &owner).await;
    assert_eq!(
        again["notifications"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|x| x["kind"] == "due_soon")
            .count(),
        1,
        "one reminder per due date"
    );

    // Checklists with progress on the tile.
    let r = h
        .post(
            &format!("{base}/cards/{card_id}/checklists"),
            json!({"title": "Steps"}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED);
    let cl = r.body["id"].as_str().unwrap().to_string();
    let mut items = Vec::new();
    for text in ["One", "Two", "Three"] {
        let r = h
            .post(
                &format!("{base}/cards/{card_id}/checklists/{cl}/items"),
                json!({"text": text}),
                &owner,
            )
            .await;
        assert_eq!(r.status, StatusCode::CREATED);
        items.push(r.body["id"].as_str().unwrap().to_string());
    }
    let r = h
        .patch(
            &format!("{base}/cards/{card_id}/checklist-items/{}", items[0]),
            json!({"done": true}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::NO_CONTENT);
    assert_eq!(
        delete(
            &h,
            &format!("{base}/cards/{card_id}/checklist-items/{}", items[2]),
            &owner
        )
        .await
        .status,
        StatusCode::NO_CONTENT
    );
    let t = tile(&h, &b, card_id, &owner).await;
    assert_eq!(
        (t["checklist_done"].as_i64(), t["checklist_total"].as_i64()),
        (Some(1), Some(2))
    );
    assert_eq!(t["labels"].as_array().unwrap().len(), 1);
    assert!(t["due_at"].is_string());

    let d = detail(&h, &b, card_id, &owner).await;
    let k = kinds(&d);
    for expected in [
        "card_created",
        "label_added",
        "dates_changed",
        "checklist_added",
        "checklist_item_added",
        "checklist_item_completed",
        "checklist_item_removed",
    ] {
        assert!(
            k.contains(&expected.to_string()),
            "{expected} missing from {k:?}"
        );
    }
    assert_eq!(
        d["extras"]["checklists"][0]["items"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn comments_mentions_replies_and_permissions() {
    let h = Harness::new().await;
    let (owner, owner_id) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let ws_id: Uuid = b.ws.parse().unwrap();
    let (member, member_id) = h.user("member@example.com", Some(&owner)).await;
    let (viewer, viewer_id) = h.user("viewer@example.com", None).await;
    let (watcher, watcher_id) = h.user("watcher@example.com", None).await;
    h.t.add_member(ws_id, member_id, "member").await;
    h.t.add_member(ws_id, viewer_id, "viewer").await;
    h.t.add_member(ws_id, watcher_id, "member").await;
    let card = add_card(&h, &owner, &b, &b.lists[0], "Discuss").await;
    let card_id = card["id"].as_str().unwrap();
    let comments = format!("{}/cards/{card_id}/comments", b.base());
    assert_eq!(
        put(&h, &format!("{}/cards/{card_id}/watch", b.base()), &watcher)
            .await
            .status,
        StatusCode::OK
    );

    // Mentions notify the mentioned person; watchers hear about comments.
    let body = format!("**Please** check @[Member](user:{member_id}) <script>x</script>");
    let r = h.post(&comments, json!({ "body": body }), &owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let first = r.body["id"].as_str().unwrap().to_string();
    let n = notifications(&h, &member).await;
    assert_eq!(n["notifications"][0]["kind"], "mention");
    let n = notifications(&h, &watcher).await;
    assert_eq!(n["notifications"][0]["kind"], "comment");
    // Body is stored as typed (rendered safely by the client, never as HTML).
    let d = detail(&h, &b, card_id, &owner).await;
    assert_eq!(d["extras"]["comments"][0]["body"], body);

    // A reply notifies the author of the comment replied to.
    let r = h
        .post(
            &comments,
            json!({ "body": "Done", "parent_id": first }),
            &member,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED);
    let reply = r.body["id"].as_str().unwrap().to_string();
    let n = notifications(&h, &owner).await;
    assert!(n["notifications"]
        .as_array()
        .unwrap()
        .iter()
        .any(|x| x["kind"] == "reply"));
    // Replies to replies join the same thread.
    let r = h
        .post(
            &comments,
            json!({ "body": "Nested", "parent_id": reply }),
            &owner,
        )
        .await;
    let nested = r.body["id"].as_str().unwrap().to_string();
    let d = detail(&h, &b, card_id, &owner).await;
    let row = d["extras"]["comments"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == nested.as_str())
        .unwrap()
        .clone();
    assert_eq!(row["parent_id"], first.as_str());
    assert_eq!(tile(&h, &b, card_id, &owner).await["comments"], 3);

    // Viewers can't comment; only authors edit; authors and board managers delete.
    let r = h.post(&comments, json!({ "body": "hi" }), &viewer).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    let r = h
        .patch(
            &format!("{comments}/{first}"),
            json!({"body": "hijack"}),
            &member,
        )
        .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    let r = h
        .patch(
            &format!("{comments}/{first}"),
            json!({"body": format!("edited @[O](user:{owner_id})")}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::NO_CONTENT);
    assert_eq!(
        delete(&h, &format!("{comments}/{first}"), &member)
            .await
            .status,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        delete(&h, &format!("{comments}/{reply}"), &member)
            .await
            .status,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        delete(&h, &format!("{comments}/{first}"), &owner)
            .await
            .status,
        StatusCode::NO_CONTENT
    );
    let r = h.post(&comments, json!({ "body": "   " }), &owner).await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::UNPROCESSABLE_ENTITY, "required")
    );
    let d = detail(&h, &b, card_id, &owner).await;
    let deleted = d["extras"]["comments"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| c["deleted"] == true)
        .count();
    assert_eq!(deleted, 2);
    for k in ["comment_added", "comment_edited", "comment_deleted"] {
        assert!(kinds(&d).contains(&k.to_string()));
    }

    // Marking read: one, then all; nobody reads someone else's.
    let n = notifications(&h, &member).await;
    let id = n["notifications"][0]["id"].as_str().unwrap().to_string();
    let r = h
        .post("/api/notifications/read", json!({"ids": [id]}), &owner)
        .await;
    assert_eq!(r.body["marked"], 0, "not the owner's notification");
    let r = h
        .post("/api/notifications/read", json!({"ids": [id]}), &member)
        .await;
    assert_eq!(r.body["marked"], 1);
    let r = h.post("/api/notifications/read", json!({}), &member).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(notifications(&h, &member).await["unread"], 0);
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn attachments_are_stored_served_safely_and_removed() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let ws_id: Uuid = b.ws.parse().unwrap();
    let (viewer, viewer_id) = h.user("viewer@example.com", Some(&owner)).await;
    h.t.add_member(ws_id, viewer_id, "viewer").await;
    let card = add_card(&h, &owner, &b, &b.lists[0], "Files").await;
    let card_id = card["id"].as_str().unwrap();
    let base = format!("{}/cards/{card_id}/attachments", b.base());

    let html = b"<html><script>alert(1)</script></html>".to_vec();
    let (s, _, body) = h
        .raw(
            Method::POST,
            &format!("{base}/upload?name=..%2F..%2Fevil.html"),
            html.clone(),
            "text/html",
            &owner,
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{}", String::from_utf8_lossy(&body));
    let id = serde_json::from_slice::<Value>(&body).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let png = b"\x89PNG\r\n\x1a\n\x01\x02\x03".to_vec();
    let (s, _, body) = h
        .raw(
            Method::POST,
            &format!("{base}/upload?name=shot.png"),
            png.clone(),
            "image/png",
            &owner,
        )
        .await;
    assert_eq!(s, StatusCode::CREATED);
    let png_id = serde_json::from_slice::<Value>(&body).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let (s, _, _) = h
        .raw(
            Method::POST,
            &format!("{base}/upload?name=empty.txt"),
            Vec::new(),
            "text/plain",
            &owner,
        )
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    // Viewers can read but not upload.
    let (s, _, _) = h
        .raw(
            Method::POST,
            &format!("{base}/upload?name=v.txt"),
            b"x".to_vec(),
            "text/plain",
            &viewer,
        )
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);

    // HTML is never served as HTML: a sandboxed download with a safe name.
    let (s, headers, body) = h
        .raw(
            Method::GET,
            &format!("{base}/{id}/file"),
            Vec::new(),
            "text/plain",
            &viewer,
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(body, html);
    assert_eq!(headers[header::CONTENT_TYPE], "application/octet-stream");
    let disposition = headers[header::CONTENT_DISPOSITION].to_str().unwrap();
    assert!(
        disposition.starts_with("attachment;")
            && disposition.contains("evil.html")
            && !disposition.contains("..")
    );
    assert_eq!(headers["x-content-type-options"], "nosniff");
    assert!(headers["content-security-policy"]
        .to_str()
        .unwrap()
        .contains("sandbox"));
    // Images preview inline.
    let (_, headers, body) = h
        .raw(
            Method::GET,
            &format!("{base}/{png_id}/file"),
            Vec::new(),
            "text/plain",
            &owner,
        )
        .await;
    assert_eq!(
        (headers[header::CONTENT_TYPE].to_str().unwrap(), body),
        ("image/png", png)
    );
    // A file that only claims to be an image is never previewed.
    let (s, _, body) = h
        .raw(
            Method::POST,
            &format!("{base}/upload?name=fake.png"),
            b"<svg onload=alert(1)>".to_vec(),
            "image/png",
            &owner,
        )
        .await;
    assert_eq!(s, StatusCode::CREATED);
    let fake_id = serde_json::from_slice::<Value>(&body).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let (_, headers, _) = h
        .raw(
            Method::GET,
            &format!("{base}/{fake_id}/file"),
            Vec::new(),
            "text/plain",
            &owner,
        )
        .await;
    assert_eq!(headers[header::CONTENT_TYPE], "application/octet-stream");
    assert!(headers[header::CONTENT_DISPOSITION]
        .to_str()
        .unwrap()
        .starts_with("attachment;"));
    assert_eq!(
        delete(&h, &format!("{base}/{fake_id}"), &owner)
            .await
            .status,
        StatusCode::NO_CONTENT
    );

    // Links: http(s) only.
    let r = h
        .post(&base, json!({"url": "javascript:alert(1)"}), &owner)
        .await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::UNPROCESSABLE_ENTITY, "invalid_url")
    );
    let r = h
        .post(
            &base,
            json!({"url": "https://example.com/spec", "name": "Spec"}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED);
    assert_eq!(tile(&h, &b, card_id, &owner).await["attachments"], 3);

    // Removal deletes the record (and the file: it can't be downloaded any more).
    assert_eq!(
        delete(&h, &format!("{base}/{id}"), &viewer).await.status,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        delete(&h, &format!("{base}/{id}"), &owner).await.status,
        StatusCode::NO_CONTENT
    );
    let (s, _, _) = h
        .raw(
            Method::GET,
            &format!("{base}/{id}/file"),
            Vec::new(),
            "text/plain",
            &owner,
        )
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let d = detail(&h, &b, card_id, &owner).await;
    assert!(kinds(&d).contains(&"attachment_removed".to_string()));
    assert_eq!(d["extras"]["attachments"].as_array().unwrap().len(), 2);
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn list_actions_within_and_across_boards() {
    let h = Harness::new().await;
    let (owner, owner_id) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Source", "Target"]).await;
    let ws_id: Uuid = b.ws.parse().unwrap();
    let (member, member_id) = h.user("member@example.com", Some(&owner)).await;
    h.t.add_member(ws_id, member_id, "member").await;
    let other = board_in(&h, &owner, &b.ws, &["Inbox"]).await;
    let (src, dst) = (&b.lists[0], &b.lists[1]);
    for t in ["banana", "Apple", "cherry"] {
        add_card(&h, &owner, &b, src, t).await;
    }
    let r = h
        .post(
            &format!("{}/labels", b.base()),
            json!({"name": "Fruit", "color": "green"}),
            &owner,
        )
        .await;
    let label = r.body["label"]["id"].as_str().unwrap().to_string();
    let first = h.get(&b.base(), &owner).await.body["board"]["cards"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    put(
        &h,
        &format!("{}/cards/{first}/labels/{label}", b.base()),
        &owner,
    )
    .await;
    put(
        &h,
        &format!("{}/cards/{first}/assignees/{member_id}", b.base()),
        &owner,
    )
    .await;

    // Sort by title.
    let r = h
        .post(
            &format!("{}/lists/{src}/sort", b.base()),
            json!({"by": "title"}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::NO_CONTENT);
    assert_eq!(
        titles_in(&h, &owner, &b, src).await,
        vec!["Apple", "banana", "cherry"]
    );
    let r = h
        .post(
            &format!("{}/lists/{src}/sort", b.base()),
            json!({"by": "random"}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY);

    // Pin and watch.
    let r = put(&h, &format!("{}/lists/{src}/pin", b.base()), &owner).await;
    assert_eq!(r.body["list"]["pinned"], true);
    let r = put(&h, &format!("{}/lists/{src}/watch", b.base()), &member).await;
    assert_eq!(r.status, StatusCode::OK);
    let lists = h.get(&b.base(), &member).await.body["board"]["lists"].clone();
    let l = lists
        .as_array()
        .unwrap()
        .iter()
        .find(|l| l["id"] == src.as_str())
        .unwrap()
        .clone();
    assert_eq!(
        (l["pinned"].as_bool(), l["watching"].as_bool()),
        (Some(true), Some(true))
    );
    // Watching a list means hearing about comments on its cards.
    h.post(
        &format!("{}/cards/{first}/comments", b.base()),
        json!({"body": "ping"}),
        &owner,
    )
    .await;
    let n = notifications(&h, &member).await;
    assert!(n["notifications"]
        .as_array()
        .unwrap()
        .iter()
        .any(|x| x["kind"] == "comment"));

    // Copy the list to another board: cards, labels (matched there) and checklists.
    h.post(
        &format!("{}/cards/{first}/checklists", b.base()),
        json!({"title": "Check"}),
        &owner,
    )
    .await;
    let r = h
        .post(
            &format!("{}/lists/{src}/copy", b.base()),
            json!({"title": "Copied", "to_board_id": other.board}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let copied = r.body["list"]["id"].as_str().unwrap().to_string();
    assert_eq!(
        titles_in(&h, &owner, &other, &copied).await,
        vec!["Apple", "banana", "cherry"]
    );
    let ob = h.get(&other.base(), &owner).await.body["board"].clone();
    assert_eq!(
        ob["labels"][0]["name"], "Fruit",
        "label recreated on the target board"
    );
    let copy_card = ob["cards"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["labels"].as_array().is_some_and(|l| !l.is_empty()))
        .unwrap()
        .clone();
    assert_eq!(copy_card["labels"][0], ob["labels"][0]["id"]);
    let d = detail(&h, &other, copy_card["id"].as_str().unwrap(), &owner).await;
    assert_eq!(d["extras"]["checklists"].as_array().unwrap().len(), 1);
    assert!(kinds(&d).contains(&"card_copied".to_string()));

    // Move all cards to another list of the same board, in order.
    let r = h
        .post(
            &format!("{}/lists/{src}/move-cards", b.base()),
            json!({"to_list_id": dst}),
            &owner,
        )
        .await;
    assert_eq!(r.body["moved"], 3);
    assert_eq!(
        titles_in(&h, &owner, &b, dst).await,
        vec!["Apple", "banana", "cherry"]
    );

    // Make the other board private (member can't see it), then move the list
    // there: cards follow, the member is unassigned, history follows.
    let r = h
        .patch(
            &other.base(),
            json!({"visibility": "private", "expected_version": 1}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK);
    // Members can't move cards to a board they can't see.
    let r = h
        .post(
            &format!("{}/lists/{dst}/transfer", b.base()),
            json!({"to_board_id": other.board}),
            &member,
        )
        .await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    let r = h
        .post(
            &format!("{}/lists/{dst}/transfer", b.base()),
            json!({"to_board_id": other.board}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(
        titles_in(&h, &owner, &other, dst).await,
        vec!["Apple", "banana", "cherry"]
    );
    assert!(titles_in(&h, &owner, &b, dst).await.is_empty());
    let d = detail(&h, &other, &first, &owner).await;
    assert!(d["extras"]["assignees"]
        .as_array()
        .unwrap()
        .iter()
        .all(|a| a["id"] != member_id.to_string()));
    let k = kinds(&d);
    assert!(
        k.contains(&"card_created".to_string()),
        "history followed the card: {k:?}"
    );
    assert!(k.contains(&"member_unassigned".to_string()));
    // The old board path no longer finds it; locate does.
    let r = h.get(&format!("{}/cards/{first}", b.base()), &owner).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    let r = h
        .get(&format!("{}/cards/{first}/locate", ws_of(&b)), &owner)
        .await;
    assert_eq!(r.body["board_id"], other.board.as_str());

    // Archive all cards.
    let r = h
        .post(
            &format!("{}/lists/{dst}/archive-cards", other.base()),
            json!({}),
            &owner,
        )
        .await;
    assert_eq!(r.body["archived"], 3);
    assert!(titles_in(&h, &owner, &other, dst).await.is_empty());
    let _ = owner_id;
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn writes_publish_real_time_events() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let board: Uuid = b.board.parse().unwrap();
    let mut rx = h.hub.subscribe(Topic::Board(board));
    let card = add_card(&h, &owner, &b, &b.lists[0], "Live").await;
    let ev: Value = serde_json::from_str(rx.try_recv().unwrap().as_str()).unwrap();
    assert_eq!(
        (ev["kind"].as_str(), ev["board_id"].as_str()),
        (Some("card"), Some(b.board.as_str()))
    );
    // Events carry ids, never content.
    assert!(!ev.to_string().contains("Live"));
    // Reads publish nothing; failed writes publish nothing.
    h.get(&b.base(), &owner).await;
    let r = h
        .post(&format!("{}/lists", b.base()), json!({"title": ""}), &owner)
        .await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(rx.try_recv().is_err());
    let id = card["id"].as_str().unwrap();
    h.patch(
        &format!("{}/cards/{id}", b.base()),
        json!({"title": "Live 2", "expected_version": 1}),
        &owner,
    )
    .await;
    let ev: Value = serde_json::from_str(rx.try_recv().unwrap().as_str()).unwrap();
    assert_eq!(ev["card_id"], id);
    // Notifications reach the person's own topic.
    let ws_id: Uuid = b.ws.parse().unwrap();
    let (_, member_id) = h.user("member@example.com", Some(&owner)).await;
    h.t.add_member(ws_id, member_id, "member").await;
    let mut mine = h.hub.subscribe(Topic::User(member_id));
    put(
        &h,
        &format!("{}/cards/{id}/assignees/{member_id}", b.base()),
        &owner,
    )
    .await;
    let ev: Value = serde_json::from_str(mine.try_recv().unwrap().as_str()).unwrap();
    assert_eq!(ev["kind"], "notification");
    h.t.cleanup().await;
}

/// The new tables are protected by row-level security on their own.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn row_level_security_for_card_essentials() {
    let h = Harness::new().await;
    let (owner, owner_id) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let (_, outsider_id) = h.user("outsider@example.com", Some(&owner)).await;
    let r = h
        .post(
            "/api/workspaces",
            json!({"name": "Outside"}),
            &h.user("o2@example.com", None).await.0,
        )
        .await;
    let foreign_ws: Uuid = r.body["workspace"]["id"].as_str().unwrap().parse().unwrap();
    let card = add_card(&h, &owner, &b, &b.lists[0], "Secret").await;
    let card_id = card["id"].as_str().unwrap();
    h.post(
        &format!("{}/cards/{card_id}/comments", b.base()),
        json!({"body": "x"}),
        &owner,
    )
    .await;
    put(
        &h,
        &format!("{}/cards/{card_id}/assignees/{owner_id}", b.base()),
        &owner,
    )
    .await;

    let pool = &h.t.db.pool;
    for table in [
        "card_assignees",
        "labels",
        "card_labels",
        "checklists",
        "checklist_items",
        "attachments",
        "comments",
        "card_watchers",
        "list_watchers",
        "activities",
        "notifications",
    ] {
        let n: i64 = sqlx::query_scalar(&format!("select count(*) from {table}"))
            .fetch_one(pool)
            .await
            .unwrap();
        assert_eq!(n, 0, "{table} visible without context");
    }
    // A person from another workspace, in their own context, sees nothing and
    // can't write into this card.
    let mut tx = pool.begin().await.unwrap();
    sqlx::query(
        "select set_config('app.user_id', $1, true), set_config('app.workspace_id', $2, true)",
    )
    .bind(outsider_id.to_string())
    .bind(foreign_ws.to_string())
    .execute(&mut *tx)
    .await
    .unwrap();
    let n: i64 = sqlx::query_scalar("select count(*) from comments")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(n, 0);
    let err = sqlx::query("insert into comments (id, workspace_id, card_id, author_id, body) values ($1, $2, $3, $4, 'x')")
        .bind(Uuid::now_v7())
        .bind(foreign_ws)
        .bind(card_id.parse::<Uuid>().unwrap())
        .bind(outsider_id)
        .execute(&mut *tx)
        .await
        .unwrap_err();
    assert!(err.as_database_error().is_some());
    tx.rollback().await.unwrap();
    // Notifications of others stay private even in user context.
    let mut tx = pool.begin().await.unwrap();
    sqlx::query("select set_config('app.user_id', $1, true)")
        .bind(outsider_id.to_string())
        .execute(&mut *tx)
        .await
        .unwrap();
    let n: i64 = sqlx::query_scalar("select count(*) from notifications")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(n, 0);
    tx.rollback().await.unwrap();
    h.t.cleanup().await;
}
