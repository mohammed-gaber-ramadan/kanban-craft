//! Card Details V2 over HTTP: one assignee and one due date and time per
//! checklist item (ADR-0027). The real router against throwaway databases
//! through the restricted `tc_app` role.

mod common;

use axum::http::{Method, StatusCode};
use common::*;
use serde_json::{json, Value};
use tc_http::realtime::Topic;
use uuid::Uuid;

const DUE: &str = "2027-03-28T01:30:00Z";

struct Checklist {
    card: String,
    checklist: String,
    items: Vec<String>,
}

impl Checklist {
    fn item(&self, b: &Board, n: usize) -> String {
        format!(
            "{}/cards/{}/checklist-items/{}",
            b.base(),
            self.card,
            self.items[n]
        )
    }
}

async fn checklist(h: &Harness, cookie: &str, b: &Board, texts: &[&str]) -> Checklist {
    let card = add_card(h, cookie, b, &b.lists[0], "Release").await["id"]
        .as_str()
        .unwrap()
        .to_string();
    let path = format!("{}/cards/{card}/checklists", b.base());
    let r = h.post(&path, json!({"title": "Review"}), cookie).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let checklist = r.body["id"].as_str().unwrap().to_string();
    let mut items = Vec::new();
    for text in texts {
        let r = h
            .post(
                &format!("{path}/{checklist}/items"),
                json!({"text": text}),
                cookie,
            )
            .await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
        items.push(r.body["id"].as_str().unwrap().to_string());
    }
    Checklist {
        card,
        checklist,
        items,
    }
}

async fn extras(h: &Harness, b: &Board, card: &str, cookie: &str) -> Value {
    let r = h.get(&format!("{}/cards/{card}", b.base()), cookie).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    r.body["extras"].clone()
}

async fn item(h: &Harness, b: &Board, c: &Checklist, n: usize, cookie: &str) -> Value {
    extras(h, b, &c.card, cookie).await["checklists"][0]["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == c.items[n])
        .cloned()
        .unwrap()
}

fn history<'a>(extras: &'a Value, kind: &str) -> Vec<&'a Value> {
    extras["activity"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|a| a["kind"] == kind)
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_item_has_one_assignee_and_one_due_moment() {
    let h = Harness::new().await;
    let (owner, owner_id) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let ws: Uuid = b.ws.parse().unwrap();
    let (_, member_id) = h.user("member@example.com", Some(&owner)).await;
    h.t.add_member(ws, member_id, "member").await;
    let c = checklist(&h, &owner, &b, &["Run tests", "Write notes"]).await;

    // New items start with neither.
    let i = item(&h, &b, &c, 0, &owner).await;
    assert!(i["assignee_id"].is_null() && i["due_at"].is_null());

    // Assign, then someone else replaces them (never two people).
    for who in [member_id, owner_id] {
        let r = h
            .patch(&c.item(&b, 0), json!({"assignee_id": who}), &owner)
            .await;
        assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);
        assert_eq!(item(&h, &b, &c, 0, &owner).await["assignee_id"], json!(who));
    }
    // The card's own members are untouched.
    assert_eq!(
        extras(&h, &b, &c.card, &owner).await["assignees"],
        json!([])
    );

    // The exact moment is kept, whatever offset it was sent in, and it is not
    // tied to the card's own dates.
    let r = h
        .call(
            Method::PUT,
            &format!("{}/cards/{}/dates", b.base(), c.card),
            Some(json!({"due_at": "2027-01-01T09:00:00Z"})),
            Some(&owner),
        )
        .await;
    assert_eq!(r.status, StatusCode::NO_CONTENT);
    for sent in [
        DUE,
        "2027-03-28T03:30:00+02:00",
        "2027-03-27T20:30:00-05:00",
    ] {
        let r = h
            .patch(&c.item(&b, 0), json!({"due_at": sent}), &owner)
            .await;
        assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);
        assert_eq!(item(&h, &b, &c, 0, &owner).await["due_at"], DUE);
    }

    // Finishing, reopening, editing the text: assignee and due time stay.
    for change in [
        json!({"done": true}),
        json!({"done": false}),
        json!({"text": "Run all tests"}),
    ] {
        h.patch(&c.item(&b, 0), change, &owner).await;
        let i = item(&h, &b, &c, 0, &owner).await;
        assert_eq!(
            (&i["due_at"], &i["assignee_id"]),
            (&json!(DUE), &json!(owner_id))
        );
    }
    // Progress counts ticks only (a board tile leaves out a zero).
    let r = h.get(&b.base(), &owner).await;
    let tile = &r.body["board"]["cards"][0];
    assert_eq!(
        (
            tile["checklist_done"].as_i64().unwrap_or(0),
            tile["checklist_total"].as_i64()
        ),
        (0, Some(2))
    );

    // Archive and restore keep both; an archived card can't be changed.
    let card = format!("{}/cards/{}", b.base(), c.card);
    let r = h.post(&format!("{card}/archive"), json!({}), &owner).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    for change in [json!({"assignee_id": null}), json!({"due_at": null})] {
        let r = h.patch(&c.item(&b, 0), change, &owner).await;
        assert_eq!(
            (r.status, r.code()),
            (StatusCode::CONFLICT, "card_archived")
        );
    }
    h.post(&format!("{card}/restore"), json!({}), &owner).await;
    let i = item(&h, &b, &c, 0, &owner).await;
    assert_eq!(
        (&i["due_at"], &i["assignee_id"]),
        (&json!(DUE), &json!(owner_id))
    );

    // Clearing each on its own.
    h.patch(&c.item(&b, 0), json!({"due_at": null}), &owner)
        .await;
    let i = item(&h, &b, &c, 0, &owner).await;
    assert!(i["due_at"].is_null() && i["assignee_id"] == json!(owner_id));
    h.patch(&c.item(&b, 0), json!({"assignee_id": null}), &owner)
        .await;
    assert!(item(&h, &b, &c, 0, &owner).await["assignee_id"].is_null());
    // Repeating a change that is already so records nothing new.
    h.patch(
        &c.item(&b, 0),
        json!({"assignee_id": null, "due_at": null}),
        &owner,
    )
    .await;

    let x = extras(&h, &b, &c.card, &owner).await;
    for (kind, n) in [
        ("checklist_item_assigned", 2),
        ("checklist_item_unassigned", 1),
        ("checklist_item_due_set", 1),
        ("checklist_item_due_cleared", 1),
    ] {
        assert_eq!(history(&x, kind).len(), n, "{kind}");
    }
    let set = history(&x, "checklist_item_due_set")[0];
    assert_eq!(
        (&set["data"]["text"], &set["data"]["due_at"]),
        (&json!("Run tests"), &json!(DUE))
    );
    // Nobody is notified about checklist items (no new notification kinds).
    let n: i64 =
        sqlx::query_scalar("select count(*) from notifications where kind like 'checklist%'")
            .fetch_one(&h.t.owner)
            .await
            .unwrap();
    assert_eq!(n, 0);
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn invalid_and_unauthorised_changes_are_refused() {
    let h = Harness::new().await;
    let (owner, owner_id) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let ws: Uuid = b.ws.parse().unwrap();
    let (viewer, viewer_id) = h.user("viewer@example.com", Some(&owner)).await;
    let (member, member_id) = h.user("member@example.com", None).await;
    let (stranger, stranger_id) = h.user("stranger@example.com", None).await;
    h.t.add_member(ws, viewer_id, "viewer").await;
    h.t.add_member(ws, member_id, "member").await;
    let c = checklist(&h, &owner, &b, &["Run tests"]).await;
    let path = c.item(&b, 0);
    h.patch(
        &path,
        json!({"assignee_id": owner_id, "due_at": DUE}),
        &owner,
    )
    .await;

    // People of another workspace, unknown people and malformed ids.
    for who in [
        stranger_id.to_string(),
        Uuid::now_v7().to_string(),
        "not-an-id".into(),
        String::new(),
    ] {
        let r = h.patch(&path, json!({"assignee_id": who}), &owner).await;
        assert_eq!(
            (r.status, r.code()),
            (StatusCode::UNPROCESSABLE_ENTITY, "not_eligible"),
            "{who}"
        );
    }
    // Dates without a time or offset, impossible dates, odd types.
    for due in [
        "2027-03-28",
        "2027-03-28T01:30:00",
        "2027-02-30T10:00:00Z",
        "2027-03-28T25:00:00Z",
        "0001-01-01T00:00:00Z",
        "tomorrow",
        "",
    ] {
        let r = h.patch(&path, json!({"due_at": due}), &owner).await;
        assert_eq!(
            (r.status, r.code()),
            (StatusCode::UNPROCESSABLE_ENTITY, "invalid_date"),
            "{due}"
        );
    }
    for odd in [json!({"due_at": 5}), json!({"assignee_id": ["x"]})] {
        let r = h.patch(&path, odd, &owner).await;
        assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY);
    }
    // One bad part refuses the whole change.
    let r = h
        .patch(
            &path,
            json!({"done": true, "due_at": null, "assignee_id": stranger_id}),
            &owner,
        )
        .await;
    assert_eq!(r.code(), "not_eligible");

    // Viewers can't change items; strangers don't learn that they exist.
    for change in [
        json!({"assignee_id": viewer_id}),
        json!({"assignee_id": null}),
        json!({"due_at": null}),
    ] {
        assert_eq!(
            h.patch(&path, change.clone(), &viewer).await.status,
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            h.patch(&path, change, &stranger).await.status,
            StatusCode::NOT_FOUND
        );
    }
    // The item must belong to the card, board and workspace in the address.
    let other = board_in(&h, &owner, &b.ws, &["Elsewhere"]).await;
    let foreign = checklist(&h, &owner, &other, &["Other"]).await;
    let stray = format!(
        "{}/cards/{}/checklist-items/{}",
        b.base(),
        c.card,
        foreign.items[0]
    );
    let r = h.patch(&stray, json!({"due_at": DUE}), &owner).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    let theirs = board_with_lists(&h, &stranger, &["Theirs"]).await;
    let through_theirs = format!(
        "{}/cards/{}/checklist-items/{}",
        theirs.base(),
        c.card,
        c.items[0]
    );
    let r = h
        .patch(&through_theirs, json!({"due_at": null}), &stranger)
        .await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);

    // A private board: members who can't see it neither change nor get items.
    let r = h
        .patch(
            &other.base(),
            json!({"visibility": "private", "expected_version": 1}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let r = h
        .patch(
            &foreign.item(&other, 0),
            json!({"assignee_id": member_id}),
            &owner,
        )
        .await;
    assert_eq!(r.code(), "not_eligible");
    let r = h
        .patch(&foreign.item(&other, 0), json!({"due_at": DUE}), &member)
        .await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);

    // Nothing got through.
    let i = item(&h, &b, &c, 0, &owner).await;
    assert_eq!(
        (&i["assignee_id"], &i["due_at"], &i["done"]),
        (&json!(owner_id), &json!(DUE), &json!(false))
    );

    // The database refuses the same things on its own: a stranger as assignee,
    // and a viewer doing more than releasing themself.
    let attempt = |user: Uuid, sql: &'static str| {
        let pool = h.t.db.pool.clone();
        let item: Uuid = c.items[0].parse().unwrap();
        async move {
            let mut tx = pool.begin().await.unwrap();
            sqlx::query("select set_config('app.user_id', $1, true), set_config('app.workspace_id', $2, true)")
                .bind(user.to_string())
                .bind(ws.to_string())
                .execute(&mut *tx)
                .await
                .unwrap();
            let r = sqlx::query(sql)
                .bind(item)
                .bind(stranger_id)
                .execute(&mut *tx)
                .await;
            tx.rollback().await.unwrap();
            r.map(|r| r.rows_affected())
        }
    };
    assert!(attempt(
        owner_id,
        "update checklist_items set assignee_id = $2 where id = $1"
    )
    .await
    .is_err());
    h.patch(&path, json!({"assignee_id": viewer_id}), &owner)
        .await;
    assert!(attempt(
        viewer_id,
        "update checklist_items set assignee_id = null, text = 'changed' where id = $1 and $2::uuid is not null"
    )
    .await
    .is_err());
    assert_eq!(
        attempt(
            viewer_id,
            "update checklist_items set assignee_id = null where id = $1 and $2::uuid is not null"
        )
        .await
        .unwrap(),
        1
    );
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn people_who_lose_access_are_released_from_items() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let ws: Uuid = b.ws.parse().unwrap();
    let mut people = Vec::new();
    for (email, role) in [
        ("editor@example.com", "member"),
        ("reader@example.com", "viewer"),
        ("admin@example.com", "admin"),
        ("gone@example.com", "member"),
    ] {
        let (cookie, id) = h.user(email, Some(&owner)).await;
        h.t.add_member(ws, id, role).await;
        people.push((cookie, id));
    }
    let c = checklist(&h, &owner, &b, &["A", "B", "C", "D"]).await;
    let assign_all = || async {
        for (n, (_, id)) in people.iter().enumerate() {
            let r = h
                .patch(&c.item(&b, n), json!({"assignee_id": id}), &owner)
                .await;
            assert_eq!(r.status, StatusCode::NO_CONTENT, "{n} {}", r.body);
        }
    };
    let assigned = || async {
        let mut out = Vec::new();
        for n in 0..4 {
            out.push(!item(&h, &b, &c, n, &owner).await["assignee_id"].is_null());
        }
        out
    };
    h.patch(&c.item(&b, 0), json!({"due_at": DUE}), &owner)
        .await;
    assign_all().await;

    // The board turns private: only the workspace admin still sees it.
    let r = h
        .patch(
            &b.base(),
            json!({"visibility": "private", "expected_version": 1}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(assigned().await, [false, false, true, false]);
    assert_eq!(item(&h, &b, &c, 0, &owner).await["due_at"], DUE);

    // Leaving on their own (editor and read-only viewer), demotion, and
    // removal from the workspace.
    let board_member = |u: Uuid| format!("{}/members/{u}", b.base());
    for (n, role) in [(0, "editor"), (1, "viewer"), (3, "editor")] {
        let r = h
            .call(
                Method::PUT,
                &board_member(people[n].1),
                Some(json!({"role": role})),
                Some(&owner),
            )
            .await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    }
    assign_all().await;
    assert_eq!(assigned().await, [true; 4]);
    for (n, expected) in [
        (0, [false, true, true, true]),
        (1, [false, false, true, true]),
    ] {
        let (cookie, id) = &people[n];
        let r = h
            .call(Method::DELETE, &board_member(*id), None, Some(cookie))
            .await;
        assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);
        assert_eq!(assigned().await, expected);
    }
    let r = h
        .patch(
            &format!("/api/workspaces/{ws}/members/{}", people[2].1),
            json!({"role": "member"}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(assigned().await, [false, false, false, true]);
    let r = h
        .call(
            Method::DELETE,
            &format!("/api/workspaces/{ws}/members/{}", people[3].1),
            None,
            Some(&owner),
        )
        .await;
    assert!(r.status.is_success(), "{}", r.body);
    assert_eq!(assigned().await, [false; 4]);

    let x = extras(&h, &b, &c.card, &owner).await;
    let released = history(&x, "checklist_item_unassigned");
    assert_eq!(released.len(), 6, "3 when private, 2 leaving, 1 demoted");
    assert!(released.iter().all(|a| a["data"]["reason"] == "no_access"));
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn copies_moves_and_templates_treat_the_new_values_predictably() {
    let h = Harness::new().await;
    let (owner, owner_id) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let ws: Uuid = b.ws.parse().unwrap();
    let (_, member_id) = h.user("member@example.com", Some(&owner)).await;
    h.t.add_member(ws, member_id, "member").await;
    let private = board_in(&h, &owner, &b.ws, &["Quiet"]).await;
    h.patch(
        &private.base(),
        json!({"visibility": "private", "expected_version": 1}),
        &owner,
    )
    .await;
    let c = checklist(&h, &owner, &b, &["Mine", "Theirs"]).await;
    for (n, who) in [(0, owner_id), (1, member_id)] {
        h.patch(
            &c.item(&b, n),
            json!({"assignee_id": who, "due_at": DUE}),
            &owner,
        )
        .await;
    }
    let items = |b: &Board, card: Value| {
        let path = format!("{}/cards/{}", b.base(), card["id"].as_str().unwrap());
        let (h, owner) = (&h, &owner);
        async move {
            h.get(&path, owner).await.body["extras"]["checklists"][0]["items"]
                .as_array()
                .cloned()
                .unwrap_or_default()
                .iter()
                .map(|i| (i["due_at"].clone(), i["assignee_id"].clone()))
                .collect::<Vec<_>>()
        }
    };

    // Copying a list to a private board: due times stay, and only people who
    // can see that board stay assigned.
    let r = h
        .post(
            &format!("{}/lists/{}/copy", b.base(), b.lists[0]),
            json!({"title": "Copied", "to_board_id": private.board}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let copy = h.get(&private.base(), &owner).await.body["board"]["cards"][0].clone();
    assert_eq!(
        items(&private, copy).await,
        [(json!(DUE), json!(owner_id)), (json!(DUE), Value::Null)]
    );

    // A template keeps the items' texts only, never people or deadlines.
    let r = h
        .post(
            &format!("/api/workspaces/{ws}/templates"),
            json!({"name": "Release", "category": "Ops", "scope": "personal",
                   "from_card": {"board_id": b.board, "card_id": c.card}}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let template = r.body["template"].to_string();
    assert!(template.contains("Theirs"), "{template}");
    assert!(!template.contains("2027-03-28"), "{template}");

    // Moving the list there releases the member too.
    let r = h
        .post(
            &format!("{}/lists/{}/transfer", b.base(), b.lists[0]),
            json!({"to_board_id": private.board}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(
        items(&private, json!({"id": c.card})).await,
        [(json!(DUE), json!(owner_id)), (json!(DUE), Value::Null)]
    );
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_changes_keep_each_other_and_reach_everyone() {
    let h = Harness::new().await;
    let (owner, owner_id) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let c = checklist(&h, &owner, &b, &["Run tests"]).await;
    let path = c.item(&b, 0);

    // Different parts of one item at the same moment: none is lost.
    let (x, y, z) = tokio::join!(
        h.patch(&path, json!({"assignee_id": owner_id}), &owner),
        h.patch(&path, json!({"due_at": DUE}), &owner),
        h.patch(&path, json!({"done": true}), &owner),
    );
    for r in [x, y, z] {
        assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);
    }
    let i = item(&h, &b, &c, 0, &owner).await;
    assert_eq!(
        (&i["assignee_id"], &i["due_at"], &i["done"]),
        (&json!(owner_id), &json!(DUE), &json!(true))
    );

    // Each change is published live, with ids only.
    let mut rx = h.hub.subscribe(Topic::Board(b.board.parse().unwrap()));
    for change in [json!({"assignee_id": null}), json!({"due_at": null})] {
        h.patch(&path, change, &owner).await;
        let ev = rx.try_recv().unwrap();
        let ev: Value = serde_json::from_str(ev.as_str()).unwrap();
        assert_eq!(ev["card_id"], c.card.as_str());
    }
    // A refused change publishes nothing, and neither does a deleted item.
    let r = h.patch(&path, json!({"due_at": "never"}), &owner).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(rx.try_recv().is_err());
    h.call(
        Method::DELETE,
        &format!("{}/cards/{}/checklists/{}", b.base(), c.card, c.checklist),
        None,
        Some(&owner),
    )
    .await;
    let r = h.patch(&path, json!({"due_at": DUE}), &owner).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    h.t.cleanup().await;
}
