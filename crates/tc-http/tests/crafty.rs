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
