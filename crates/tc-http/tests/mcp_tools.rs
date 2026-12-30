//! Phase 1G, what AI clients can do: every group of tools, bulk calls and safe
//! repeats, and the workflows the milestone names (A to G), each on its own
//! throwaway database.

mod common;
#[path = "common/mcp.rs"]
mod mcp;

use axum::http::StatusCode;
use common::{add_card, board_in, board_with_lists, titles_in, Harness};
use mcp::{agent, ALL};
use serde_json::{json, Value};
use tc_http::realtime::Topic;

fn names(rows: &Value, key: &str) -> Vec<String> {
    rows.as_array()
        .unwrap()
        .iter()
        .map(|r| r[key].as_str().unwrap_or("").to_owned())
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn workflow_a_a_project_is_set_up_from_nothing() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let a = agent(&h, &owner, ALL, None).await;
    let ws = a
        .call(
            "create_workspace",
            json!({ "name": "Demo", "description": "For trying things" }),
        )
        .await;
    assert_eq!(ws["status"], "created");
    let board = a
        .call(
            "create_board",
            json!({
                "workspace": "demo", "title": "Mobile app", "description": "First release",
                "lists": ["Backlog", "In progress", "Review", "Done"],
                "labels": [{ "name": "Bug", "color": "red" }, { "name": "Feature" }],
            }),
        )
        .await;
    assert!(board["problems"].is_null(), "{board}");
    assert_eq!(
        names(&board["lists"], "title"),
        ["Backlog", "In progress", "Review", "Done"]
    );
    assert_eq!(names(&board["labels"], "name").len(), 2);
    let url = board["url"].as_str().unwrap();
    assert!(url.starts_with("http://localhost:8787/#/w/"), "{url}");
    let made = a
        .call(
            "create_cards",
            json!({ "board": url, "cards": [
                { "title": "Sign-in screen", "labels": ["feature"], "priority": "high" },
                { "title": "Crash on start", "labels": ["Bug"], "list": "In progress" },
            ] }),
        )
        .await;
    assert_eq!(
        (&made["succeeded"], &made["failed"]),
        (&json!(2), &json!(0))
    );
    // What the web app sees is the same board.
    let b = common::Board {
        ws: ws["id"].as_str().unwrap().into(),
        board: board["id"].as_str().unwrap().into(),
        lists: vec![],
    };
    let seen = h.get(&b.base(), &owner).await;
    assert_eq!(seen.body["board"]["cards"].as_array().unwrap().len(), 2);
    let shown = a.call("get_board", json!({ "board": "mobile APP" })).await;
    assert_eq!(shown["lists"][1]["cards"][0]["title"], "Crash on start");
    assert_eq!(shown["lists"][0]["cards"][0]["priority"], "high");

    // Changing, archiving and restoring.
    let u = a
        .call(
            "update_board",
            json!({ "board": "Mobile app", "title": "Phone app" }),
        )
        .await;
    assert_eq!(
        (&u["title"], &u["status"]),
        (&json!("Phone app"), &json!("updated"))
    );
    let u = a
        .call("update_workspace", json!({ "description": "" }))
        .await;
    assert!(u["description"].is_null());
    let e = a
        .refused("archive_board", json!({ "board": "Phone app" }))
        .await;
    assert_eq!(e["code"], "invalid_arguments");
    let e = a
        .refused(
            "archive_board",
            json!({ "board": "Phone app", "confirm": false }),
        )
        .await;
    assert_eq!(e["code"], "confirmation_needed");
    a.call(
        "archive_board",
        json!({ "board": "Phone app", "confirm": true }),
    )
    .await;
    assert_eq!(
        a.refused("get_board", json!({ "board": "Phone app" }))
            .await["code"],
        "not_found"
    );
    let archived = a.call("list_boards", json!({ "archived": true })).await;
    assert_eq!(archived["total"], 1);
    let back = a
        .call("restore_board", json!({ "board": "Phone app" }))
        .await;
    assert_eq!(back["status"], "restored");
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn workflow_b_requirements_become_cards_once() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Backlog", "Doing"]).await;
    let a = agent(&h, &owner, &["write"], None).await;
    let cards = json!([
        {
            "title": "Export to CSV", "description": "As a manager I want…", "priority": "medium",
            "members": ["me"], "start": "2027-01-10T09:00", "due": "2027-01-15T17:00",
            "reminder_minutes": 60,
            "checklists": [
                { "title": "Acceptance", "items": [
                    { "text": "Opens in Excel", "assignee": "owner@example.com", "due": "2027-01-14T12:00:00Z" },
                    { "text": "Keeps accents", "done": true },
                ] },
                { "title": "Rollout", "items": [{ "text": "Announce" }] },
            ],
            "links": [{ "url": "https://example.com/spec", "name": "Spec" }],
        },
        { "title": "Import from CSV", "labels": ["Data"] },
    ]);
    let args = json!({ "board": b.board, "cards": cards, "timezone": "Africa/Cairo",
                       "create_missing_labels": true, "idempotency_key": "req-1" });
    let first = a.call("create_cards", args.clone()).await;
    assert_eq!(first["succeeded"], 2, "{first}");
    let card = a
        .call("get_card", json!({ "card": first["results"][0]["id"] }))
        .await;
    // 17:00 in Cairo (UTC+2 in January) is 15:00 UTC.
    assert_eq!(card["due"], "2027-01-15T15:00:00Z");
    assert_eq!(card["start"], "2027-01-10T07:00:00Z");
    assert!(card["start_is_whole_day"].is_null());
    assert_eq!(card["reminder_minutes"], 60);
    assert_eq!(
        names(&card["checklists"], "title"),
        ["Acceptance", "Rollout"]
    );
    let items = &card["checklists"][0]["items"];
    assert_eq!(items[0]["due"], "2027-01-14T12:00:00Z");
    assert_eq!(items[0]["assignee"], "User");
    assert_eq!(items[1]["done"], true);
    assert_eq!(card["attachments"][0]["name"], "Spec");

    // Sent again after a lost answer: the same result, no second cards.
    let again = a.call("create_cards", args.clone()).await;
    assert_eq!(again["replayed"], true);
    assert_eq!(again["results"][0]["id"], first["results"][0]["id"]);
    assert_eq!(titles_in(&h, &owner, &b, &b.lists[0]).await.len(), 2);
    // The same key for something else is a mistake.
    let mut other = args.clone();
    other["cards"][0]["title"] = json!("Other");
    assert_eq!(a.refused("create_cards", other).await["code"], "key_reused");
    // Without a key, existing titles can be left out.
    let more = a
        .call(
            "create_cards",
            json!({ "board": b.board, "skip_existing_titles": true,
                    "cards": [{ "title": "export to csv" }, { "title": "New" }, { "title": "new" }] }),
        )
        .await;
    let statuses = names(&more["results"], "status");
    assert_eq!(
        statuses,
        ["skipped_existing", "created", "skipped_existing"]
    );

    // One wrong card: nothing is created, and every problem is named.
    let e = a
        .refused(
            "create_cards",
            json!({ "board": b.board, "cards": [
                { "title": "Fine" },
                { "title": "Bad", "members": ["nobody@example.com"] },
                { "title": "Late", "start": "2027-02-02T10:00:00Z", "due": "2027-02-01T10:00:00Z" },
                { "title": "When", "due": "2027-02-01" },
                { "title": "Where", "due": "2027-02-01T10:00" },
                { "title": "Label", "labels": ["Nope"] },
            ] }),
        )
        .await;
    assert_eq!(e["code"], "invalid_items");
    assert_eq!(
        names(&e["problems"], "code"),
        [
            "not_eligible",
            "start_after_due",
            "time_needed",
            "timezone_needed",
            "not_found"
        ]
    );
    assert_eq!(e["problems"][0]["index"], 1);
    assert_eq!(titles_in(&h, &owner, &b, &b.lists[0]).await.len(), 3);
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_interrupted_bulk_request_continues_where_it_stopped() {
    let h = Harness::new().await;
    let (owner, owner_id) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Backlog"]).await;
    let a = agent(&h, &owner, &["write"], None).await;
    let args = json!({ "board": b.board, "cards": [{ "title": "A" }, { "title": "B" }, { "title": "C" }],
                       "idempotency_key": "k" });
    a.call("create_cards", args.clone()).await;
    // As if the server had stopped after A was done and while B was made.
    sqlx::query("update agent_requests set status = 'running', result = null, created_at = now() - interval '3 minutes' where item in (-1, 1)")
        .execute(&h.t.owner)
        .await
        .unwrap();
    sqlx::query("delete from agent_requests where item = 2")
        .execute(&h.t.owner)
        .await
        .unwrap();
    let r = a.call("create_cards", args.clone()).await;
    assert_eq!(
        names(&r["results"], "status"),
        ["created", "unknown", "created"]
    );
    assert_eq!(r["results"][0]["replayed"], true);
    assert_eq!((&r["succeeded"], &r["failed"]), (&json!(2), &json!(1)));
    // A twice would show as two As: only C was made again.
    assert_eq!(
        titles_in(&h, &owner, &b, &b.lists[0]).await,
        ["A", "B", "C", "C"]
    );
    // A single creation that was cut off is never repeated blindly.
    let one = json!({ "board": b.board, "title": "Solo", "idempotency_key": "solo" });
    a.call("create_card", one.clone()).await;
    sqlx::query("update agent_requests set status = 'running', created_at = now() - interval '3 minutes' where user_id = $1 and key = 'solo'")
        .bind(owner_id)
        .execute(&h.t.owner)
        .await
        .unwrap();
    assert_eq!(a.refused("create_card", one).await["code"], "interrupted");
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn workflow_c_review_findings_become_cards() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let _b = board_with_lists(&h, &owner, &["Findings", "Fixing"]).await;
    let a = agent(&h, &owner, &["write"], None).await;
    let seen = a
        .call(
            "search_cards",
            json!({ "board": "Launch", "query": "sql injection" }),
        )
        .await;
    assert_eq!(seen["total"], 0);
    let card = a
        .call(
            "create_card",
            json!({
                "board": "Launch", "title": "SQL built from user input in search.rs",
                "description": "`search.rs:42` joins text into the query.", "priority": "urgent",
                "labels": ["Security"], "create_missing_labels": true,
                "checklists": [{ "title": "Fix", "items": [{ "text": "Bind parameters" }, { "text": "Add a test" }] }],
                "links": [{ "url": "https://example.com/pull/42", "name": "PR #42" }],
            }),
        )
        .await;
    assert_eq!(card["status"], "created");
    assert_eq!(card["labels"], json!(["Security"]));
    assert_eq!(card["priority"], "urgent");
    assert_eq!(card["checklist_items"], "0/2 done");
    let seen = a
        .call(
            "search_cards",
            json!({ "query": "SQL built", "label": "security", "priority": "urgent", "completed": false }),
        )
        .await;
    assert_eq!(seen["total"], 1);
    assert_eq!(seen["cards"][0]["url"], card["url"]);
    // Small files and more links.
    let f = a
        .call(
            "add_file_attachment",
            json!({ "card": card["url"], "name": "report.md", "text": "# Report", "content_type": "text/markdown" }),
        )
        .await;
    assert_eq!(f["bytes"], 8);
    a.call(
        "add_link_attachment",
        json!({ "card": card["id"], "url": "https://example.com/commit/abc" }),
    )
    .await;
    let e = a
        .refused(
            "add_link_attachment",
            json!({ "card": card["id"], "url": "javascript:alert(1)" }),
        )
        .await;
    assert_eq!(e["code"], "invalid_url");
    let e = a
        .refused(
            "add_file_attachment",
            json!({ "card": card["id"], "name": "x.bin" }),
        )
        .await;
    assert_eq!(e["code"], "invalid_arguments");
    let full = a.call("get_card", json!({ "card": card["id"] })).await;
    assert_eq!(
        names(&full["attachments"], "kind"),
        ["link", "file", "link"]
    );
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn workflow_d_progress_is_reported_on_the_card() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Doing", "Review"]).await;
    let card = add_card(&h, &owner, &b, &b.lists[0], "Search").await;
    add_card(&h, &owner, &b, &b.lists[1], "Older").await;
    let a = agent(&h, &owner, ALL, None).await;
    let k = a
        .call(
            "add_checklist",
            json!({ "card": "search", "board": "Launch", "title": "Steps", "items": [{ "text": "Index" }, { "text": "Query" }] }),
        )
        .await;
    assert_eq!(k["checklist"]["total"], 2);
    let mut feed = h.hub.subscribe(Topic::Board(b.board.parse().unwrap()));
    a.call(
        "add_comment",
        json!({ "card": card["id"], "text": "Index is **done**, 40 ms per search." }),
    )
    .await;
    let r = a
        .call(
            "update_checklist_items",
            json!({ "card": card["id"], "timezone": "Europe/London", "items": [
                { "item": "Index", "done": true },
                { "item": "query", "assignee": "me", "due": "2027-07-01T17:00", "text": "Query plan" },
            ] }),
        )
        .await;
    assert_eq!(r["progress"], json!({ "done": 1, "total": 2 }));
    // 17:00 in London is 16:00 UTC in summer.
    assert_eq!(r["results"][1]["due"], "2027-07-01T16:00:00Z");
    assert_eq!(r["results"][1]["text"], "Query plan");
    let r = a
        .call(
            "add_checklist_items",
            json!({ "card": card["id"], "items": [{ "text": "Docs" }], "idempotency_key": "docs" }),
        )
        .await;
    assert_eq!(r["succeeded"], 1);
    assert_eq!(r["checklist"]["total"], 3);
    let moved = a
        .call(
            "move_cards",
            json!({ "cards": [card["id"]], "to_list": "Review", "position": "top" }),
        )
        .await;
    assert_eq!(moved["results"][0]["list"], "Review");
    assert_eq!(
        titles_in(&h, &owner, &b, &b.lists[1]).await,
        ["Search", "Older"]
    );
    a.call(
        "move_cards",
        json!({ "cards": [card["id"]], "to_list": "Review", "position": "after", "other_card": "Older" }),
    )
    .await;
    assert_eq!(
        titles_in(&h, &owner, &b, &b.lists[1]).await,
        ["Older", "Search"]
    );
    // Open browsers hear about each call once, however many steps it took.
    let mut events = Vec::new();
    while let Ok(e) = feed.try_recv() {
        events.push(serde_json::from_str::<Value>(e.as_str()).unwrap());
    }
    assert_eq!(events.len(), 5, "{events:?}");
    assert!(events.iter().all(|e| e["card_id"] == card["id"]));

    // Card text, dates and completion; what is left out stays.
    let up = a
        .call(
            "update_card",
            json!({ "card": card["id"], "append_description": "Done today: index.", "due": "2027-03-01T09:00:00Z" }),
        )
        .await;
    assert_eq!(up["due"], "2027-03-01T09:00:00Z");
    let up = a
        .call(
            "update_card",
            json!({ "card": card["id"], "completed": true, "append_description": "All done." }),
        )
        .await;
    assert_eq!(
        (&up["completed"], &up["due"]),
        (&json!(true), &json!("2027-03-01T09:00:00Z"))
    );
    let full = a.call("get_card", json!({ "card": card["id"] })).await;
    assert_eq!(full["description"], "Done today: index.\n\nAll done.");
    assert_eq!(
        full["comments"][0]["text"],
        "Index is **done**, 40 ms per search."
    );
    let e = a
        .refused(
            "update_card",
            json!({ "card": card["id"], "start": "2027-03-02T09:00:00Z" }),
        )
        .await;
    assert_eq!(e["code"], "start_after_due");
    let e = a
        .refused(
            "update_card",
            json!({ "card": card["id"], "title": "x", "expected_version": 1 }),
        )
        .await;
    assert_eq!(e["code"], "version_conflict");
    assert_eq!(
        a.refused("update_card", json!({ "card": card["id"] }))
            .await["code"],
        "nothing_to_change"
    );
    let up = a
        .call(
            "update_card",
            json!({ "card": card["id"], "clear_due": true }),
        )
        .await;
    assert!(up["due"].is_null());

    let log = a
        .call(
            "list_card_activity",
            json!({ "card": card["id"], "limit": 50 }),
        )
        .await;
    let kinds = names(&log["entries"], "what");
    for k in [
        "card_moved",
        "checklist_item_completed",
        "comment_added",
        "card_completed",
    ] {
        assert!(kinds.contains(&k.to_owned()), "{k} in {kinds:?}");
    }

    // Comments: only one's own can be reworded; removing needs a yes.
    let id = full["comments"][0]["id"].clone();
    a.call(
        "update_comment",
        json!({ "card": card["id"], "comment": id, "text": "Better words" }),
    )
    .await;
    a.approved(
        &owner,
        "delete_comment",
        json!({ "card": card["id"], "comment": id, "confirm": true }),
    )
    .await;
    a.approved(
        &owner,
        "delete_checklist_item",
        json!({ "card": card["id"], "item": "Docs", "confirm": true }),
    )
    .await;
    a.call(
        "rename_checklist",
        json!({ "card": card["id"], "checklist": "Steps", "title": "Plan" }),
    )
    .await;
    let gone = a
        .approved(
            &owner,
            "delete_checklist",
            json!({ "card": card["id"], "checklist": "plan", "confirm": true }),
        )
        .await;
    assert_eq!(gone["deleted_checklist"]["total"], 2);
    let full = a.call("get_card", json!({ "card": card["id"] })).await;
    assert!(full["comments"].is_null() && full["checklists"].is_null());
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn workflow_e_people_are_found_and_assigned() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let (_, sam) = h.user("sam@example.com", Some(&owner)).await;
    let (_, _) = h.user("stranger@example.com", Some(&owner)).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    h.t.add_member(b.ws.parse().unwrap(), sam, "member").await;
    let card = add_card(&h, &owner, &b, &b.lists[0], "Task").await;
    let a = agent(&h, &owner, &["write"], None).await;
    let people = a.call("list_workspace_members", json!({})).await;
    assert_eq!(people["members"].as_array().unwrap().len(), 2);
    // Both are called "User": the client must choose, not the server.
    let e = a
        .refused(
            "update_card",
            json!({ "card": card["id"], "add_members": ["User"] }),
        )
        .await;
    assert_eq!(e["code"], "ambiguous");
    assert_eq!(e["candidates"].as_array().unwrap().len(), 2);
    let e = a
        .refused(
            "update_card",
            json!({ "card": card["id"], "add_members": ["stranger@example.com"] }),
        )
        .await;
    assert_eq!(e["code"], "not_eligible");
    assert_eq!(e["available"].as_array().unwrap().len(), 2);
    let up = a
        .call(
            "update_card",
            json!({ "card": card["id"], "add_members": ["sam@example.com", "me"] }),
        )
        .await;
    assert_eq!(up["members"].as_array().unwrap().len(), 2);
    a.call(
        "add_checklist",
        json!({ "card": card["id"], "title": "Steps", "items": [{ "text": "Mine", "assignee": "me", "due": "2020-01-01T00:00:00Z" }, { "text": "Theirs", "assignee": sam }] }),
    )
    .await;
    let mine = a.call("get_my_work", json!({})).await;
    assert_eq!(names(&mine["cards"], "title"), ["Task"]);
    assert_eq!(names(&mine["checklist_items"], "text"), ["Mine"]);
    assert_eq!(mine["checklist_items"][0]["overdue"], true);
    let sams = a
        .call("search_cards", json!({ "member": "sam@example.com" }))
        .await;
    assert_eq!(sams["total"], 1);
    let up = a
        .call(
            "update_card",
            json!({ "card": card["id"], "remove_members": [sam] }),
        )
        .await;
    assert_eq!(up["members"].as_array().unwrap().len(), 1);
    a.call(
        "update_checklist_items",
        json!({ "card": card["id"], "items": [{ "item": "Mine", "unassign": true, "clear_due": true }] }),
    )
    .await;
    let mine = a.call("get_my_work", json!({})).await;
    assert_eq!(mine["totals"], json!({ "cards": 1, "checklist_items": 0 }));
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn workflow_f_delivery_is_summarised_from_real_numbers() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo", "Done"]).await;
    let a = agent(&h, &owner, &["write"], None).await;
    let soon = time::OffsetDateTime::now_utc() + time::Duration::days(2);
    let soon = soon
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap();
    a.call(
        "create_cards",
        json!({ "board": b.board, "list": "Todo", "cards": [
            { "title": "Late", "due": "2020-01-01T00:00:00Z", "members": ["me"], "priority": "high" },
            { "title": "Soon", "due": soon },
            { "title": "Someday", "checklists": [{ "title": "K", "items": [{ "text": "Old item", "due": "2020-01-02T00:00:00Z" }, { "text": "x", "done": true }] }] },
            { "title": "Shipped", "list": "Done" },
        ] }),
    )
    .await;
    a.call(
        "update_card",
        json!({ "board": b.board, "card": "Shipped", "completed": true }),
    )
    .await;
    let r = a
        .call("get_board_summary", json!({ "board": b.board }))
        .await;
    let t = &r["totals"];
    assert_eq!(
        (&t["cards"], &t["completed"], &t["open"]),
        (&json!(4), &json!(1), &json!(3))
    );
    assert_eq!(
        (&t["overdue"], &t["due_soon"], &t["completed_percent"]),
        (&json!(1), &json!(1), &json!(25))
    );
    assert_eq!(
        (&t["unassigned"], &t["without_due_date"]),
        (&json!(2), &json!(1))
    );
    assert_eq!(names(&r["overdue_cards"], "title"), ["Late"]);
    assert_eq!(names(&r["overdue_checklist_items"], "text"), ["Old item"]);
    assert_eq!(r["checklist_items"]["done"], 1);
    assert_eq!(r["people"][0]["overdue"], 1);
    assert_eq!(names(&r["recently"]["completed"], "title"), ["Shipped"]);
    assert_eq!(r["open_by_priority"], json!({ "high": 1, "none": 2 }));

    let d = a
        .call("list_deadlines", json!({ "timezone": "Asia/Tokyo" }))
        .await;
    assert_eq!(
        d["deadlines"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x["title"].as_str().or(x["text"].as_str()).unwrap())
            .collect::<Vec<_>>(),
        ["Late", "Old item", "Soon"]
    );
    assert_eq!(d["deadlines"][0]["due_local"], "2020-01-01 09:00");
    let d = a.call("list_deadlines", json!({ "overdue": false })).await;
    assert_eq!(names(&d["deadlines"], "title"), ["Soon"]);

    // Pages: history by cursor, cards by offset, across workspaces.
    let one = a
        .call(
            "get_board_activity",
            json!({ "board": b.board, "limit": 2 }),
        )
        .await;
    let two = a
        .call(
            "get_board_activity",
            json!({ "board": b.board, "limit": 2, "cursor": one["next_cursor"] }),
        )
        .await;
    assert_eq!(two["entries"].as_array().unwrap().len(), 2);
    assert_ne!(one["entries"], two["entries"]);
    let other = board_with_lists(&h, &owner, &["L"]).await;
    add_card(&h, &owner, &other, &other.lists[0], "Elsewhere").await;
    let mut seen = Vec::new();
    let mut offset = json!(0);
    while !offset.is_null() {
        let page = a
            .call("search_cards", json!({ "limit": 2, "offset": offset }))
            .await;
        assert_eq!(page["total"], 5);
        seen.extend(names(&page["cards"], "title"));
        offset = page["next_offset"].clone();
    }
    seen.sort();
    assert_eq!(seen, ["Elsewhere", "Late", "Shipped", "Someday", "Soon"]);
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn workflow_g_buttons_report_what_really_happened() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Doing", "Done"]).await;
    let card = add_card(&h, &owner, &b, &b.lists[0], "Feature").await;
    for (name, enabled) in [("Ship it", true), ("Switched off", false)] {
        let r = h
            .post(
                &format!("{}/automations", b.base()),
                json!({ "name": name, "kind": "card_button", "enabled": enabled,
                    "trigger": { "type": "button" },
                    "conditions": { "op": "and", "items": [{ "type": "in_list", "list_ids": [b.lists[0]] }] },
                    "actions": [{ "type": "complete", "done": true }, { "type": "move_card", "list_id": b.lists[1], "top": true }] }),
                &owner,
            )
            .await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    }
    let a = agent(&h, &owner, &["automation"], None).await;
    let l = a
        .call("list_card_buttons", json!({ "board": "Launch" }))
        .await;
    assert_eq!(names(&l["buttons"], "name"), ["Ship it"]);
    assert_eq!(
        l["buttons"][0]["does"],
        json!([
            "mark the card complete",
            "move the card to the top of \"Done\""
        ])
    );
    assert_eq!(l["buttons"][0]["only_if"], "the card is in \"Doing\"");
    let e = a
        .refused(
            "run_card_button",
            json!({ "button": "Ship it", "board": "Launch" }),
        )
        .await;
    assert_eq!(e["code"], "card_required");
    let r = a
        .call(
            "run_card_button",
            json!({ "button": "ship it", "card": card["id"] }),
        )
        .await;
    assert_eq!(r["status"], "done", "{r}");
    assert_eq!(r["what_happened"].as_array().unwrap().len(), 2);
    assert_eq!(
        (&r["card"]["list"], &r["card"]["completed"]),
        (&json!("Done"), &json!(true))
    );
    // Its condition no longer holds: said plainly, nothing done.
    let r = a
        .call(
            "run_card_button",
            json!({ "button": "Ship it", "card": card["id"] }),
        )
        .await;
    assert_eq!(r["status"], "nothing_changed");
    assert!(r["message"].as_str().unwrap().contains("conditions"));
    let e = a
        .refused(
            "run_card_button",
            json!({ "button": "Switched off", "card": card["id"] }),
        )
        .await;
    assert_eq!(e["code"], "not_found");
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn lists_labels_and_cards_across_boards() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["One"]).await;
    let a = agent(&h, &owner, ALL, None).await;
    let made = a
        .call(
            "create_lists",
            json!({ "board": b.board, "titles": ["Two", "Three"], "idempotency_key": "l" }),
        )
        .await;
    assert_eq!(made["succeeded"], 2);
    a.call(
        "rename_list",
        json!({ "board": b.board, "list": "Three", "title": "Tres" }),
    )
    .await;
    let moved = a
        .call(
            "move_list",
            json!({ "board": b.board, "list": "Tres", "position": "before", "other_list": "Two" }),
        )
        .await;
    assert_eq!(moved["order"], json!(["One", "Tres", "Two"]));
    let moved = a
        .call(
            "move_list",
            json!({ "board": b.board, "list": "One", "position": "last" }),
        )
        .await;
    assert_eq!(moved["order"], json!(["Tres", "Two", "One"]));
    let first = json!({ "board": b.board, "list": "One", "position": "first" });
    let moved = a.call("move_list", first).await;
    assert_eq!(moved["order"], json!(["One", "Tres", "Two"]));
    a.call("archive_list", json!({ "board": b.board, "list": "Two" }))
        .await;
    let e = a
        .refused("archive_list", json!({ "board": b.board, "list": "Two" }))
        .await;
    assert_eq!(e["code"], "not_found");
    a.call("restore_list", json!({ "board": b.board, "list": "two" }))
        .await;

    let l = a
        .call("create_label", json!({ "board": b.board, "name": "Bug" }))
        .await;
    assert_eq!(l["status"], "created");
    let l = a
        .call("create_label", json!({ "board": b.board, "name": "bug" }))
        .await;
    assert_eq!(l["status"], "exists_already");
    let l = a
        .call(
            "update_label",
            json!({ "board": b.board, "label": "Bug", "color": "red" }),
        )
        .await;
    assert_eq!((&l["name"], &l["color"]), (&json!("Bug"), &json!("red")));

    // Several cards: changed together, moved together, to another board.
    let made = a
        .call(
            "create_cards",
            json!({ "board": b.board, "cards": [{ "title": "A" }, { "title": "B" }, { "title": "C" }] }),
        )
        .await;
    let ids: Vec<Value> = names(&made["results"], "id")
        .into_iter()
        .map(Value::from)
        .collect();
    let up = a
        .call(
            "update_cards",
            json!({ "cards": [{ "card": ids[0], "priority": "low" }, { "card": ids[1] }], "all": { "add_labels": ["Bug"], "priority": "high" } }),
        )
        .await;
    assert_eq!(up["results"][0]["priority"], "low");
    assert_eq!(up["results"][1]["priority"], "high");
    assert_eq!(up["results"][1]["labels"], json!(["Bug"]));
    let e = a
        .refused(
            "update_cards",
            json!({ "cards": [{ "card": ids[0] }, { "card": ids[0] }], "all": { "priority": "low" } }),
        )
        .await;
    assert_eq!(e["code"], "card_twice");
    let top = a
        .call(
            "move_cards",
            json!({ "cards": [ids[2], ids[1]], "to_list": "Two", "position": "top" }),
        )
        .await;
    assert_eq!(top["succeeded"], 2);
    let shown = a.call("get_board", json!({ "board": b.board })).await;
    assert_eq!(names(&shown["lists"][2]["cards"], "title"), ["C", "B"]);

    let other = board_in(&h, &owner, &b.ws, &["Inbox"]).await;
    let e = a.refused("get_board", json!({ "board": "Launch" })).await;
    assert_eq!(e["code"], "ambiguous");
    let sent = a
        .call(
            "move_cards",
            json!({ "cards": [ids[1], ids[0]], "to_list": "Inbox", "to_board": other.board }),
        )
        .await;
    assert_eq!(sent["succeeded"], 2, "{sent}");
    assert_eq!(sent["results"][0]["board_id"], json!(other.board));
    assert_eq!(
        titles_in(&h, &owner, &other, &other.lists[0]).await,
        ["B", "A"]
    );

    let copy = a
        .call(
            "duplicate_card",
            json!({ "card": ids[2], "title": "C again", "to_list": "One" }),
        )
        .await;
    assert_eq!(
        (&copy["title"], &copy["list"]),
        (&json!("C again"), &json!("One"))
    );
    let gone = a
        .call("archive_cards", json!({ "cards": [ids[2], copy["id"]] }))
        .await;
    assert_eq!(names(&gone["results"], "status"), ["archived", "archived"]);
    let old = a.call("search_cards", json!({ "archived": true })).await;
    assert_eq!(old["total"], 2);
    let back = a
        .call("restore_card", json!({ "card": ids[2], "to_list": "Tres" }))
        .await;
    assert_eq!(
        (&back["status"], &back["list"]),
        (&json!("restored"), &json!("Tres"))
    );
    let e = a
        .refused("delete_label", json!({ "board": b.board, "label": "Bug" }))
        .await;
    assert_eq!(e["code"], "invalid_arguments");
    a.approved(
        &owner,
        "delete_label",
        json!({ "board": b.board, "label": "Bug", "confirm": true }),
    )
    .await;

    // Templates: a card from one, and a whole board.
    let t = a.call("list_templates", json!({ "kind": "card" })).await;
    assert!(names(&t["templates"], "id").contains(&"starter-card-bug".to_owned()));
    let c = a
        .call(
            "create_from_template",
            json!({ "template": "starter-card-bug", "board": b.board, "list": "Two", "title": "Crash" }),
        )
        .await;
    assert_eq!((&c["title"], &c["list"]), (&json!("Crash"), &json!("Two")));
    let nb = a
        .call(
            "create_from_template",
            json!({ "template": "starter-bugs", "title": "Bug desk", "with_cards": false }),
        )
        .await;
    assert_eq!(nb["title"], "Bug desk");
    let info = a.call("get_workspace", json!({})).await;
    assert_eq!(info["boards"].as_array().unwrap().len(), 3);
    h.t.cleanup().await;
}
