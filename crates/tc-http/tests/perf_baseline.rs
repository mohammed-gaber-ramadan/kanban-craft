//! Initial performance baseline (Phase 1A). Ignored by default; run with
//!
//!   cargo test --release -p tc-http --test perf_baseline -- --ignored --nocapture
//!
//! Seeds a "Medium" board (10 lists × 50 cards = 500 cards), then measures
//! in-process API latency (router + PostgreSQL, no network) for board loads and
//! card moves. Results are written to bench/results/api-baseline.json. These are
//! single-machine measurements, not validated targets.

use axum::body::Body;
use axum::extract::connect_info::MockConnectInfo;
use axum::http::{header, Method, Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::time::{Duration, Instant};
use tc_http::{router, AppState, HttpSettings, RateLimits};
use tc_store::testing::TestDb;
use tower::ServiceExt;

fn percentile(sorted: &[Duration], p: f64) -> f64 {
    let idx = ((sorted.len() as f64 - 1.0) * p).round() as usize;
    sorted[idx].as_secs_f64() * 1000.0
}

fn summary(mut samples: Vec<Duration>) -> Value {
    samples.sort();
    json!({
        "samples": samples.len(),
        "p50_ms": (percentile(&samples, 0.50) * 100.0).round() / 100.0,
        "p95_ms": (percentile(&samples, 0.95) * 100.0).round() / 100.0,
        "max_ms": (percentile(&samples, 1.0) * 100.0).round() / 100.0,
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "benchmark: run explicitly with --ignored"]
async fn api_latency_baseline() {
    let t = TestDb::with_pool_size(10).await;
    let settings = HttpSettings {
        allowed_origins: vec!["http://localhost:8787".into()],
        rate_limits: RateLimits {
            signin_per_minute_ip: 10_000,
            signin_per_minute_account: 10_000,
            register_per_hour_ip: 10_000,
            reset_per_hour_ip: 10_000,
            reset_per_hour_account: 10_000,
        },
        ..HttpSettings::default()
    };
    let app = router(AppState::new(t.db.clone(), settings))
        .layer(MockConnectInfo(SocketAddr::from(([127, 0, 0, 1], 1))));

    let call = |method: Method, path: String, body: Option<Value>, cookie: Option<String>| {
        let app = app.clone();
        async move {
            let mut b = Request::builder()
                .method(method)
                .uri(path)
                .header("x-tc-request", "1");
            if let Some(c) = cookie {
                b = b.header(header::COOKIE, c);
            }
            let req = match body {
                Some(v) => b
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(v.to_string()))
                    .unwrap(),
                None => b.body(Body::empty()).unwrap(),
            };
            let res = app.oneshot(req).await.unwrap();
            let status = res.status();
            let cookie = res
                .headers()
                .get(header::SET_COOKIE)
                .map(|v| v.to_str().unwrap().split(';').next().unwrap().to_string());
            let bytes = res.into_body().collect().await.unwrap().to_bytes();
            let v: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
            (status, cookie, v, bytes.len())
        }
    };

    let (s, cookie, _, _) = call(
        Method::POST,
        "/api/auth/register".into(),
        Some(json!({"email": "bench@example.com", "display_name": "Bench", "password": "correct horse battery"})),
        None,
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    let cookie = cookie.unwrap();
    let (_, _, b, _) = call(
        Method::POST,
        "/api/workspaces".into(),
        Some(json!({"name": "Bench"})),
        Some(cookie.clone()),
    )
    .await;
    let ws = b["workspace"]["id"].as_str().unwrap().to_string();
    let (_, _, b, _) = call(
        Method::POST,
        format!("/api/workspaces/{ws}/boards"),
        Some(json!({"title": "Medium"})),
        Some(cookie.clone()),
    )
    .await;
    let board = b["board"]["id"].as_str().unwrap().to_string();

    let mut lists = Vec::new();
    let mut card_ids = Vec::new();
    let mut create_card = Vec::new();
    for l in 0..10 {
        let (_, _, b, _) = call(
            Method::POST,
            format!("/api/workspaces/{ws}/boards/{board}/lists"),
            Some(json!({"title": format!("List {l}")})),
            Some(cookie.clone()),
        )
        .await;
        let list = b["list"]["id"].as_str().unwrap().to_string();
        for c in 0..50 {
            let start = Instant::now();
            let (s, _, b, _) = call(
                Method::POST,
                format!("/api/workspaces/{ws}/boards/{board}/lists/{list}/cards"),
                Some(json!({"title": format!("Card {l}-{c} with a realistic, moderately long title")})),
                Some(cookie.clone()),
            )
            .await;
            create_card.push(start.elapsed());
            assert_eq!(s, StatusCode::CREATED);
            card_ids.push((list.clone(), b["card"]["id"].as_str().unwrap().to_string()));
        }
        lists.push(list);
    }

    // Warm up, then measure board loads.
    let board_path = format!("/api/workspaces/{ws}/boards/{board}");
    for _ in 0..10 {
        call(Method::GET, board_path.clone(), None, Some(cookie.clone())).await;
    }
    let mut load = Vec::new();
    let mut payload = 0;
    for _ in 0..200 {
        let start = Instant::now();
        let (s, _, b, len) =
            call(Method::GET, board_path.clone(), None, Some(cookie.clone())).await;
        load.push(start.elapsed());
        assert_eq!(s, StatusCode::OK);
        assert_eq!(b["board"]["cards"].as_array().unwrap().len(), 500);
        payload = len;
    }

    // Card moves between lists (to the top of the next list).
    let mut moves = Vec::new();
    for i in 0..200 {
        let (_, card) = &card_ids[(i * 7) % card_ids.len()];
        let to = &lists[(i + 1) % lists.len()];
        let start = Instant::now();
        let (s, _, _, _) = call(
            Method::POST,
            format!("/api/workspaces/{ws}/boards/{board}/cards/{card}/move"),
            Some(json!({"to_list_id": to})),
            Some(cookie.clone()),
        )
        .await;
        moves.push(start.elapsed());
        assert_eq!(s, StatusCode::OK);
    }

    // Global search (titles and descriptions) and "My work", Phase 1E.
    let queries = [
        "card",
        "realistic",
        "card 3-1",
        "moderately long",
        "nothing-matches",
    ];
    let mut search = Vec::new();
    for i in 0..200 {
        let q = queries[i % queries.len()].replace(' ', "%20");
        let start = Instant::now();
        let (s, _, _, _) = call(
            Method::GET,
            format!("/api/search?q={q}"),
            None,
            Some(cookie.clone()),
        )
        .await;
        search.push(start.elapsed());
        assert_eq!(s, StatusCode::OK);
    }
    let mut board_filter = Vec::new();
    for i in 0..200 {
        let q = queries[i % queries.len()].replace(' ', "%20");
        let start = Instant::now();
        let (s, _, _, _) = call(
            Method::GET,
            format!("/api/workspaces/{ws}/boards/{board}/search?q={q}"),
            None,
            Some(cookie.clone()),
        )
        .await;
        board_filter.push(start.elapsed());
        assert_eq!(s, StatusCode::OK);
    }
    let mut dashboard = Vec::new();
    for _ in 0..100 {
        let start = Instant::now();
        let (s, _, _, _) = call(
            Method::GET,
            "/api/dashboard".into(),
            None,
            Some(cookie.clone()),
        )
        .await;
        dashboard.push(start.elapsed());
        assert_eq!(s, StatusCode::OK);
    }

    let result = json!({
        "dataset": "Medium: 10 lists x 50 cards = 500 cards",
        "method": "in-process Axum router + local PostgreSQL 16 (no network); release build",
        "board_load": summary(load),
        "board_payload_bytes": payload,
        "card_move": summary(moves),
        "card_create": summary(create_card),
        "search": summary(search),
        "board_keyword_filter": summary(board_filter),
        "dashboard": summary(dashboard),
    });
    println!("{}", serde_json::to_string_pretty(&result).unwrap());
    let out = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../bench/results/api-baseline.json");
    std::fs::create_dir_all(out.parent().unwrap()).unwrap();
    std::fs::write(out, serde_json::to_string_pretty(&result).unwrap()).unwrap();
    t.cleanup().await;
}
