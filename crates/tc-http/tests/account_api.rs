//! I9 over HTTP: changing and recovering a password, the profile, sessions, the
//! security log and deleting an account. Emails go to a small stand-in server
//! in this file; no real address is involved.

mod common;

use axum::http::{header, Method, StatusCode};
use common::*;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use uuid::Uuid;

const PASSWORD: &str = "correct horse battery";
const NEW: &str = "a much longer passphrase";

fn cookie_of(r: &Resp) -> String {
    r.headers[header::SET_COOKIE]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string()
}

async fn sign_in(h: &Harness, email: &str, password: &str) -> Resp {
    h.call(
        Method::POST,
        "/api/auth/sign-in",
        Some(json!({ "email": email, "password": password })),
        None,
    )
    .await
}

async fn anyone(h: &Harness, path: &str, body: Value) -> Resp {
    h.call(Method::POST, path, Some(body), None).await
}

async fn alive(h: &Harness, cookie: &str) -> bool {
    h.get("/api/me", cookie).await.body["user"].is_object()
        && h.get("/api/me/sessions", cookie).await.status == StatusCode::OK
}

async fn join(h: &Harness, owner: &str, ws: &str, email: &str, role: &str) -> (String, Uuid) {
    let person = h.user(email, Some(owner)).await;
    h.t.add_member(ws.parse().unwrap(), person.1, role).await;
    person
}

async fn count(h: &Harness, sql: &str) -> i64 {
    // The owner role is under row-level security too, unless the system runs.
    let mut tx = h.t.owner.begin().await.unwrap();
    sqlx::query("set local application_name = 'tc_system'")
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query_scalar(sql).fetch_one(&mut *tx).await.unwrap()
}

async fn kinds(h: &Harness, cookie: &str, path: &str) -> Vec<String> {
    let r = h.get(path, cookie).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    r.body["events"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| {
            format!(
                "{}:{}",
                e["kind"].as_str().unwrap(),
                e["outcome"].as_str().unwrap()
            )
        })
        .collect()
}

async fn admin_link(h: &Harness, email: &str) -> String {
    let link = tc_http::account::administrator_link(&h.t.db, "http://kanban.test", email)
        .await
        .unwrap()
        .expect("an account");
    link.rsplit('/').next().unwrap().to_string()
}

async fn token_for(h: &Harness, cookie: &str) -> String {
    let r = h
        .post(
            "/api/me/tokens",
            json!({ "name": "Laptop", "scopes": ["write"], "expires_in_days": 30 }),
            cookie,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    r.body["secret"]
        .as_str()
        .or(r.body["token"].as_str())
        .unwrap_or_else(|| panic!("{}", r.body))
        .to_string()
}

// ------------------------------------------------------------------- password

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn changing_a_password_checks_it_and_signs_out_every_other_browser() {
    let h = Harness::new().await;
    let (here, _) = h.user("ann@example.com", None).await;
    let there = cookie_of(&sign_in(&h, "ann@example.com", PASSWORD).await);
    let link = admin_link(&h, "ann@example.com").await;
    let change = |current: &str, new: &str| {
        let body = json!({ "current_password": current, "new_password": new });
        let (h, here) = (&h, here.clone());
        async move { h.post("/api/me/password", body, &here).await }
    };

    for (current, new, code) in [
        ("not my password", NEW, "wrong_password"),
        (PASSWORD, "short", "password_too_short"),
        (PASSWORD, "password123", "password_too_common"),
        (PASSWORD, PASSWORD, "password_unchanged"),
    ] {
        let r = change(current, new).await;
        assert_eq!(
            (r.status, r.code()),
            (StatusCode::UNPROCESSABLE_ENTITY, code),
            "{}",
            r.body
        );
    }
    assert!(alive(&h, &there).await, "a refused change signs nobody out");

    let r = change(PASSWORD, NEW).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);
    let renewed = cookie_of(&r);
    assert_ne!(renewed, here);
    assert!(alive(&h, &renewed).await);
    assert!(!alive(&h, &here).await, "the old session was replaced");
    assert!(!alive(&h, &there).await);
    let old = sign_in(&h, "ann@example.com", PASSWORD).await;
    assert_eq!(old.status, StatusCode::UNAUTHORIZED);
    assert_eq!(
        sign_in(&h, "ann@example.com", NEW).await.status,
        StatusCode::OK
    );
    let r = anyone(
        &h,
        "/api/auth/password-reset/check",
        json!({ "token": link }),
    )
    .await;
    assert_eq!(r.body["state"], "superseded");

    let log = kinds(&h, &renewed, "/api/me/security-events?group=password").await;
    assert_eq!(
        log,
        [
            "password_changed:success",
            "password_changed:failure",
            "password_reset_link:success"
        ]
    );
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn access_tokens_survive_a_new_password_unless_asked_otherwise() {
    let h = Harness::new().await;
    let (cookie, id) = h.user("ann@example.com", None).await;
    token_for(&h, &cookie).await;
    let working =
        format!("select count(*) from access_tokens where user_id = '{id}' and revoked_at is null");
    let r = h
        .post(
            "/api/me/password",
            json!({ "current_password": PASSWORD, "new_password": NEW }),
            &cookie,
        )
        .await;
    let cookie = cookie_of(&r);
    assert_eq!(count(&h, &working).await, 1);
    let r = h
        .post(
            "/api/me/password",
            json!({ "current_password": NEW, "new_password": PASSWORD, "revoke_integrations": true }),
            &cookie,
        )
        .await;
    let cookie = cookie_of(&r);
    assert_eq!(count(&h, &working).await, 0);
    assert!(
        kinds(&h, &cookie, "/api/me/security-events?group=integrations")
            .await
            .contains(&"integrations_revoked:success".to_string())
    );
    h.t.cleanup().await;
}

// ------------------------------------------------------------------- recovery

/// Accepts mail like a real server and keeps what it got.
async fn mail_server() -> (u16, Arc<Mutex<Vec<String>>>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let got = Arc::new(Mutex::new(Vec::new()));
    let inbox = got.clone();
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let inbox = inbox.clone();
            tokio::spawn(async move {
                let (read, mut write) = stream.into_split();
                let mut lines = BufReader::new(read).lines();
                write.write_all(b"220 stand-in\r\n").await.unwrap();
                while let Ok(Some(line)) = lines.next_line().await {
                    let word = line.split(' ').next().unwrap_or("").to_uppercase();
                    let answer: &[u8] = match word.as_str() {
                        "DATA" => {
                            write.write_all(b"354 go\r\n").await.unwrap();
                            let mut mail = String::new();
                            while let Ok(Some(l)) = lines.next_line().await {
                                if l == "." {
                                    break;
                                }
                                mail.push_str(&l);
                                mail.push('\n');
                            }
                            // Undo quoted-printable, as a mail program does.
                            let mail = mail.replace("=\n", "").replace("=3D", "=");
                            inbox.lock().unwrap().push(mail);
                            b"250 ok\r\n"
                        }
                        "QUIT" => b"221 bye\r\n",
                        _ => b"250 ok\r\n",
                    };
                    if write.write_all(answer).await.is_err() || word == "QUIT" {
                        break;
                    }
                }
            });
        }
    });
    (port, got)
}

fn mail_to(port: u16) -> tc_http::mail::MailSettings {
    tc_http::mail::MailSettings::new(
        "127.0.0.1",
        Some(port),
        "none",
        None,
        "Kanban Craft <kanban@example.test>",
    )
    .unwrap()
}

async fn wait_for<T>(mut ask: impl FnMut() -> Option<T>) -> T {
    for _ in 0..200 {
        if let Some(found) = ask() {
            return found;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    panic!("it never happened");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_forgotten_password_is_recovered_by_email() {
    let (port, inbox) = mail_server().await;
    let h = Harness::with(|s| {
        s.mail = Some(mail_to(port));
        s.public_url = "https://kanban.test".into();
    })
    .await;
    let (cookie, id) = h.user("ann@example.com", None).await;
    token_for(&h, &cookie).await;
    assert_eq!(
        h.call(Method::GET, "/api/instance", None, None).await.body["password_reset"],
        "email"
    );

    // Known or not, the answer is the same to the byte.
    let known = anyone(
        &h,
        "/api/auth/password-reset",
        json!({ "email": "Ann@Example.com" }),
    )
    .await;
    let unknown = anyone(
        &h,
        "/api/auth/password-reset",
        json!({ "email": "nobody@example.com" }),
    )
    .await;
    assert_eq!(known.status, StatusCode::ACCEPTED);
    assert_eq!((known.status, known.body), (unknown.status, unknown.body));

    let mail = wait_for(|| inbox.lock().unwrap().first().cloned()).await;
    assert!(mail.contains("To: ann@example.com") && mail.contains("30 minutes"));
    let start = mail
        .find("https://kanban.test/#/reset-password/")
        .expect("a link");
    let token: String = mail[start..]
        .trim_start_matches("https://kanban.test/#/reset-password/")
        .chars()
        .take(43)
        .collect();

    // Only its fingerprint is in the database.
    assert_eq!(
        count(
            &h,
            &format!("select count(*) from password_resets where user_id = '{id}'")
        )
        .await,
        1
    );
    let stored: Vec<u8> = sqlx::query_scalar("select token_hash from password_resets")
        .fetch_one(&h.t.owner)
        .await
        .unwrap();
    assert_ne!(stored, token.as_bytes());

    let check = anyone(
        &h,
        "/api/auth/password-reset/check",
        json!({ "token": token }),
    )
    .await;
    assert_eq!(check.body["state"], "valid");
    let bad = anyone(
        &h,
        "/api/auth/password-reset/complete",
        json!({ "token": token, "new_password": "password123" }),
    )
    .await;
    assert_eq!(
        (bad.status, bad.code()),
        (StatusCode::UNPROCESSABLE_ENTITY, "password_too_common")
    );
    let done = anyone(
        &h,
        "/api/auth/password-reset/complete",
        json!({ "token": token, "new_password": NEW, "revoke_integrations": true }),
    )
    .await;
    assert_eq!(done.status, StatusCode::NO_CONTENT, "{}", done.body);
    assert!(
        done.headers.get(header::SET_COOKIE).is_none(),
        "the person signs in themselves"
    );
    assert!(!alive(&h, &cookie).await, "every browser is signed out");
    let again = anyone(
        &h,
        "/api/auth/password-reset/complete",
        json!({ "token": token, "new_password": PASSWORD }),
    )
    .await;
    assert_eq!(
        (again.status, again.code()),
        (StatusCode::GONE, "reset_used")
    );

    let cookie = cookie_of(&sign_in(&h, "ann@example.com", NEW).await);
    let log = h
        .get("/api/me/security-events", &cookie)
        .await
        .body
        .to_string();
    assert!(log.contains("password_reset_requested") && log.contains("password_reset_completed"));
    assert!(!log.contains(&token) && !log.contains("reset-password"));
    assert_eq!(
        count(
            &h,
            "select count(*) from access_tokens where revoked_at is null"
        )
        .await,
        0
    );
    assert_eq!(
        inbox.lock().unwrap().len(),
        1,
        "nothing for the unknown address"
    );
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_unreachable_mail_server_is_noted_and_gives_nothing_away() {
    let h = Harness::with(|s| s.mail = Some(mail_to(1))).await;
    let (cookie, _) = h.user("ann@example.com", None).await;
    let r = anyone(
        &h,
        "/api/auth/password-reset",
        json!({ "email": "ann@example.com" }),
    )
    .await;
    assert_eq!(r.status, StatusCode::ACCEPTED);
    for _ in 0..200 {
        if !kinds(&h, &cookie, "/api/me/security-events?group=password")
            .await
            .is_empty()
        {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert_eq!(
        kinds(&h, &cookie, "/api/me/security-events?group=password").await,
        ["password_reset_requested:failure"]
    );
    assert!(alive(&h, &cookie).await);
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn without_email_the_administrator_sees_the_request_and_makes_a_link() {
    let h = Harness::new().await;
    let (admin, _) = h.user("admin@example.com", None).await;
    let (_, bob) = h.user("bob@example.com", Some(&admin)).await;
    assert_eq!(
        h.call(Method::GET, "/api/instance", None, None).await.body["password_reset"],
        "administrator"
    );
    for email in ["bob@example.com", "nobody@example.com"] {
        let r = anyone(&h, "/api/auth/password-reset", json!({ "email": email })).await;
        assert_eq!(r.status, StatusCode::ACCEPTED);
    }
    let mut seen = Vec::new();
    for _ in 0..100 {
        let r = h
            .get("/api/admin/security-events?group=password", &admin)
            .await;
        seen = r.body["events"].as_array().unwrap().clone();
        if !seen.is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0]["user_id"], bob.to_string());
    assert_eq!(seen[0]["user_email"], "bob@example.com");
    assert_eq!(count(&h, "select count(*) from password_resets").await, 0);

    assert!(
        tc_http::account::administrator_link(&h.t.db, "x", "nobody@example.com")
            .await
            .unwrap()
            .is_none()
    );
    // A second link replaces the first.
    let first = admin_link(&h, "bob@example.com").await;
    let second = admin_link(&h, "bob@example.com").await;
    let r = anyone(
        &h,
        "/api/auth/password-reset/complete",
        json!({ "token": first, "new_password": NEW }),
    )
    .await;
    assert_eq!((r.status, r.code()), (StatusCode::GONE, "reset_superseded"));
    let r = anyone(
        &h,
        "/api/auth/password-reset/complete",
        json!({ "token": second, "new_password": NEW }),
    )
    .await;
    assert_eq!(r.status, StatusCode::NO_CONTENT);
    assert_eq!(
        sign_in(&h, "bob@example.com", NEW).await.status,
        StatusCode::OK
    );
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_link_expires_and_two_attempts_at_once_use_it_once() {
    let h = Harness::new().await;
    h.user("ann@example.com", None).await;
    let token = admin_link(&h, "ann@example.com").await;
    let minutes: f64 = sqlx::query_scalar(
        "select (extract(epoch from expires_at - created_at) / 60)::float8 from password_resets",
    )
    .fetch_one(&h.t.owner)
    .await
    .unwrap();
    assert!((minutes - 30.0).abs() < 0.1, "{minutes}");
    sqlx::query(
        "update password_resets set created_at = now() - interval '31 minutes', expires_at = now() - interval '1 minute'",
    )
    .execute(&h.t.owner)
    .await
    .unwrap();
    let r = anyone(
        &h,
        "/api/auth/password-reset/check",
        json!({ "token": token }),
    )
    .await;
    assert_eq!(r.body["state"], "expired");
    let r = anyone(
        &h,
        "/api/auth/password-reset/complete",
        json!({ "token": token, "new_password": NEW }),
    )
    .await;
    assert_eq!((r.status, r.code()), (StatusCode::GONE, "reset_expired"));
    for wrong in ["", "short", &"x".repeat(43), "'; drop table users; --"] {
        let r = anyone(
            &h,
            "/api/auth/password-reset/check",
            json!({ "token": wrong }),
        )
        .await;
        assert_eq!(r.body["state"], "unknown");
    }

    let token = admin_link(&h, "ann@example.com").await;
    let attempt = |password: &'static str| {
        anyone(
            &h,
            "/api/auth/password-reset/complete",
            json!({ "token": token, "new_password": password }),
        )
    };
    let (a, b, c) = tokio::join!(
        attempt("first long passphrase"),
        attempt("second long passphrase"),
        attempt("third long passphrase")
    );
    let mut statuses = [a.status, b.status, c.status].map(|s| s.as_u16());
    statuses.sort();
    assert_eq!(statuses, [204, 410, 410]);
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn asking_for_links_is_limited_per_address_and_per_account() {
    let (port, inbox) = mail_server().await;
    let h = Harness::with(|s| {
        s.mail = Some(mail_to(port));
        s.rate_limits.reset_per_hour_account = 2;
        s.rate_limits.reset_per_hour_ip = 5;
    })
    .await;
    h.user("ann@example.com", None).await;
    for i in 0..5 {
        let r = anyone(
            &h,
            "/api/auth/password-reset",
            json!({ "email": "ann@example.com" }),
        )
        .await;
        assert_eq!(r.status, StatusCode::ACCEPTED, "request {i} tells nothing");
    }
    let r = anyone(
        &h,
        "/api/auth/password-reset",
        json!({ "email": "ann@example.com" }),
    )
    .await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS);
    wait_for(|| (inbox.lock().unwrap().len() == 2).then_some(())).await;
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert_eq!(inbox.lock().unwrap().len(), 2);
    h.t.cleanup().await;
}

// -------------------------------------------------------------------- profile

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_profile_is_saved_checked_and_shown_to_everyone_on_the_board() {
    let h = Harness::new().await;
    let (ann, ann_id) = h.user("ann@example.com", None).await;
    let b = board_with_lists(&h, &ann, &["To do"]).await;
    let (bob, _) = join(&h, &ann, &b.ws, "bob@example.com", "member").await;
    let put = |body: Value| h.call(Method::PUT, "/api/me/profile", Some(body), Some(&ann));

    let fresh = h.get("/api/me/profile", &ann).await;
    for unset in [
        "avatar_color",
        "avatar_initials",
        "format_locale",
        "time_zone",
    ] {
        assert!(fresh.body["user"][unset].is_null(), "nothing is made up");
    }
    let r = put(json!({
        "display_name": "  Анна Østergård 林  ", "avatar_color": "teal", "avatar_initials": "АØ",
        "format_locale": "de-DE", "time_zone": "Asia/Kathmandu"
    }))
    .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let user = &r.body["user"];
    assert_eq!(user["display_name"], "Анна Østergård 林");
    assert_eq!(
        (&user["avatar_color"], &user["avatar_initials"]),
        (&json!("teal"), &json!("АØ"))
    );
    assert_eq!(
        (&user["format_locale"], &user["time_zone"]),
        (&json!("de-DE"), &json!("Asia/Kathmandu"))
    );

    let ok = json!({ "display_name": "Ann", "avatar_color": null, "avatar_initials": null, "format_locale": null, "time_zone": null });
    for (field, value, code) in [
        ("display_name", json!("   "), "required"),
        ("display_name", json!("x".repeat(200)), "too_long"),
        ("avatar_color", json!("#ff0000"), "invalid_color"),
        ("avatar_initials", json!("ABCD"), "too_long"),
        ("avatar_initials", json!("<b"), "invalid_characters"),
        ("format_locale", json!("xx-YY"), "invalid_locale"),
        ("time_zone", json!("Mars/Olympus"), "invalid_time_zone"),
    ] {
        let mut body = ok.clone();
        body[field] = value;
        let r = put(body).await;
        assert_eq!(
            (r.status, r.code()),
            (StatusCode::UNPROCESSABLE_ENTITY, code),
            "{field}: {}",
            r.body
        );
    }
    // Refused changes changed nothing, and it holds after signing in again.
    let again = cookie_of(&sign_in(&h, "ann@example.com", PASSWORD).await);
    assert_eq!(
        h.get("/api/me", &again).await.body["user"]["time_zone"],
        "Asia/Kathmandu"
    );

    // Others see the avatar, not the preferences.
    let card = add_card(&h, &ann, &b, &b.lists[0], "Card").await;
    let members = h
        .get(&format!("/api/workspaces/{}/members", b.ws), &bob)
        .await;
    let me = members.body["members"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["user_id"] == ann_id.to_string())
        .unwrap()
        .clone();
    assert_eq!(me["avatar"], "teal/АØ", "{me}");
    assert!(me.get("time_zone").is_none());
    let activity = h
        .get(
            &format!("{}/cards/{}", b.base(), card["id"].as_str().unwrap()),
            &bob,
        )
        .await;
    assert!(
        activity.body.to_string().contains("teal/АØ"),
        "{}",
        activity.body
    );
    assert!(h
        .get(&b.base(), &bob)
        .await
        .body
        .to_string()
        .contains("teal/АØ"));
    h.t.cleanup().await;
}

// ------------------------------------------------------------------- sessions

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn sessions_are_listed_and_ended_one_by_one_or_all_and_never_by_others() {
    let h = Harness::new().await;
    let (one, _) = h.user("ann@example.com", None).await;
    let two = cookie_of(&sign_in(&h, "ann@example.com", PASSWORD).await);
    let three = cookie_of(&sign_in(&h, "ann@example.com", PASSWORD).await);
    let (bob, _) = h.user("bob@example.com", Some(&one)).await;

    let list = h.get("/api/me/sessions", &one).await;
    let rows = list.body["sessions"].as_array().unwrap().clone();
    assert_eq!(rows.len(), 3);
    assert_eq!(rows.iter().filter(|r| r["current"] == true).count(), 1);
    for r in &rows {
        for field in ["created_at", "last_seen_at", "expires_at"] {
            assert!(r[field].is_string());
        }
        assert!(r.get("token").is_none() && r.get("token_hash").is_none());
    }
    let mine = |cookie: String| {
        let h = &h;
        async move {
            h.get("/api/me/sessions", &cookie).await.body["sessions"]
                .as_array()
                .unwrap()
                .iter()
                .find(|r| r["current"] == true)
                .unwrap()["id"]
                .as_str()
                .unwrap()
                .to_string()
        }
    };
    let second = mine(two.clone()).await;
    let end = |id: String, cookie: String| {
        let h = &h;
        async move {
            h.call(
                Method::DELETE,
                &format!("/api/me/sessions/{id}"),
                None,
                Some(&cookie),
            )
            .await
        }
    };
    let r = end(second.clone(), bob.clone()).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND, "not theirs to end");
    assert!(alive(&h, &two).await);

    let r = end(second.clone(), one.clone()).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT);
    assert!(r.headers.get(header::SET_COOKIE).is_none());
    assert!(!alive(&h, &two).await && alive(&h, &one).await && alive(&h, &three).await);
    assert_eq!(
        end(second, one.clone()).await.status,
        StatusCode::NOT_FOUND,
        "ended only once"
    );

    let r = h
        .post("/api/me/sessions/end", json!({ "everywhere": false }), &one)
        .await;
    assert_eq!((r.status, &r.body["ended"]), (StatusCode::OK, &json!(1)));
    assert!(alive(&h, &one).await && !alive(&h, &three).await);

    let four = cookie_of(&sign_in(&h, "ann@example.com", PASSWORD).await);
    let r = h
        .post("/api/me/sessions/end", json!({ "everywhere": true }), &one)
        .await;
    assert_eq!(r.body["ended"], 2);
    assert!(!alive(&h, &one).await && !alive(&h, &four).await);
    assert!(alive(&h, &bob).await, "nobody else is signed out");

    // An expired session isn't listed, opens nothing, and is tidied up.
    let five = cookie_of(&sign_in(&h, "ann@example.com", PASSWORD).await);
    sqlx::query("update sessions set idle_expires_at = now() - interval '1 second' where user_id = (select id from users where email = 'ann@example.com')")
        .execute(&h.t.owner)
        .await
        .unwrap();
    assert!(!alive(&h, &five).await);
    assert_eq!(h.t.db.delete_expired_sessions().await.unwrap(), 1);
    h.t.cleanup().await;
}

// --------------------------------------------------------------- security log

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_security_log_shows_people_their_own_and_administrators_everything() {
    let h = Harness::new().await;
    let (admin, _) = h.user("admin@example.com", None).await;
    let (bob, bob_id) = h.user("bob@example.com", Some(&admin)).await;
    let (eve, _) = h.user("eve@example.com", Some(&admin)).await;
    sign_in(&h, "bob@example.com", "wrong password here").await;
    sign_in(&h, "who.is.this@example.com", "secret typed by mistake").await;
    let ws = h
        .post("/api/workspaces", json!({ "name": "Bob's studio" }), &bob)
        .await
        .body["workspace"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let r = h
        .call(
            Method::PUT,
            &format!("/api/workspaces/{ws}/retention"),
            Some(json!({ "archived_days": 90, "activity_days": null, "confirmed": true })),
            Some(&bob),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);

    let mine = kinds(&h, &bob, "/api/me/security-events").await;
    assert_eq!(
        mine,
        [
            "retention_changed:success",
            "sign_in:failure",
            "account_created:success"
        ]
    );
    assert!(!kinds(&h, &eve, "/api/me/security-events")
        .await
        .contains(&"sign_in:failure".to_string()));
    for (cookie, status) in [
        (Some(&bob), StatusCode::FORBIDDEN),
        (None, StatusCode::UNAUTHORIZED),
    ] {
        for path in ["/api/admin/security-events", "/api/admin/installation"] {
            let r = h
                .call(Method::GET, path, None, cookie.map(|c| c.as_str()))
                .await;
            assert_eq!(r.status, status);
        }
    }

    let all = h.get("/api/admin/security-events", &admin).await.body;
    let text = all.to_string();
    assert!(!text.contains("who.is.this") && !text.contains("typed by mistake"));
    assert!(!text.contains("wrong password here"));
    let events = all["events"].as_array().unwrap();
    let unknown = events
        .iter()
        .find(|e| e["data"]["unknown"] == true)
        .expect("the failed sign-in with an unknown address");
    assert!(unknown["user_id"].is_null());
    let retention = events
        .iter()
        .find(|e| e["kind"] == "retention_changed")
        .unwrap();
    assert_eq!(retention["user_id"], bob_id.to_string());
    assert!(
        retention["workspace_name"].is_null(),
        "an administrator who isn't a member doesn't learn the name"
    );

    // Filters.
    let only = kinds(&h, &admin, "/api/admin/security-events?group=workspaces").await;
    assert_eq!(only, ["retention_changed:success"]);
    let none = kinds(
        &h,
        &admin,
        "/api/admin/security-events?from=2099-01-01T00:00:00Z",
    )
    .await;
    assert!(none.is_empty());
    for bad in ["group=everything", "from=yesterday"] {
        let r = h
            .get(&format!("/api/admin/security-events?{bad}"), &admin)
            .await;
        assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{bad}");
    }

    // Pages: newest first, nothing twice, nothing left out.
    for _ in 0..70 {
        h.t.db
            .record_event(&tc_store::security::NewEvent::own("sign_in", bob_id))
            .await
            .unwrap();
    }
    let (mut seen, mut before, mut pages) = (Vec::new(), String::new(), 0);
    loop {
        let r = h
            .get(&format!("/api/me/security-events?{before}"), &bob)
            .await
            .body;
        for e in r["events"].as_array().unwrap() {
            seen.push((
                e["at"].as_str().unwrap().to_string(),
                e["id"].as_str().unwrap().to_string(),
            ));
        }
        pages += 1;
        match r["next"].as_str() {
            Some(next) => before = format!("before={next}"),
            None => break,
        }
    }
    assert_eq!((seen.len(), pages), (73, 3));
    let mut ids: Vec<_> = seen.iter().map(|s| &s.1).collect();
    ids.sort();
    ids.dedup();
    assert_eq!(ids.len(), 73);

    // Nobody can change or remove an entry, not even through the database role.
    for sql in [
        "update security_events set outcome = 'success'",
        "delete from security_events",
    ] {
        assert!(sqlx::query(sql).execute(&h.t.db.pool).await.is_err());
    }
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_log_is_kept_as_long_as_the_administrator_says() {
    let h = Harness::new().await;
    let (admin, id) = h.user("admin@example.com", None).await;
    let show = h.get("/api/admin/installation", &admin).await.body;
    assert_eq!(show["security_log_days"], 180);
    for (at, n) in [("200 days", 2), ("100 days", 3), ("10 days", 4)] {
        for _ in 0..n {
            let mut tx = h.t.owner.begin().await.unwrap();
            sqlx::query("set local application_name = 'tc_system'")
                .execute(&mut *tx)
                .await
                .unwrap();
            sqlx::query("insert into security_events (id, at, kind, user_id) values (gen_random_uuid(), now() - $1::interval, 'sign_in', $2)")
                .bind(at).bind(id).execute(&mut *tx).await.unwrap();
            tx.commit().await.unwrap();
        }
    }
    assert_eq!(h.t.db.prune_security_events().await.unwrap(), 2);
    let put = |days: i64| {
        h.call(
            Method::PUT,
            "/api/admin/installation",
            Some(json!({ "security_log_days": days })),
            Some(&admin),
        )
    };
    for wrong in [0, 29, 3651] {
        assert_eq!(put(wrong).await.status, StatusCode::UNPROCESSABLE_ENTITY);
    }
    assert_eq!(put(60).await.body["security_log_days"], 60);
    assert_eq!(h.t.db.prune_security_events().await.unwrap(), 3);
    assert_eq!(h.t.db.prune_security_events().await.unwrap(), 0);
    assert!(kinds(&h, &admin, "/api/me/security-events")
        .await
        .contains(&"security_log_changed:success".to_string()));
    h.t.cleanup().await;
}

// ----------------------------------------------------------- deleting accounts

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn deleting_an_account_keeps_shared_work_and_removes_the_person() {
    let h = Harness::new().await;
    let (ann, _) = h.user("ann@example.com", None).await;
    let b = board_with_lists(&h, &ann, &["To do"]).await;
    let (bob, bob_id) = join(&h, &ann, &b.ws, "bob@example.com", "admin").await;
    let elsewhere = cookie_of(&sign_in(&h, "bob@example.com", PASSWORD).await);
    let named = json!({ "display_name": "Bob Builder", "avatar_color": "red", "avatar_initials": "BB", "format_locale": null, "time_zone": null });
    let r = h
        .call(Method::PUT, "/api/me/profile", Some(named), Some(&bob))
        .await;
    assert_eq!(r.status, StatusCode::OK);
    token_for(&h, &bob).await;
    let link = admin_link(&h, "bob@example.com").await;
    let card = add_card(&h, &bob, &b, &b.lists[0], "Bob's plan").await;
    let card_path = format!("{}/cards/{}", b.base(), card["id"].as_str().unwrap());
    let r = h
        .post(
            &format!("{card_path}/comments"),
            json!({ "body": "Ask Bob about this" }),
            &bob,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let r = h
        .call(
            Method::PUT,
            &format!("{card_path}/assignees/{bob_id}"),
            None,
            Some(&ann),
        )
        .await;
    assert!(r.status.is_success(), "{} {}", r.status, r.body);

    let look = h.get("/api/me/deletion", &bob).await;
    assert_eq!(look.status, StatusCode::OK, "{}", look.body);
    assert_eq!(look.body["last_admin"], false);
    assert_eq!(look.body["workspaces"][0]["sole_owner"], false);
    assert_eq!(
        (&look.body["comments"], &look.body["tokens"]),
        (&json!(1), &json!(1))
    );
    let mut rx = h.hub.subscribe(tc_http::realtime::Topic::User(bob_id));

    for (body, code) in [
        (
            json!({ "password": "not it at all", "acknowledged": true }),
            "wrong_password",
        ),
        (
            json!({ "password": PASSWORD, "acknowledged": false }),
            "not_acknowledged",
        ),
    ] {
        let r = h.post("/api/me/deletion", body, &bob).await;
        assert_eq!(
            (r.status, r.code()),
            (StatusCode::UNPROCESSABLE_ENTITY, code)
        );
    }
    assert!(alive(&h, &bob).await);
    let r = h
        .post(
            "/api/me/deletion",
            json!({ "password": PASSWORD, "acknowledged": true }),
            &bob,
        )
        .await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);
    assert!(rx.try_recv().is_ok(), "open windows are told");

    assert!(!alive(&h, &bob).await && !alive(&h, &elsewhere).await);
    assert_eq!(
        sign_in(&h, "bob@example.com", PASSWORD).await.status,
        StatusCode::UNAUTHORIZED
    );
    let r = anyone(
        &h,
        "/api/auth/password-reset/check",
        json!({ "token": link }),
    )
    .await;
    assert_eq!(r.body["state"], "unknown");

    // The work is all there, by a former member, with typed text untouched.
    let board = h.get(&b.base(), &ann).await;
    assert_eq!(board.body["board"]["cards"][0]["title"], "Bob's plan");
    let text = h.get(&card_path, &ann).await.body.to_string();
    assert!(text.contains("Ask Bob about this"), "{text}");
    assert!(text.contains("Former member"), "{text}");
    let members = h
        .get(&format!("/api/workspaces/{}/members", b.ws), &ann)
        .await;
    assert_eq!(members.body["members"].as_array().unwrap().len(), 1);
    let activity = h.get(&card_path, &ann).await;
    for gone in ["Bob Builder", "red/BB", "bob@example.com"] {
        assert!(
            !activity.body.to_string().contains(gone),
            "{}",
            activity.body
        );
    }

    for (what, sql) in [
        (
            "sessions",
            "select count(*) from sessions where user_id = '$'",
        ),
        (
            "tokens",
            "select count(*) from access_tokens where user_id = '$'",
        ),
        (
            "links",
            "select count(*) from password_resets where user_id = '$'",
        ),
        (
            "memberships",
            "select count(*) from workspace_members where user_id = '$'",
        ),
        (
            "assignments",
            "select count(*) from card_assignees where user_id = '$'",
        ),
        (
            "notifications",
            "select count(*) from notifications where user_id = '$'",
        ),
        (
            "the address",
            "select count(*) from users where email::text like '%bob%'",
        ),
        (
            "devices",
            "select count(*) from security_events where user_id = '$' and device is not null",
        ),
    ] {
        let n = count(&h, &sql.replace('$', &bob_id.to_string())).await;
        assert_eq!(n, 0, "{what} remain");
    }
    // The address is free again, for a new and unrelated account.
    let (again, new_id) = h.user("bob@example.com", Some(&ann)).await;
    assert_ne!(new_id, bob_id);
    assert!(h.get("/api/workspaces", &again).await.body["workspaces"]
        .as_array()
        .unwrap()
        .is_empty());
    let log = h
        .get("/api/admin/security-events?group=account", &ann)
        .await
        .body;
    let entry = log["events"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["kind"] == "account_deleted")
        .unwrap()
        .clone();
    assert_eq!(entry["user_name"], "Former member");
    assert!(entry["user_email"].is_null());
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_only_owner_and_the_last_administrator_cannot_disappear() {
    let h = Harness::new().await;
    let (admin, admin_id) = h.user("admin@example.com", None).await;
    let (ann, ann_id) = h.user("ann@example.com", Some(&admin)).await;
    let b = board_with_lists(&h, &ann, &["To do"]).await;
    let (_, bob_id) = join(&h, &admin, &b.ws, "bob@example.com", "member").await;
    let alone = h
        .post("/api/workspaces", json!({ "name": "Just mine" }), &ann)
        .await
        .body["workspace"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let go = |cookie: String, drop: Value| {
        let h = &h;
        async move {
            h.post(
                "/api/me/deletion",
                json!({ "password": PASSWORD, "acknowledged": true, "delete_workspaces": drop }),
                &cookie,
            )
            .await
        }
    };

    // The last administrator, whatever else.
    let look = h.get("/api/me/deletion", &admin).await;
    assert_eq!(look.body["last_admin"], true);
    let r = go(admin.clone(), json!([])).await;
    assert_eq!((r.status, r.code()), (StatusCode::CONFLICT, "last_admin"));
    assert!(alive(&h, &admin).await);

    // The only owner of a shared workspace, even when asking to delete it.
    let before = count(&h, "select count(*) from workspace_members").await;
    for drop in [json!([]), json!([alone]), json!([alone, b.ws])] {
        let r = go(ann.clone(), drop).await;
        assert_eq!((r.status, r.code()), (StatusCode::CONFLICT, "last_owner"));
    }
    assert!(alive(&h, &ann).await, "a refused deletion leaves no trace");
    assert_eq!(
        count(&h, "select count(*) from workspace_members").await,
        before
    );
    assert_eq!(count(&h, "select count(*) from workspaces").await, 2);

    // Handing the shared one over leaves the private one, which must be chosen.
    let r = h
        .post(
            &format!("/api/workspaces/{}/transfer-ownership", b.ws),
            json!({ "user_id": bob_id, "confirm_name": "Studio" }),
            &ann,
        )
        .await;
    assert!(r.status.is_success(), "{} {}", r.status, r.body);
    let r = go(ann.clone(), json!([])).await;
    assert_eq!(r.code(), "last_owner", "nothing is deleted unasked");
    let r = go(ann.clone(), json!([alone])).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);
    assert_eq!(count(&h, "select count(*) from workspaces").await, 1);

    // With a second administrator the first may go.
    let (carl, _) = h.user("carl@example.com", Some(&admin)).await;
    let (granted, new) =
        h.t.db
            .grant_admin("carl@example.com")
            .await
            .unwrap()
            .unwrap();
    assert!(new && granted.is_instance_admin);
    assert_eq!(go(admin, json!([])).await.status, StatusCode::NO_CONTENT);
    assert_eq!(
        go(carl, json!([])).await.code(),
        "last_admin",
        "now they are the last one"
    );
    let gone = count(
        &h,
        "select count(*) from users where deleted_at is not null",
    )
    .await;
    assert_eq!(gone, 2);
    let _ = (admin_id, ann_id);
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_owners_leaving_at_once_still_leave_one() {
    let h = Harness::new().await;
    let (admin, _) = h.user("admin@example.com", None).await;
    for round in 0..4 {
        let (a, _) = h.user(&format!("a{round}@example.com"), Some(&admin)).await;
        let ws = h
            .post("/api/workspaces", json!({ "name": "Shared" }), &a)
            .await
            .body["workspace"]["id"]
            .as_str()
            .unwrap()
            .to_string();
        let (b, _) = join(&h, &admin, &ws, &format!("b{round}@example.com"), "owner").await;
        let body = json!({ "password": PASSWORD, "acknowledged": true });
        let (x, y) = tokio::join!(
            h.post("/api/me/deletion", body.clone(), &a),
            h.post("/api/me/deletion", body.clone(), &b)
        );
        let mut got = [x.status.as_u16(), y.status.as_u16()];
        got.sort();
        assert_eq!(got, [204, 409], "{} {}", x.body, y.body);
        let owners = count(
            &h,
            &format!("select count(*) from workspace_members where workspace_id = '{ws}' and role = 'owner'"),
        )
        .await;
        assert_eq!(owners, 1);
    }
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_failure_halfway_through_a_deletion_undoes_everything() {
    let h = Harness::new().await;
    let (admin, _) = h.user("admin@example.com", None).await;
    let (bob, id) = h.user("bob@example.com", Some(&admin)).await;
    token_for(&h, &bob).await;
    // The very last step fails, as a full disk or a lost connection would.
    sqlx::raw_sql(
        "create function fail_now() returns trigger language plpgsql as $$ begin raise exception 'disk full'; end $$;
         create trigger fail_now before update on users for each row when (new.deleted_at is not null) execute function fail_now();",
    )
    .execute(&h.t.owner)
    .await
    .unwrap();
    let r = h
        .post(
            "/api/me/deletion",
            json!({ "password": PASSWORD, "acknowledged": true }),
            &bob,
        )
        .await;
    assert_eq!(r.status, StatusCode::INTERNAL_SERVER_ERROR);
    assert!(!r.body.to_string().contains("disk full"));
    assert!(alive(&h, &bob).await);
    assert_eq!(
        count(
            &h,
            &format!("select count(*) from access_tokens where user_id = '{id}'")
        )
        .await,
        1
    );
    assert_eq!(
        sign_in(&h, "bob@example.com", PASSWORD).await.status,
        StatusCode::OK
    );
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn after_a_restore_everybody_signs_in_again() {
    let h = Harness::new().await;
    let (cookie, _) = h.user("ann@example.com", None).await;
    token_for(&h, &cookie).await;
    let link = admin_link(&h, "ann@example.com").await;
    assert_eq!(h.t.db.secure_after_restore(false).await.unwrap(), (1, 0));
    assert!(!alive(&h, &cookie).await);
    let r = anyone(
        &h,
        "/api/auth/password-reset/check",
        json!({ "token": link }),
    )
    .await;
    assert_eq!(r.body["state"], "superseded");
    assert_eq!(h.t.db.secure_after_restore(true).await.unwrap(), (0, 1));
    let cookie = cookie_of(&sign_in(&h, "ann@example.com", PASSWORD).await);
    let log = kinds(&h, &cookie, "/api/admin/security-events?group=installation").await;
    assert_eq!(log, ["backup_restored:success", "backup_restored:success"]);
    h.t.cleanup().await;
}
