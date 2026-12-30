//! The administrator's backup pages, with scripts that only pretend. What the real
//! ones do is proved by `scripts/rehearse-restore.mjs`, also when they are started
//! from these pages.
#![cfg(windows)]

mod common;

use axum::http::{Method, StatusCode};
use common::*;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::Duration;
use tc_http::backups::{automatic, Setup};
use tc_http::{router, AppState};

const PATH: &str = "/api/admin/backups";
const PASSWORD: &str = "correct horse battery";

struct Place(PathBuf);

impl Place {
    fn new() -> Self {
        let home = std::env::temp_dir().join(format!("kc-backups-{}", uuid::Uuid::new_v4()));
        let scripts = home.join("scripts");
        std::fs::create_dir_all(&scripts).unwrap();
        std::fs::create_dir_all(home.join(r".data\backups")).unwrap();
        for f in ["backup-db.ps1", "restore-db.ps1", "restore-from-app.ps1"] {
            let from = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("tests/common/backup-standin")
                .join(f);
            std::fs::copy(from, scripts.join(f)).unwrap();
        }
        Self(home)
    }
    fn fails(&self, words: Option<&str>) {
        let f = self.0.join("fail.txt");
        match words {
            Some(w) => std::fs::write(f, w).unwrap(),
            None => std::fs::remove_file(f).unwrap(),
        }
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// The same server again, as after a start.
fn at(h: &mut Harness, place: &Place) -> AppState {
    let mut settings = (*h.state.settings).clone();
    settings.backups = Setup::Here {
        home: place.0.clone(),
        database: "kc_test".into(),
    };
    let state = AppState::new(h.t.db.clone(), settings);
    h.app = router(state.clone());
    state
}

async fn idle(h: &Harness, admin: &str) -> Value {
    for _ in 0..200 {
        let body = h.get(PATH, admin).await.body;
        if body["running"].is_null() {
            return body;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("the job didn't end");
}

#[tokio::test]
async fn an_administrator_makes_checks_downloads_and_removes_backups() {
    let mut h = Harness::new().await;
    let (admin, _) = h.user("admin@example.com", None).await;
    let (member, _) = h.user("member@example.com", Some(&admin)).await;

    // Where there are no scripts, the page says so and nothing can be started.
    let r = h.get(PATH, &admin).await;
    assert_eq!(r.body, json!({ "available": false, "reason": "off" }));
    let r = h.post(PATH, json!({}), &admin).await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::CONFLICT, "backups_not_here")
    );

    let place = Place::new();
    at(&mut h, &place);
    for (method, path) in [
        (Method::GET, PATH.to_string()),
        (Method::POST, PATH.to_string()),
        (Method::PUT, format!("{PATH}/schedule")),
        (Method::DELETE, format!("{PATH}/x")),
        (Method::POST, format!("{PATH}/x/check")),
        (Method::POST, format!("{PATH}/x/restore")),
        (Method::POST, format!("{PATH}/x/download")),
        (Method::POST, format!("{PATH}/kept/remove")),
        (Method::GET, "/api/admin/retention".to_string()),
    ] {
        let body = (method != Method::GET).then(|| {
            json!({ "password": PASSWORD, "acknowledged": true, "every": "day", "weekday": 1,
                    "minute": 0, "timezone": "UTC", "keep": 3 })
        });
        let r = h
            .call(method.clone(), &path, body.clone(), Some(&member))
            .await;
        assert_eq!(r.status, StatusCode::FORBIDDEN, "{method} {path}");
        let r = h.call(method.clone(), &path, body, None).await;
        assert_eq!(r.status, StatusCode::UNAUTHORIZED, "{method} {path}");
    }

    // One at a time.
    std::fs::write(place.0.join("slow.txt"), "").unwrap();
    let r = h.post(PATH, json!({}), &admin).await;
    assert_eq!(r.status, StatusCode::ACCEPTED);
    assert_eq!(r.body["running"]["kind"], "backup");
    assert_eq!(h.post(PATH, json!({}), &admin).await.code(), "backup_busy");
    std::fs::remove_file(place.0.join("slow.txt")).unwrap();
    let now = idle(&h, &admin).await;
    let made = &now["backups"][0];
    let name = made["name"].as_str().unwrap().to_string();
    assert_eq!(
        (
            &made["made_by"],
            &made["verified"],
            &made["files"],
            &made["contents"]["cards"]
        ),
        (&json!("person"), &json!(true), &json!(4), &json!(42))
    );
    assert!(made["checked"].is_null() && now["last"]["problem"].is_null());

    // Checking it, and remembering that after a restart.
    h.post(&format!("{PATH}/{name}/check"), json!({}), &admin)
        .await;
    assert_eq!(
        idle(&h, &admin).await["backups"][0]["checked"]["ok"],
        json!(true)
    );
    place.fails(Some(
        "x.dump is damaged or was changed: its checksum differs",
    ));
    h.post(&format!("{PATH}/{name}/check"), json!({}), &admin)
        .await;
    idle(&h, &admin).await;
    at(&mut h, &place);
    let now = idle(&h, &admin).await;
    assert_eq!(now["backups"][0]["checked"]["ok"], json!(false));
    assert_eq!(now["last"]["problem"], "damaged");
    assert!(now["last"]["detail"].as_str().unwrap().contains("checksum"));

    // One that fails leaves nothing and says why.
    place.fails(Some("could not write: No space left on device"));
    h.post(PATH, json!({}), &admin).await;
    let now = idle(&h, &admin).await;
    assert_eq!(now["last"]["problem"], "disk_full");
    assert_eq!(now["backups"].as_array().unwrap().len(), 1);
    place.fails(None);

    // Downloading asks for the password, and is for that person only.
    let to = format!("{PATH}/{name}/download");
    let r = h.post(&to, json!({ "password": "wrong" }), &admin).await;
    assert_eq!(r.code(), "wrong_password");
    let r = h.post(&to, json!({ "password": PASSWORD }), &admin).await;
    let file = format!("{PATH}/downloads/{}", r.body["id"].as_str().unwrap());
    let (status, head, bytes) = h.raw(Method::GET, &file, vec![], "", &admin).await;
    assert_eq!(status, StatusCode::OK);
    assert!(head["content-disposition"]
        .to_str()
        .unwrap()
        .contains(&format!("{name}.zip")));
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
    let mut inside: Vec<_> = zip.file_names().map(|n| n.unwrap().into_owned()).collect();
    inside.sort();
    assert_eq!(
        inside,
        [
            format!("{name}.attachments.zip"),
            format!("{name}.dump"),
            format!("{name}.json")
        ]
    );
    let mut text = String::new();
    std::io::Read::read_to_string(
        &mut zip.by_name(&format!("{name}.dump")).unwrap(),
        &mut text,
    )
    .unwrap();
    assert_eq!(text, "made-up data");

    // Names are names, never paths.
    std::fs::write(place.0.join(r".data\secret.dump"), "x").unwrap();
    for bad in ["..%5Csecret", "..%2Fsecret", "secret.dump", "nothing"] {
        let r = h
            .call(Method::DELETE, &format!("{PATH}/{bad}"), None, Some(&admin))
            .await;
        assert_eq!(r.status, StatusCode::NOT_FOUND, "{bad}");
    }
    let r = h
        .call(
            Method::DELETE,
            &format!("{PATH}/{name}"),
            None,
            Some(&admin),
        )
        .await;
    assert_eq!(r.body["backups"], json!([]));
    assert!(place.0.join(r".data\secret.dump").exists());

    let log = h.get("/api/admin/security-events", &admin).await.body;
    let kinds: Vec<_> = log["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|e| e["kind"].as_str())
        .filter(|k| k.starts_with("backup"))
        .collect();
    assert_eq!(
        kinds,
        ["backup_deleted", "backup_downloaded", "backup_made"]
    );
    h.t.cleanup().await;
}

#[tokio::test]
async fn restoring_needs_the_password_and_says_how_it_ended() {
    let mut h = Harness::new().await;
    let (admin, _) = h.user("admin@example.com", None).await;
    let place = Place::new();
    at(&mut h, &place);
    h.post(PATH, json!({}), &admin).await;
    let name = idle(&h, &admin).await["backups"][0]["name"]
        .as_str()
        .unwrap()
        .to_string();
    let to = format!("{PATH}/{name}/restore");
    let r = h
        .post(
            &to,
            json!({ "password": PASSWORD, "acknowledged": false }),
            &admin,
        )
        .await;
    assert_eq!(r.code(), "not_acknowledged");
    let r = h
        .post(
            &to,
            json!({ "password": "wrong", "acknowledged": true }),
            &admin,
        )
        .await;
    assert_eq!(r.code(), "wrong_password");
    assert!(!place.0.join("asked.txt").exists());

    let yes = json!({ "password": PASSWORD, "acknowledged": true, "end_integrations": true });
    assert_eq!(
        h.post(&to, yes.clone(), &admin).await.status,
        StatusCode::ACCEPTED
    );
    // The backup, and the confirmation the script itself asks for.
    assert_eq!(
        std::fs::read_to_string(place.0.join("asked.txt")).unwrap(),
        format!("{name} kc_test True")
    );
    let now = idle(&h, &admin).await;
    assert_eq!(
        (&now["last"]["kind"], &now["last"]["problem"]),
        (&json!("restore"), &Value::Null)
    );

    place.fails(Some(
        "ERROR: 2 connection(s) still use the database kc_test. Your data is as it was before.",
    ));
    h.post(&to, yes, &admin).await;
    assert_eq!(idle(&h, &admin).await["last"]["problem"], "in_use");
    h.t.cleanup().await;
}

#[tokio::test]
async fn automatic_backups_are_made_once_and_only_they_are_cleared_away() {
    let mut h = Harness::new().await;
    let (admin, _) = h.user("admin@example.com", None).await;
    let place = Place::new();
    let mut state = at(&mut h, &place);
    let folder = place.0.join(r".data\backups");
    // Older ones: two automatic, one by hand, one from before an update.
    for name in [
        "kc_test-20260101-020000-automatic",
        "kc_test-20260102-020000-automatic",
        "kc_test-20260101-090000",
        "kc_test-20260101-100000-before-migration-5",
    ] {
        std::fs::write(folder.join(format!("{name}.dump")), "old").unwrap();
        std::fs::write(
            folder.join(format!("{name}.json")),
            json!({ "created_at": format!("{}-{}-{}T02:00:00Z", &name[8..12], &name[12..14], &name[14..16]) }).to_string(),
        )
        .unwrap();
    }
    assert!(!automatic(&state).await.unwrap(), "off until switched on");

    let plan = |every: &str, tz: &str, keep: i32| json!({ "every": every, "weekday": 3, "minute": 150, "timezone": tz, "keep": keep });
    let put = format!("{PATH}/schedule");
    for bad in [plan("day", "Nowhere/City", 2), plan("day", "UTC", 0)] {
        let r = h.call(Method::PUT, &put, Some(bad), Some(&admin)).await;
        assert_eq!(r.code(), "invalid_schedule");
    }
    let r = h
        .call(
            Method::PUT,
            &put,
            Some(plan("week", "Africa/Cairo", 2)),
            Some(&admin),
        )
        .await;
    assert_eq!(r.body["schedule"]["every"], "week");
    assert!(r.body["schedule"]["next"].is_string());
    assert!(
        !automatic(&state).await.unwrap(),
        "not before its first time"
    );

    // The computer was off when it was due.
    let file = folder.join("backups.json");
    let mut saved: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    saved["schedule"]["since"] = json!("2026-01-01T00:00:00Z");
    std::fs::write(&file, saved.to_string()).unwrap();
    state = at(&mut h, &place);
    assert!(automatic(&state).await.unwrap());
    assert!(!automatic(&state).await.unwrap(), "once");
    let now = idle(&h, &admin).await;
    assert_eq!(now["last"]["automatic"], json!(true));
    let mut left: Vec<_> = now["backups"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["made_by"].as_str().unwrap())
        .collect();
    left.sort();
    assert_eq!(
        left,
        ["automatic", "automatic", "before_update", "person"],
        "the oldest automatic one made room"
    );
    assert!(!folder
        .join("kc_test-20260101-020000-automatic.dump")
        .exists());
    h.t.cleanup().await;
}

#[tokio::test]
async fn the_retention_overview_shows_every_workspaces_choice() {
    let h = Harness::new().await;
    let (admin, _) = h.user("admin@example.com", None).await;
    let r = h.get("/api/admin/retention", &admin).await;
    assert_eq!(r.body["workspaces"], json!([]));
    let b = board_with_lists(&h, &admin, &["To do"]).await;
    let r = h
        .call(
            Method::PUT,
            &format!("/api/workspaces/{}/retention", b.ws),
            Some(json!({ "archived_days": 90, "activity_days": null, "confirmed": true })),
            Some(&admin),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK);
    let r = h.get("/api/admin/retention", &admin).await;
    assert_eq!(r.body["security_log_days"], json!(180));
    let w = &r.body["workspaces"][0];
    assert_eq!(
        (&w["archived_days"], &w["activity_days"], &w["cards"]),
        (&json!(90), &Value::Null, &json!(0))
    );
    assert!(w["name"].is_string());

    // Of a workspace they aren't in, an administrator sees the numbers, not the name.
    let (other, _) = h.user("other@example.com", Some(&admin)).await;
    let b = board_with_lists(&h, &other, &["To do"]).await;
    h.call(
        Method::PUT,
        &format!("/api/workspaces/{}/retention", b.ws),
        Some(json!({ "archived_days": null, "activity_days": 365, "confirmed": true })),
        Some(&other),
    )
    .await;
    let r = h.get("/api/admin/retention", &admin).await;
    let w = r.body["workspaces"].as_array().unwrap();
    assert_eq!(w.len(), 2);
    let hidden = w.iter().find(|w| w["id"] == json!(b.ws)).unwrap();
    assert!(hidden["name"].is_null() && hidden["activity_days"] == json!(365));
    h.t.cleanup().await;
}
