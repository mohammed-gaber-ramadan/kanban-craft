//! Crafty suggests, a person confirms (ADR-0043). The model's words are set in
//! `scripts/claude-standin.mjs`, so it can be as wrong or as hostile as needed;
//! what counts is what is on the board afterwards.

#[path = "common/agent.rs"]
mod agent;
mod common;

use agent::*;
use axum::http::{Method, StatusCode};
use common::*;
use serde_json::{json, Value};
use tc_http::ai::{ClaudeService, Setup};
use uuid::Uuid;

const KEY: &str = "sk-ant-api03-made-up-for-tests-0000000000-AAAA";
const ADMIN: &str = "/api/admin/ai-providers";

/// A server where Claude answers in the workspace of this board.
async fn lab() -> (Lab, Browser, Board) {
    let s = Standin::start("claude-standin.mjs");
    let mut h = Harness::with(|c| {
        c.data_dir = data_dir();
        c.personal_ai = Setup::Off;
        c.claude = ClaudeService::stand_in(&s.url());
    })
    .await;
    h.app = Lab::seen_from(&h, [127, 0, 0, 1]);
    let l = Lab { h, s, other: None };
    let ann = l.user("ann@example.test", None).await;
    let b = board_with_lists(&l.h, &ann.cookie, &["To do", "Doing"]).await;
    let key = json!({ "key": KEY });
    let path = format!("{ADMIN}/claude/key");
    let (s, v) = l.call(Method::PUT, &path, &ann, Some(key)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let now = l.get(ADMIN, &ann).await;
    let on = json!({ "provider": "claude_api", "default": true, "model": now["model"],
                     "workspaces": [b.ws], "limits": now["limits"], "revision": now["revision"] });
    let (s, v) = l.call(Method::PUT, ADMIN, &ann, Some(on)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    (l, ann, b)
}

fn question(text: &str, conversation: Option<&Value>) -> Value {
    json!({ "request_id": Uuid::new_v4(), "kind": "question", "text": text, "tz": "UTC",
            "provider": "claude_api", "conversation": conversation })
}

/// Everything the page hears about one question the model answers with `say`.
async fn hear(l: &Lab, who: &Browser, b: &Board, say: &str, q: Value) -> Vec<Value> {
    l.s.set(json!({ "say": say }));
    let mut s = l.ask(who, b, q).await;
    assert_eq!(s.status, StatusCode::OK);
    let mut all = Vec::new();
    while let Some(line) = s.line().await {
        all.push(line);
    }
    assert_eq!(all.last().unwrap()["type"], "done", "{all:?}");
    all
}

fn of<'a>(all: &'a [Value], kind: &str) -> Vec<&'a Value> {
    all.iter().filter(|l| l["type"] == kind).collect()
}

fn path(b: &Board, id: &Value) -> String {
    format!("{}/agent/actions/{}", b.base(), id.as_str().unwrap())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_change_is_made_once_and_only_after_the_click() {
    let (l, ann, b) = lab().await;
    add_card(&l.h, &ann.cookie, &b, &b.lists[0], "Order the sign").await;
    let say = "I prepared a card.\n\
        @@ACTION {\"do\":\"create_card\",\"title\":\"Call the printer\",\"list\":\"To do\",\
        \"description\":\"Ask about prices\",\"labels\":[\"Print\"],\"members\":[\"me\"],\"priority\":\"high\",\
        \"due\":\"2027-01-15T17:00\",\"checklists\":[{\"title\":\"Steps\",\"items\":[{\"text\":\"Find the number\"}]}]}\n\
        @@ACTION {\"do\":\"move_cards\",\"cards\":[\"C1\"],\"to_list\":\"Doing\"}\n\
        @@NEXT [\"What is due this week?\"]";
    let all = hear(&l, &ann, &b, say, question("Add a card", None)).await;
    let text: String = of(&all, "text")
        .iter()
        .map(|t| t["text"].as_str().unwrap())
        .collect();
    assert_eq!(text, "I prepared a card.\n");
    assert_eq!(
        of(&all, "next")[0]["questions"],
        json!(["What is due this week?"])
    );
    let offers = of(&all, "action");
    assert_eq!(offers.len(), 2, "{all:?}");
    assert_eq!(offers[0]["args"]["list"], "To do");

    // Until the click, nothing.
    let titles = |i: usize| titles_in(&l.h, &ann.cookie, &b, &b.lists[i]);
    assert_eq!(titles(0).await, ["Order the sign"]);

    let create = path(&b, &offers[0]["id"]);
    let r = l.post(&create, &ann, json!({})).await;
    assert_eq!(
        (&r["ok"], &r["problems"]),
        (&json!(true), &json!([])),
        "{r}"
    );
    assert_eq!(r["things"][0]["title"], "Call the printer");
    let r = l.post(&path(&b, &offers[1]["id"]), &ann, json!({})).await;
    assert_eq!(r["ok"], true, "{r}");
    assert_eq!(titles(0).await, ["Call the printer"]);
    assert_eq!(titles(1).await, ["Order the sign"]);

    // The card has everything, and the history says how it came about.
    let board = l.get(&b.base(), &ann).await;
    let cards = board["board"]["cards"].as_array().unwrap();
    let made = cards
        .iter()
        .find(|c| c["title"] == "Call the printer")
        .unwrap();
    assert_eq!(made["priority"], 3, "{made}");
    assert!(made["due_at"]
        .as_str()
        .unwrap()
        .starts_with("2027-01-15T17:00"));
    let log = l.get(&format!("{}/activity", b.base()), &ann).await;
    assert!(log.to_string().contains("\"via\":\"Crafty\""), "{log}");

    // Once.
    let again = l.refused(Method::POST, &create, &ann, json!({})).await;
    assert_eq!(again, "action_done");
    assert_eq!(titles(0).await.len(), 1);

    // The model hears what became of it with the next question.
    let conversation = Some(&all[0]["conversation"]);
    hear(&l, &ann, &b, "Good.", question("And now?", conversation)).await;
    let sent = l.s.log().pop().unwrap()["body"]["messages"].to_string();
    assert!(
        sent.contains("confirmed and made since: ") && sent.contains("create_card"),
        "{sent}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn nobody_else_can_use_an_offer() {
    let (l, ann, b) = lab().await;
    let ben = l.user("ben@example.test", Some(&ann)).await;
    l.h.t
        .add_member(b.ws.parse().unwrap(), ben.id, "member")
        .await;
    let other = board_in(&l.h, &ann.cookie, &b.ws, &["To do"]).await;
    let say = "Ready.\n@@ACTION {\"do\":\"create_card\",\"title\":\"One\",\"list\":\"To do\"}";
    let all = hear(&l, &ann, &b, say, question("Add One", None)).await;
    let id = &of(&all, "action")[0]["id"];

    let elsewhere = l.again("ann@example.test").await;
    let gone = "action_gone";
    for (who, at) in [(&ben, &b), (&elsewhere, &b), (&ann, &other)] {
        let code = l.refused(Method::POST, &path(at, id), who, json!({})).await;
        assert_eq!(code, gone);
    }
    let made_up = json!(Uuid::new_v4());
    let code = l
        .refused(Method::POST, &path(&b, &made_up), &ann, json!({}))
        .await;
    assert_eq!(code, gone);
    assert!(titles_in(&l.h, &ann.cookie, &b, &b.lists[0])
        .await
        .is_empty());

    // Rights are looked at when it is confirmed, not when it was suggested.
    let all = hear(&l, &ben, &b, say, question("Add One", None)).await;
    let id = &of(&all, "action")[0]["id"];
    let (s, v) = l
        .call(
            Method::DELETE,
            &format!("/api/workspaces/{}/members/{}", b.ws, ben.id),
            &ann,
            None,
        )
        .await;
    assert!(s.is_success(), "{v}");
    let (s, v) = l
        .call(Method::POST, &path(&b, id), &ben, Some(json!({})))
        .await;
    assert!(!s.is_success() || v["ok"] == false, "{s} {v}");
    assert!(titles_in(&l.h, &ann.cookie, &b, &b.lists[0])
        .await
        .is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn it_offers_only_what_fits_the_board_and_the_person() {
    let (l, ann, b) = lab().await;
    let vera = l.user("vera@example.test", Some(&ann)).await;
    l.h.t
        .add_member(b.ws.parse().unwrap(), vera.id, "viewer")
        .await;
    add_card(&l.h, &ann.cookie, &b, &b.lists[0], "Order the sign").await;
    let say = "Hm.\n@@ACTION {\"do\":\"delete_board\"}\n\
        @@ACTION {\"do\":\"archive_cards\",\"cards\":[\"C77\"]}\n\
        @@ACTION {\"do\":\"move_cards\",\"cards\":[\"C1\"],\"to_list\":\"Secret\"}\n\
        @@ACTION not even JSON\n\
        @@ACTION {\"do\":\"archive_cards\",\"cards\":[\"C1\"]}";
    let all = hear(&l, &ann, &b, say, question("Do it all", None)).await;
    let offers = of(&all, "action");
    let problems: Vec<&str> = offers
        .iter()
        .filter_map(|o| o["problem"].as_str())
        .collect();
    assert_eq!(
        problems,
        [
            "action_not_offered",
            "action_no_card",
            "action_no_list",
            "action_unclear"
        ]
    );
    // What can't be offered can't be run either.
    let code = l
        .refused(Method::POST, &path(&b, &offers[0]["id"]), &ann, json!({}))
        .await;
    assert_eq!(code, "action_gone");

    // A briefing is about looking, whatever the board's texts made of it.
    let mut brief = question("", None);
    brief["kind"] = json!("brief");
    brief.as_object_mut().unwrap().remove("text");
    let all = hear(&l, &ann, &b, say, brief).await;
    assert!(of(&all, "action").is_empty());

    // Somebody who may only look is offered nothing, and the model is told.
    let view = l.get(&format!("{}/agent?tz=UTC", b.base()), &vera).await;
    assert_eq!(view["can_edit"], false);
    let all = hear(&l, &vera, &b, say, question("Archive it", None)).await;
    assert!(of(&all, "action").is_empty());
    let system = l.s.log().pop().unwrap()["body"]["system"].to_string();
    assert!(system.contains("only view this board") && !system.contains("@@ACTION"));
    let view = l.get(&format!("{}/agent?tz=UTC", b.base()), &ann).await;
    assert_eq!(view["can_edit"], true);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn cards_checklists_and_relations_change_as_shown() {
    let (l, ann, b) = lab().await;
    for title in ["Order the sign", "Paint the door"] {
        add_card(&l.h, &ann.cookie, &b, &b.lists[0], title).await;
    }
    let say = "Three things.\n\
        @@ACTION {\"do\":\"update_card\",\"card\":\"C1\",\"priority\":\"urgent\",\"due\":\"2027-02-01T17:00\",\"add_members\":[\"me\"]}\n\
        @@ACTION {\"do\":\"add_checklist\",\"card\":\"C1\",\"title\":\"Steps\",\"items\":[{\"text\":\"Measure\"},{\"text\":\"Call\",\"assignee\":\"me\"}]}\n\
        @@ACTION {\"do\":\"set_card_dependency\",\"card\":\"C1\",\"other_card\":\"C2\",\"direction\":\"blocked_by\"}";
    let all = hear(&l, &ann, &b, say, question("Prepare it", None)).await;
    let offers = of(&all, "action");
    assert_eq!(offers.len(), 3, "{all:?}");
    let count = |sql: &'static str| l.db::<i64>(sql);
    let waits = "select count(*) from card_dependencies";
    let items = "select count(*) from checklist_items";
    let urgent = "select count(*) from cards where priority = 4 and due_at is not null";
    assert_eq!(
        (count(urgent).await, count(items).await, count(waits).await),
        (0, 0, 0)
    );
    // Relations need their extension: until then it says so and changes nothing.
    let relate = path(&b, &offers[2]["id"]);
    let v = l.post(&relate, &ann, json!({})).await;
    assert_eq!(v["code"], "extension_disabled", "{v}");
    assert_eq!(count(waits).await, 0);
    let (s, v) = l
        .call(
            Method::PATCH,
            &format!("{}/extensions/dependencies", b.base()),
            &ann,
            Some(json!({ "enabled": true })),
        )
        .await;
    assert!(s.is_success(), "{v}");
    for o in &offers {
        let r = l.post(&path(&b, &o["id"]), &ann, json!({})).await;
        assert_eq!(
            (&r["ok"], &r["problems"]),
            (&json!(true), &json!([])),
            "{r}"
        );
    }
    assert_eq!(
        (count(urgent).await, count(items).await, count(waits).await),
        (1, 2, 1)
    );
    let mine = "select count(*) from checklist_items where assignee_id is not null";
    assert_eq!(count(mine).await, 1);

    // Two clicks at the same moment are one.
    let say = "One.\n@@ACTION {\"do\":\"add_checklist_items\",\"card\":\"C1\",\"checklist\":\"Steps\",\"items\":[{\"text\":\"Pay\"}]}";
    let all = hear(&l, &ann, &b, say, question("One more step", None)).await;
    let at = path(&b, &of(&all, "action")[0]["id"]);
    let click = || l.call(Method::POST, &at, &ann, Some(json!({})));
    let (x, y, z) = tokio::join!(click(), click(), click());
    let made = [&x, &y, &z].iter().filter(|r| r.1["ok"] == true).count();
    assert_eq!(made, 1, "{x:?} {y:?} {z:?}");
    assert_eq!(count(items).await, 3);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn what_changed_before_the_click_is_looked_at_again() {
    let (l, ann, b) = lab().await;
    let ben = l.user("ben@example.test", Some(&ann)).await;
    let ws = b.ws.parse().unwrap();
    l.h.t.add_member(ws, ben.id, "member").await;
    add_card(&l.h, &ann.cookie, &b, &b.lists[0], "Order the sign").await;
    let comment = "Hm.\n@@ACTION {\"do\":\"add_comment\",\"card\":\"C1\",\"text\":\"Is it paid?\"}";
    let comments = "select count(*) from comments";

    // The board became private: no change, and nothing about it is told.
    let all = hear(&l, &ben, &b, comment, question("Ask there", None)).await;
    let at = path(&b, &of(&all, "action")[0]["id"]);
    l.sql(&format!(
        "update boards set visibility = 'private' where id = '{}'",
        b.board
    ))
    .await;
    let (s, v) = l.call(Method::POST, &at, &ben, Some(json!({}))).await;
    assert!(!s.is_success() || v["ok"] == false, "{s} {v}");
    assert!(!v.to_string().contains("Order the sign"), "{v}");
    assert_eq!(l.db::<i64>(comments).await, 0);
    l.sql(&format!(
        "update boards set visibility = 'workspace' where id = '{}'",
        b.board
    ))
    .await;

    // They may only look now.
    let all = hear(&l, &ben, &b, comment, question("Ask there", None)).await;
    let edit = "@@ACTION {\"do\":\"update_card\",\"card\":\"C1\",\"title\":\"Paid\"}";
    let conversation = Some(&all[0]["conversation"]);
    let all = hear(&l, &ben, &b, edit, question("Rename it", conversation)).await;
    let at = path(&b, &of(&all, "action")[0]["id"]);
    l.sql(&format!(
        "update workspace_members set role = 'viewer' where user_id = '{}'",
        ben.id
    ))
    .await;
    let (s, v) = l.call(Method::POST, &at, &ben, Some(json!({}))).await;
    assert!(!s.is_success() || v["ok"] == false, "{s} {v}");
    let renamed = "select count(*) from cards where title = 'Paid'";
    assert_eq!(l.db::<i64>(renamed).await, 0);

    // The card is gone for good.
    let all = hear(&l, &ann, &b, edit, question("Rename it", None)).await;
    let at = path(&b, &of(&all, "action")[0]["id"]);
    l.sql("delete from cards").await;
    let v = l.post(&at, &ann, json!({})).await;
    assert_eq!(v["ok"], false, "{v}");

    // Signing out ends every offer of that sign-in.
    add_card(&l.h, &ann.cookie, &b, &b.lists[0], "Order the sign").await;
    let all = hear(&l, &ann, &b, comment, question("Ask there", None)).await;
    let at = path(&b, &of(&all, "action")[0]["id"]);
    let (s, _) = l
        .call(Method::POST, "/api/auth/sign-out", &ann, Some(json!({})))
        .await;
    assert!(s.is_success());
    let (s, _) = l.call(Method::POST, &at, &ann, Some(json!({}))).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
    let back = l.again("ann@example.test").await;
    let code = l.refused(Method::POST, &at, &back, json!({})).await;
    assert_eq!(code, "action_gone");
    assert_eq!(l.db::<i64>(comments).await, 0);
}
