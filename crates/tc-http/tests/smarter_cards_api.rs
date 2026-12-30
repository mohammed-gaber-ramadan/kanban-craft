//! Smarter Kanban, part 1 (v0.6.0, ADR-0037) over HTTP: notices about checklist
//! items, items that become cards, links between cards, blockers, and what a
//! person without access is never told. The real router against throwaway
//! databases through the restricted `tc_app` role; time is passed in, so
//! nothing here waits for a deadline.

mod common;

use axum::http::{Method, StatusCode};
use common::*;
use serde_json::{json, Value};
use tc_http::automation::tick;
use time::{format_description::well_known::Rfc3339, Duration, OffsetDateTime};
use uuid::Uuid;

const DUE: &str = "2027-03-28T01:30:00Z";

fn at(s: &str) -> OffsetDateTime {
    OffsetDateTime::parse(s, &Rfc3339).unwrap()
}

fn id(v: &Value) -> String {
    v["id"].as_str().unwrap().to_string()
}

async fn put(h: &Harness, path: &str, body: Value, cookie: &str) -> Resp {
    h.call(Method::PUT, path, Some(body), Some(cookie)).await
}

async fn delete(h: &Harness, path: &str, cookie: &str) -> Resp {
    h.call(Method::DELETE, path, None, Some(cookie)).await
}

async fn member(h: &Harness, owner: &str, b: &Board, email: &str, role: &str) -> (String, Uuid) {
    let (cookie, uid) = h.user(email, Some(owner)).await;
    h.t.add_member(b.ws.parse().unwrap(), uid, role).await;
    (cookie, uid)
}

async fn card(h: &Harness, b: &Board, title: &str, cookie: &str) -> String {
    id(&add_card(h, cookie, b, &b.lists[0], title).await)
}

/// A checklist on `card` with these items; returns their ids.
async fn checklist(
    h: &Harness,
    b: &Board,
    card: &str,
    texts: &[&str],
    cookie: &str,
) -> Vec<String> {
    let path = format!("{}/cards/{card}/checklists", b.base());
    let list = id(&h.post(&path, json!({"title": "Review"}), cookie).await.body);
    let mut items = Vec::new();
    for text in texts {
        let r = h
            .post(
                &format!("{path}/{list}/items"),
                json!({ "text": text }),
                cookie,
            )
            .await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
        items.push(id(&r.body));
    }
    items
}

async fn set_item(
    h: &Harness,
    b: &Board,
    card: &str,
    item: &str,
    change: Value,
    cookie: &str,
) -> Resp {
    h.patch(
        &format!("{}/cards/{card}/checklist-items/{item}", b.base()),
        change,
        cookie,
    )
    .await
}

async fn ok(r: Resp) {
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);
}

async fn extras(h: &Harness, b: &Board, card: &str, cookie: &str) -> Value {
    let r = h.get(&format!("{}/cards/{card}", b.base()), cookie).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    r.body["extras"].clone()
}

async fn item(h: &Harness, b: &Board, card: &str, item: &str, cookie: &str) -> Value {
    extras(h, b, card, cookie).await["checklists"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|c| c["items"].as_array().unwrap())
        .find(|i| i["id"] == item)
        .cloned()
        .unwrap()
}

async fn more(h: &Harness, b: &Board, card: &str, cookie: &str) -> Value {
    let r = h
        .get(&format!("{}/cards/{card}/more", b.base()), cookie)
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    r.body
}

async fn tile(h: &Harness, b: &Board, card: &str, cookie: &str) -> Value {
    let r = h.get(&b.base(), cookie).await;
    r.body["board"]["cards"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == card)
        .cloned()
        .unwrap()
}

async fn notices(h: &Harness, kind: &str, cookie: &str) -> Vec<Value> {
    let r = h.get("/api/notifications", cookie).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    r.body["notifications"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|n| n["kind"] == kind)
        .cloned()
        .collect()
}

fn kinds(extras: &Value) -> Vec<&str> {
    extras["activity"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["kind"].as_str().unwrap())
        .collect()
}

async fn complete(h: &Harness, b: &Board, card: &str, done: bool, cookie: &str) {
    let r = put(
        h,
        &format!("{}/cards/{card}/dates", b.base()),
        json!({"start_at": null, "due_at": null, "due_complete": done, "reminder_minutes": null}),
        cookie,
    )
    .await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);
}

async fn make_private(h: &Harness, b: &Board, cookie: &str) {
    let r = h
        .patch(
            &b.base(),
            json!({"visibility": "private", "expected_version": 1}),
            cookie,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
}

async fn enable_dependencies(h: &Harness, b: &Board, cookie: &str) {
    let r = h
        .patch(
            &format!("{}/extensions/dependencies", b.base()),
            json!({"enabled": true}),
            cookie,
        )
        .await;
    assert!(r.status.is_success(), "{}", r.body);
}

async fn block(h: &Harness, b: &Board, card: &str, blocker: &str, cookie: &str) -> Resp {
    put(
        h,
        &format!("{}/cards/{card}/blockers/{blocker}", b.base()),
        json!({}),
        cookie,
    )
    .await
}

async fn link(h: &Harness, b: &Board, card: &str, kind: &str, other: &str, cookie: &str) -> Resp {
    h.post(
        &format!("{}/cards/{card}/links", b.base()),
        json!({"kind": kind, "card_id": other}),
        cookie,
    )
    .await
}

// ------------------------------------------------------------ assignment

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_assignment_is_told_once_and_only_to_the_person_it_concerns() {
    let h = Harness::new().await;
    let (owner, owner_id) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let (sam, sam_id) = member(&h, &owner, &b, "sam@example.com", "member").await;
    let (eve, eve_id) = member(&h, &owner, &b, "eve@example.com", "member").await;
    let c = card(&h, &b, "Payment integration", &owner).await;
    let i = checklist(&h, &b, &c, &["Review payment requirements"], &owner).await;

    ok(set_item(&h, &b, &c, &i[0], json!({"due_at": DUE}), &owner).await).await;
    // Assigning, and then the same again.
    for _ in 0..2 {
        ok(set_item(&h, &b, &c, &i[0], json!({"assignee_id": sam_id}), &owner).await).await;
    }
    let told = notices(&h, "item_assigned", &sam).await;
    assert_eq!(told.len(), 1, "{told:?}");
    assert_eq!(told[0]["data"]["item"], "Review payment requirements");
    assert_eq!(told[0]["data"]["card"], "Payment integration");
    assert_eq!(told[0]["data"]["board"], "Launch");
    assert_eq!(told[0]["data"]["item_id"], i[0]);
    assert_eq!(told[0]["data"]["due_at"], DUE);
    assert_eq!(told[0]["card_id"], c);
    assert!(told[0]["read_at"].is_null());

    // Editing or finishing it is no new assignment, and nobody is told about
    // something they gave themselves.
    ok(set_item(
        &h,
        &b,
        &c,
        &i[0],
        json!({"text": "Review it", "done": true}),
        &owner,
    )
    .await)
    .await;
    ok(set_item(&h, &b, &c, &i[0], json!({"assignee_id": owner_id}), &owner).await).await;
    assert_eq!(notices(&h, "item_assigned", &sam).await.len(), 1);
    assert!(notices(&h, "item_assigned", &owner).await.is_empty());

    // Switched off, nothing arrives; switched on again, it does.
    let pref = |on: bool| json!({ "checklist": on });
    ok(put(&h, "/api/notifications/preferences", pref(false), &sam).await).await;
    let r = h.get("/api/notifications", &sam).await;
    assert_eq!(r.body["preferences"]["checklist"], false);
    ok(set_item(&h, &b, &c, &i[0], json!({"assignee_id": sam_id}), &owner).await).await;
    assert_eq!(notices(&h, "item_assigned", &sam).await.len(), 1);
    ok(put(&h, "/api/notifications/preferences", pref(true), &sam).await).await;
    ok(set_item(&h, &b, &c, &i[0], json!({"assignee_id": null}), &owner).await).await;
    ok(set_item(&h, &b, &c, &i[0], json!({"assignee_id": sam_id}), &owner).await).await;
    assert_eq!(notices(&h, "item_assigned", &sam).await.len(), 2);

    // Someone who can't open the board can't be assigned, nor told.
    make_private(&h, &b, &owner).await;
    let r = set_item(&h, &b, &c, &i[0], json!({"assignee_id": eve_id}), &owner).await;
    assert!(r.status.is_client_error(), "{}", r.body);
    assert!(notices(&h, "item_assigned", &eve).await.is_empty());
    h.t.cleanup().await;
}

// ------------------------------------------------- reminders and overdue

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn reminders_follow_the_deadline_the_person_and_the_work() {
    let h = Harness::new().await;
    let (owner, owner_id) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let (sam, sam_id) = member(&h, &owner, &b, "sam@example.com", "member").await;
    let c = card(&h, &b, "Release", &owner).await;
    let i = checklist(&h, &b, &c, &["Notes", "Nobody's", "Done", "Off"], &owner).await;
    let due = at(DUE);
    let send = |now: OffsetDateTime| {
        let db = h.t.db.clone();
        async move { db.send_checklist_notices(now, 500).await.unwrap() }
    };

    // Only the known choices, and never without a deadline.
    let r = set_item(&h, &b, &c, &i[0], json!({"reminder_minutes": 60}), &owner).await;
    assert_eq!(r.code(), "reminder_without_due");
    let r = set_item(
        &h,
        &b,
        &c,
        &i[0],
        json!({"due_at": DUE, "reminder_minutes": 7}),
        &owner,
    )
    .await;
    assert!(r.status.is_client_error());
    for m in [0, 15, 60, 1440, 2880, 10080] {
        ok(set_item(
            &h,
            &b,
            &c,
            &i[0],
            json!({"due_at": DUE, "reminder_minutes": m}),
            &owner,
        )
        .await)
        .await;
        assert_eq!(item(&h, &b, &c, &i[0], &owner).await["reminder_minutes"], m);
    }
    ok(set_item(
        &h,
        &b,
        &c,
        &i[0],
        json!({"assignee_id": sam_id, "reminder_minutes": 60}),
        &owner,
    )
    .await)
    .await;
    ok(set_item(
        &h,
        &b,
        &c,
        &i[2],
        json!({"due_at": DUE, "assignee_id": sam_id, "reminder_minutes": 60, "done": true}),
        &owner,
    )
    .await)
    .await;
    ok(set_item(
        &h,
        &b,
        &c,
        &i[3],
        json!({"due_at": DUE, "assignee_id": sam_id}),
        &owner,
    )
    .await)
    .await;
    // Nobody is responsible for this one, and the card has no members.
    ok(set_item(
        &h,
        &b,
        &c,
        &i[1],
        json!({"due_at": DUE, "reminder_minutes": 60}),
        &owner,
    )
    .await)
    .await;

    assert!(send(due - Duration::minutes(61)).await.is_empty());
    assert_eq!(send(due - Duration::minutes(60)).await, vec![sam_id]);
    assert!(send(due - Duration::minutes(59)).await.is_empty(), "once");
    let told = notices(&h, "item_due_soon", &sam).await;
    assert_eq!(told.len(), 1);
    assert_eq!(told[0]["data"]["item"], "Notes");
    assert!(
        notices(&h, "item_due_soon", &owner).await.is_empty(),
        "nobody unrelated is told"
    );

    // With members on the card, an unassigned item reminds them.
    ok(put(
        &h,
        &format!("{}/cards/{c}/assignees/{owner_id}", b.base()),
        json!({}),
        &owner,
    )
    .await)
    .await;
    assert_eq!(send(due - Duration::minutes(50)).await, vec![owner_id]);

    // A new deadline is a new occasion.
    ok(set_item(
        &h,
        &b,
        &c,
        &i[0],
        json!({"due_at": "2027-04-02T10:00:00Z"}),
        &owner,
    )
    .await)
    .await;
    assert_eq!(
        item(&h, &b, &c, &i[0], &owner).await["reminder_minutes"],
        60,
        "kept"
    );
    assert_eq!(send(at("2027-04-02T09:00:00Z")).await, vec![sam_id]);
    // Without a deadline there is no reminder.
    ok(set_item(&h, &b, &c, &i[0], json!({"due_at": null}), &owner).await).await;
    assert!(item(&h, &b, &c, &i[0], &owner)
        .await
        .get("reminder_minutes")
        .is_none());
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn overdue_is_told_once_to_the_person_responsible_and_never_in_a_storm() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let (sam, sam_id) = member(&h, &owner, &b, "sam@example.com", "member").await;
    let c = card(&h, &b, "Release preparation", &owner).await;
    let i = checklist(
        &h,
        &b,
        &c,
        &["Prepare the release notes", "Free", "At the deadline"],
        &owner,
    )
    .await;
    let due = at(DUE);
    let send = |now: OffsetDateTime| {
        let db = h.t.db.clone();
        async move { db.send_checklist_notices(now, 500).await.unwrap() }
    };
    ok(set_item(
        &h,
        &b,
        &c,
        &i[0],
        json!({"due_at": DUE, "assignee_id": sam_id}),
        &owner,
    )
    .await)
    .await;
    ok(set_item(&h, &b, &c, &i[1], json!({"due_at": DUE}), &owner).await).await;
    assert!(send(due - Duration::seconds(1)).await.is_empty());
    assert_eq!(send(due).await, vec![sam_id]);
    assert!(
        send(due + Duration::hours(2)).await.is_empty(),
        "once per deadline"
    );
    let told = notices(&h, "item_overdue", &sam).await;
    assert_eq!(told.len(), 1);
    assert_eq!(told[0]["data"]["card"], "Release preparation");
    assert!(
        notices(&h, "item_overdue", &owner).await.is_empty(),
        "unassigned: nobody"
    );

    // Finished and reopened: the same deadline isn't told twice, a new one is.
    for done in [true, false] {
        ok(set_item(&h, &b, &c, &i[0], json!({"done": done}), &owner).await).await;
    }
    assert!(send(due + Duration::hours(3)).await.is_empty());
    ok(set_item(
        &h,
        &b,
        &c,
        &i[0],
        json!({"due_at": "2027-04-02T10:00:00Z"}),
        &owner,
    )
    .await)
    .await;
    assert_eq!(send(at("2027-04-02T10:00:01Z")).await, vec![sam_id]);

    // A reminder at the deadline and "overdue" don't arrive together.
    ok(set_item(
        &h,
        &b,
        &c,
        &i[2],
        json!({"due_at": "2027-05-02T10:00:00Z", "assignee_id": sam_id, "reminder_minutes": 0}),
        &owner,
    )
    .await)
    .await;
    send(at("2027-05-02T10:00:00Z")).await;
    let count = |k: &'static str| notices(&h, k, &sam);
    assert_eq!(
        (
            count("item_due_soon").await.len(),
            count("item_overdue").await.len()
        ),
        (1, 2)
    );
    send(at("2027-05-02T11:00:00Z")).await;
    assert_eq!(count("item_overdue").await.len(), 3);

    // After weeks switched off, old deadlines stay quiet. So do archived cards
    // and people who can no longer open the board.
    let more = checklist(&h, &b, &c, &["Old", "Archived", "Private"], &owner).await;
    ok(set_item(
        &h,
        &b,
        &c,
        &more[0],
        json!({"due_at": "2027-06-01T10:00:00Z", "assignee_id": sam_id, "reminder_minutes": 60}),
        &owner,
    )
    .await)
    .await;
    assert!(send(at("2027-06-20T10:00:00Z")).await.is_empty());
    let late =
        json!({"due_at": "2027-07-01T10:00:00Z", "assignee_id": sam_id, "reminder_minutes": 60});
    ok(set_item(&h, &b, &c, &more[2], late, &owner).await).await;
    make_private(&h, &b, &owner).await;
    assert!(send(at("2027-07-01T10:30:00Z")).await.is_empty());
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_archived_card_sends_nothing_about_its_items() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let (_, sam_id) = member(&h, &owner, &b, "sam@example.com", "member").await;
    let c = card(&h, &b, "Release", &owner).await;
    let i = checklist(&h, &b, &c, &["Notes"], &owner).await;
    ok(set_item(
        &h,
        &b,
        &c,
        &i[0],
        json!({"due_at": DUE, "assignee_id": sam_id, "reminder_minutes": 60}),
        &owner,
    )
    .await)
    .await;
    let r = h
        .post(
            &format!("{}/cards/{c}/archive", b.base()),
            json!({}),
            &owner,
        )
        .await;
    assert!(r.status.is_success(), "{}", r.body);
    let sent = |t| h.t.db.send_checklist_notices(t, 500);
    assert!(sent(at(DUE)).await.unwrap().is_empty());
    let r = h
        .post(
            &format!("{}/cards/{c}/restore", b.base()),
            json!({}),
            &owner,
        )
        .await;
    assert!(r.status.is_success(), "{}", r.body);
    assert_eq!(sent(at(DUE)).await.unwrap(), vec![sam_id]);
    h.t.cleanup().await;
}

// -------------------------------------------------------- convert to card

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_item_becomes_one_card_and_follows_it() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo", "Doing"]).await;
    let (sam, sam_id) = member(&h, &owner, &b, "sam@example.com", "member").await;
    let (viewer, _) = member(&h, &owner, &b, "viewer@example.com", "viewer").await;
    let c = card(&h, &b, "Release", &owner).await;
    let i = checklist(&h, &b, &c, &["Write notes", "Other"], &owner).await;
    ok(set_item(
        &h,
        &b,
        &c,
        &i[0],
        json!({"due_at": DUE, "assignee_id": sam_id, "reminder_minutes": 60}),
        &owner,
    )
    .await)
    .await;
    let path = format!("{}/cards/{c}/checklist-items/{}/card", b.base(), i[0]);
    let body = json!({"title": "Write the notes", "list_id": b.lists[1]});

    // Not by someone who can't change the board; not into a list from elsewhere.
    assert!(h
        .post(&path, body.clone(), &viewer)
        .await
        .status
        .is_client_error());
    let bad = json!({"title": "x", "list_id": Uuid::now_v7()});
    assert_eq!(
        h.post(&path, bad, &owner).await.status,
        StatusCode::NOT_FOUND
    );

    // Clicked twice at the same moment, and once more later: one card.
    let (one, two) = tokio::join!(
        h.post(&path, body.clone(), &owner),
        h.post(&path, body.clone(), &owner)
    );
    let three = h.post(&path, body, &owner).await;
    let mut statuses = [one.status, two.status, three.status];
    statuses.sort();
    assert_eq!(
        statuses,
        [StatusCode::OK, StatusCode::OK, StatusCode::CREATED]
    );
    assert_eq!((&one.body, &two.body), (&two.body, &three.body));
    let new = id(&one.body);
    assert_eq!(
        titles_in(&h, &owner, &b, &b.lists[1]).await,
        ["Write the notes"]
    );

    // The work moved: person, deadline, reminder are on the card only.
    let t = tile(&h, &b, &new, &owner).await;
    assert_eq!(
        (&t["due_at"], &t["assignees"]),
        (&json!(DUE), &json!([sam_id]))
    );
    let was = item(&h, &b, &c, &i[0], &owner).await;
    assert_eq!(was["is_card"], true);
    assert_eq!(was["linked_card"]["id"], new);
    assert_eq!(was["linked_card"]["list_title"], "Doing");
    assert!(
        was["due_at"].is_null()
            && was["assignee_id"].is_null()
            && was.get("reminder_minutes").is_none()
    );
    assert!(h
        .t
        .db
        .send_checklist_notices(at(DUE), 500)
        .await
        .unwrap()
        .is_empty());
    assert!(kinds(&extras(&h, &b, &c, &owner).await).contains(&"checklist_item_converted"));
    assert!(kinds(&extras(&h, &b, &new, &owner).await).contains(&"card_from_item"));
    assert_eq!(more(&h, &b, &new, &owner).await["item_of"][0]["id"], c);
    assert!(
        notices(&h, "card_assigned", &sam).await.is_empty(),
        "sam already knew"
    );

    // Ticked by its card, never by hand.
    let r = set_item(&h, &b, &c, &i[0], json!({"done": true}), &owner).await;
    assert_eq!(r.code(), "item_is_card");
    for done in [true, false, true] {
        complete(&h, &b, &new, done, &sam).await;
        assert_eq!(item(&h, &b, &c, &i[0], &owner).await["done"], done);
    }
    let t = tile(&h, &b, &c, &owner).await;
    assert_eq!(
        (&t["checklist_total"], &t["checklist_done"]),
        (&json!(2), &json!(1))
    );

    // Without what wasn't asked for; a ticked item can stay ticked.
    ok(set_item(
        &h,
        &b,
        &c,
        &i[1],
        json!({"due_at": DUE, "assignee_id": sam_id, "done": true}),
        &owner,
    )
    .await)
    .await;
    let r = h
        .post(
            &format!("{}/cards/{c}/checklist-items/{}/card", b.base(), i[1]),
            json!({"title": "Other", "list_id": b.lists[0], "keep_assignee": false, "keep_due": false, "keep_done": true}),
            &owner,
        )
        .await;
    let t = tile(&h, &b, &id(&r.body), &owner).await;
    assert!(t.get("due_at").is_none_or(Value::is_null), "{t}");
    assert!(t.get("assignees").is_none_or(|a| a == &json!([])), "{t}");
    assert_eq!(t["due_complete"], true);
    assert_eq!(item(&h, &b, &c, &i[1], &owner).await["done"], true);
    h.t.cleanup().await;
}

// ------------------------------------------------------------- automation

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn rules_can_follow_single_items() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let (_, sam_id) = member(&h, &owner, &b, "sam@example.com", "member").await;
    for (name, trigger, text) in [
        (
            "assigned",
            json!({"type": "item_assigned", "user_id": sam_id}),
            "{item.title} for {item.member} in {checklist.name}",
        ),
        (
            "completed",
            json!({"type": "item_completed"}),
            "{item.title} of {card.title} is done",
        ),
        (
            "late",
            json!({"type": "item_overdue"}),
            "{item.title} is late ({item.due})",
        ),
    ] {
        let r = h
            .post(
                &format!("{}/automations", b.base()),
                json!({"name": name, "kind": "rule", "trigger": trigger,
                       "actions": [{"type": "comment", "text": text}]}),
                &owner,
            )
            .await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    }
    let c = card(&h, &b, "Release", &owner).await;
    let i = checklist(&h, &b, &c, &["Notes {card.title}", "Plain"], &owner).await;
    ok(set_item(&h, &b, &c, &i[0], json!({"assignee_id": sam_id}), &owner).await).await;
    ok(set_item(&h, &b, &c, &i[1], json!({"done": true}), &owner).await).await;
    tick(&h.state).await.unwrap();
    // Overdue a minute ago; the rule was there before the deadline passed.
    let past = (OffsetDateTime::now_utc() - Duration::minutes(1))
        .format(&Rfc3339)
        .unwrap();
    let mut tx = h.t.owner.begin().await.unwrap();
    for sql in [
        "set local application_name = 'tc_system'",
        "update automations set created_at = now() - interval '1 hour'",
        "update workspaces set notices_from = now() - interval '1 hour'",
    ] {
        sqlx::query(sql).execute(&mut *tx).await.unwrap();
    }
    tx.commit().await.unwrap();
    ok(set_item(&h, &b, &c, &i[0], json!({"due_at": past}), &owner).await).await;
    for _ in 0..3 {
        tick(&h.state).await.unwrap();
    }
    let e = extras(&h, &b, &c, &owner).await;
    let said: Vec<&str> = e["comments"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["body"].as_str().unwrap())
        .collect();
    let has = |s: &str| said.iter().filter(|c| c.starts_with(s)).count();
    // Text in an item is text: it is never filled in a second time.
    assert_eq!(has("Notes {card.title} for User in Review"), 1, "{said:?}");
    assert_eq!(has("Plain of Release is done"), 1, "{said:?}");
    assert_eq!(has("Notes {card.title} is late ("), 1, "once: {said:?}");
    assert_eq!(said.len(), 3, "{said:?}");
    h.t.cleanup().await;
}

// ------------------------------------------------------------------ links

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn cards_are_linked_from_both_sides_and_only_for_those_who_see_both() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let secret = board_in(&h, &owner, &b.ws, &["Plans"]).await;
    let (sam, _) = member(&h, &owner, &b, "sam@example.com", "member").await;
    make_private(&h, &secret, &owner).await;
    let a = card(&h, &b, "Design", &owner).await;
    let c = card(&h, &b, "Build", &owner).await;
    let s = card(&h, &secret, "Secret plan", &owner).await;

    ok(link(&h, &b, &a, "related", &c, &sam).await).await;
    // Again, or from the other side, changes nothing.
    ok(link(&h, &b, &c, "related", &a, &sam).await).await;
    assert_eq!(
        more(&h, &b, &a, &sam).await["related"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let m = more(&h, &b, &c, &sam).await;
    assert_eq!(
        (&m["related"][0]["title"], &m["related"][0]["board_title"]),
        (&json!("Design"), &json!("Launch"))
    );
    assert_eq!(
        link(&h, &b, &a, "related", &a, &sam).await.code(),
        "self_link"
    );
    assert_eq!(
        link(&h, &b, &a, "parent", &c, &sam).await.code(),
        "invalid_link"
    );

    // The private board: its card can't be linked or previewed by others, and a
    // link the owner makes doesn't show, count or appear in history for them.
    assert_eq!(
        link(&h, &b, &a, "related", &s, &sam).await.status,
        StatusCode::NOT_FOUND
    );
    ok(link(&h, &b, &a, "related", &s, &owner).await).await;
    assert_eq!(
        more(&h, &b, &a, &owner).await["related"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        more(&h, &b, &a, &sam).await["related"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let preview = |x: &str| format!("/api/workspaces/{}/cards/{x}/preview", b.ws);
    assert_eq!(
        h.get(&preview(&s), &sam).await.status,
        StatusCode::NOT_FOUND
    );
    let p = h.get(&preview(&s), &owner).await.body;
    assert_eq!(
        (&p["title"], &p["list_title"]),
        (&json!("Secret plan"), &json!("Plans"))
    );
    let seen =
        extras(&h, &b, &a, &sam).await.to_string() + &tile(&h, &b, &a, &sam).await.to_string();
    assert!(!seen.contains("Secret plan"), "{seen}");
    assert_eq!(tile(&h, &b, &a, &sam).await["related"], 1);
    assert_eq!(tile(&h, &b, &a, &owner).await["related"], 2);

    // Another workspace is another world.
    let other = board_with_lists(&h, &owner, &["Todo"]).await;
    let far = card(&h, &other, "Far", &owner).await;
    assert_eq!(
        link(&h, &b, &a, "related", &far, &owner).await.status,
        StatusCode::NOT_FOUND
    );

    // Removed from the other side; both cards stay.
    ok(delete(&h, &format!("{}/cards/{c}/links/{a}", b.base()), &sam).await).await;
    assert_eq!(more(&h, &b, &a, &sam).await["related"], json!([]));
    assert_eq!(
        titles_in(&h, &sam, &b, &b.lists[0]).await,
        ["Design", "Build"]
    );
    let k = extras(&h, &b, &c, &sam).await;
    assert!(kinds(&k).contains(&"card_linked") && kinds(&k).contains(&"card_unlinked"));
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_duplicate_points_at_one_original_and_never_in_a_circle() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let mut ids = Vec::new();
    for t in ["Original", "Copy", "Copy of copy"] {
        ids.push(card(&h, &b, t, &owner).await);
    }
    ok(link(&h, &b, &ids[1], "duplicate_of", &ids[0], &owner).await).await;
    ok(link(&h, &b, &ids[2], "duplicate_of", &ids[1], &owner).await).await;
    let r = link(&h, &b, &ids[0], "duplicate_of", &ids[2], &owner).await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::CONFLICT, "duplicate_cycle")
    );
    let m = more(&h, &b, &ids[1], &owner).await;
    assert_eq!(m["duplicate_of"]["title"], "Original");
    assert_eq!(m["duplicates"][0]["title"], "Copy of copy");
    // Corrected: another original replaces the first; turned round works too.
    ok(link(&h, &b, &ids[2], "duplicate_of", &ids[0], &owner).await).await;
    assert_eq!(
        more(&h, &b, &ids[2], &owner).await["duplicate_of"]["title"],
        "Original"
    );
    ok(link(&h, &b, &ids[0], "duplicate_of", &ids[1], &owner).await).await;
    assert_eq!(
        more(&h, &b, &ids[0], &owner).await["duplicate_of"]["title"],
        "Copy"
    );
    // Nothing was completed, archived or removed by any of this.
    assert_eq!(titles_in(&h, &owner, &b, &b.lists[0]).await.len(), 3);
    for i in &ids {
        assert!(tile(&h, &b, i, &owner).await.get("due_complete").is_none());
    }
    h.t.cleanup().await;
}

/// Two people link at the same moment. Each link alone is fine, both together
/// would be a circle: one of them is refused, whoever comes second.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn links_made_at_the_same_moment_never_close_a_circle() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let (sam, _) = member(&h, &owner, &b, "sam@example.com", "member").await;
    enable_dependencies(&h, &b, &owner).await;
    for round in 0..12 {
        let one = card(&h, &b, &format!("One {round}"), &owner).await;
        let two = card(&h, &b, &format!("Two {round}"), &owner).await;
        let (x, y) = tokio::join!(
            block(&h, &b, &one, &two, &owner),
            block(&h, &b, &two, &one, &sam)
        );
        let refused = if x.status.is_success() { &y } else { &x };
        assert_ne!(x.status.is_success(), y.status.is_success());
        assert_eq!(refused.code(), "dependency_cycle");

        // The same link from both sides at once is one link.
        let (x, y) = tokio::join!(
            link(&h, &b, &one, "related", &two, &owner),
            link(&h, &b, &two, "related", &one, &sam)
        );
        ok(x).await;
        ok(y).await;
        for c in [&one, &two] {
            let m = more(&h, &b, c, &owner).await;
            assert_eq!(m["related"].as_array().unwrap().len(), 1);
        }
    }
    h.t.cleanup().await;
}

/// The clocks change between a reminder and its deadline. "Two days before" is
/// 48 hours before the moment meant, wherever that moment was entered.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_reminder_keeps_its_distance_when_the_clocks_change() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let (sam, sam_id) = member(&h, &owner, &b, "sam@example.com", "member").await;
    let c = card(&h, &b, "Release", &owner).await;
    let i = checklist(&h, &b, &c, &["Notes"], &owner).await;
    // 9:00 in Berlin on the Monday after summer time began (31 March 2030).
    let change = json!({"due_at": "2030-04-01T09:00:00+02:00", "assignee_id": sam_id, "reminder_minutes": 2880});
    ok(set_item(&h, &b, &c, &i[0], change, &owner).await).await;
    for (now, told) in [
        ("2030-03-30T06:59:00Z", 0),
        ("2030-03-30T07:00:00Z", 1),
        ("2030-03-30T08:00:00Z", 1),
    ] {
        h.t.db.send_checklist_notices(at(now), 500).await.unwrap();
        let got = notices(&h, "item_due_soon", &sam).await.len();
        assert_eq!(got, told, "{now}");
    }
    h.t.cleanup().await;
}

// --------------------------------------------------------------- blockers

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn finishing_a_blocker_tells_the_waiting_people_how_things_stand() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let secret = board_in(&h, &owner, &b.ws, &["Plans"]).await;
    let (sam, sam_id) = member(&h, &owner, &b, "sam@example.com", "member").await;
    let (eve, _) = member(&h, &owner, &b, "eve@example.com", "member").await;
    enable_dependencies(&h, &b, &owner).await;
    enable_dependencies(&h, &secret, &owner).await;
    let page = card(&h, &b, "Develop landing page", &owner).await;
    let design = card(&h, &b, "Approve design", &owner).await;
    let texts = card(&h, &b, "Write texts", &owner).await;
    ok(put(
        &h,
        &format!("{}/cards/{page}/assignees/{sam_id}", b.base()),
        json!({}),
        &owner,
    )
    .await)
    .await;
    ok(block(&h, &b, &page, &design, &owner).await).await;
    ok(block(&h, &b, &page, &texts, &owner).await).await;
    assert_eq!(
        block(&h, &b, &design, &page, &owner).await.code(),
        "dependency_cycle"
    );
    assert_eq!(tile(&h, &b, &design, &owner).await["blocking"], 1);

    // One of two done; then the second: one notice, saying how it stands now.
    complete(&h, &b, &design, true, &owner).await;
    let told = notices(&h, "blocker_done", &sam).await;
    assert_eq!(told.len(), 1);
    assert_eq!(
        (&told[0]["data"]["blocker"], &told[0]["data"]["remaining"]),
        (&json!("Approve design"), &json!(1))
    );
    complete(&h, &b, &texts, true, &owner).await;
    let told = notices(&h, "blocker_done", &sam).await;
    assert_eq!(told.len(), 1, "{told:?}");
    assert_eq!(
        (&told[0]["data"]["blocker"], &told[0]["data"]["remaining"]),
        (&json!("Write texts"), &json!(0))
    );
    assert_eq!(told[0]["card_id"], page);
    assert!(
        notices(&h, "blocker_done", &eve).await.is_empty(),
        "not on the card"
    );
    // Saving it again isn't finishing it again; reopening takes the notice back.
    complete(&h, &b, &texts, true, &owner).await;
    assert_eq!(notices(&h, "blocker_done", &sam).await.len(), 1);
    complete(&h, &b, &texts, false, &owner).await;
    assert!(notices(&h, "blocker_done", &sam).await.is_empty());
    assert_eq!(tile(&h, &b, &page, &sam).await["blockers"], 1);

    // The edges for the Timeline, with nothing of a board sam can't open.
    let hidden = card(&h, &secret, "Secret approval", &owner).await;
    let r = block(&h, &b, &page, &hidden, &owner).await;
    if r.status == StatusCode::NO_CONTENT {
        let deps = |cookie: &str| {
            let (h, path, cookie) = (&h, format!("{}/dependencies", b.base()), cookie.to_string());
            async move { h.get(&path, &cookie).await.body }
        };
        assert_eq!(deps(&owner).await["edges"].as_array().unwrap().len(), 3);
        make_private(&h, &secret, &owner).await;
        assert!(!deps(&sam).await.to_string().contains(&hidden));
        complete(&h, &secret, &hidden, true, &owner).await;
        let told = notices(&h, "blocker_done", &sam).await;
        assert!(told[0]["data"].get("blocker").is_none(), "{told:?}");
    } else {
        let r = h.get(&format!("{}/dependencies", b.base()), &sam).await;
        assert_eq!(r.body["edges"].as_array().unwrap().len(), 2);
    }

    // Off: no lines, no notices, but what was linked is still there afterwards.
    let ext = format!("{}/extensions/dependencies", b.base());
    assert!(h
        .patch(&ext, json!({"enabled": false}), &owner)
        .await
        .status
        .is_success());
    ok(link(&h, &b, &design, "related", &texts, &owner).await).await;
    let r = h.get(&format!("{}/dependencies", b.base()), &sam).await;
    assert_eq!(r.body["edges"], json!([]));
    // Links between related cards don't need the extension.
    assert_eq!(
        r.body["links"],
        json!([{ "kind": "related", "card_id": design, "other_id": texts }])
    );
    let before = notices(&h, "blocker_done", &sam).await.len();
    complete(&h, &b, &texts, true, &owner).await;
    assert_eq!(notices(&h, "blocker_done", &sam).await.len(), before);
    enable_dependencies(&h, &b, &owner).await;
    assert!(
        more(&h, &b, &page, &owner).await["blocked_by"]
            .as_array()
            .unwrap()
            .len()
            >= 2
    );
    h.t.cleanup().await;
}
