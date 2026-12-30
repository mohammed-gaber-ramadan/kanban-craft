//! What AI clients can do since v0.6.0 Part 1, through the real `/mcp`: links
//! between cards, filters, checklists, automations, copies, templates and
//! imports, and the person's own approval for what matters (ADR-0040).

mod common;
#[path = "common/mcp.rs"]
mod mcp;

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use common::{add_card, board_in, board_with_lists, titles_in, Board, Harness};
use mcp::{agent, Agent, ALL};
use serde_json::{json, Value};
use tower::ServiceExt;

fn names<'a>(rows: &'a Value, key: &str) -> Vec<&'a str> {
    rows.as_array()
        .into_iter()
        .flatten()
        .map(|r| r[key].as_str().unwrap_or(""))
        .collect()
}

async fn private(h: &Harness, b: &Board, cookie: &str) {
    let r = h
        .patch(
            &b.base(),
            json!({ "visibility": "private", "expected_version": 1 }),
            cookie,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
}

async fn extension(h: &Harness, b: &Board, key: &str, cookie: &str) {
    let r = h
        .patch(
            &format!("{}/extensions/{key}", b.base()),
            json!({ "enabled": true }),
            cookie,
        )
        .await;
    assert!(r.status.is_success(), "{key}: {}", r.body);
}

async fn answer(h: &Harness, asked: &Value, what: &str, cookie: &str) -> StatusCode {
    let id = asked["approval_id"].as_str().unwrap();
    h.post(&format!("/api/me/approvals/{id}/{what}"), json!({}), cookie)
        .await
        .status
}

/// The client is gone: nothing works any more.
async fn revoked(h: &Harness, cookie: &str, a: &Agent<'_>, tool: &str, args: Value) {
    let r = h
        .post(
            &format!("/api/me/tokens/{}/revoke", a.token_id),
            json!({}),
            cookie,
        )
        .await;
    assert!(r.status.is_success(), "{}", r.body);
    let r = a
        .rpc("tools/call", json!({ "name": tool, "arguments": args }))
        .await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);
}

// -------------------------------------------------------------------- links

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn cards_of_two_boards_are_linked_as_on_the_website() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.test", None).await;
    let app = board_with_lists(&h, &owner, &["To do"]).await;
    let site = board_in(&h, &owner, &app.ws, &["Ideas"]).await;
    let crash = add_card(&h, &owner, &app, &app.lists[0], "Crash on start").await;
    let same = add_card(&h, &owner, &site, &site.lists[0], "It crashes").await;
    let docs = add_card(&h, &owner, &site, &site.lists[0], "Write docs").await;
    let crash_path = format!("{}/cards/{}", app.base(), crash["id"].as_str().unwrap());
    let docs_path = format!("{}/cards/{}", site.base(), docs["id"].as_str().unwrap());
    let card_revision = |body: Value| {
        let card = &body["card"];
        assert!(card["version"].is_number() && card["updated_at"].is_string());
        (card["version"].clone(), card["updated_at"].clone())
    };
    let crash_before = card_revision(h.get(&crash_path, &owner).await.body);
    let docs_before = card_revision(h.get(&docs_path, &owner).await.body);
    let a = agent(&h, &owner, &["write"], None).await;

    // Related, across boards, seen from both ends and by the website.
    let r = a
        .call(
            "add_card_link",
            json!({ "card": crash["id"], "other_card": "write docs", "other_board": site.board, "relation": "related" }),
        )
        .await;
    assert_eq!(r["status"], "linked");
    assert_eq!(names(&r["related"], "title"), ["Write docs"]);
    // Documented contract (relations.rs): linking records activity and changes
    // nothing else on either card (version and updated_at stay unchanged).
    assert_eq!(
        card_revision(h.get(&crash_path, &owner).await.body),
        crash_before
    );
    assert_eq!(
        card_revision(h.get(&docs_path, &owner).await.body),
        docs_before
    );
    let there = a.call("get_card", json!({ "card": docs["id"] })).await;
    assert_eq!(
        names(&there["related"], "id"),
        [crash["id"].as_str().unwrap()]
    );
    let seen = h
        .get(
            &format!(
                "{}/cards/{}/more",
                app.base(),
                crash["id"].as_str().unwrap()
            ),
            &owner,
        )
        .await;
    assert_eq!(names(&seen.body["related"], "title"), ["Write docs"]);

    // A duplicate has a direction: the original names its duplicates.
    a.call(
        "add_card_link",
        json!({ "card": crash["id"], "other_card": same["id"], "relation": "has_duplicate" }),
    )
    .await;
    let dup = a.call("get_card", json!({ "card": same["id"] })).await;
    assert_eq!(dup["duplicate_of"]["id"], crash["id"]);
    let orig = a.call("get_card", json!({ "card": crash["id"] })).await;
    assert_eq!(names(&orig["duplicates"], "title"), ["It crashes"]);
    // Linking is not copying, and waits for nothing.
    assert!(orig["blocks"].is_null() && orig["blocked_by"].is_null());
    assert_eq!(titles_in(&h, &owner, &site, &site.lists[0]).await.len(), 2);

    // The website's rules: no link to itself, no circle, and the same link
    // again is still one link.
    let e = a
        .refused(
            "add_card_link",
            json!({ "card": crash["id"], "other_card": crash["id"], "relation": "related" }),
        )
        .await;
    assert_eq!(e["code"], "self_link");
    a.call(
        "add_card_link",
        json!({ "card": docs["id"], "other_card": same["id"], "relation": "duplicate_of" }),
    )
    .await;
    let e = a
        .refused(
            "add_card_link",
            json!({ "card": crash["id"], "other_card": docs["id"], "relation": "duplicate_of" }),
        )
        .await;
    assert_eq!(e["code"], "duplicate_cycle", "{e}");
    for _ in 0..2 {
        a.call(
            "add_card_link",
            json!({ "card": docs["id"], "other_card": crash["id"], "relation": "related" }),
        )
        .await;
    }
    let twice = a.call("get_card", json!({ "card": crash["id"] })).await;
    assert_eq!(names(&twice["related"], "title"), ["Write docs"]);

    // Waiting is another thing, with the board's extension.
    let wait = json!({ "card": crash["id"], "other_card": docs["id"], "direction": "blocked_by" });
    let e = a.refused("set_card_dependency", wait.clone()).await;
    assert_eq!(e["code"], "extension_disabled", "{e}");
    extension(&h, &app, "dependencies", &owner).await;
    extension(&h, &site, "dependencies", &owner).await;
    let r = a.call("set_card_dependency", wait.clone()).await;
    assert_eq!(names(&r["blocked_by"], "title"), ["Write docs"]);
    let mut no = wait;
    no["remove"] = json!(true);
    let r = a.call("set_card_dependency", no).await;
    assert!(r["blocked_by"].is_null());

    // Taking a link away works from either end, and twice.
    let gone = json!({ "card": docs["id"], "other_card": crash["id"] });
    assert_eq!(
        a.call("remove_card_link", gone.clone()).await["status"],
        "unlinked"
    );
    assert_eq!(
        a.call("remove_card_link", gone).await["status"],
        "not_linked"
    );
    let orig = a.call("get_card", json!({ "card": crash["id"] })).await;
    assert!(orig["related"].is_null());

    // The history says who and through what.
    let log = a
        .call("list_card_activity", json!({ "card": crash["id"] }))
        .await;
    assert!(
        log["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["via"] == "Test client"),
        "{log}"
    );
    let web = h.get(&format!("{}/activity", app.base()), &owner).await;
    assert!(
        web.body.to_string().contains("\"via\":\"Test client\""),
        "{}",
        web.body
    );
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn links_say_nothing_about_cards_one_cant_see() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.test", None).await;
    let (mate, mate_id) = h.user("mate@example.test", Some(&owner)).await;
    let (viewer, viewer_id) = h.user("viewer@example.test", Some(&owner)).await;
    let open = board_with_lists(&h, &owner, &["To do"]).await;
    let secret = board_in(&h, &owner, &open.ws, &["Plans"]).await;
    let away = board_with_lists(&h, &owner, &["Elsewhere"]).await;
    let ws = open.ws.parse().unwrap();
    h.t.add_member(ws, mate_id, "member").await;
    h.t.add_member(ws, viewer_id, "viewer").await;
    private(&h, &secret, &owner).await;
    let card = add_card(&h, &owner, &open, &open.lists[0], "Poster").await;
    let next = add_card(&h, &owner, &open, &open.lists[0], "Flyer").await;
    let hidden = add_card(&h, &owner, &secret, &secret.lists[0], "Secret launch").await;
    let far = add_card(&h, &owner, &away, &away.lists[0], "Far away").await;

    let link =
        |other: &Value| json!({ "card": card["id"], "other_card": other, "relation": "related" });
    let boss = agent(&h, &owner, &["write"], None).await;
    // Another workspace of the same person.
    let e = boss.refused("add_card_link", link(&far["id"])).await;
    assert_eq!(e["code"], "not_found");
    boss.call("add_card_link", link(&hidden["id"])).await;

    // The member: a hidden card, one of another workspace and one that never
    // was are refused in the same words.
    let m = agent(&h, &mate, &["write"], None).await;
    let nothing = json!(uuid::Uuid::new_v4());
    let mut said = Vec::new();
    for other in [&hidden["id"], &far["id"], &nothing] {
        let e = m.refused("add_card_link", link(other)).await;
        assert_eq!(e["code"], "not_found");
        let words = e.to_string().replace(other.as_str().unwrap(), "X");
        assert!(
            !words.contains("Secret") && !words.contains("Far away"),
            "{words}"
        );
        said.push(words);
    }
    assert_eq!(said[0], said[1]);
    assert_eq!(said[1], said[2]);
    // The link the owner made isn't shown to them, by title or otherwise.
    let seen = m.call("get_card", json!({ "card": card["id"] })).await;
    assert!(!seen.to_string().contains("Secret launch"));
    assert!(!seen.to_string().contains(hidden["id"].as_str().unwrap()));
    let log = m
        .call("list_card_activity", json!({ "card": card["id"] }))
        .await;
    assert!(!log.to_string().contains("Secret launch"));

    // A person who may only read, and a client that may only read.
    let v = agent(&h, &viewer, &["write"], None).await;
    let e = v.refused("add_card_link", link(&next["id"])).await;
    assert_eq!(e["code"], "forbidden", "{e}");
    let e = agent(&h, &owner, &[], None)
        .await
        .refused("add_card_link", link(&next["id"]))
        .await;
    assert_eq!(e["code"], "missing_scope");
    // A client kept to another workspace.
    let e = agent(&h, &owner, &["write"], Some(vec![&away.ws]))
        .await
        .refused("add_card_link", link(&next["id"]))
        .await;
    assert_eq!(e["code"], "not_found");
    // Membership ends: so does this.
    let r = h
        .call(
            Method::DELETE,
            &format!("/api/workspaces/{}/members/{mate_id}", open.ws),
            Some(json!({})),
            Some(&owner),
        )
        .await;
    assert!(r.status.is_success(), "{}", r.body);
    let e = m.refused("add_card_link", link(&next["id"])).await;
    assert_eq!(e["code"], "not_found");
    revoked(&h, &owner, &boss, "add_card_link", link(&next["id"])).await;
    h.t.cleanup().await;
}

// ------------------------------------------------------------------ filters

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn filters_are_made_applied_shared_and_searched() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.test", None).await;
    let (mate, mate_id) = h.user("mate@example.test", Some(&owner)).await;
    let (viewer, viewer_id) = h.user("viewer@example.test", Some(&owner)).await;
    let b = board_with_lists(&h, &owner, &["To do"]).await;
    let ws = b.ws.parse().unwrap();
    h.t.add_member(ws, mate_id, "member").await;
    h.t.add_member(ws, viewer_id, "viewer").await;
    let a = agent(&h, &owner, ALL, None).await;
    a.call(
        "create_cards",
        json!({ "board": b.board, "create_missing_labels": true, "cards": [
            { "title": "Fix login", "labels": ["Bug"], "priority": "high", "members": ["me"], "description": "The banana screen" },
            { "title": "Fix logout", "labels": ["Bug"], "priority": "low" },
            { "title": "Paint", "priority": "high" },
        ] }),
    )
    .await;
    let mine = a
        .call(
            "save_filter",
            json!({ "board": b.board, "name": "Serious bugs", "conditions": { "labels": ["bug"], "priorities": ["high", "urgent"] } }),
        )
        .await;
    assert_eq!(mine["conditions"]["labels"], json!(["Bug"]));
    let got = a
        .call(
            "filter_cards",
            json!({ "board": b.board, "saved_filter": "serious bugs" }),
        )
        .await;
    assert_eq!(names(&got["cards"], "title"), ["Fix login"]);
    assert!(got["url"].as_str().unwrap().contains('?'));

    // The website has the very same filter, and only its owner.
    let web = h.get(&format!("{}/filters", b.base()), &owner).await;
    assert_eq!(names(&web.body["filters"], "name"), ["Serious bugs"]);
    let m = agent(&h, &mate, ALL, None).await;
    let theirs = m
        .call("list_saved_filters", json!({ "board": b.board }))
        .await;
    assert_eq!(theirs["filters"], json!([]));

    // Shared, it is everybody's to use; changing it takes the right to.
    a.call(
        "update_filter",
        json!({ "board": b.board, "saved_filter": mine["id"], "shared": true, "conditions": { "priorities": ["high"] } }),
    )
    .await;
    let v = agent(&h, &viewer, ALL, None).await;
    let got = v
        .call(
            "filter_cards",
            json!({ "board": b.board, "saved_filter": mine["id"], "sort": "title" }),
        )
        .await;
    assert_eq!(names(&got["cards"], "title"), ["Fix login", "Paint"]);
    let e = v
        .refused(
            "save_filter",
            json!({ "board": b.board, "name": "For all", "shared": true, "conditions": { "unassigned": true } }),
        )
        .await;
    assert_eq!(e["code"], "forbidden", "{e}");
    let e = v
        .refused(
            "update_filter",
            json!({ "board": b.board, "saved_filter": mine["id"], "name": "Mine now" }),
        )
        .await;
    assert_eq!(e["code"], "forbidden", "{e}");

    // Pages, and conditions without saving.
    let page = a
        .call("filter_cards", json!({ "board": b.board, "conditions": { "completed": false }, "sort": "title", "limit": 2 }))
        .await;
    assert_eq!(
        (&page["total"], &page["next_offset"]),
        (&json!(3), &json!(2))
    );
    let page = a
        .call("filter_cards", json!({ "board": b.board, "conditions": { "completed": false }, "sort": "title", "limit": 2, "offset": 2 }))
        .await;
    assert_eq!(names(&page["cards"], "title"), ["Paint"]);
    let text = a
        .call(
            "filter_cards",
            json!({ "board": b.board, "conditions": { "text": "banana" } }),
        )
        .await;
    assert_eq!(names(&text["cards"], "title"), ["Fix login"]);

    // Searching everywhere finds what the person sees, nothing else.
    let found = a.call("search_content", json!({ "query": "banana" })).await;
    assert_eq!(names(&found["cards"], "title"), ["Fix login"], "{found}");
    let (stranger, _) = h.user("stranger@example.test", Some(&owner)).await;
    let s = agent(&h, &stranger, ALL, None).await;
    let found = s.call("search_content", json!({ "query": "banana" })).await;
    assert!(!found.to_string().contains("Fix login"));

    // The same request twice is one filter.
    let key = json!({ "board": b.board, "name": "Once", "conditions": { "unassigned": true }, "idempotency_key": "one-filter-1" });
    let one = a.call("save_filter", key.clone()).await;
    let two = a.call("save_filter", key).await;
    assert_eq!(one["id"], two["id"]);
    // Removing one needs the right for it and the person.
    let gone = json!({ "board": b.board, "saved_filter": "Once", "confirm": true });
    let w = agent(&h, &owner, &["write"], None).await;
    assert_eq!(
        w.refused("delete_filter", gone.clone()).await["code"],
        "missing_scope"
    );
    a.approved(&owner, "delete_filter", gone).await;
    let left = a
        .call("list_saved_filters", json!({ "board": b.board }))
        .await;
    assert_eq!(names(&left["filters"], "name"), ["Serious bugs"]);
    revoked(
        &h,
        &owner,
        &a,
        "list_saved_filters",
        json!({ "board": b.board }),
    )
    .await;
    h.t.cleanup().await;
}

// --------------------------------------------------- checklists, automations

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn checklists_carry_people_dates_and_reminders() {
    let h = Harness::new().await;
    let (owner, owner_id) = h.user("owner@example.test", None).await;
    let b = board_with_lists(&h, &owner, &["To do", "Doing"]).await;
    let card = add_card(&h, &owner, &b, &b.lists[0], "Move house").await;
    let a = agent(&h, &owner, &["write"], None).await;
    a.call(
        "add_checklist",
        json!({ "card": card["id"], "title": "Before", "items": [{ "text": "Boxes" }, { "text": "Van" }] }),
    )
    .await;
    let r = a
        .call(
            "update_checklist_items",
            json!({ "card": card["id"], "items": [
                { "item": "Boxes", "assignee": "me", "due": "2030-05-04T09:00:00Z", "reminder_minutes": 60 },
                { "item": "Van", "done": true },
            ] }),
        )
        .await;
    assert!(r["problems"].is_null(), "{r}");
    let full = a.call("get_card", json!({ "card": card["id"] })).await;
    let items = &full["checklists"][0]["items"];
    assert_eq!(items[0]["reminder_minutes"], 60, "{full}");
    assert_eq!(items[1]["done"], true);
    let web = h
        .get(
            &format!("{}/cards/{}", b.base(), card["id"].as_str().unwrap()),
            &owner,
        )
        .await;
    let boxes = web.body["extras"]["checklists"][0]["items"][0].clone();
    assert_eq!(boxes["assignee_id"], json!(owner_id), "{}", web.body);
    assert_eq!(boxes["reminder_minutes"], 60);
    a.call(
        "update_checklist_items",
        json!({ "card": card["id"], "items": [{ "item": "Boxes", "clear_reminder": true }] }),
    )
    .await;
    let full = a.call("get_card", json!({ "card": card["id"] })).await;
    assert!(full["checklists"][0]["items"][0]["reminder_minutes"].is_null());

    // An item becomes a card, once.
    let make = json!({ "card": card["id"], "item": "Boxes", "to_list": "Doing" });
    let new = a.call("checklist_item_to_card", make.clone()).await;
    assert_eq!(
        (&new["title"], &new["list"]),
        (&json!("Boxes"), &json!("Doing"))
    );
    let again = a.call("checklist_item_to_card", make).await;
    assert_eq!(new["id"], again["id"]);
    assert_eq!(titles_in(&h, &owner, &b, &b.lists[1]).await, ["Boxes"]);
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn automations_are_prepared_by_the_client_and_turned_on_by_the_person() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.test", None).await;
    let (mate, mate_id) = h.user("mate@example.test", Some(&owner)).await;
    let b = board_with_lists(&h, &owner, &["To do", "Done"]).await;
    h.t.add_member(b.ws.parse().unwrap(), mate_id, "viewer")
        .await;
    let card = add_card(&h, &owner, &b, &b.lists[0], "Bake").await;
    let a = agent(&h, &owner, ALL, None).await;
    a.call(
        "add_checklist",
        json!({ "card": card["id"], "title": "Steps", "items": [{ "text": "Mix" }] }),
    )
    .await;
    let rule = json!({
        "board": b.board, "name": "All ticked",
        "when": { "event": "checklist_completed" },
        "only_if": { "conditions": [{ "is": "in_list", "lists": ["To do"] }] },
        "do": [{ "action": "complete_card" }, { "action": "move_card", "list": "Done" }],
        "idempotency_key": "prepare-1",
    });
    let made = a.call("create_automation", rule.clone()).await;
    assert_eq!(
        (&made["status"], &made["enabled"]),
        (&json!("created"), &json!(false))
    );
    assert!(made["in_words"].to_string().contains("Done"), "{made}");
    let again = a.call("create_automation", rule.clone()).await;
    assert_eq!(made["id"], again["id"]);

    // Trying it out changes nothing.
    let tried = a
        .call(
            "test_automation",
            json!({ "board": b.board, "automation": "All ticked", "card": card["id"] }),
        )
        .await;
    assert_eq!(tried["status"], "tested");
    assert_eq!(titles_in(&h, &owner, &b, &b.lists[0]).await, ["Bake"]);

    // It is off: ticking the last item does nothing.
    let tick =
        |done: bool| json!({ "card": card["id"], "items": [{ "item": "Mix", "done": done }] });
    a.call("update_checklist_items", tick(true)).await;
    tc_http::automation::tick(&h.state).await.unwrap();
    assert_eq!(titles_in(&h, &owner, &b, &b.lists[0]).await, ["Bake"]);
    a.call("update_checklist_items", tick(false)).await;

    // Turning it on is the person's: the client's word counts for nothing.
    let on = json!({ "board": b.board, "automation": "All ticked", "enabled": true });
    let asked = a.refused("set_automation_enabled", on.clone()).await;
    assert_eq!(asked["code"], "approval_needed");
    assert!(asked["what_would_happen"]["effects"]
        .to_string()
        .contains("Done"));
    let mut claims = on.clone();
    claims["approval_id"] = asked["approval_id"].clone();
    assert_eq!(
        a.refused("set_automation_enabled", claims.clone()).await["code"],
        "approval_needed"
    );
    let mut with_yes = on.clone();
    with_yes["confirm"] = json!(true);
    assert_eq!(
        a.refused("set_automation_enabled", with_yes).await["code"],
        "invalid_arguments"
    );
    // Not by the token itself, nor by someone else.
    let id = asked["approval_id"].as_str().unwrap();
    let r = h
        .app
        .clone()
        .oneshot(
            Request::post(format!("/api/me/approvals/{id}/approve"))
                .header(header::AUTHORIZATION, format!("Bearer {}", a.secret))
                .header("x-tc-request", "1")
                .header(header::ORIGIN, "http://localhost:8787")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from("{}"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(!r.status().is_success(), "{}", r.status());
    assert_eq!(
        answer(&h, &asked, "approve", &mate).await,
        StatusCode::NOT_FOUND
    );
    // The person changed the rule meanwhile: what they'd approve is outdated.
    assert_eq!(answer(&h, &asked, "approve", &owner).await, StatusCode::OK);
    a.call(
        "update_automation",
        json!({ "board": b.board, "automation": "All ticked", "name": "Ticked, so done" }),
    )
    .await;
    claims["automation"] = made["id"].clone();
    let e = a.refused("set_automation_enabled", claims).await;
    assert_eq!(e["code"], "approval_mismatch", "{e}");
    let on = json!({ "board": b.board, "automation": made["id"], "enabled": true });
    let now = a
        .approved(&owner, "set_automation_enabled", on.clone())
        .await;
    assert_eq!(
        (&now["status"], &now["enabled"]),
        (&json!("turned_on"), &json!(true))
    );
    a.call("update_checklist_items", tick(true)).await;
    tc_http::automation::tick(&h.state).await.unwrap();
    assert_eq!(titles_in(&h, &owner, &b, &b.lists[1]).await, ["Bake"]);
    let runs = a
        .call("list_automation_runs", json!({ "board": b.board }))
        .await;
    assert!(!runs["runs"].as_array().unwrap().is_empty());

    // On, a change needs the person too; so does removing it.
    let change = json!({ "board": b.board, "automation": made["id"], "do": [{ "action": "complete_card" }] });
    let done = a.approved(&owner, "update_automation", change).await;
    assert_eq!(done["enabled"], true);
    a.approved(
        &owner,
        "delete_automation",
        json!({ "board": b.board, "automation": made["id"], "confirm": true }),
    )
    .await;
    let left = a
        .call("list_automations", json!({ "board": b.board }))
        .await;
    assert_eq!(left["automations"], json!([]));

    // Who may only look can't prepare one, and nor can a client without the right.
    let e = agent(&h, &mate, ALL, None)
        .await
        .refused("create_automation", rule.clone())
        .await;
    assert_eq!(e["code"], "forbidden", "{e}");
    let e = agent(&h, &owner, &["write"], None)
        .await
        .refused("create_automation", rule)
        .await;
    assert_eq!(e["code"], "missing_scope");
    h.t.cleanup().await;
}

// ---------------------------------------------------------------- approvals

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_approval_counts_once_for_one_request_of_one_client() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.test", None).await;
    let b = board_with_lists(&h, &owner, &["To do"]).await;
    let a = agent(&h, &owner, ALL, None).await;
    let other = agent(&h, &owner, ALL, None).await;
    let card = add_card(&h, &owner, &b, &b.lists[0], "One").await;
    for name in ["Bug", "Old"] {
        a.call("create_label", json!({ "board": b.board, "name": name }))
            .await;
    }
    let gone = json!({ "board": b.board, "label": "Bug", "confirm": true });
    let asked = a.refused("delete_label", gone.clone()).await;
    // Asked again, it is the same question.
    assert_eq!(
        a.refused("delete_label", gone.clone()).await["approval_id"],
        asked["approval_id"]
    );
    let waiting = h.get("/api/me/approvals", &owner).await;
    assert_eq!(
        waiting.body["approvals"].as_array().unwrap().len(),
        1,
        "{}",
        waiting.body
    );
    assert_eq!(waiting.body["approvals"][0]["client"], "Test client");
    assert_eq!(answer(&h, &asked, "approve", &owner).await, StatusCode::OK);
    // An answer is an answer.
    assert_eq!(
        answer(&h, &asked, "decline", &owner).await,
        StatusCode::CONFLICT
    );

    let with = |mut v: Value| {
        v["approval_id"] = asked["approval_id"].clone();
        v
    };
    // Not for another client of the same person, nor for another label or tool.
    assert_eq!(
        other.refused("delete_label", with(gone.clone())).await["code"],
        "approval_unknown"
    );
    let old = json!({ "board": b.board, "label": "Old", "confirm": true });
    assert_eq!(
        a.refused("delete_label", with(old.clone())).await["code"],
        "approval_mismatch"
    );
    let first = a.call("delete_label", with(gone.clone())).await;
    // A repeat is told what happened, and nothing happens again.
    a.call("create_label", json!({ "board": b.board, "name": "Bug" }))
        .await;
    let again = a.call("delete_label", with(gone)).await;
    assert_eq!(
        (&again["replayed"], &again["id"]),
        (&json!(true), &first["id"])
    );
    let there = a.call("get_board", json!({ "board": b.board })).await;
    assert_eq!(names(&there["labels"], "name").len(), 2);

    // Approved, but then the label is put on a card: ask again.
    let asked = a.refused("delete_label", old.clone()).await;
    assert_eq!(answer(&h, &asked, "approve", &owner).await, StatusCode::OK);
    a.call(
        "update_card",
        json!({ "card": card["id"], "add_labels": ["Old"] }),
    )
    .await;
    let mut late = old.clone();
    late["approval_id"] = asked["approval_id"].clone();
    assert_eq!(
        a.refused("delete_label", late.clone()).await["code"],
        "approval_outdated"
    );
    assert_eq!(
        a.refused("delete_label", late).await["code"],
        "approval_outdated"
    );

    // No is no.
    let asked = a.refused("delete_label", old.clone()).await;
    assert_eq!(answer(&h, &asked, "decline", &owner).await, StatusCode::OK);
    assert_eq!(
        a.refused("delete_label", old.clone()).await["code"],
        "approval_declined"
    );

    // Too late is too late, for the person and for the client.
    let bug = json!({ "board": b.board, "label": "Bug", "confirm": true });
    let asked = a.refused("delete_label", bug.clone()).await;
    let expire = "update agent_approvals set created_at = now() - interval '1 hour', expires_at = now() - interval '1 second' where status in ('pending', 'approved')";
    sqlx::query(expire).execute(&h.t.owner).await.unwrap();
    assert_eq!(
        answer(&h, &asked, "approve", &owner).await,
        StatusCode::CONFLICT
    );
    let asked = a.refused("delete_label", bug.clone()).await;
    assert_eq!(answer(&h, &asked, "approve", &owner).await, StatusCode::OK);
    sqlx::query(expire).execute(&h.t.owner).await.unwrap();
    let mut late = bug.clone();
    late["approval_id"] = asked["approval_id"].clone();
    assert_eq!(
        a.refused("delete_label", late).await["code"],
        "approval_expired"
    );

    // Of a client that is disconnected nothing can be approved any more.
    let asked = a.refused("delete_label", bug.clone()).await;
    revoked(&h, &owner, &a, "delete_label", bug).await;
    assert_eq!(
        answer(&h, &asked, "approve", &owner).await,
        StatusCode::CONFLICT
    );
    assert_eq!(
        h.get("/api/me/approvals", &owner).await.body["approvals"],
        json!([])
    );
    h.t.cleanup().await;
}

// ------------------------------------------------ copies, templates, fields

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn cards_lists_and_boards_are_copied_with_the_websites_choices() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.test", None).await;
    let b = board_with_lists(&h, &owner, &["To do", "Done"]).await;
    let a = agent(&h, &owner, ALL, None).await;
    a.call("create_custom_field", json!({ "board": b.board, "name": "Size", "kind": "dropdown", "options": [{ "name": "Small" }, { "name": "Big" }] })).await;
    let card = a
        .call(
            "create_card",
            json!({ "board": b.board, "title": "Poster", "description": "A3", "members": ["me"], "due": "2030-01-05T10:00:00Z",
                    "checklists": [{ "title": "Steps", "items": [{ "text": "Draw", "done": true }] }] }),
        )
        .await;
    let r = a
        .call(
            "set_card_fields",
            json!({ "card": card["id"], "values": [{ "field": "Size", "value": "Big" }] }),
        )
        .await;
    assert!(r["problems"].is_null(), "{r}");

    // As on the website: people and dates only when asked for.
    let copy = a
        .call(
            "duplicate_card",
            json!({ "card": card["id"], "title": "Poster 2" }),
        )
        .await;
    let seen = a.call("get_card", json!({ "card": copy["id"] })).await;
    assert!(seen["members"].is_null() && seen["due"].is_null(), "{seen}");
    assert_eq!(seen["description"], "A3");
    assert_eq!(seen["checklists"][0]["items"][0]["done"], false);
    let copy = a
        .call("duplicate_card", json!({ "card": card["id"], "title": "Poster 3", "include": ["dates", "assignees", "progress"], "leave_out": ["description"] }))
        .await;
    let seen = a.call("get_card", json!({ "card": copy["id"] })).await;
    assert_eq!(seen["members"].as_array().unwrap().len(), 1);
    assert!(seen["description"].is_null() && !seen["due"].is_null());
    assert_eq!(seen["checklists"][0]["items"][0]["done"], true);

    // A whole board, once per key.
    let key = json!({ "board": b.board, "title": "Second run", "include": ["cards"], "idempotency_key": "copy-board-1" });
    let one = a.call("copy_board", key.clone()).await;
    let two = a.call("copy_board", key).await;
    assert_eq!(one["id"], two["id"]);
    let there = a.call("get_board", json!({ "board": one["id"] })).await;
    assert_eq!(names(&there["lists"], "title"), ["To do", "Done"]);
    assert_eq!(there["lists"][0]["cards"].as_array().unwrap().len(), 3);
    assert_eq!(names(&there["custom_fields"], "name"), ["Size"], "{there}");

    // A list to the other board, and moved there.
    let l = a.call("copy_list", json!({ "board": b.board, "list": "To do", "title": "Copied", "to_board": "Second run" })).await;
    assert_eq!(l["board"]["id"], one["id"], "{l}");
    a.call(
        "move_list",
        json!({ "board": b.board, "list": "Done", "to_board": "Second run", "position": "last" }),
    )
    .await;
    let there = a.call("get_board", json!({ "board": "Second run" })).await;
    assert_eq!(
        names(&there["lists"], "title"),
        ["To do", "Done", "Copied", "Done"]
    );
    let sorted = a
        .call(
            "sort_list",
            json!({ "board": b.board, "list": "To do", "by": "title" }),
        )
        .await;
    assert_eq!(
        names(&sorted["cards"], "title"),
        ["Poster", "Poster 2", "Poster 3"]
    );

    // Without the right for boards there is no copying one.
    let e = agent(&h, &owner, &["write"], None)
        .await
        .refused("copy_board", json!({ "board": b.board }))
        .await;
    assert_eq!(e["code"], "missing_scope");
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn templates_are_saved_browsed_used_and_kept_private() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.test", None).await;
    let (mate, mate_id) = h.user("mate@example.test", Some(&owner)).await;
    let (other, other_id) = h.user("other@example.test", Some(&owner)).await;
    let b = board_with_lists(&h, &owner, &["To do"]).await;
    h.t.add_member(b.ws.parse().unwrap(), mate_id, "member")
        .await;
    h.t.add_member(b.ws.parse().unwrap(), other_id, "member")
        .await;
    let a = agent(&h, &owner, ALL, None).await;
    let m = agent(&h, &mate, ALL, None).await;
    let card = a
        .call("create_card", json!({ "board": b.board, "title": "Release", "checklists": [{ "title": "Steps", "items": [{ "text": "Tag it" }] }] }))
        .await;
    let t = a
        .call(
            "save_template",
            json!({ "card": card["id"], "name": "Release card", "category": "Work" }),
        )
        .await;
    assert_eq!(
        (&t["from"], &t["category"]),
        (&json!("personal"), &json!("Work"))
    );
    let whole = a
        .call("save_template", json!({ "board": b.board, "name": "Release board", "shared": true, "include": ["cards"] }))
        .await;
    assert_eq!(whole["from"], "workspace");

    let mine = a
        .call("get_template", json!({ "template": "release card" }))
        .await;
    assert!(mine["content"].to_string().contains("Tag it"), "{mine}");
    // The other person sees the shared one only, and can't change it.
    let list = m.call("list_templates", json!({})).await;
    let seen = names(&list["templates"], "name");
    assert!(
        seen.contains(&"Release board") && !seen.contains(&"Release card"),
        "{seen:?}"
    );
    assert_eq!(
        m.refused("get_template", json!({ "template": t["id"] }))
            .await["code"],
        "not_found"
    );
    let e = m
        .refused(
            "update_template",
            json!({ "template": whole["id"], "name": "Mine" }),
        )
        .await;
    assert_eq!(e["code"], "forbidden", "{e}");

    let made = m
        .call(
            "create_from_template",
            json!({ "template": whole["id"], "title": "Release 2", "private": true }),
        )
        .await;
    let there = m.call("get_board", json!({ "board": made["id"] })).await;
    assert_eq!(names(&there["lists"][0]["cards"], "title"), ["Release"]);
    let third = agent(&h, &other, ALL, None).await;
    assert_eq!(
        third
            .refused("get_board", json!({ "board": made["id"] }))
            .await["code"],
        "not_found"
    );

    a.call(
        "update_template",
        json!({ "template": t["id"], "name": "Release steps" }),
    )
    .await;
    a.approved(
        &owner,
        "delete_template",
        json!({ "template": t["id"], "confirm": true }),
    )
    .await;
    let list = a.call("list_templates", json!({ "kind": "card" })).await;
    assert!(!names(&list["templates"], "name").contains(&"Release steps"));
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn custom_fields_and_extensions_are_filled_in() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.test", None).await;
    let b = board_with_lists(&h, &owner, &["To do"]).await;
    let a = agent(&h, &owner, ALL, None).await;
    let card = add_card(&h, &owner, &b, &b.lists[0], "One").await;
    a.call(
        "create_custom_field",
        json!({ "board": b.board, "name": "Price", "kind": "number" }),
    )
    .await;
    a.call("create_custom_field", json!({ "board": b.board, "name": "Size", "kind": "dropdown", "options": [{ "name": "S" }] })).await;
    a.call("update_custom_field", json!({ "board": b.board, "field": "Size", "add_options": [{ "name": "L" }], "rename_options": [{ "option": "S", "name": "Small" }] })).await;
    a.call("set_card_fields", json!({ "card": card["id"], "values": [{ "field": "Price", "value": "12.5" }, { "field": "Size", "value": "L" }] })).await;
    let seen = a.call("get_card", json!({ "card": card["id"] })).await;
    assert!(seen["custom_fields"].to_string().contains("12.5"), "{seen}");
    let e = a
        .refused(
            "set_card_fields",
            json!({ "card": card["id"], "values": [{ "field": "Size", "value": "Huge" }] }),
        )
        .await;
    assert_eq!(e["code"], "not_found", "{e}");

    // What needs an extension says so.
    let est = json!({ "card": card["id"], "estimate_minutes": 90 });
    let e = a.refused("set_card_extras", est.clone()).await;
    assert_eq!(e["code"], "extension_disabled", "{e}");
    extension(&h, &b, "time-tracking", &owner).await;
    a.call("set_card_extras", est).await;
    let log =
        json!({ "card": card["id"], "minutes": 30, "note": "Sketch", "idempotency_key": "time-1" });
    a.call("log_time", log.clone()).await;
    let r = a.call("log_time", log).await;
    assert_eq!(
        (&r["spent_minutes"], &r["estimate_minutes"]),
        (&json!(30), &json!(90))
    );

    extension(&h, &b, "repeating-tasks", &owner).await;
    let repeat = |r: Value| json!({ "card": card["id"], "repeat": r });
    a.call(
        "set_card_extras",
        repeat(
            json!({ "every": 1, "unit": "month", "on_days": ["fri"], "which": "last", "times": 6 }),
        ),
    )
    .await;
    let r = a.call("get_card", json!({ "card": card["id"] })).await["repeats"].clone();
    assert_eq!(
        (&r["nth"], &r["weekday"], &r["count"]),
        (&json!(-1), &json!(5), &json!(6)),
        "{r}"
    );
    a.call(
        "set_card_extras",
        repeat(
            json!({ "every": 2, "unit": "week", "on_days": ["wed", "mon"], "until": "2027-12-31" }),
        ),
    )
    .await;
    let r = a.call("get_card", json!({ "card": card["id"] })).await["repeats"].clone();
    assert_eq!(r["weekdays"], json!([1, 3]), "{r}");
    assert_eq!(r["until"], "2027-12-31");
    let e = a
        .refused(
            "set_card_extras",
            repeat(json!({ "every": 1, "unit": "day", "on_days": ["wed"] })),
        )
        .await;
    assert_eq!(e["code"], "invalid_recurrence", "{e}");

    a.approved(
        &owner,
        "delete_custom_field",
        json!({ "board": b.board, "field": "Price", "confirm": true }),
    )
    .await;
    a.call("archive_cards", json!({ "cards": [card["id"]] }))
        .await;
    let old = a.call("list_archived", json!({ "board": b.board })).await;
    assert_eq!(names(&old["cards"], "title"), ["One"]);
    h.t.cleanup().await;
}

// ------------------------------------------------------------------ imports

async fn upload(h: &Harness, to: &str, authorization: &str, bytes: Vec<u8>) -> StatusCode {
    let to = to.replace("FILE_NAME", "plan.csv");
    let path = to.strip_prefix("http://localhost:8787").unwrap().to_owned();
    h.app
        .clone()
        .oneshot(
            Request::post(path)
                .header(header::HOST, "localhost:8787")
                .header(header::AUTHORIZATION, authorization)
                .header(header::CONTENT_TYPE, "application/octet-stream")
                .body(Body::from(bytes))
                .unwrap(),
        )
        .await
        .unwrap()
        .status()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_csv_import_waits_for_the_person() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.test", None).await;
    let (mate, mate_id) = h.user("mate@example.test", Some(&owner)).await;
    let b = board_with_lists(&h, &owner, &["To do"]).await;
    h.t.add_member(b.ws.parse().unwrap(), mate_id, "viewer")
        .await;
    let a = agent(&h, &owner, &["write"], None).await;

    let e = agent(&h, &mate, &["write"], None)
        .await
        .refused("start_card_import", json!({ "board": b.board }))
        .await;
    assert_eq!(e["code"], "forbidden");
    // No paths or addresses, only the content.
    let e = a
        .refused(
            "start_card_import",
            json!({ "board": b.board, "path": "C:/secret.csv" }),
        )
        .await;
    assert_eq!(e["code"], "invalid_arguments");

    let one = a
        .call(
            "start_card_import",
            json!({ "board": b.board, "list": "To do" }),
        )
        .await;
    assert_eq!(one["status"], "waiting_for_file");
    let id = one["import_id"].as_str().unwrap().to_owned();
    let (to, key) = (
        one["upload"]["url"].as_str().unwrap(),
        one["upload"]["authorization"].as_str().unwrap(),
    );
    let csv = b"Title\nMilk\nBread\n".to_vec();
    assert_eq!(
        upload(&h, to, "Bearer nope", csv.clone()).await,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        upload(&h, to, &format!("Bearer {}", a.secret), csv.clone()).await,
        StatusCode::NOT_FOUND
    );
    assert_eq!(upload(&h, to, key, csv.clone()).await, StatusCode::ACCEPTED);
    // Once.
    assert_eq!(
        upload(&h, to, key, csv.clone()).await,
        StatusCode::NOT_FOUND
    );
    let s = a
        .call("get_import_status", json!({ "import_id": id }))
        .await;
    assert_eq!(s["status"], "waiting_for_person");
    assert!(titles_in(&h, &owner, &b, &b.lists[0]).await.is_empty());

    // The person's page; nobody else's, nor another client's.
    let at = format!("/api/me/handoffs/{id}");
    assert_eq!(h.get(&at, &mate).await.status, StatusCode::NOT_FOUND);
    assert_eq!(
        h.get(&format!("{at}/file"), &mate).await.status,
        StatusCode::NOT_FOUND
    );
    let shown = h.get(&at, &owner).await;
    assert_eq!(
        shown.body["handoff"]["file"]["name"], "plan.csv",
        "{}",
        shown.body
    );
    let (status, _, bytes) = h
        .raw(
            Method::GET,
            &format!("{at}/file"),
            vec![],
            "text/plain",
            &owner,
        )
        .await;
    assert_eq!((status, bytes), (StatusCode::OK, csv));
    let other = agent(&h, &owner, &["write"], None).await;
    assert_eq!(
        other
            .refused("get_import_status", json!({ "import_id": id }))
            .await["code"],
        "not_found"
    );

    // The website's own import, for this handoff.
    let list = b.lists[0].clone();
    let body = json!({ "id": uuid::Uuid::now_v7(), "file_name": "plan.csv",
                       "cards": [{ "row": 2, "title": "Milk", "list": list }, { "row": 3, "title": "Bread", "list": list }] });
    let r = h
        .post(
            &format!("{}/card-imports/check?handoff={id}", b.base()),
            body.clone(),
            &owner,
        )
        .await;
    assert!(r.status.is_success(), "{}", r.body);
    let s = a
        .call("get_import_status", json!({ "import_id": id }))
        .await;
    assert_eq!(s["status"], "waiting_for_person");
    assert!(!s["checked"].is_null(), "{s}");
    for _ in 0..2 {
        let r = h
            .post(
                &format!("{}/card-imports?handoff={id}", b.base()),
                body.clone(),
                &owner,
            )
            .await;
        assert!(r.status.is_success(), "{}", r.body);
    }
    let s = a
        .call("get_import_status", json!({ "import_id": id }))
        .await;
    assert_eq!(s["status"], "imported", "{s}");
    assert_eq!(
        titles_in(&h, &owner, &b, &b.lists[0]).await,
        ["Milk", "Bread"]
    );

    // "Don't import" is the end of it, and a client that goes takes its along.
    let two = a
        .call(
            "start_card_import",
            json!({ "board": b.board, "csv_text": "Title\nEggs\n" }),
        )
        .await;
    assert_eq!(two["status"], "waiting_for_person");
    assert!(two["upload"].is_null());
    let at = format!("/api/me/handoffs/{}", two["import_id"].as_str().unwrap());
    let r = h.call(Method::DELETE, &at, None, Some(&owner)).await;
    assert!(r.status.is_success());
    let s = a
        .call(
            "get_import_status",
            json!({ "import_id": two["import_id"] }),
        )
        .await;
    assert_eq!(s["status"], "declined");
    let three = a
        .call("start_card_import", json!({ "board": b.board }))
        .await;
    revoked(
        &h,
        &owner,
        &a,
        "get_import_status",
        json!({ "import_id": three["import_id"] }),
    )
    .await;
    let (to, key) = (
        three["upload"]["url"].as_str().unwrap(),
        three["upload"]["authorization"].as_str().unwrap(),
    );
    assert_eq!(
        upload(&h, to, key, b"Title\nX\n".to_vec()).await,
        StatusCode::NOT_FOUND
    );
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_workspace_import_is_a_new_workspace_with_its_automations_off() {
    let dir = std::env::temp_dir().join(format!("kanban-craft-parity-{}", uuid::Uuid::new_v4()));
    let h = Harness::in_dir(dir.clone()).await;
    let (owner, _) = h.user("owner@example.test", None).await;
    let b = board_with_lists(&h, &owner, &["To do"]).await;
    add_card(&h, &owner, &b, &b.lists[0], "Keep me").await;
    let a = agent(&h, &owner, ALL, None).await;
    let rule = a
        .call("create_automation", json!({ "board": b.board, "name": "Rule", "when": { "event": "card_created" }, "do": [{ "action": "set_priority", "priority": "high" }] }))
        .await;
    a.approved(
        &owner,
        "set_automation_enabled",
        json!({ "board": b.board, "automation": rule["id"], "enabled": true }),
    )
    .await;
    let made = common::exporting::export(&h, &b.ws, &owner, "json").await;
    let file = common::exporting::download(&h, &b.ws, &owner, &made).await;

    // A client kept to one workspace could never see the new one.
    let e = agent(&h, &owner, ALL, Some(vec![&b.ws]))
        .await
        .refused("start_workspace_import", json!({}))
        .await;
    assert_eq!(e["code"], "restricted_token", "{e}");
    let e = agent(&h, &owner, &["write"], None)
        .await
        .refused("start_workspace_import", json!({}))
        .await;
    assert_eq!(e["code"], "missing_scope");

    let one = a.call("start_workspace_import", json!({})).await;
    let (to, key) = (
        one["upload"]["url"].as_str().unwrap(),
        one["upload"]["authorization"].as_str().unwrap(),
    );
    let to = to.replace("FILE_NAME", "copy.zip");
    assert_eq!(upload(&h, &to, key, file).await, StatusCode::ACCEPTED);
    let wait = |want: &'static str| {
        let (a, id) = (&a, one["import_id"].clone());
        async move {
            for _ in 0..400 {
                let s = a
                    .call("get_import_status", json!({ "import_id": id }))
                    .await;
                if s["status"] == want {
                    return s;
                }
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            }
            panic!("never {want}");
        }
    };
    let s = wait("waiting_for_person").await;
    assert!(!s["checked"].is_null(), "{s}");
    let before = a.call("list_workspaces", json!({})).await;
    assert_eq!(before["workspaces"].as_array().unwrap().len(), 1);

    // The person looks at it and starts it.
    let id = one["import_id"].as_str().unwrap();
    let shown = h.get(&format!("/api/me/handoffs/{id}"), &owner).await;
    let job = shown.body["handoff"]["import_id"]
        .as_str()
        .unwrap()
        .to_owned();
    let r = h
        .post(
            &format!("/api/workspace-imports/{job}/start"),
            json!({ "name": "Copy", "me": null }),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::ACCEPTED, "{}", r.body);
    let done = wait("imported").await;
    let ws = done["workspace_id"].as_str().unwrap();
    assert_ne!(ws, b.ws);
    // Putting the finished import away doesn't take the answer back.
    let r = h
        .call(
            Method::DELETE,
            &format!("/api/workspace-imports/{job}"),
            None,
            Some(&owner),
        )
        .await;
    assert!(r.status.is_success());
    let still = a
        .call(
            "get_import_status",
            json!({ "import_id": one["import_id"] }),
        )
        .await;
    assert_eq!(
        (&still["status"], &still["workspace_id"]),
        (&json!("imported"), &json!(ws))
    );
    let boards = a.call("list_boards", json!({ "workspace": ws })).await;
    let new = &boards["boards"][0];
    let rules = a
        .call("list_automations", json!({ "board": new["id"] }))
        .await;
    assert_eq!(rules["automations"][0]["enabled"], false, "{rules}");
    h.t.cleanup().await;
    let _ = std::fs::remove_dir_all(dir);
}
