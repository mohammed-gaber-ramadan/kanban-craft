//! Data retention over HTTP and through the job queue (FR-PRV-03): off unless
//! switched on, the preview tells the truth, and only what was archived long
//! enough ago goes, with its files.

mod common;

use axum::http::{Method, StatusCode};
use common::*;
use serde_json::{json, Value};
use tc_http::automation::tick;
use uuid::Uuid;

struct Shop {
    h: Harness,
    owner: String,
    b: Board,
}

async fn shop() -> Shop {
    let dir = std::env::temp_dir().join(format!("tc_retention_{}", Uuid::new_v4().simple()));
    let h = Harness::in_dir(dir).await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let b = board_with_lists(&h, &owner, &["To do", "Done"]).await;
    Shop { h, owner, b }
}

impl Shop {
    fn path(&self) -> String {
        format!("/api/workspaces/{}/retention", self.b.ws)
    }

    async fn sql(&self, sql: &str) -> i64 {
        let mut tx = self.h.t.owner.begin().await.unwrap();
        sqlx::query("set local application_name = 'tc_system'")
            .execute(&mut *tx)
            .await
            .unwrap();
        let n = if sql.starts_with("select") {
            sqlx::query_scalar(sql).fetch_one(&mut *tx).await.unwrap()
        } else {
            sqlx::query(sql)
                .execute(&mut *tx)
                .await
                .unwrap()
                .rows_affected() as i64
        };
        tx.commit().await.unwrap();
        n
    }

    async fn card(&self, title: &str) -> String {
        let c = add_card(&self.h, &self.owner, &self.b, &self.b.lists[0], title).await;
        c["id"].as_str().unwrap().to_string()
    }

    /// Archived through the API, then moved back in time.
    async fn archived_card(&self, title: &str, days: i32) -> String {
        let id = self.card(title).await;
        self.archive(&id, days).await;
        id
    }

    async fn archive(&self, id: &str, days: i32) {
        let r = self
            .h
            .post(
                &format!("{}/cards/{id}/archive", self.b.base()),
                json!({ "archived": true, "version": 1 }),
                &self.owner,
            )
            .await;
        assert!(r.status.is_success(), "{} {}", r.status, r.body);
        self.age("cards", id, days).await;
    }

    async fn age(&self, table: &str, id: &str, days: i32) {
        let n = self
            .sql(&format!(
                "update {table} set archived_at = now() - interval '{days} days' where id = '{id}'"
            ))
            .await;
        assert_eq!(n, 1);
    }

    async fn upload(&self, card: &str, text: &str) -> std::path::PathBuf {
        let (status, _, body) = self
            .h
            .raw(
                Method::POST,
                &format!(
                    "{}/cards/{card}/attachments/upload?name=notes.txt",
                    self.b.base()
                ),
                text.as_bytes().to_vec(),
                "text/plain",
                &self.owner,
            )
            .await;
        assert_eq!(status, StatusCode::CREATED);
        let body: Value = serde_json::from_slice(&body).unwrap();
        let id = body["id"].as_str().unwrap_or_else(|| panic!("{body}"));
        let file = self
            .h
            .state
            .settings
            .data_dir
            .join("attachments")
            .join(&self.b.ws)
            .join(id);
        assert!(file.exists());
        file
    }

    async fn put(&self, body: Value) -> Resp {
        self.h
            .call(Method::PUT, &self.path(), Some(body), Some(&self.owner))
            .await
    }

    async fn on(&self, archived: Option<i32>, activity: Option<i32>) {
        let r = self
            .put(json!({ "archived_days": archived, "activity_days": activity, "confirmed": true }))
            .await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    }

    async fn preview(&self, archived: Option<i32>, activity: Option<i32>) -> Value {
        let r = self
            .h
            .post(
                &format!("{}/preview", self.path()),
                json!({ "archived_days": archived, "activity_days": activity }),
                &self.owner,
            )
            .await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        r.body["preview"].clone()
    }

    /// The day after switching on.
    async fn next_day(&self) {
        self.sql("update workspace_retention set next_run_at = now() - interval '1 second' where next_run_at is not null").await;
        tick(&self.h.state).await.unwrap();
    }

    async fn there(&self, table: &str, id: &str) -> bool {
        self.sql(&format!("select count(*) from {table} where id = '{id}'"))
            .await
            == 1
    }

    async fn done(self) {
        let _ = std::fs::remove_dir_all(&self.h.state.settings.data_dir);
        self.h.t.cleanup().await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn nothing_is_deleted_unless_somebody_switches_it_on() {
    let s = shop().await;
    let old = s.archived_card("Ancient", 3000).await;
    let r = s.h.get(&s.path(), &s.owner).await;
    assert!(r.body["policy"]["archived_days"].is_null());
    assert!(r.body["policy"]["activity_days"].is_null());
    s.next_day().await;
    assert!(s.there("cards", &old).await);
    assert_eq!(s.sql("select count(*) from jobs").await, 0);

    for (body, code) in [
        (
            json!({ "archived_days": 6, "confirmed": true }),
            "days_out_of_range",
        ),
        (
            json!({ "archived_days": -1, "confirmed": true }),
            "days_out_of_range",
        ),
        (
            json!({ "activity_days": 29, "confirmed": true }),
            "days_out_of_range",
        ),
        (
            json!({ "activity_days": 3651, "confirmed": true }),
            "days_out_of_range",
        ),
        (json!({ "archived_days": 30 }), "not_confirmed"),
    ] {
        let r = s.put(body).await;
        assert_eq!(
            (r.status, r.code()),
            (StatusCode::UNPROCESSABLE_ENTITY, code)
        );
    }

    // Switching on waits a day; switching off again deletes nothing.
    s.on(Some(30), None).await;
    tick(&s.h.state).await.unwrap();
    assert!(s.there("cards", &old).await);
    let hours = s
        .sql("select round(extract(epoch from next_run_at - now()) / 3600)::bigint from workspace_retention")
        .await;
    assert_eq!(hours, 24);
    s.on(None, None).await;
    s.next_day().await;
    assert!(s.there("cards", &old).await);
    s.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn only_what_was_archived_long_enough_ago_goes_with_its_files() {
    let s = shop().await;
    let (old, recent) = (s.card("Old").await, s.card("Recent").await);
    let old_file = s.upload(&old, "old notes").await;
    let recent_file = s.upload(&recent, "recent notes").await;
    s.archive(&old, 40).await;
    s.archive(&recent, 20).await;
    let active = s.card("Active, made long ago").await;
    s.sql(&format!("update cards set created_at = now() - interval '900 days', updated_at = now() - interval '900 days' where id = '{active}'"))
        .await;
    let restored = s.archived_card("Restored", 40).await;

    // An archived list with an active card in it goes as a whole; one that got
    // a card archived recently waits.
    let list = s.b.lists[1].clone();
    let inside = add_card(&s.h, &s.owner, &s.b, &list, "In the archived list").await["id"]
        .as_str()
        .unwrap()
        .to_string();
    let r =
        s.h.post(
            &format!("{}/lists/{list}/archive", s.b.base()),
            json!({ "archived": true, "version": 1 }),
            &s.owner,
        )
        .await;
    assert!(r.status.is_success(), "{} {}", r.status, r.body);
    s.age("lists", &list, 50).await;

    s.on(Some(30), None).await;
    let r =
        s.h.post(
            &format!("{}/cards/{restored}/restore", s.b.base()),
            json!({}),
            &s.owner,
        )
        .await;
    assert!(r.status.is_success(), "{} {}", r.status, r.body);

    let p = s.preview(Some(30), None).await;
    assert_eq!(
        (&p["boards"], &p["lists"], &p["cards"], &p["active_cards"]),
        (&json!(0), &json!(1), &json!(2), &json!(1)),
        "{p}"
    );
    assert_eq!((&p["files"], &p["file_bytes"]), (&json!(1), &json!(9)));
    assert_eq!(p["activities"], 0);

    let activities = s.sql("select count(*) from activities").await;
    s.next_day().await;
    assert!(!s.there("cards", &old).await && !old_file.exists());
    assert!(!s.there("lists", &list).await && !s.there("cards", &inside).await);
    assert!(s.there("cards", &recent).await && recent_file.exists());
    assert!(s.there("cards", &active).await && s.there("cards", &restored).await);
    assert_eq!(s.sql("select count(*) from removed_files").await, 0);
    let _ = activities;

    // The numbers of the preview are the numbers of the run.
    let r = s.h.get(&s.path(), &s.owner).await.body;
    let run = &r["runs"][0];
    assert_eq!(run["status"], "done", "{r}");
    assert_eq!(
        (&run["lists"], &run["cards"], &run["files"]),
        (&p["lists"], &p["cards"], &p["files"])
    );
    assert!(r["policy"]["last_success_at"].is_string());

    // Nothing points at what is gone, and the board still works.
    assert_eq!(
        s.sql("select count(*) from attachments a where not exists (select 1 from cards c where c.id = a.card_id)").await,
        0
    );
    assert_eq!(s.h.get(&s.b.base(), &s.owner).await.status, StatusCode::OK);
    // Running again finds nothing and does nothing.
    s.next_day().await;
    let r = s.h.get(&s.path(), &s.owner).await.body;
    assert_eq!(r["runs"][0]["cards"], 0);
    s.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_archived_board_waits_for_the_youngest_thing_archived_on_it() {
    let s = shop().await;
    let card = s.archived_card("Archived later", 10).await;
    let r =
        s.h.post(
            &format!("{}/archive", s.b.base()),
            json!({ "archived": true, "version": 1 }),
            &s.owner,
        )
        .await;
    assert!(r.status.is_success(), "{} {}", r.status, r.body);
    s.age("boards", &s.b.board, 90).await;
    s.on(Some(30), None).await;
    assert_eq!(s.preview(Some(30), None).await["boards"], 0);
    s.next_day().await;
    assert!(s.there("boards", &s.b.board).await);

    s.age("cards", &card, 31).await;
    assert_eq!(s.preview(Some(30), None).await["boards"], 1);
    s.next_day().await;
    assert!(!s.there("boards", &s.b.board).await && !s.there("cards", &card).await);
    s.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn activity_and_archive_are_separate_and_other_workspaces_untouched() {
    let s = shop().await;
    let old = s.archived_card("Old", 400).await;
    s.sql("update activities set created_at = now() - interval '100 days'")
        .await;
    let fresh = s.card("Fresh").await;
    let other = board_with_lists(&s.h, &s.owner, &["To do"]).await;
    let theirs = add_card(&s.h, &s.owner, &other, &other.lists[0], "Theirs").await["id"]
        .as_str()
        .unwrap()
        .to_string();
    s.sql(&format!(
        "update activities set created_at = now() - interval '100 days' where workspace_id = '{}'",
        other.ws
    ))
    .await;
    s.sql(&format!(
        "update cards set archived_at = now() - interval '400 days' where id = '{theirs}'"
    ))
    .await;
    let in_ws = |ws: String| {
        format!("select count(*) from activities where workspace_id = '{ws}' and created_at < now() - interval '60 days'")
    };
    let elsewhere = s.sql(&in_ws(other.ws.clone())).await;
    let here = s.sql(&in_ws(s.b.ws.clone())).await;
    assert!(elsewhere > 0 && here > 0);

    s.on(None, Some(60)).await;
    assert_eq!(s.preview(None, Some(60)).await["activities"], here);
    s.next_day().await;
    assert_eq!(s.sql(&in_ws(s.b.ws.clone())).await, 0);
    assert!(
        s.sql(&format!(
            "select count(*) from activities where card_id = '{fresh}'"
        ))
        .await
            > 0
    );
    assert!(
        s.there("cards", &old).await,
        "archived items weren't asked for"
    );
    assert_eq!(s.sql(&in_ws(other.ws.clone())).await, elsewhere);
    assert!(s.there("cards", &theirs).await);
    // The security log has its own time.
    assert!(s.sql("select count(*) from security_events").await > 0);
    s.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn only_owners_and_admins_see_and_choose() {
    let s = shop().await;
    for (email, role, status) in [
        ("admin@example.com", "admin", StatusCode::OK),
        ("member@example.com", "member", StatusCode::FORBIDDEN),
        ("viewer@example.com", "viewer", StatusCode::FORBIDDEN),
    ] {
        let (cookie, id) = s.h.user(email, Some(&s.owner)).await;
        s.h.t.add_member(s.b.ws.parse().unwrap(), id, role).await;
        let body = json!({ "archived_days": 100, "activity_days": null, "confirmed": true });
        assert_eq!(s.h.get(&s.path(), &cookie).await.status, status, "{role}");
        let preview = format!("{}/preview", s.path());
        assert_eq!(
            s.h.post(&preview, body.clone(), &cookie).await.status,
            status
        );
        let r =
            s.h.call(Method::PUT, &s.path(), Some(body), Some(&cookie))
                .await;
        assert_eq!(r.status, status, "{role}");
    }
    let (stranger, _) = s.h.user("stranger@example.com", Some(&s.owner)).await;
    assert_eq!(
        s.h.get(&s.path(), &stranger).await.status,
        StatusCode::NOT_FOUND
    );
    s.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_run_that_breaks_off_is_noted_and_the_next_one_finishes() {
    let s = shop().await;
    for i in 0..5 {
        s.archived_card(&format!("Card {i}"), 40).await;
    }
    s.on(Some(30), None).await;
    sqlx::raw_sql(
        "create function fail_now() returns trigger language plpgsql as $$ begin raise exception 'secret detail'; end $$;
         create trigger fail_now before delete on cards for each row execute function fail_now();",
    )
    .execute(&s.h.t.owner)
    .await
    .unwrap();
    s.next_day().await;
    let r = s.h.get(&s.path(), &s.owner).await.body;
    assert_eq!(r["runs"][0]["status"], "failed", "{r}");
    assert_eq!(r["runs"][0]["error"], "database_error");
    assert!(!r.to_string().contains("secret detail"));
    assert!(r["policy"]["last_success_at"].is_null());
    assert_eq!(s.sql("select count(*) from cards").await, 5);

    // Once it works again the same job is tried again, and is there only once.
    sqlx::raw_sql("drop trigger fail_now on cards")
        .execute(&s.h.t.owner)
        .await
        .unwrap();
    s.sql("update jobs set run_at = now() where kind = 'retention'")
        .await;
    tick(&s.h.state).await.unwrap();
    assert_eq!(s.sql("select count(*) from cards").await, 0);
    assert_eq!(
        s.sql("select count(*) from jobs where kind = 'retention'")
            .await,
        1
    );
    let r = s.h.get(&s.path(), &s.owner).await.body;
    assert_eq!(
        (&r["runs"][0]["status"], &r["runs"][0]["cards"]),
        (&json!("done"), &json!(5))
    );
    s.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn restoring_or_switching_off_in_the_middle_counts_at_once() {
    let s = shop().await;
    let ws: Uuid = s.b.ws.parse().unwrap();
    let mut ids = Vec::new();
    for i in 0..4 {
        ids.push(s.archived_card(&format!("Card {i}"), 40 - i).await);
    }
    s.on(Some(30), None).await;
    let db = &s.h.t.db;
    let run = db.begin_retention(ws).await.unwrap();
    assert_eq!(db.step_retention(run, 1).await.unwrap(), 1);
    assert!(!s.there("cards", &ids[0]).await, "the oldest first");
    s.sql(&format!(
        "update cards set archived_at = null where id = '{}'",
        ids[1]
    ))
    .await;
    assert_eq!(db.step_retention(run, 1).await.unwrap(), 1);
    assert!(s.there("cards", &ids[1]).await && !s.there("cards", &ids[2]).await);
    s.on(None, None).await;
    assert_eq!(db.step_retention(run, 1).await.unwrap(), 0);
    assert!(s.there("cards", &ids[3]).await);

    // Two runs at the same moment share the work.
    s.on(Some(30), None).await;
    for i in 0..6 {
        s.archived_card(&format!("More {i}"), 50).await;
    }
    let (a, b) = tokio::join!(db.step_retention(run, 100), db.step_retention(run, 100));
    assert_eq!(a.unwrap() + b.unwrap(), 7);

    // An archived workspace is left alone.
    let last = s.archived_card("Last", 50).await;
    s.sql("update workspaces set archived_at = now()").await;
    assert_eq!(db.step_retention(run, 100).await.unwrap(), 0);
    assert!(s.there("cards", &last).await);
    s.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn files_go_with_a_deleted_board_and_a_check_finds_what_is_wrong() {
    let s = shop().await;
    let (one, two) = (s.card("One").await, s.card("Two").await);
    let first = s.upload(&one, "first").await;
    let second = s.upload(&two, "second").await;
    let dir = s.h.state.settings.data_dir.clone();
    let check = || tc_http::retention::check_files(&s.h.t.db, &dir);
    let ok = check().await.unwrap();
    assert_eq!((ok.expected, ok.missing.len(), ok.changed.len()), (2, 0, 0));
    std::fs::write(&first, "f1rst").unwrap();
    let hidden = second.with_extension("away");
    std::fs::rename(&second, &hidden).unwrap();
    let bad = check().await.unwrap();
    assert_eq!((bad.missing.len(), bad.changed.len()), (1, 1));
    std::fs::rename(&hidden, &second).unwrap();

    let overview = s.h.t.db.retention_overview().await.unwrap();
    assert!(overview.is_empty());
    s.on(Some(30), Some(60)).await;
    let overview = s.h.t.db.retention_overview().await.unwrap();
    assert_eq!(overview.len(), 1);
    assert_eq!(overview[0].workspace_name, "Studio");

    s.sql("delete from boards").await;
    assert_eq!(s.sql("select count(*) from removed_files").await, 2);
    tc_http::retention::remove_files(&s.h.state).await;
    assert!(!first.exists() && !second.exists());
    assert_eq!(s.sql("select count(*) from removed_files").await, 0);
    s.done().await;
}
