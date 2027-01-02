//! How long it takes to look across boards (ADR-0046), and how much of it goes
//! to an AI service. Ignored by default; run with
//!
//!   cargo test --release -p tc-http --test perf_across -- --ignored --nocapture
//!
//! Three made-up installations, small, medium and large, one person who is in
//! every workspace; in-process API times (router + PostgreSQL, no network) and a
//! stand-in for Claude on this computer, so nothing here says how long a real
//! model takes. Results are written to bench/results/across.json. These are
//! single-machine measurements, not validated targets.

#[path = "common/agent.rs"]
mod agent;
mod common;

use agent::*;
use axum::http::{Method, StatusCode};
use common::*;
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use tc_http::ai::{ClaudeService, Setup};
use uuid::Uuid;

const ADMIN: &str = "/api/admin/ai-providers";

fn ms(d: Duration) -> f64 {
    (d.as_secs_f64() * 100_000.0).round() / 100.0
}

/// Asks the same thing several times: how long, and how big.
async fn timed(l: &Lab, who: &Browser, name: &str, path: &str, body: Value) -> (Value, Value) {
    let (mut samples, mut last) = (Vec::new(), Value::Null);
    for i in 0..20 {
        let start = Instant::now();
        let (s, v) = l.call(Method::POST, path, who, Some(body.clone())).await;
        // The first two fill the caches of the database.
        if i >= 2 {
            samples.push(start.elapsed());
        }
        assert_eq!(s, StatusCode::OK, "{v}");
        last = v;
    }
    samples.sort();
    let at = |p: f64| ms(samples[((samples.len() as f64 - 1.0) * p).round() as usize]);
    let out = json!({ "samples": samples.len(), "p50_ms": at(0.5), "p95_ms": at(0.95), "max_ms": at(1.0),
                      "answer_bytes": last.to_string().len() });
    println!("  {name}: {out}");
    (out, last)
}

async fn measure(name: &str, spaces: i32, boards: i32, cards: i32) -> Value {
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
    let mona = l.user("mona@example.test", Some(&ann)).await;
    l.sql(&format!(
        "create function pg_temp.who(m text) returns uuid language sql as
             $$ select id from users where email = m || '@example.test' $$;
         insert into workspaces (id, name, created_by)
             select gen_random_uuid(), 'Space ' || s, pg_temp.who('ann') from generate_series(1, {spaces}) s;
         insert into workspace_members (workspace_id, user_id, role)
             select w.id, pg_temp.who(x.who), x.role from workspaces w,
                    (values ('ann', 'owner'), ('mona', 'member')) x(who, role)
             on conflict do nothing;
         insert into boards (id, workspace_id, title, created_by, visibility)
             select gen_random_uuid(), w.id, w.name || ' board ' || b, w.created_by, 'workspace'
             from workspaces w, generate_series(1, {boards}) b;
         insert into lists (id, workspace_id, board_id, title, position, created_by)
             select gen_random_uuid(), b.workspace_id, b.id, t, 'a' || n, b.created_by
             from boards b, unnest(array['To do', 'Doing', 'Done']) with ordinality x(t, n);
         insert into cards (id, workspace_id, board_id, list_id, title, position, created_by, priority,
                            due_at, due_complete, estimate_minutes, description, updated_at)
             select gen_random_uuid(), b.workspace_id, b.id, l.id, 'Task ' || g || ' for ' || b.title || ' with a title of usual length',
                    'a' || lpad(g::text, 5, '0') || '1', b.created_by, g % 5,
                    case when g % 4 > 0 then now() + make_interval(days => (g * 7) % 90 - 8) end,
                    g % 5 = 0, case when g % 3 = 0 then 60 * (1 + g % 8) end, repeat('What has to be ready. ', 5),
                    now() - make_interval(days => g % 30)
             from boards b cross join generate_series(1, {cards}) g
                  join lists l on l.board_id = b.id and l.title = case when g % 5 = 0 then 'Done' when g % 2 = 0 then 'Doing' else 'To do' end;
         create temp table n on commit drop as
             select id, workspace_id, board_id, row_number() over (partition by board_id order by position) as n from cards;
         insert into card_assignees (card_id, user_id, workspace_id, assigned_by)
             select n.id, pg_temp.who(case when n.n % 5 < 2 then 'mona' else 'ann' end), n.workspace_id, pg_temp.who('ann')
             from n where n.n % 7 > 0;
         insert into card_dependencies (card_id, blocker_id, workspace_id)
             select a.id, b.id, a.workspace_id from n a join n b on b.board_id = a.board_id and b.n = a.n + 3 where a.n % 8 = 0;
         insert into checklists (id, workspace_id, card_id, title, position)
             select gen_random_uuid(), workspace_id, id, 'Steps', 'a1' from n where n.n % 4 = 0;
         insert into checklist_items (id, workspace_id, checklist_id, card_id, text, position, assignee_id, due_at)
             select gen_random_uuid(), c.workspace_id, c.id, c.card_id, 'Step ' || g, 'a' || g,
                    case when g = 1 then pg_temp.who('mona') end, now() + make_interval(days => g * 3)
             from checklists c, generate_series(1, 4) g;
         insert into time_entries (id, card_id, workspace_id, user_id, minutes)
             select gen_random_uuid(), n.id, n.workspace_id, pg_temp.who('mona'), 45 from n where n.n % 6 = 0;
         insert into activities (id, workspace_id, board_id, card_id, actor_id, kind, data, created_at)
             select gen_random_uuid(), n.workspace_id, n.board_id, n.id, pg_temp.who(case when n.n % 2 = 0 then 'mona' else 'ann' end),
                    k, '{{\"list\": \"To do\"}}', now() - make_interval(days => (n.n % 40)::int, hours => 2)
             from n, unnest(array['card_created', 'card_updated', 'card_completed']) k where k <> 'card_completed' or n.n % 5 = 0;"
    ))
    .await;
    sqlx::raw_sql("analyze")
        .execute(&l.h.t.owner)
        .await
        .unwrap();

    // Claude is on for every workspace.
    let key = json!({ "key": "sk-ant-api03-made-up-for-tests-0000000000-AAAA" });
    let path = format!("{ADMIN}/claude/key");
    let (s, v) = l.call(Method::PUT, &path, &ann, Some(key)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let now = l.get(ADMIN, &ann).await;
    let all: Vec<&Value> = now["workspaces"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| &w["id"])
        .collect();
    let on = json!({ "provider": "claude_api", "default": true, "model": now["model"],
                     "workspaces": all, "limits": now["limits"], "revision": now["revision"] });
    let (s, v) = l.call(Method::PUT, ADMIN, &ann, Some(on)).await;
    assert_eq!(s, StatusCode::OK, "{v}");

    println!("{name}: {spaces} workspaces, {boards} boards each, {cards} cards each");
    let everything = json!({ "tz": "Europe/Berlin", "scope": {} });
    let mine = json!({ "tz": "Europe/Berlin", "scope": { "mine": true } });
    let (home, got) = timed(&l, &mona, "Home", "/api/me/overview", everything.clone()).await;
    let (work, _) = timed(&l, &mona, "My work", "/api/me/overview", mine).await;
    let facts = &got["facts"];
    assert_eq!(facts["boards"], spaces * boards);
    assert_eq!(
        facts["open"].as_i64().unwrap() + facts["done"].as_i64().unwrap(),
        i64::from(spaces * boards * cards)
    );
    let (look, seen) = timed(
        &l,
        &mona,
        "before a question",
        "/api/me/agent/look",
        everything,
    )
    .await;

    // One whole question, up to the last word of the (made-up, instant) answer.
    let me = &l.get("/api/me", &mona).await["user"]["id"];
    let ask = json!({ "request_id": Uuid::new_v4(), "signed_in_as": me, "provider": "claude_api",
                      "kind": "brief", "tz": "Europe/Berlin", "scope": {} });
    let start = Instant::now();
    let r = l
        .send(Lab::request(
            Method::POST,
            "/api/me/agent/ask",
            &mona,
            Some(ask),
        ))
        .await;
    assert_eq!(r.status(), StatusCode::OK);
    let heard = http_body_util::BodyExt::collect(r.into_body())
        .await
        .unwrap()
        .to_bytes();
    let asked = start.elapsed();
    let heard = String::from_utf8_lossy(&heard);
    assert!(heard.contains("\"done\""), "{heard}");
    let sent = l.s.log().pop().unwrap()["body"].to_string();
    let out = json!({
        "workspaces": spaces,
        "boards": spaces * boards,
        "cards": spaces * boards * cards,
        "overview_everything": home,
        "overview_my_work": work,
        "look_before_a_question": look,
        "question_with_instant_answer_ms": ms(asked),
        "context_characters": seen["text"].as_str().unwrap().chars().count(),
        "context_cards": seen["sent"],
        "context_cards_left_out": seen["left_out"],
        "request_to_provider_bytes": sent.len(),
    });
    l.h.t.cleanup().await;
    out
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "benchmark: run explicitly with --ignored"]
async fn looking_across_boards_stays_quick() {
    let result = json!({
        "method": "in-process Axum router + local PostgreSQL 16 (no network); release build; a stand-in on this computer instead of an AI service",
        "small": measure("small", 2, 3, 40).await,
        "medium": measure("medium", 6, 5, 100).await,
        "large": measure("large", 12, 5, 250).await,
    });
    println!("{}", serde_json::to_string_pretty(&result).unwrap());
    let out =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../bench/results/across.json");
    std::fs::write(out, serde_json::to_string_pretty(&result).unwrap() + "\n").unwrap();
}
