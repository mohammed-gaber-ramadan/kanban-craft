//! Cards from a CSV file (v0.6.0, ADR-0039): the server's own checks, that all
//! or nothing is added, once, and quietly.

mod common;

use axum::http::{Method, StatusCode};
use common::{board_with_lists, Board, Harness};
use serde_json::{json, Value};
use std::time::Instant;
use uuid::Uuid;

fn path(b: &Board) -> String {
    format!("{}/card-imports", b.base())
}

fn file(cards: Value) -> Value {
    json!({ "id": Uuid::now_v7(), "file_name": "plan.csv", "cards": cards })
}

async fn board(h: &Harness, b: &Board, cookie: &str) -> Value {
    let r = h.get(&b.base(), cookie).await;
    assert_eq!(r.status, StatusCode::OK);
    r.body["board"].clone()
}

async fn count(h: &Harness, sql: &str) -> i64 {
    let mut tx = h.t.owner.begin().await.unwrap();
    sqlx::query("set local application_name = 'tc_system'")
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query_scalar(sql).fetch_one(&mut *tx).await.unwrap()
}

#[tokio::test]
async fn rows_become_cards_with_everything_they_name() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.test", None).await;
    let (mate_cookie, mate) = h.user("mate@example.test", Some(&owner)).await;
    let (_, stranger) = h.user("stranger@example.test", Some(&owner)).await;
    let b = board_with_lists(&h, &owner, &["To Do", "Done"]).await;
    h.t.add_member(b.ws.parse().unwrap(), mate, "member").await;
    let label = h
        .post(
            &format!("{}/labels", b.base()),
            json!({ "name": "Print", "color": "blue" }),
            &owner,
        )
        .await
        .body["label"]["id"]
        .clone();
    let field = |body: Value| {
        let (h, b, owner) = (&h, &b, &owner);
        async move {
            let r = h.post(&format!("{}/fields", b.base()), body, owner).await;
            assert!(r.status.is_success(), "{}", r.body);
            r.body["field"].clone()
        }
    };
    let budget = field(json!({ "name": "Budget", "kind": "number", "default_value": 5 })).await;
    let sent = field(json!({ "name": "Sent", "kind": "checkbox" })).await;
    // A rule that would run for every added card, and a card that is there.
    let r = h
        .post(
            &format!("{}/automations", b.base()),
            json!({ "name": "Urgent", "kind": "rule", "enabled": true,
                    "trigger": { "type": "card_created", "list_id": null },
                    "actions": [{ "type": "set_priority", "priority": 4 }] }),
            &owner,
        )
        .await;
    assert!(r.status.is_success(), "{}", r.body);
    let first = h
        .post(
            &format!("{}/lists/{}/cards", b.base(), b.lists[0]),
            json!({ "title": "There already" }),
            &owner,
        )
        .await;
    assert_eq!(first.status, StatusCode::CREATED);
    let (jobs, notices) = (
        count(&h, "select count(*) from jobs").await,
        count(&h, "select count(*) from notifications").await,
    );

    let mut import = file(json!([
        { "row": 2, "title": "Prepare proposal", "description": "Line one\nLine \"two\", three",
          "list": b.lists[0], "labels": [label, 0], "priority": 3, "assignees": [mate, mate],
          "start_at": "2027-01-10T00:00:00Z", "due_at": "2027-01-15T17:00:00Z",
          "fields": { budget["id"].as_str().unwrap(): 1200.5, sent["id"].as_str().unwrap(): true } },
        { "row": 3, "title": "مراجعة التصميم 🎨", "list": 0, "done": true },
        { "row": 4, "title": "Third", "list": b.lists[0] },
    ]));
    import["new_lists"] = json!(["In Progress"]);
    import["new_labels"] = json!(["Client"]);

    // Looking first adds nothing.
    let r = h
        .post(&format!("{}/check", path(&b)), import.clone(), &owner)
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(
        r.body["check"],
        json!({ "cards": 3, "lists": 1, "labels": 1, "errors": [], "errors_total": 0 })
    );
    assert_eq!(count(&h, "select count(*) from cards").await, 1);

    let r = h.post(&path(&b), import.clone(), &owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    assert_eq!(
        r.body,
        json!({ "result": { "cards": 3, "lists": 1, "labels": 1 }, "before": false })
    );
    // The same again is not added again.
    let r = h.post(&path(&b), import.clone(), &owner).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.body["before"], true);
    assert_eq!(count(&h, "select count(*) from cards").await, 4);
    // Nobody gets a notice for each card, and no rule was started.
    assert_eq!(count(&h, "select count(*) from jobs").await, jobs);
    assert_eq!(
        count(&h, "select count(*) from notifications").await,
        notices
    );

    let now = board(&h, &b, &owner).await;
    let lists = now["lists"].as_array().unwrap();
    assert_eq!(lists[2]["title"], "In Progress");
    let of = |list: &Value| -> Vec<Value> {
        let mut cards: Vec<Value> = now["cards"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|c| c["list_id"] == list["id"])
            .cloned()
            .collect();
        cards.sort_by_key(|c| c["position"].as_str().unwrap().to_string());
        cards
    };
    let titles: Vec<Value> = of(&lists[0]).iter().map(|c| c["title"].clone()).collect();
    assert_eq!(titles, ["There already", "Prepare proposal", "Third"]);
    assert_eq!(of(&lists[2])[0]["title"], "مراجعة التصميم 🎨");
    let id = of(&lists[0])[1]["id"].as_str().unwrap().to_string();
    let card = h
        .get(&format!("{}/cards/{id}", b.base()), &mate_cookie)
        .await
        .body;
    assert_eq!(card["card"]["description"], "Line one\nLine \"two\", three");
    let text = card.to_string();
    assert!(text.contains("card_imported") && text.contains("plan.csv"));
    let values: Value = sqlx::query_scalar(
        "select jsonb_object_agg(f.name, v.value) from card_field_values v join custom_fields f on f.id = v.field_id where v.card_id = $1::uuid",
    )
    .bind(&id)
    .fetch_one(&mut *{
        let mut tx = h.t.owner.begin().await.unwrap();
        sqlx::query("set local application_name = 'tc_system'").execute(&mut *tx).await.unwrap();
        tx
    })
    .await
    .unwrap();
    assert_eq!(values, json!({ "Budget": 1200.5, "Sent": true }));
    assert_eq!(
        count(
            &h,
            "select count(*) from card_labels union all select count(*) from card_assignees where user_id <> assigned_by order by 1 desc limit 1"
        )
        .await,
        2
    );

    // Each thing that can be wrong, by row; and then nothing is added.
    let bad = file(json!([
        { "row": 2, "title": "Good", "list": b.lists[0] },
        { "row": 3, "title": "  ", "list": b.lists[0] },
        { "row": 4, "title": "x", "list": Uuid::now_v7() },
        { "row": 5, "title": "x", "list": 7 },
        { "row": 6, "title": "x", "list": b.lists[0], "assignees": [stranger] },
        { "row": 7, "title": "x", "list": b.lists[0], "start_at": "2027-02-01T00:00:00Z", "due_at": "2027-01-01T00:00:00Z" },
        { "row": 8, "title": "x", "list": b.lists[0], "priority": 9, "labels": [Uuid::now_v7()] },
        { "row": 9, "title": "x", "list": b.lists[0], "fields": { budget["id"].as_str().unwrap(): "a lot" } },
        { "row": 10, "title": "y".repeat(600), "list": b.lists[0] },
    ]));
    let r = h
        .post(&format!("{}/check", path(&b)), bad.clone(), &owner)
        .await;
    let errors: Vec<(i64, &str)> = r.body["check"]["errors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| (e["row"].as_i64().unwrap(), e["column"].as_str().unwrap()))
        .collect();
    assert_eq!(
        errors,
        [
            (3, "title"),
            (4, "list"),
            (5, "list"),
            (6, "assignees"),
            (7, "due"),
            (8, "labels"),
            (8, "priority"),
            (9, "fields"),
            (10, "title")
        ]
    );
    assert_eq!(r.body["check"]["cards"], 1);
    let r = h.post(&path(&b), bad, &owner).await;
    assert_eq!(r.status, StatusCode::CONFLICT);
    assert_eq!(r.code(), "import_rows_changed");
    assert_eq!(count(&h, "select count(*) from cards").await, 4);
    h.t.cleanup().await;
}

#[tokio::test]
async fn only_editors_of_an_open_board_add_cards() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.test", None).await;
    let (viewer, viewer_id) = h.user("viewer@example.test", Some(&owner)).await;
    let (stranger, _) = h.user("stranger@example.test", Some(&owner)).await;
    let b = board_with_lists(&h, &owner, &["To Do"]).await;
    h.t.add_member(b.ws.parse().unwrap(), viewer_id, "viewer")
        .await;
    let one = file(json!([{ "row": 2, "title": "A", "list": b.lists[0] }]));
    for (cookie, status) in [
        (&viewer, StatusCode::FORBIDDEN),
        (&stranger, StatusCode::NOT_FOUND),
    ] {
        for p in [path(&b), format!("{}/check", path(&b))] {
            assert_eq!(h.post(&p, one.clone(), cookie).await.status, status);
        }
    }
    let r = h
        .call(Method::POST, &path(&b), Some(one.clone()), None)
        .await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);
    // A list of another board is no list.
    let other = common::board_in(&h, &owner, &b.ws, &["Elsewhere"]).await;
    let r = h
        .post(
            &format!("{}/check", path(&b)),
            file(json!([{ "row": 2, "title": "A", "list": other.lists[0] }])),
            &owner,
        )
        .await;
    assert_eq!(r.body["check"]["errors"][0]["code"], "unknown_list");
    // Too many, none, and names for new lists that aren't any.
    let row = json!({ "row": 2, "title": "A", "list": b.lists[0] });
    for (change, code) in [
        (json!({ "cards": [] }), "import_no_rows"),
        (json!({ "cards": vec![row; 5001] }), "import_too_many_rows"),
        (json!({ "new_lists": ["Same", "same "] }), "import_new_name"),
        (json!({ "new_labels": [" "] }), "import_new_name"),
    ] {
        let mut bad = one.clone();
        for (k, v) in change.as_object().unwrap() {
            bad[k] = v.clone();
        }
        let r = h.post(&path(&b), bad, &owner).await;
        assert_eq!(r.code(), code, "{}", r.body);
    }
    // An archived board takes no cards.
    let r = h
        .post(&format!("{}/archive", b.base()), json!({}), &owner)
        .await;
    assert!(r.status.is_success());
    let r = h.post(&path(&b), one, &owner).await;
    assert!(r.status.is_client_error(), "{}", r.body);
    assert_eq!(count(&h, "select count(*) from cards").await, 0);
    h.t.cleanup().await;
}

/// The largest file, behind the cards a list has: short positions, and quick.
#[tokio::test]
async fn a_large_file_is_added_in_one_go() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.test", None).await;
    let b = board_with_lists(&h, &owner, &["To Do"]).await;
    let rows: Vec<Value> = (0..5000)
        .map(|n| json!({ "row": n + 2, "title": format!("Card {n:04}"), "list": b.lists[0], "description": "Text ".repeat(40) }))
        .collect();
    for _ in 0..2 {
        let start = Instant::now();
        let r = h.post(&path(&b), file(json!(rows)), &owner).await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
        eprintln!("5000 rows: {:?}", start.elapsed());
        assert!(start.elapsed().as_secs() < 60);
    }
    assert!(count(&h, "select max(length(position))::bigint from cards").await <= 12);
    let start = Instant::now();
    let now = board(&h, &b, &owner).await;
    eprintln!("the board: {:?}", start.elapsed());
    assert!(start.elapsed().as_secs() < 20);
    let mut cards: Vec<(String, String)> = now["cards"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| {
            (
                c["position"].as_str().unwrap().into(),
                c["title"].as_str().unwrap().into(),
            )
        })
        .collect();
    cards.sort();
    assert_eq!(cards.len(), 10_000);
    assert_eq!(cards[0].1, "Card 0000");
    assert_eq!(cards[4999].1, "Card 4999");
    assert_eq!(cards[5000].1, "Card 0000");
    h.t.cleanup().await;
}
