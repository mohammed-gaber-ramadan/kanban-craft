//! Focused speed checks for v0.6.0. Ignored by default; run with
//!
//!   cargo test --release -p tc-http --test perf_smarter -- --ignored --nocapture
//!
//! One board of 5,000 cards that came from a CSV file, 20,000 comments, a card
//! with 300 checklist items, 3,000 links, 2,000 dependencies and 200 uploaded
//! files; then in-process API times (router + PostgreSQL, no network), and an
//! export of all of it brought back as a new workspace. Results are written to
//! bench/results/smarter.json. These are single-machine measurements, not
//! validated targets.

mod common;

use axum::http::{Method, StatusCode};
use common::exporting::{download, export};
use common::{board_with_lists, Harness};
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use uuid::Uuid;

fn ms(d: Duration) -> f64 {
    (d.as_secs_f64() * 100_000.0).round() / 100.0
}

fn summary(mut samples: Vec<Duration>) -> Value {
    samples.sort();
    let at = |p: f64| ms(samples[((samples.len() as f64 - 1.0) * p).round() as usize]);
    json!({ "samples": samples.len(), "p50_ms": at(0.5), "p95_ms": at(0.95), "max_ms": at(1.0) })
}

async fn timed(h: &Harness, cookie: &str, times: usize, paths: &[String]) -> (Value, Value) {
    let mut samples = Vec::new();
    let mut last = Value::Null;
    for i in 0..times {
        let start = Instant::now();
        let r = h.get(&paths[i % paths.len()], cookie).await;
        samples.push(start.elapsed());
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        last = r.body;
    }
    let result = summary(samples);
    println!("{}: {result}", paths[0]);
    (result, last)
}

async fn seed(h: &Harness, sql: &str) {
    let mut tx = h.t.owner.begin().await.unwrap();
    sqlx::raw_sql("set local application_name = 'tc_system'")
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::raw_sql(sql).execute(&mut *tx).await.unwrap();
    tx.commit().await.unwrap();
}

/// Waits until an import has left the steps it works in.
async fn settled(h: &Harness, cookie: &str, path: &str) -> Value {
    let start = Instant::now();
    loop {
        let r = h.get(path, cookie).await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        if r.body["status"] != "checking" && r.body["status"] != "importing" {
            return r.body;
        }
        assert!(start.elapsed() < Duration::from_secs(120), "{}", r.body);
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "benchmark: run explicitly with --ignored"]
async fn a_large_board_stays_quick() {
    let dir = std::env::temp_dir().join(format!("kanban-craft-perf-{}", Uuid::new_v4()));
    let h = Harness::in_dir(dir.clone()).await;
    let (owner, _) = h.user("owner@example.test", None).await;
    let b = board_with_lists(&h, &owner, &["Ideas", "To Do", "Doing", "Review", "Done"]).await;
    let base = b.base();
    let r = h
        .patch(
            &format!("{base}/extensions/dependencies"),
            json!({ "enabled": true }),
            &owner,
        )
        .await;
    assert!(r.status.is_success(), "{}", r.body);

    // Large CSV import: 5,000 rows, first checked, then added.
    let rows: Vec<Value> = (0..5000)
        .map(|n| {
            json!({ "row": n + 2, "title": format!("Task {n:04} for the spring catalogue"),
                    "list": b.lists[n % 5], "description": "What has to be ready before the printer can start. ".repeat(4) })
        })
        .collect();
    let file = json!({ "id": Uuid::now_v7(), "file_name": "plan.csv", "cards": rows });
    let start = Instant::now();
    let r = h
        .post(&format!("{base}/card-imports/check"), file.clone(), &owner)
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let csv_check = start.elapsed();
    let start = Instant::now();
    let r = h.post(&format!("{base}/card-imports"), file, &owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let csv_add = start.elapsed();

    println!("CSV: checked in {csv_check:?}, added in {csv_add:?}");

    // The rest of the board.
    let start = Instant::now();
    seed(
        &h,
        "create temp table n on commit drop as
             select id, workspace_id, board_id, row_number() over (order by title) as n from cards;
         update cards c set start_at = now() + make_interval(days => (n.n % 200)::int),
                            due_at = now() + make_interval(days => (n.n % 200)::int + 5)
           from n where n.id = c.id;
         insert into comments (id, workspace_id, card_id, author_id, body)
             select gen_random_uuid(), n.workspace_id, n.id, (select id from users limit 1),
                    'Note ' || g || ' about the ' ||
                    (array['paper', 'cover', 'printer', 'photographs', 'translation'])[1 + (n.n + g) % 5]
                    || ' of this one' || case when n.n = 77 and g = 1 then ' xylophone' else '' end
               from n, generate_series(1, 4) g;
         insert into checklists (id, workspace_id, card_id, title, position)
             select gen_random_uuid(), workspace_id, id, 'Everything', 'a1' from n where n.n = 1;
         insert into checklist_items (id, workspace_id, checklist_id, card_id, text, position, due_at)
             select gen_random_uuid(), l.workspace_id, l.id, l.card_id, 'Step ' || g,
                    'a' || lpad(g::text, 4, '0') || '1', now() + make_interval(days => g)
               from checklists l, generate_series(1, 300) g;
         insert into card_links (id, workspace_id, kind, card_id, other_id)
             select gen_random_uuid(), a.workspace_id, 'related', a.id, o.id
               from n a join n o on o.n = a.n + 1 where a.n <= 2900;
         insert into card_links (id, workspace_id, kind, card_id, other_id)
             select gen_random_uuid(), a.workspace_id, 'related', a.id, o.id
               from n a, n o where a.n = 1 and o.n between 3 and 102;
         insert into card_dependencies (card_id, blocker_id, workspace_id)
             select o.id, a.id, a.workspace_id from n a join n o on o.n = a.n + 3
              where a.n <= 2000;",
    )
    .await;
    let first: Uuid = sqlx::query_scalar("select card_id from checklists limit 1")
        .fetch_one(&mut *{
            let mut tx = h.t.owner.begin().await.unwrap();
            sqlx::raw_sql("set local application_name = 'tc_system'")
                .execute(&mut *tx)
                .await
                .unwrap();
            tx
        })
        .await
        .unwrap();
    for n in 0..200 {
        let bytes = vec![(n % 251) as u8; 256 * 1024];
        let (status, _, body) = h
            .raw(
                Method::POST,
                &format!("{base}/cards/{first}/attachments/upload?name=proof-{n}.bin"),
                bytes,
                "application/octet-stream",
                &owner,
            )
            .await;
        assert_eq!(
            status,
            StatusCode::CREATED,
            "{}",
            String::from_utf8_lossy(&body)
        );
    }
    sqlx::raw_sql("analyze").execute(&h.t.owner).await.unwrap();

    println!("seeded in {:?}", start.elapsed());
    let one = |p: String| vec![p];
    let (board, snapshot) = timed(&h, &owner, 15, &one(base.clone())).await;
    assert_eq!(snapshot["board"]["cards"].as_array().unwrap().len(), 5000);
    let (card, _) = timed(&h, &owner, 40, &one(format!("{base}/cards/{first}"))).await;
    let (more, _) = timed(&h, &owner, 40, &one(format!("{base}/cards/{first}/more"))).await;
    let (lines, got) = timed(&h, &owner, 15, &one(format!("{base}/dependencies"))).await;
    assert_eq!(got["edges"].as_array().unwrap().len(), 2000);
    let words = [
        "paper",
        "xylophone",
        "translation",
        "printer cover",
        "proof",
    ];
    let everywhere: Vec<String> = words
        .iter()
        .map(|w| format!("/api/search?q={}", w.replace(' ', "%20")))
        .collect();
    let (search, _) = timed(&h, &owner, 50, &everywhere).await;
    for one in everywhere.chunks(1) {
        timed(&h, &owner, 5, one).await;
    }
    let (rare, found) = timed(&h, &owner, 20, &everywhere[1..2]).await;
    assert!(found.to_string().contains("xylophone"), "{found}");
    let here: Vec<String> = words
        .iter()
        .map(|w| format!("{base}/search?q={}", w.replace(' ', "%20")))
        .collect();
    let (board_search, _) = timed(&h, &owner, 50, &here).await;

    // Out and back in, files included.
    let start = Instant::now();
    let done = export(&h, &b.ws, &owner, "zip").await;
    assert_eq!(done["status"], "done", "{done}");
    let exporting = start.elapsed();
    let bytes = download(&h, &b.ws, &owner, &done).await;
    let size = bytes.len();
    println!("exported in {exporting:?}");
    let start = Instant::now();
    let (status, _, body) = h
        .raw(
            Method::POST,
            "/api/workspace-imports?name=export.zip",
            bytes,
            "application/octet-stream",
            &owner,
        )
        .await;
    assert_eq!(
        status,
        StatusCode::ACCEPTED,
        "{}",
        String::from_utf8_lossy(&body)
    );
    let job: Value = serde_json::from_slice(&body).unwrap();
    let at = format!("/api/workspace-imports/{}", job["id"].as_str().unwrap());
    let ready = settled(&h, &owner, &at).await;
    assert_eq!(ready["status"], "ready", "{ready}");
    let checking = start.elapsed();
    let start = Instant::now();
    let r = h
        .post(
            &format!("{at}/start"),
            json!({ "name": "Copy", "me": null }),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::ACCEPTED, "{}", r.body);
    let imported = settled(&h, &owner, &at).await;
    assert_eq!(imported["status"], "done", "{imported}");
    let importing = start.elapsed();

    let result = json!({
        "dataset": "One board: 5,000 cards, 20,000 comments, 3,000 links, 2,000 dependencies; one card with 300 checklist items, 100 links and 200 files (50 MB)",
        "method": "in-process Axum router + local PostgreSQL 16 (no network); release build",
        "csv_check_5000_rows_ms": ms(csv_check),
        "csv_add_5000_rows_ms": ms(csv_add),
        "board_load": board,
        "board_payload_bytes": snapshot.to_string().len(),
        "card_with_300_items": card,
        "card_with_100_links": more,
        "timeline_2000_dependencies": lines,
        "search_everywhere": search,
        "search_one_comment_in_20000": rare,
        "search_on_the_board": board_search,
        "export_zip_ms": ms(exporting),
        "export_zip_bytes": size,
        "import_check_ms": ms(checking),
        "import_ms": ms(importing),
    });
    println!("{}", serde_json::to_string_pretty(&result).unwrap());
    let out =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../bench/results/smarter.json");
    std::fs::write(out, serde_json::to_string_pretty(&result).unwrap()).unwrap();
    h.t.cleanup().await;
    let _ = std::fs::remove_dir_all(dir);
}
