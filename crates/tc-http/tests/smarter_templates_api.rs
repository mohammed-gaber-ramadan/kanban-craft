//! Smarter Kanban, part 2 (v0.6.0) over HTTP: what a board template holds and
//! leaves out, boards made from it, and what a copied card takes along.

mod common;

use axum::http::{Method, StatusCode};
use common::*;
use serde_json::{json, Value};
use uuid::Uuid;

fn id(v: &Value) -> String {
    v["id"].as_str().unwrap().to_string()
}

async fn put(h: &Harness, path: &str, body: Value, cookie: &str) {
    let r = h.call(Method::PUT, path, Some(body), Some(cookie)).await;
    assert!(r.status.is_success(), "{path}: {} {}", r.status, r.body);
}

async fn post(h: &Harness, path: &str, body: Value, cookie: &str) -> Value {
    let r = h.post(path, body, cookie).await;
    assert!(r.status.is_success(), "{path}: {} {}", r.status, r.body);
    r.body
}

async fn upload(h: &Harness, b: &Board, card: &str, name: &str, cookie: &str) -> String {
    let (s, _, body) = h
        .raw(
            Method::POST,
            &format!("{}/cards/{card}/attachments/upload?name={name}", b.base()),
            b"\x89PNG\r\n\x1a\n\x01\x02\x03".to_vec(),
            "image/png",
            cookie,
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{}", String::from_utf8_lossy(&body));
    id(&serde_json::from_slice(&body).unwrap())
}

async fn describe(h: &Harness, b: &Board, card: &str, text: &str, cookie: &str) {
    let path = format!("{}/cards/{card}", b.base());
    let v = h.get(&path, cookie).await.body["card"]["version"].clone();
    let r = h
        .patch(
            &path,
            json!({"description": text, "expected_version": v}),
            cookie,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
}

async fn board(h: &Harness, ws: &str, board: &str, cookie: &str) -> Value {
    let r = h
        .get(&format!("/api/workspaces/{ws}/boards/{board}"), cookie)
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    r.body["board"].clone()
}

fn card_named<'a>(board: &'a Value, title: &str) -> &'a Value {
    board["cards"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["title"] == title)
        .unwrap_or_else(|| panic!("no card {title}"))
}

fn picture(b: &Board, card: &str, file: &str) -> String {
    format!("{}/cards/{card}/attachments/{file}/file", b.base())
}

struct Scene {
    h: Harness,
    owner: String,
    mate: String,
    mate_id: Uuid,
    b: Board,
    /// "Design", "Build" (waits for Design), "Old plan".
    cards: Vec<String>,
    file: String,
    dir: std::path::PathBuf,
}

/// A board with some of everything: two members, dates in the past, a file
/// shown in the description, a comment, a list limit, an extension, a rule.
async fn scene() -> Scene {
    let dir = std::env::temp_dir().join(format!("kanban-craft-templates-{}", Uuid::new_v4()));
    let h = Harness::in_dir(dir.clone()).await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["To do", "Doing", "Empty"]).await;
    let (mate, mate_id) = h.user("mate@example.com", Some(&owner)).await;
    h.t.add_member(b.ws.parse().unwrap(), mate_id, "member")
        .await;
    for ext in ["wip-limits", "dependencies"] {
        let r = h
            .patch(
                &format!("{}/extensions/{ext}", b.base()),
                json!({"enabled": true}),
                &owner,
            )
            .await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    }
    let mut cards = Vec::new();
    for (list, title) in [(0, "Design"), (1, "Build"), (1, "Old plan")] {
        cards.push(id(&add_card(&h, &owner, &b, &b.lists[list], title).await));
    }
    let c = |n: usize, rest: &str| format!("{}/cards/{}{rest}", b.base(), cards[n]);
    let file = upload(&h, &b, &cards[0], "sketch.png", &owner).await;
    describe(
        &h,
        &b,
        &cards[0],
        &format!(
            "Start here: ![sketch]({}) **bold**",
            picture(&b, &cards[0], &file)
        ),
        &owner,
    )
    .await;
    post(
        &h,
        &c(0, "/attachments"),
        json!({"name": "Brief", "url": "https://example.org/brief"}),
        &owner,
    )
    .await;
    post(
        &h,
        &c(0, "/comments"),
        json!({"body": "Only for this team"}),
        &owner,
    )
    .await;
    let list = post(&h, &c(0, "/checklists"), json!({"title": "Review"}), &owner).await;
    for text in ["Colours", "Fonts"] {
        let item = post(
            &h,
            &c(0, &format!("/checklists/{}/items", id(&list))),
            json!({ "text": text }),
            &owner,
        )
        .await;
        if text == "Colours" {
            h.patch(
                &c(0, &format!("/checklist-items/{}", id(&item))),
                json!({"done": true, "assignee_id": mate_id, "due_at": "2020-01-01T10:00:00Z"}),
                &owner,
            )
            .await;
        }
    }
    let label = post(
        &h,
        &format!("{}/labels", b.base()),
        json!({"name": "Studio", "color": "purple"}),
        &owner,
    )
    .await;
    put(
        &h,
        &c(0, &format!("/labels/{}", id(&label["label"]))),
        json!({}),
        &owner,
    )
    .await;
    let field = post(
        &h,
        &format!("{}/fields", b.base()),
        json!({"name": "Points", "kind": "number"}),
        &owner,
    )
    .await;
    put(
        &h,
        &c(0, &format!("/fields/{}", id(&field["field"]))),
        json!({"value": 5}),
        &owner,
    )
    .await;
    put(&h, &c(0, "/priority"), json!({"priority": 3}), &owner).await;
    put(
        &h,
        &c(0, &format!("/assignees/{mate_id}")),
        json!({}),
        &owner,
    )
    .await;
    put(
        &h,
        &c(0, "/dates"),
        json!({"start_at": "2020-01-01T09:00:00Z", "due_at": "2020-01-03T09:00:00Z", "due_complete": false, "reminder_minutes": 60}),
        &owner,
    )
    .await;
    put(
        &h,
        &c(1, "/dates"),
        json!({"due_at": "2020-01-11T09:00:00Z", "due_complete": false}),
        &owner,
    )
    .await;
    put(
        &h,
        &c(1, &format!("/blockers/{}", cards[0])),
        json!({}),
        &owner,
    )
    .await;
    post(
        &h,
        &c(1, "/links"),
        json!({"kind": "duplicate_of", "card_id": cards[2]}),
        &owner,
    )
    .await;
    post(
        &h,
        &c(0, "/links"),
        json!({"kind": "related", "card_id": cards[2]}),
        &owner,
    )
    .await;
    put(
        &h,
        &format!("{}/lists/{}/wip", b.base(), b.lists[1]),
        json!({"limit": 2}),
        &owner,
    )
    .await;
    Scene {
        h,
        owner,
        mate,
        mate_id,
        b,
        cards,
        file,
        dir,
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_board_template_holds_what_was_chosen_and_nothing_else() {
    let s = scene().await;
    let (h, b) = (&s.h, &s.b);
    let tpl = format!("/api/workspaces/{}/templates", b.ws);
    let save = |name: &'static str, from: Value| {
        let tpl = tpl.clone();
        let owner = s.owner.clone();
        async move {
            post(
                h,
                &tpl,
                json!({"name": name, "category": "Design", "scope": "workspace", "from_board": from}),
                &owner,
            )
            .await["template"]
                .clone()
        }
    };

    // Structure only, and structure with cards: never people, dates or files.
    let plain = save("Plain", json!({"board_id": b.board})).await;
    assert_eq!(
        plain["payload"]["lists"],
        json!([{"title": "To do", "cards": []}, {"title": "Doing", "cards": [], "wip_limit": 2}, {"title": "Empty", "cards": []}])
    );
    assert_eq!(plain["payload"]["fields"][0]["name"], "Points");
    let usual = save("Usual", json!({"board_id": b.board, "with_cards": true})).await;
    let first = &usual["payload"]["lists"][0]["cards"][0];
    assert_eq!(first["title"], "Design");
    assert_eq!(first["description"], "Start here: sketch **bold**");
    assert_eq!(first["priority"], 3);
    assert_eq!(
        first["checklists"],
        json!([{"title": "Review", "items": ["Colours", "Fonts"]}])
    );
    for empty in ["assignees", "links", "files"] {
        assert_eq!(first[empty], json!([]), "{empty}");
    }
    assert_eq!(first["due_offset_days"], Value::Null);
    let text = usual.to_string();
    for never in [
        "Only for this team",
        "mate@example.com",
        &s.mate_id.to_string(),
        &s.file,
        "example.org",
    ] {
        assert!(!text.contains(never), "{never} is in the template");
    }
    // Cards are numbered through the lists: Design 0, Build 1, Old plan 2.
    assert_eq!(
        usual["payload"]["relations"],
        json!([
            {"kind": "related", "card": 0, "other": 2},
            {"kind": "blocked_by", "card": 1, "other": 0},
            {"kind": "duplicate_of", "card": 1, "other": 2},
        ])
    );

    // Customized: only what was ticked.
    let bare = save(
        "Bare",
        json!({"board_id": b.board, "include": {"cards": true, "descriptions": false, "checklists": false,
            "labels": false, "priorities": false, "fields": false, "field_values": true, "appearance": false,
            "settings": false, "relations": false}}),
    )
    .await;
    assert_eq!(
        bare["payload"]["lists"][0]["cards"][0],
        json!({"title": "Design", "description": "", "priority": 0, "labels": [], "checklists": [], "fields": [],
            "estimate_minutes": null, "assignees": [], "start_offset_days": null, "due_offset_days": null, "links": [], "files": []})
    );
    for (key, empty) in [
        ("labels", json!([])),
        ("fields", json!([])),
        ("background", json!("")),
        ("relations", Value::Null),
        ("extensions", Value::Null),
    ] {
        assert_eq!(bare["payload"][key], empty, "{key}");
    }

    // The gallery's view shows enough to picture the board, without its content.
    let r = h.get(&format!("{tpl}?view=preview"), &s.mate).await;
    let shown = r.body["templates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["name"] == "Usual")
        .unwrap()
        .clone();
    assert_eq!(shown["payload"], json!({}));
    let p = &shown["preview"];
    assert_eq!(
        p["lists"],
        json!([{"title": "To do", "cards": 1, "titles": ["Design"]},
            {"title": "Doing", "cards": 2, "titles": ["Build", "Old plan"]}, {"title": "Empty", "cards": 0, "titles": []}])
    );
    assert_eq!(
        (&p["cards"], &p["items"], &p["relations"]),
        (&json!(3), &json!(2), &json!(3))
    );
    assert_eq!(
        (&p["assignees"], &p["dates"], &p["attachments"]),
        (&json!(false), &json!(false), &json!(false))
    );
    assert!(r.body["starters"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|t| t["kind"] == "board")
        .all(|t| t["preview"]["lists"].as_array().unwrap().len() > 1));

    // A template is a snapshot: the board may change or go away.
    h.patch(
        &format!("{}/lists/{}", b.base(), b.lists[0]),
        json!({"title": "Renamed", "expected_version": 1}),
        &s.owner,
    )
    .await;
    let r = h.get(&tpl, &s.owner).await;
    assert!(!r.body.to_string().contains("Renamed"));

    // Relations to cards that aren't in the template are refused.
    let r = h
        .post(
            &tpl,
            json!({"name": "Odd", "kind": "board", "payload": {"lists": [{"title": "A", "cards": [{"title": "x"}]}],
                "relations": [{"kind": "blocked_by", "card": 0, "other": 7}]}}),
            &s.owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_board_from_a_template_stands_on_its_own() {
    let s = scene().await;
    let (h, b) = (&s.h, &s.b);
    let tpl = format!("/api/workspaces/{}/templates", b.ws);
    let before = notices(h, &s.mate).await;
    let t = post(
        h,
        &tpl,
        json!({"name": "Everything", "scope": "workspace", "from_board": {"board_id": b.board,
            "include": {"cards": true, "assignees": true, "dates": true, "attachments": true}}}),
        &s.owner,
    )
    .await["template"]
        .clone();
    let using = format!("{tpl}/{}/use", id(&t));
    let all = json!({"assignees": true, "dates": true, "attachments": true, "timezone": "UTC"});
    let r = post(
        h,
        &using,
        json!({"title": "Next project", "options": all}),
        &s.owner,
    )
    .await;
    assert_eq!(
        r["skipped"],
        json!({"members": 0, "files": 0, "relations": 0, "extensions": []})
    );
    let made = id(&r["board"]);
    let new = board(h, &b.ws, &made, &s.owner).await;
    let titles = |v: &Value| {
        v["lists"]
            .as_array()
            .unwrap()
            .iter()
            .map(|l| l["title"].as_str().unwrap().to_string())
            .collect::<Vec<_>>()
    };
    assert_eq!(titles(&new), ["To do", "Doing", "Empty"]);
    assert_eq!(new["lists"][1]["wip_limit"], 2);
    let design = card_named(&new, "Design").clone();
    assert!(!s.cards.contains(&id(&design)));
    assert_eq!(design["assignees"], json!([s.mate_id]));
    assert_eq!(design["priority"], 3);
    assert_eq!(design["checklist_total"], 2);
    assert!(design.get("checklist_done").is_none_or(|n| n == 0));
    assert!(design.get("comments").is_none(), "{design}");
    // The first date is today, the rest keep their distance: 2 and 10 days.
    let today = time::OffsetDateTime::now_utc().date();
    let day = |v: &Value| {
        let t = time::OffsetDateTime::parse(
            v.as_str().unwrap(),
            &time::format_description::well_known::Rfc3339,
        )
        .unwrap();
        (t.date() - today).whole_days()
    };
    assert_eq!(day(&design["start_at"]), 0);
    assert_eq!(day(&design["due_at"]), 2);
    assert_eq!(day(&card_named(&new, "Build")["due_at"]), 10);
    // Relations point at the new cards only.
    let build = id(card_named(&new, "Build"));
    let base = format!("/api/workspaces/{}/boards/{made}", b.ws);
    let more = h
        .get(&format!("{base}/cards/{build}/more"), &s.owner)
        .await
        .body;
    assert_eq!(more["blocked_by"][0]["id"], design["id"], "{more}");
    assert_eq!(more["duplicate_of"]["board_id"], json!(made));
    // Its own files, also in the description; the originals can go.
    let r = h
        .get(&format!("{base}/cards/{}", id(&design)), &s.owner)
        .await
        .body;
    let file = r["extras"]["attachments"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["kind"] == "file")
        .unwrap()
        .clone();
    assert_ne!(id(&file), s.file);
    let at = format!(
        "{base}/cards/{}/attachments/{}/file",
        id(&design),
        id(&file)
    );
    assert_eq!(
        r["card"]["description"],
        format!("Start here: ![sketch]({at}) **bold**")
    );
    let gone = h
        .call(
            Method::DELETE,
            &format!("{}/cards/{}/attachments/{}", b.base(), s.cards[0], s.file),
            None,
            Some(&s.owner),
        )
        .await;
    assert!(gone.status.is_success());
    let (status, _, bytes) = h
        .raw(Method::GET, &at, Vec::new(), "text/plain", &s.owner)
        .await;
    assert_eq!((status, bytes.len()), (StatusCode::OK, 11));
    // Nobody is told about a whole board of assignments.
    assert_eq!(notices(h, &s.mate).await, before);

    // Now the file is gone, the new board is private and an administrator has
    // turned an extension off: the board is made, and says what is missing.
    put(
        h,
        &format!("/api/workspaces/{}/extensions/dependencies", b.ws),
        json!({"allowed": false}),
        &s.owner,
    )
    .await;
    let r = post(
        h,
        &using,
        json!({"title": "Secret project", "private": true, "options": all}),
        &s.owner,
    )
    .await;
    assert_eq!(
        r["skipped"],
        json!({"members": 1, "files": 1, "relations": 1, "extensions": ["Dependencies and blockers"]})
    );
    let secret = board(h, &b.ws, &id(&r["board"]), &s.owner).await;
    assert!(card_named(&secret, "Design").get("assignees").is_none());

    // Without cards, without people, dates and files.
    let r = post(
        h,
        &using,
        json!({"title": "Empty start", "with_cards": false}),
        &s.mate,
    )
    .await;
    let empty = board(h, &b.ws, &id(&r["board"]), &s.mate).await;
    assert_eq!(empty["cards"], json!([]));
    assert_eq!(empty["lists"].as_array().unwrap().len(), 3);
    let r = post(
        h,
        &using,
        json!({"title": "Clean", "options": {"dates": false, "attachments": false}}),
        &s.owner,
    )
    .await;
    let clean = board(h, &b.ws, &id(&r["board"]), &s.owner).await;
    let card = card_named(&clean, "Design");
    for none in ["assignees", "due_at", "attachments"] {
        assert!(card.get(none).is_none(), "{none}: {card}");
    }
}

async fn notices(h: &Harness, cookie: &str) -> usize {
    h.get("/api/notifications", cookie).await.body["notifications"]
        .as_array()
        .unwrap()
        .len()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_copied_card_takes_along_what_was_asked() {
    let s = scene().await;
    let (h, b) = (&s.h, &s.b);
    let (viewer, viewer_id) = h.user("viewer@example.com", Some(&s.owner)).await;
    h.t.add_member(b.ws.parse().unwrap(), viewer_id, "viewer")
        .await;
    let path = format!("{}/cards/{}/duplicate", b.base(), s.cards[0]);
    let r = h
        .post(
            &path,
            json!({"to_list_id": b.lists[0], "title": "x"}),
            &viewer,
        )
        .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    let before = notices(h, &s.mate).await;

    // Usually: the content, but not who, when and with which files.
    let r = post(
        h,
        &path,
        json!({"to_list_id": b.lists[2], "title": "Second design"}),
        &s.owner,
    )
    .await;
    let now = board(h, &b.ws, &b.board, &s.owner).await;
    let copy = card_named(&now, "Second design");
    assert_eq!(copy["id"], r["card"]["id"]);
    assert_eq!(copy["priority"], 3);
    assert_eq!(copy["labels"].as_array().unwrap().len(), 1);
    assert_eq!(copy["fields"], card_named(&now, "Design")["fields"]);
    assert_eq!(copy["checklist_total"], 2);
    for none in [
        "assignees",
        "due_at",
        "attachments",
        "comments",
        "checklist_done",
        "checklist_due_at",
    ] {
        assert!(copy.get(none).is_none_or(|v| v == 0), "{none}: {copy}");
    }
    assert_eq!(notices(h, &s.mate).await, before);

    // Nothing but the title.
    let none = json!({"description": false, "labels": false, "priority": false, "checklists": false, "fields": false});
    let r = post(
        h,
        &path,
        json!({"to_list_id": b.lists[0], "title": "Bare", "parts": none}),
        &s.owner,
    )
    .await;
    let bare = h
        .get(&format!("{}/cards/{}", b.base(), id(&r["card"])), &s.owner)
        .await
        .body;
    assert_eq!(bare["card"]["description"], "");
    assert_eq!(bare["extras"]["checklists"], json!([]));

    // Everything: independent of the original, without repeating old news.
    let all = json!({"progress": true, "assignees": true, "dates": true, "attachments": true, "relations": true});
    let r = post(
        h,
        &path,
        json!({"to_list_id": b.lists[0], "title": "Twin", "parts": all}),
        &s.owner,
    )
    .await;
    assert_eq!(r["left_behind"], json!({"members": 0, "files": 0}));
    let twin = id(&r["card"]);
    let d = h
        .get(&format!("{}/cards/{twin}", b.base()), &s.owner)
        .await
        .body;
    let x = &d["extras"];
    let items = x["checklists"][0]["items"].as_array().unwrap();
    assert_eq!(items[0]["done"], true);
    assert_eq!(items[0]["due_at"], Value::Null, "its deadline had passed");
    assert_eq!(x["dates"]["due_at"], "2020-01-03T09:00:00Z");
    assert_eq!(
        x["dates"]["reminder_minutes"],
        Value::Null,
        "that reminder was sent"
    );
    assert_eq!(x["attachments"].as_array().unwrap().len(), 2);
    assert_eq!(x["comments"], json!([]));
    assert!(!d["card"]["description"].as_str().unwrap().contains(&s.file));
    assert!(d["card"]["description"].as_str().unwrap().contains(&twin));
    let more = h
        .get(&format!("{}/cards/{twin}/more", b.base()), &s.owner)
        .await
        .body;
    assert_eq!(more["related"][0]["id"], json!(s.cards[2]));
    assert_eq!(more["blocking"], json!([]), "the copy holds nobody up");
    // Its member hears of it once.
    assert_eq!(notices(h, &s.mate).await, before + 1);
    // The copy of a waiting card waits for the same card.
    let r = post(
        h,
        &format!("{}/cards/{}/duplicate", b.base(), s.cards[1]),
        json!({"to_list_id": b.lists[1], "title": "Build 2", "parts": {"relations": true}}),
        &s.owner,
    )
    .await;
    let more = h
        .get(
            &format!("{}/cards/{}/more", b.base(), id(&r["card"])),
            &s.owner,
        )
        .await
        .body;
    assert_eq!(more["blocked_by"][0]["id"], json!(s.cards[0]));
    assert_eq!(more["duplicate_of"], Value::Null);

    // A reminder still to come is kept.
    put(
        h,
        &format!("{}/cards/{}/dates", b.base(), s.cards[2]),
        json!({"due_at": "2090-01-03T09:00:00Z", "due_complete": true, "reminder_minutes": 60}),
        &s.owner,
    )
    .await;
    let r = post(
        h,
        &format!("{}/cards/{}/duplicate", b.base(), s.cards[2]),
        json!({"to_list_id": b.lists[1], "title": "New plan", "parts": {"dates": true}}),
        &s.owner,
    )
    .await;
    let x = h
        .get(&format!("{}/cards/{}", b.base(), id(&r["card"])), &s.owner)
        .await
        .body["extras"]
        .clone();
    assert_eq!(
        (&x["dates"]["reminder_minutes"], &x["dates"]["due_complete"]),
        (&json!(60), &json!(false))
    );
}

impl Drop for Scene {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}
