//! v0.3.0 over HTTP: custom fields, templates, extensions, workspace branding
//! and the automation engine (scheduling, retries, loops, permission
//! boundaries, template privacy and cross-workspace isolation). The real
//! router and scheduler against throwaway databases through the restricted role.

mod common;

use axum::http::{Method, StatusCode};
use common::*;
use serde_json::{json, Value};
use tc_http::automation::tick;
use time::OffsetDateTime;
use uuid::Uuid;

async fn put(h: &Harness, path: &str, body: Value, cookie: &str) -> Resp {
    h.call(Method::PUT, path, Some(body), Some(cookie)).await
}

async fn delete(h: &Harness, path: &str, cookie: &str) -> Resp {
    h.call(Method::DELETE, path, None, Some(cookie)).await
}

fn id(v: &Value) -> String {
    v["id"].as_str().unwrap().to_string()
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

async fn member(h: &Harness, owner: &str, b: &Board, email: &str, role: &str) -> (String, Uuid) {
    let (cookie, uid) = h.user(email, Some(owner)).await;
    h.t.add_member(b.ws.parse().unwrap(), uid, role).await;
    (cookie, uid)
}

async fn move_card(h: &Harness, b: &Board, card: &str, list: &str, cookie: &str) {
    let r = h
        .post(
            &format!("{}/cards/{card}/move", b.base()),
            json!({ "to_list_id": list }),
            cookie,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
}

async fn automation(h: &Harness, b: &Board, body: Value, cookie: &str) -> String {
    let r = h
        .post(&format!("{}/automations", b.base()), body, cookie)
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    id(&r.body["automation"])
}

async fn runs(h: &Harness, b: &Board, cookie: &str) -> Vec<Value> {
    let r = h
        .get(&format!("{}/automation-runs?limit=200", b.base()), cookie)
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    r.body["runs"].as_array().unwrap().clone()
}

async fn owner_sql(h: &Harness, sql: &str, id: &str) {
    sqlx::query(sql)
        .bind(id.parse::<Uuid>().unwrap())
        .execute(&h.t.owner)
        .await
        .unwrap();
}

// ------------------------------------------------------------ custom fields

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn custom_fields_cover_every_kind_with_history_search_and_safe_removal() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo", "Done"]).await;
    let (viewer, _) = member(&h, &owner, &b, "viewer@example.com", "viewer").await;
    let fields = format!("{}/fields", b.base());

    let mut ids = Vec::new();
    for (name, kind) in [
        ("Notes", "text"),
        ("Details", "long_text"),
        ("Points", "number"),
        ("Review date", "date"),
        ("Approved", "checkbox"),
        ("Spec", "link"),
    ] {
        let r = h
            .post(&fields, json!({"name": name, "kind": kind}), &owner)
            .await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
        ids.push(id(&r.body["field"]));
    }
    let r = h
        .post(
            &fields,
            json!({"name": "Stage", "kind": "dropdown", "default_value": "a",
                   "options": [{"id": "a", "label": "Alpha", "color": "green"}, {"id": "b", "label": "Beta zebra", "color": "blue"}]}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let stage = id(&r.body["field"]);
    // Bad definitions and viewers are refused.
    assert_eq!(
        h.post(&fields, json!({"name": "X", "kind": "formula"}), &owner)
            .await
            .code(),
        "invalid_field_kind"
    );
    assert_eq!(
        h.post(&fields, json!({"name": "Notes", "kind": "text"}), &owner)
            .await
            .code(),
        "field_name_taken"
    );
    assert_eq!(
        h.post(&fields, json!({"name": "C", "kind": "dropdown", "options": [{"id": "a", "label": "x", "color": "neon"}]}), &owner).await.code(),
        "invalid_option_color"
    );
    assert_eq!(
        h.post(&fields, json!({"name": "V", "kind": "text"}), &viewer)
            .await
            .status,
        StatusCode::FORBIDDEN
    );

    // New cards get the default value; values are validated per kind.
    let card = id(&add_card(&h, &owner, &b, &b.lists[0], "Pricing").await);
    let t = tile(&h, &b, &card, &owner).await;
    assert_eq!(t["fields"][&stage], "a", "default applied");
    let value = |f: &str| format!("{}/cards/{card}/fields/{f}", b.base());
    for (i, v) in [
        json!("quarterly"),
        json!("Longer notes"),
        json!("13"),
        json!("2027-03-01"),
        json!(true),
        json!("https://example.com/spec"),
    ]
    .into_iter()
    .enumerate()
    {
        let r = put(&h, &value(&ids[i]), json!({ "value": v }), &owner).await;
        assert_eq!(r.status, StatusCode::NO_CONTENT, "{}: {}", ids[i], r.body);
    }
    assert_eq!(
        put(&h, &value(&ids[2]), json!({"value": "many"}), &owner)
            .await
            .code(),
        "invalid_field_value"
    );
    assert_eq!(
        put(
            &h,
            &value(&ids[5]),
            json!({"value": "javascript:alert(1)"}),
            &owner
        )
        .await
        .code(),
        "invalid_field_value"
    );
    assert_eq!(
        put(&h, &value(&stage), json!({"value": "zzz"}), &owner)
            .await
            .code(),
        "invalid_field_value"
    );
    assert_eq!(
        put(&h, &value(&stage), json!({"value": "b"}), &owner)
            .await
            .status,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        put(&h, &value(&ids[0]), json!({"value": "x"}), &viewer)
            .await
            .status,
        StatusCode::FORBIDDEN
    );

    let t = tile(&h, &b, &card, &owner).await;
    assert_eq!(t["fields"][&ids[2]], 13.0);
    assert_eq!(t["fields"][&ids[4]], true);
    let more = h
        .get(&format!("{}/cards/{card}/more", b.base()), &owner)
        .await;
    assert_eq!(more.body["fields"][&stage], "b");

    // History records the change with the readable value; search finds field text.
    let detail = h.get(&format!("{}/cards/{card}", b.base()), &owner).await;
    let acts = detail.body["extras"]["activity"].as_array().unwrap();
    assert!(acts
        .iter()
        .any(|a| a["kind"] == "field_changed" && a["data"]["value"] == "Beta zebra"));
    let found = h.get("/api/search?q=zebra", &owner).await;
    assert_eq!(found.body["results"]["cards"][0]["id"], card.as_str());
    let found = h.get("/api/search?q=quarterly", &owner).await;
    assert_eq!(found.body["results"]["cards"][0]["id"], card.as_str());

    // Reorder, rename, remove an option (its values are cleared).
    let order: Vec<&str> = std::iter::once(stage.as_str())
        .chain(ids.iter().map(String::as_str))
        .collect();
    let r = put(
        &h,
        &format!("{}/fields-order", b.base()),
        json!({ "ids": order }),
        &owner,
    )
    .await;
    assert_eq!(r.body["fields"][0]["id"], stage.as_str());
    let r = h
        .patch(
            &format!("{fields}/{stage}"),
            json!({"name": "Phase", "options": [{"id": "a", "label": "Alpha", "color": "green"}]}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert!(
        tile(&h, &b, &card, &owner).await["fields"]
            .get(&stage)
            .is_none(),
        "removed option cleared"
    );

    // Removing a field that cards use needs confirmation.
    let r = delete(&h, &format!("{fields}/{}", ids[0]), &owner).await;
    assert_eq!((r.status, r.code()), (StatusCode::CONFLICT, "field_in_use"));
    let r = delete(&h, &format!("{fields}/{}?confirm=true", ids[0]), &owner).await;
    assert_eq!(r.body["values_removed"], 1);

    // A card moved to another board leaves this board's values behind.
    let other = board_in(&h, &owner, &b.ws, &["Elsewhere"]).await;
    let r = h
        .post(
            &format!("{}/lists/{}/transfer", b.base(), b.lists[0]),
            json!({"to_board_id": other.board}),
            &owner,
        )
        .await;
    assert!(r.status.is_success(), "{}", r.body);
    let moved = tile(&h, &other, &card, &owner).await;
    assert!(
        moved.get("fields").is_none() || moved["fields"].as_object().unwrap().is_empty(),
        "{moved}"
    );
    h.t.cleanup().await;
}

// --------------------------------------------------------------- templates

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn templates_copy_what_they_should_and_stay_private() {
    let h = Harness::new().await;
    let (owner, owner_id) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo", "Done"]).await;
    let (mate, mate_id) = member(&h, &owner, &b, "mate@example.com", "member").await;
    let (viewer, _) = member(&h, &owner, &b, "viewer@example.com", "viewer").await;
    let tpl = format!("/api/workspaces/{}/templates", b.ws);

    // A rich source card.
    let card = id(&add_card(&h, &owner, &b, &b.lists[0], "Release checklist").await);
    let c = |p: &str| format!("{}/cards/{card}{p}", b.base());
    h.patch(
        &c(""),
        json!({"description": "Steps to ship", "expected_version": 1}),
        &owner,
    )
    .await;
    let label = h
        .post(
            &format!("{}/labels", b.base()),
            json!({"name": "Ops", "color": "purple"}),
            &owner,
        )
        .await;
    put(
        &h,
        &c(&format!("/labels/{}", id(&label.body["label"]))),
        json!({}),
        &owner,
    )
    .await;
    put(&h, &c(&format!("/assignees/{mate_id}")), json!({}), &owner).await;
    put(
        &h,
        &format!("{}/cards/{card}/priority", b.base()),
        json!({"priority": 3}),
        &owner,
    )
    .await;
    let due = (OffsetDateTime::now_utc() + time::Duration::days(3))
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap();
    put(
        &h,
        &c("/dates"),
        json!({"start_at": null, "due_at": due, "due_complete": false, "reminder_minutes": null}),
        &owner,
    )
    .await;
    let cl = h
        .post(&c("/checklists"), json!({"title": "Steps"}), &owner)
        .await;
    h.post(
        &c(&format!("/checklists/{}/items", id(&cl.body))),
        json!({"text": "Tag the build"}),
        &owner,
    )
    .await;
    h.post(
        &c("/attachments"),
        json!({"url": "https://example.com/runbook", "name": "Runbook"}),
        &owner,
    )
    .await;
    let f = h
        .post(
            &format!("{}/fields", b.base()),
            json!({"name": "Points", "kind": "number"}),
            &owner,
        )
        .await;
    put(
        &h,
        &c(&format!("/fields/{}", id(&f.body["field"]))),
        json!({"value": 5}),
        &owner,
    )
    .await;

    // Saved as a personal template, then a shared one.
    let r = h
        .post(&tpl, json!({"name": "Release", "category": "Ops", "scope": "personal", "from_card": {"board_id": b.board, "card_id": card}}), &owner)
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let personal = id(&r.body["template"]);
    let r = h
        .post(&tpl, json!({"name": "Release (shared)", "category": "Ops", "scope": "workspace", "from_card": {"board_id": b.board, "card_id": card}}), &owner)
        .await;
    let shared = id(&r.body["template"]);
    assert_eq!(
        h.post(
            &tpl,
            json!({"name": "V", "kind": "card", "payload": {"title": "x"}}),
            &viewer
        )
        .await
        .status,
        StatusCode::FORBIDDEN
    );

    // Privacy: the teammate sees the shared one only, and can't change the owner's.
    let list = h.get(&tpl, &mate).await;
    let names: Vec<&str> = list.body["templates"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, vec!["Release (shared)"]);
    assert!(list.body["starters"].as_array().unwrap().len() >= 10);
    assert_eq!(
        h.patch(
            &format!("{tpl}/{personal}"),
            json!({"name": "Mine now"}),
            &mate
        )
        .await
        .status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        h.patch(
            &format!("{tpl}/{shared}"),
            json!({"name": "Mine now"}),
            &mate
        )
        .await
        .status,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        delete(&h, &format!("{tpl}/{personal}"), &mate).await.status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        h.post(
            &format!("{tpl}/{personal}/use"),
            json!({"board_id": b.board, "list_id": b.lists[1]}),
            &mate
        )
        .await
        .status,
        StatusCode::NOT_FOUND
    );

    // Use without options: description, label, priority, checklist, field — no people, dates or links.
    let r = h
        .post(
            &format!("{tpl}/{shared}/use"),
            json!({"board_id": b.board, "list_id": b.lists[1]}),
            &mate,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let plain = r.body["card_id"].as_str().unwrap().to_string();
    let t = tile(&h, &b, &plain, &owner).await;
    assert_eq!(t["priority"], 3);
    assert_eq!(t["labels"].as_array().unwrap().len(), 1);
    assert_eq!(t["checklist_total"], 1);
    assert!(
        t.get("assignees").is_none() && t.get("due_at").is_none() && t.get("attachments").is_none(),
        "{t}"
    );
    assert_eq!(
        t["fields"].as_object().unwrap().values().next().unwrap(),
        5.0
    );
    // With options: people (who can see the board), dates and links too.
    let r = h
        .post(
            &format!("{tpl}/{shared}/use"),
            json!({"board_id": b.board, "list_id": b.lists[1], "title": "Release 2",
            "options": {"assignees": true, "dates": true, "attachments": true}}),
            &mate,
        )
        .await;
    let full = tile(&h, &b, r.body["card_id"].as_str().unwrap(), &owner).await;
    assert_eq!(full["title"], "Release 2");
    assert_eq!(full["assignees"], json!([mate_id]));
    assert!(full["due_at"].is_string());
    assert_eq!(full["attachments"], 1);
    assert_eq!(
        h.post(
            &format!("{tpl}/{shared}/use"),
            json!({"board_id": b.board, "list_id": b.lists[1]}),
            &viewer
        )
        .await
        .status,
        StatusCode::FORBIDDEN
    );

    // Board templates: save a board, starters, duplicate and edit.
    let r = h.post(&tpl, json!({"name": "Our board", "scope": "workspace", "from_board": {"board_id": b.board, "with_cards": true}}), &owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let r = h
        .post(
            &format!("{tpl}/{}/use", id(&r.body["template"])),
            json!({"title": "Copy of our board"}),
            &mate,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let copy = Board {
        ws: b.ws.clone(),
        board: id(&r.body["board"]),
        lists: vec![],
    };
    let detail = h.get(&copy.base(), &mate).await;
    assert_eq!(detail.body["board"]["lists"].as_array().unwrap().len(), 2);
    assert!(detail.body["board"]["cards"].as_array().unwrap().len() >= 3);
    assert_eq!(detail.body["board"]["fields"][0]["name"], "Points");
    let r = h
        .post(
            &format!("{tpl}/starter-scrum/use"),
            json!({"title": "Sprint 12"}),
            &mate,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let r = h
        .post(
            &format!("{tpl}/starter-card-bug/duplicate"),
            json!({}),
            &mate,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let dup = id(&r.body["template"]);
    assert_eq!(r.body["template"]["scope"], "personal");
    assert_eq!(
        h.patch(
            &format!("{tpl}/{dup}"),
            json!({"name": "Our bug report", "scope": "workspace"}),
            &mate
        )
        .await
        .status,
        StatusCode::OK
    );
    // Owners and admins may tidy shared templates; members their own.
    assert_eq!(
        h.patch(
            &format!("{tpl}/{dup}"),
            json!({"category": "Quality"}),
            &owner
        )
        .await
        .status,
        StatusCode::OK
    );
    assert_eq!(
        delete(&h, &format!("{tpl}/{dup}"), &mate).await.status,
        StatusCode::NO_CONTENT
    );
    let _ = owner_id;
    h.t.cleanup().await;
}

// -------------------------------------------------------------- extensions

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn extensions_are_switched_per_board_and_blocked_per_workspace() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo", "Doing"]).await;
    let (mate, _) = member(&h, &owner, &b, "mate@example.com", "member").await;
    let a = id(&add_card(&h, &owner, &b, &b.lists[0], "Design").await);
    let c = id(&add_card(&h, &owner, &b, &b.lists[0], "Build").await);
    let ext = |e: &str| format!("{}/extensions/{e}", b.base());

    let cat = h.get("/api/extensions", &mate).await;
    assert_eq!(cat.body["extensions"].as_array().unwrap().len(), 8);
    // Off by default: their endpoints refuse.
    let vote = format!("{}/cards/{a}/vote", b.base());
    assert_eq!(
        put(&h, &vote, json!({}), &mate).await.code(),
        "extension_disabled"
    );
    // Only board managers switch them on.
    assert_eq!(
        h.patch(&ext("voting"), json!({"enabled": true}), &mate)
            .await
            .status,
        StatusCode::FORBIDDEN
    );
    for e in [
        "voting",
        "time-tracking",
        "dependencies",
        "wip-limits",
        "repeating-tasks",
        "calendar-export",
    ] {
        let r = h.patch(&ext(e), json!({"enabled": true}), &owner).await;
        assert_eq!(r.status, StatusCode::OK, "{e}: {}", r.body);
    }
    assert_eq!(
        h.patch(
            &ext("enhanced-calendar"),
            json!({"enabled": true, "settings": {"week_start": "friday"}}),
            &owner
        )
        .await
        .code(),
        "invalid_extension_setting"
    );
    let r = h
        .patch(
            &ext("enhanced-calendar"),
            json!({"enabled": true, "settings": {"week_start": "sunday"}}),
            &owner,
        )
        .await;
    assert_eq!(r.body["extension"]["values"]["week_start"], "sunday");

    assert_eq!(
        put(&h, &vote, json!({}), &mate).await.status,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        put(&h, &vote, json!({}), &owner).await.status,
        StatusCode::NO_CONTENT
    );
    assert_eq!(tile(&h, &b, &a, &owner).await["votes"], 2);
    let base = b.base();
    assert_eq!(
        put(
            &h,
            &format!("{base}/cards/{a}/estimate"),
            json!({"minutes": 120}),
            &mate
        )
        .await
        .status,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        h.post(
            &format!("{base}/cards/{a}/time"),
            json!({"minutes": 45, "note": "pairing"}),
            &mate
        )
        .await
        .status,
        StatusCode::CREATED
    );
    let t = tile(&h, &b, &a, &owner).await;
    assert_eq!(
        (t["estimate_minutes"].clone(), t["spent_minutes"].clone()),
        (json!(120), json!(45))
    );
    // Dependencies: blocked until the blocker is complete; no cycles.
    assert_eq!(
        put(
            &h,
            &format!("{base}/cards/{c}/blockers/{a}"),
            json!({}),
            &mate
        )
        .await
        .status,
        StatusCode::NO_CONTENT
    );
    assert_eq!(tile(&h, &b, &c, &owner).await["blockers"], 1);
    assert_eq!(
        put(
            &h,
            &format!("{base}/cards/{a}/blockers/{c}"),
            json!({}),
            &mate
        )
        .await
        .code(),
        "dependency_cycle"
    );
    put(
        &h,
        &format!("{base}/cards/{a}/dates"),
        json!({"start_at": null, "due_at": null, "due_complete": true, "reminder_minutes": null}),
        &mate,
    )
    .await;
    assert!(tile(&h, &b, &c, &owner).await.get("blockers").is_none());
    let more = h.get(&format!("{base}/cards/{c}/more"), &mate).await;
    assert_eq!(more.body["blocked_by"][0]["title"], "Design");
    // WIP limit on a list.
    assert_eq!(
        put(
            &h,
            &format!("{base}/lists/{}/wip", b.lists[0]),
            json!({"limit": 1}),
            &mate
        )
        .await
        .status,
        StatusCode::NO_CONTENT
    );
    let board = h.get(&base, &owner).await;
    assert_eq!(board.body["board"]["lists"][0]["wip_limit"], 1);
    assert!(board.body["board"]["extensions"]["voting"].is_object());
    // Calendar export: dated cards only, as a download.
    let due = (OffsetDateTime::now_utc() + time::Duration::days(1))
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap();
    put(
        &h,
        &format!("{base}/cards/{c}/dates"),
        json!({"start_at": null, "due_at": due, "due_complete": false, "reminder_minutes": null}),
        &owner,
    )
    .await;
    let ics = h.get(&format!("{base}/calendar.ics"), &mate).await;
    let text = ics.body.as_str().unwrap();
    assert!(
        text.starts_with("BEGIN:VCALENDAR")
            && text.contains("SUMMARY:Build")
            && !text.contains("SUMMARY:Design"),
        "{text}"
    );

    // Workspace block: off everywhere, and can't be turned on again.
    let block = format!("/api/workspaces/{}/extensions/voting", b.ws);
    assert_eq!(
        put(&h, &block, json!({"allowed": false}), &mate)
            .await
            .status,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        put(&h, &block, json!({"allowed": false}), &owner)
            .await
            .status,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        put(&h, &vote, json!({}), &mate).await.code(),
        "extension_disabled"
    );
    assert_eq!(
        h.patch(&ext("voting"), json!({"enabled": true}), &owner)
            .await
            .code(),
        "extension_blocked"
    );
    let ws_list = h
        .get(&format!("/api/workspaces/{}/extensions", b.ws), &owner)
        .await;
    let voting = ws_list.body["extensions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["id"] == "voting")
        .cloned()
        .unwrap();
    assert_eq!(voting["allowed"], false);
    h.t.cleanup().await;
}

// --------------------------------------------------------------- branding

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn workspace_branding_is_for_owners_and_admins() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let (mate, _) = member(&h, &owner, &b, "mate@example.com", "member").await;
    let (stranger, _) = h.user("stranger@example.com", Some(&owner)).await;
    let theme = format!("/api/workspaces/{}/theme", b.ws);
    assert_eq!(
        put(&h, &theme, json!({"theme": {"brand": "#0b5fff"}}), &mate)
            .await
            .status,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        put(&h, &theme, json!({"theme": {"brand": "blue"}}), &owner)
            .await
            .code(),
        "invalid_color"
    );
    let r = put(&h, &theme, json!({"theme": {"brand": "#FFE066", "accent": "#0b5fff", "nav": "brand", "icon": "NW", "default_background": "graphite"}}), &owner).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(
        r.body["theme"]["brand_on"], "#111111",
        "readable text on a light brand colour"
    );
    let list = h.get("/api/workspaces", &mate).await;
    assert_eq!(list.body["workspaces"][0]["theme"]["nav"], "brand");

    let logo = format!("/api/workspaces/{}/logo", b.ws);
    let png = b"\x89PNG\r\n\x1a\n0000IHDR".to_vec();
    let (s, ..) = h
        .raw(
            Method::PUT,
            &logo,
            b"<svg onload=alert(1)>".to_vec(),
            "image/svg+xml",
            &owner,
        )
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    let (s, ..) = h
        .raw(Method::PUT, &logo, png.clone(), "image/png", &mate)
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    let (s, ..) = h
        .raw(Method::PUT, &logo, png.clone(), "image/png", &owner)
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    let (s, headers, bytes) = h
        .raw(Method::GET, &logo, vec![], "application/json", &mate)
        .await;
    assert_eq!((s, bytes), (StatusCode::OK, png));
    assert_eq!(headers.get("content-type").unwrap(), "image/png");
    let (s, ..) = h
        .raw(Method::GET, &logo, vec![], "application/json", &stranger)
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    assert!(
        h.get("/api/workspaces", &mate).await.body["workspaces"][0]["logo_version"].is_number()
    );
    h.t.cleanup().await;
}

// -------------------------------------------------------------- automation

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn rules_run_once_with_conditions_variables_and_history() {
    let h = Harness::new().await;
    let (owner, owner_id) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo", "Done"]).await;
    let (mate, _) = member(&h, &owner, &b, "mate@example.com", "member").await;
    let label = id(&h
        .post(
            &format!("{}/labels", b.base()),
            json!({"name": "Shipped", "color": "green"}),
            &owner,
        )
        .await
        .body["label"]);
    let rule = automation(
        &h,
        &b,
        json!({
            "name": "Finish cards in Done",
            "kind": "rule",
            "trigger": {"type": "card_moved", "to_list_id": b.lists[1]},
            "conditions": {"op": "and", "items": [{"type": "keyword", "text": "launch"}]},
            "actions": [
                {"type": "complete", "done": true},
                {"type": "add_label", "label_id": label},
                {"type": "assign", "who": {"user": owner_id}},
                {"type": "comment", "text": "Closed {card.title} on {board.name} ({date})"}
            ]
        }),
        &mate,
    )
    .await;
    // Bad definitions are refused (no scripts, references must exist).
    let bad = h
        .post(
            &format!("{}/automations", b.base()),
            json!({"name": "x", "kind": "rule", "trigger": {"type": "card_moved"},
        "actions": [{"type": "run_script", "code": "rm -rf /"}]}),
            &mate,
        )
        .await;
    assert_eq!(bad.status, StatusCode::UNPROCESSABLE_ENTITY);
    let bad = h.post(&format!("{}/automations", b.base()), json!({"name": "x", "kind": "rule", "trigger": {"type": "card_moved", "to_list_id": Uuid::now_v7()},
        "actions": [{"type": "complete", "done": true}]}), &mate).await;
    assert_eq!(bad.code(), "unknown_list");

    let match_card = id(&add_card(&h, &owner, &b, &b.lists[0], "Launch page").await);
    let other = id(&add_card(&h, &owner, &b, &b.lists[0], "Unrelated").await);
    move_card(&h, &b, &match_card, &b.lists[1], &owner).await;
    move_card(&h, &b, &other, &b.lists[1], &owner).await;
    let report = tick(&h.state).await.unwrap();
    assert!(report.ran >= 2, "{report:?}");
    let t = tile(&h, &b, &match_card, &owner).await;
    assert_eq!(t["due_complete"], true);
    assert_eq!(t["labels"], json!([label]));
    assert_eq!(t["assignees"], json!([owner_id]));
    assert!(
        tile(&h, &b, &other, &owner)
            .await
            .get("due_complete")
            .is_none(),
        "conditions not met"
    );
    let detail = h
        .get(&format!("{}/cards/{match_card}", b.base()), &owner)
        .await;
    let comment = detail.body["extras"]["comments"][0]["body"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(
        comment.starts_with("Closed Launch page on Launch ("),
        "{comment}"
    );
    // History names the automation; the run is recorded once.
    let feed = h.get(&format!("{}/activity", b.base()), &owner).await;
    assert!(feed.body["entries"]
        .as_array()
        .unwrap()
        .iter()
        .any(|e| e["kind"] == "card_completed" && e["automation_name"] == "Finish cards in Done"));
    assert_eq!(tick(&h.state).await.unwrap().ran, 0, "nothing runs twice");
    let r = runs(&h, &b, &owner).await;
    assert_eq!(r.iter().filter(|x| x["status"] == "success").count(), 1);
    assert_eq!(r[0]["automation_name"], "Finish cards in Done");

    // Turned off: nothing more happens. Duplicates start off.
    put(
        &h,
        &format!("{}/automations/{rule}/enabled", b.base()),
        json!({"enabled": false}),
        &mate,
    )
    .await;
    let again = id(&add_card(&h, &owner, &b, &b.lists[0], "Launch blog").await);
    move_card(&h, &b, &again, &b.lists[1], &owner).await;
    tick(&h.state).await.unwrap();
    assert!(tile(&h, &b, &again, &owner)
        .await
        .get("due_complete")
        .is_none());
    let dup = h
        .post(
            &format!("{}/automations/{rule}/duplicate", b.base()),
            json!({}),
            &mate,
        )
        .await;
    assert_eq!(dup.body["automation"]["enabled"], false);
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn loops_stop_and_lost_permissions_turn_automations_off() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["A", "B"]).await;
    let (mate, mate_id) = member(&h, &owner, &b, "mate@example.com", "member").await;
    let ping = |to: &str, from: &str| {
        json!({"name": format!("{from} to {to}"), "kind": "rule",
        "trigger": {"type": "card_moved", "to_list_id": from}, "actions": [{"type": "move_card", "list_id": to}]})
    };
    automation(&h, &b, ping(&b.lists[0], &b.lists[1]), &owner).await;
    automation(&h, &b, ping(&b.lists[1], &b.lists[0]), &owner).await;
    let card = id(&add_card(&h, &owner, &b, &b.lists[0], "Ping pong").await);
    move_card(&h, &b, &card, &b.lists[1], &owner).await;
    tick(&h.state).await.unwrap();
    let r = runs(&h, &b, &owner).await;
    assert_eq!(
        r.iter().filter(|x| x["status"] == "success").count(),
        5,
        "five links, then stop"
    );
    assert!(r
        .iter()
        .any(|x| x["status"] == "skipped" && x["message"].as_str().unwrap().contains("loop")));
    assert_eq!(tick(&h.state).await.unwrap().ran, 0, "the chain ended");

    // An automation runs as its author; when they lose edit rights it stops.
    let rule = automation(
        &h,
        &b,
        json!({"name": "Mate's rule", "kind": "rule", "trigger": {"type": "card_created"},
        "actions": [{"type": "set_priority", "priority": 4}]}),
        &mate,
    )
    .await;
    let r = h
        .patch(
            &format!("/api/workspaces/{}/members/{mate_id}", b.ws),
            json!({"role": "viewer"}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let card = id(&add_card(&h, &owner, &b, &b.lists[0], "New").await);
    let report = tick(&h.state).await.unwrap();
    assert_eq!(report.disabled, 1, "{report:?}");
    assert!(
        tile(&h, &b, &card, &owner).await.get("priority").is_none(),
        "nothing changed"
    );
    let list = h.get(&format!("{}/automations", b.base()), &owner).await;
    let a = list.body["automations"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["id"] == rule.as_str())
        .cloned()
        .unwrap();
    assert_eq!(
        (a["enabled"].clone(), a["last_status"].clone()),
        (json!(false), json!("failed"))
    );
    // The viewer can't manage automations either.
    assert_eq!(
        put(
            &h,
            &format!("{}/automations/{rule}/enabled", b.base()),
            json!({"enabled": true}),
            &mate
        )
        .await
        .status,
        StatusCode::FORBIDDEN
    );
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn schedules_due_dates_buttons_and_tests() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo", "Done"]).await;
    let base = b.base();
    // Scheduled: a weekly report and a recurring task from a template.
    let sched = automation(&h, &b, json!({"name": "Monday tasks", "kind": "scheduled", "trigger": {"type": "schedule"},
        "schedule": {"freq": "weekly", "time": "09:00", "weekdays": [1], "tz": "Europe/Berlin"},
        "actions": [{"type": "create_card", "list_id": b.lists[0], "title": "Weekly review {date}", "template_id": "starter-card-meeting"},
                    {"type": "report", "to": "me"}]}), &owner).await;
    let bad_tz = h.post(&format!("{base}/automations"), json!({"name": "x", "kind": "scheduled", "trigger": {"type": "schedule"},
        "schedule": {"freq": "daily", "time": "09:00", "tz": "Mars/Olympus"}, "actions": [{"type": "report", "to": "me"}]}), &owner).await;
    assert_eq!(bad_tz.code(), "invalid_time_zone");
    let list = h.get(&format!("{base}/automations"), &owner).await;
    let next: OffsetDateTime = OffsetDateTime::parse(
        list.body["automations"][0]["next_run_at"].as_str().unwrap(),
        &time::format_description::well_known::Rfc3339,
    )
    .unwrap();
    assert!(next > OffsetDateTime::now_utc());
    let local = next.to_offset(
        time::UtcOffset::from_hms(
            if (4..=9).contains(&u8::from(next.month())) {
                2
            } else {
                1
            },
            0,
            0,
        )
        .unwrap(),
    );
    assert_eq!(
        (local.weekday(), local.hour()),
        (time::Weekday::Monday, 9),
        "09:00 Berlin time on Mondays"
    );
    owner_sql(
        &h,
        "update automations set next_run_at = now() - interval '1 minute' where id = $1",
        &sched,
    )
    .await;
    tick(&h.state).await.unwrap();
    let titles = titles_in(&h, &owner, &b, &b.lists[0]).await;
    assert_eq!(titles.len(), 1);
    assert!(titles[0].starts_with("Weekly review 20"), "{titles:?}");
    tick(&h.state).await.unwrap();
    assert_eq!(
        titles_in(&h, &owner, &b, &b.lists[0]).await.len(),
        1,
        "once per slot"
    );
    let notes = h.get("/api/notifications", &owner).await;
    assert!(
        notes.body["notifications"]
            .as_array()
            .unwrap()
            .iter()
            .any(|n| n["kind"] == "report"),
        "{}",
        notes.body
    );
    // A slot missed long ago is recorded, not run.
    owner_sql(
        &h,
        "update automations set next_run_at = now() - interval '3 days' where id = $1",
        &sched,
    )
    .await;
    tick(&h.state).await.unwrap();
    assert_eq!(titles_in(&h, &owner, &b, &b.lists[0]).await.len(), 1);
    assert!(runs(&h, &b, &owner)
        .await
        .iter()
        .any(|r| r["status"] == "missed"));

    // Due date: an hour after the due moment passes, once per card and due date.
    let due_rule = automation(&h, &b, json!({"name": "Overdue to Done", "kind": "due_date", "trigger": {"type": "due_date", "offset_minutes": 0},
        "conditions": {"op": "and", "items": [{"type": "completed", "value": false}]},
        "actions": [{"type": "move_card", "list_id": b.lists[1]}]}), &owner).await;
    tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
    let card = id(&add_card(&h, &owner, &b, &b.lists[0], "Pay invoice").await);
    let due = (OffsetDateTime::now_utc() - time::Duration::milliseconds(200))
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap();
    put(
        &h,
        &format!("{base}/cards/{card}/dates"),
        json!({"start_at": null, "due_at": due, "due_complete": false, "reminder_minutes": null}),
        &owner,
    )
    .await;
    tick(&h.state).await.unwrap();
    assert_eq!(
        tile(&h, &b, &card, &owner).await["list_id"],
        b.lists[1].as_str()
    );
    move_card(&h, &b, &card, &b.lists[0], &owner).await;
    tick(&h.state).await.unwrap();
    assert_eq!(
        tile(&h, &b, &card, &owner).await["list_id"],
        b.lists[0].as_str(),
        "not again for the same due date"
    );
    let _ = due_rule;

    // Buttons and dry runs.
    let button = automation(&h, &b, json!({"name": "Ship it", "kind": "card_button", "trigger": {"type": "button", "icon": "rocket"},
        "actions": [{"type": "set_priority", "priority": 4}, {"type": "move_card", "list_id": b.lists[1], "top": true}]}), &owner).await;
    let board = h.get(&base, &owner).await;
    assert_eq!(board.body["board"]["buttons"][0]["name"], "Ship it");
    let target = id(&add_card(&h, &owner, &b, &b.lists[0], "Feature").await);
    let test = h
        .post(
            &format!("{base}/automations/{button}/test"),
            json!({"card_id": target}),
            &owner,
        )
        .await;
    assert_eq!(test.body["outcome"]["status"], "test");
    assert_eq!(test.body["outcome"]["steps"].as_array().unwrap().len(), 2);
    assert!(
        tile(&h, &b, &target, &owner)
            .await
            .get("priority")
            .is_none(),
        "a test changes nothing"
    );
    assert_eq!(
        h.post(
            &format!("{base}/automations/{button}/run"),
            json!({}),
            &owner
        )
        .await
        .code(),
        "card_required"
    );
    let run = h
        .post(
            &format!("{base}/automations/{button}/run"),
            json!({"card_id": target}),
            &owner,
        )
        .await;
    assert_eq!(run.body["outcome"]["status"], "success", "{}", run.body);
    let t = tile(&h, &b, &target, &owner).await;
    assert_eq!(
        (t["priority"].clone(), t["list_id"].clone()),
        (json!(4), json!(b.lists[1]))
    );
    // Suggestions read the board.
    let s = h
        .get(&format!("{base}/automation-suggestions"), &owner)
        .await;
    assert!(
        s.body["suggestions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|x| x["key"].as_str().unwrap().starts_with("complete-")),
        "{}",
        s.body
    );
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_job_queue_claims_once_and_retries_within_limits() {
    let h = Harness::new().await;
    let (owner, owner_id) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let ws: Uuid = b.ws.parse().unwrap();
    for i in 0..30 {
        sqlx::query("insert into jobs (workspace_id, kind, payload, dedupe_key) values ($1, 'automation', '{}', $2)")
            .bind(ws)
            .bind(format!("test:{i}"))
            .execute(&h.t.owner)
            .await
            .unwrap();
    }
    // Two workers claiming at the same time never get the same job.
    let (a, c) = tokio::join!(h.t.db.claim_jobs("one", 20), h.t.db.claim_jobs("two", 20));
    let (a, c) = (a.unwrap(), c.unwrap());
    assert_eq!(a.len() + c.len(), 30);
    assert!(a.iter().all(|x| c.iter().all(|y| y.id != x.id)));
    // A retry goes back to the queue later; a duplicate key is ignored.
    let job = &a[0];
    h.t.db
        .finish_job(
            job.id,
            "retry",
            Some("db busy"),
            Some(OffsetDateTime::now_utc() + time::Duration::minutes(5)),
        )
        .await
        .unwrap();
    assert!(
        h.t.db.claim_jobs("one", 20).await.unwrap().is_empty(),
        "not before its time"
    );
    let (status, attempts): (String, i32) =
        sqlx::query_as("select status, attempts from jobs where id = $1")
            .bind(job.id)
            .fetch_one(&h.t.owner)
            .await
            .unwrap();
    assert_eq!((status.as_str(), attempts), ("pending", 1));
    let dup = sqlx::query("insert into jobs (workspace_id, kind, payload, dedupe_key) values ($1, 'automation', '{}', 'test:0') on conflict (dedupe_key) do nothing")
        .bind(ws)
        .execute(&h.t.owner)
        .await
        .unwrap();
    assert_eq!(dup.rows_affected(), 0);
    // A job that can't work fails without endless retries.
    for j in a.iter().skip(1).chain(c.iter()) {
        h.t.db.finish_job(j.id, "done", None, None).await.unwrap();
    }
    sqlx::query("update jobs set run_at = now(), payload = $2 where id = $1")
        .bind(job.id)
        .bind(sqlx::types::Json(
            json!({"automation_id": Uuid::now_v7(), "run_as": owner_id, "reason": "event"}),
        ))
        .execute(&h.t.owner)
        .await
        .unwrap();
    let report = tick(&h.state).await.unwrap();
    assert_eq!(report.ran + report.failed, 1, "{report:?}");
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn automations_and_new_data_never_cross_workspaces() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["Todo"]).await;
    let (stranger, _) = h.user("stranger@example.com", Some(&owner)).await;
    let other = board_with_lists(&h, &stranger, &["Theirs"]).await;
    let rule = automation(
        &h,
        &b,
        json!({"name": "Secret rule", "kind": "rule", "trigger": {"type": "card_created"},
        "actions": [{"type": "set_priority", "priority": 2}]}),
        &owner,
    )
    .await;
    let f = h
        .post(
            &format!("{}/fields", b.base()),
            json!({"name": "Budget", "kind": "number"}),
            &owner,
        )
        .await;
    let field = id(&f.body["field"]);
    // Another workspace's people see nothing and can't reference anything.
    for path in [
        format!("{}/automations", b.base()),
        format!("{}/automation-runs", b.base()),
        format!("{}/fields", b.base()),
        format!("{}/extensions", b.base()),
        format!("/api/workspaces/{}/templates", b.ws),
    ] {
        assert_eq!(
            h.get(&path, &stranger).await.status,
            StatusCode::NOT_FOUND,
            "{path}"
        );
    }
    assert_eq!(
        h.post(
            &format!("{}/automations/{rule}/run", b.base()),
            json!({}),
            &stranger
        )
        .await
        .status,
        StatusCode::NOT_FOUND
    );
    let steal = h
        .post(
            &format!("{}/automations", other.base()),
            json!({"name": "x", "kind": "rule", "trigger": {"type": "card_created"},
        "actions": [{"type": "move_card", "list_id": b.lists[0]}]}),
            &stranger,
        )
        .await;
    assert_eq!(steal.code(), "unknown_list");
    let steal = h
        .post(
            &format!("{}/automations", other.base()),
            json!({"name": "x", "kind": "rule", "trigger": {"type": "card_created"},
        "actions": [{"type": "set_field", "field_id": field, "value": 1}]}),
            &stranger,
        )
        .await;
    assert_eq!(steal.code(), "unknown_field");
    // Their own rule never fires for this workspace's changes.
    automation(
        &h,
        &other,
        json!({"name": "Theirs", "kind": "rule", "trigger": {"type": "card_created"},
        "actions": [{"type": "set_priority", "priority": 4}]}),
        &stranger,
    )
    .await;
    let card = id(&add_card(&h, &owner, &b, &b.lists[0], "Mine").await);
    tick(&h.state).await.unwrap();
    assert_eq!(tile(&h, &b, &card, &owner).await["priority"], 2);
    assert!(runs(&h, &other, &stranger).await.is_empty());
    h.t.cleanup().await;
}
