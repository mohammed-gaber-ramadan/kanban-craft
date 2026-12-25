//! Workspace export (FR-PRV-01, ADR-0032): what is in it, who gets it, that
//! nothing secret or foreign is in it, and that a workspace can be put together
//! again from the file alone, in another database.

mod common;

use axum::http::{header, Method, StatusCode};
use common::{board_in, board_with_lists, Board, Harness};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::io::{Cursor, Read};
use std::time::{Duration, Instant};
use tc_store::export::{LEFT_OUT_COLUMNS, LEFT_OUT_TABLES, TABLES};
use uuid::Uuid;

const PNG: &[u8] = b"\x89PNG\r\n\x1a\nnot much of a picture";

/// Runs an export to its end; returns its line in the list.
async fn export(h: &Harness, ws: &str, cookie: &str, format: &str) -> Value {
    let r = h
        .post(
            &format!("/api/workspaces/{ws}/exports"),
            json!({ "format": format }),
            cookie,
        )
        .await;
    assert_eq!(r.status, StatusCode::ACCEPTED, "{}", r.body);
    let id = r.body["id"].clone();
    finished(h, ws, cookie, &id).await
}

async fn finished(h: &Harness, ws: &str, cookie: &str, id: &Value) -> Value {
    let start = Instant::now();
    loop {
        let r = h
            .get(&format!("/api/workspaces/{ws}/exports"), cookie)
            .await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        let one = r.body["exports"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["id"] == *id)
            .expect("listed")
            .clone();
        if one["status"] != "running" {
            return one;
        }
        assert!(start.elapsed() < Duration::from_secs(60), "{one}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

fn file_path(ws: &str, export: &Value) -> String {
    format!(
        "/api/workspaces/{ws}/exports/{}/file",
        export["id"].as_str().unwrap()
    )
}

async fn download(h: &Harness, ws: &str, cookie: &str, export: &Value) -> Vec<u8> {
    let (status, headers, bytes) = h
        .raw(
            Method::GET,
            &file_path(ws, export),
            Vec::new(),
            "text/plain",
            cookie,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let disposition = headers[header::CONTENT_DISPOSITION].to_str().unwrap();
    assert!(
        disposition.contains(export["file_name"].as_str().unwrap()),
        "{disposition}"
    );
    assert_eq!(headers[header::CACHE_CONTROL], "no-store");
    assert_eq!(bytes.len() as u64, export["size_bytes"].as_u64().unwrap());
    assert_eq!(sha(&bytes), export["sha256"].as_str().unwrap());
    bytes
}

fn sha(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn unzip(bytes: &[u8]) -> BTreeMap<String, Vec<u8>> {
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).expect("a ZIP file");
    (0..zip.len())
        .map(|i| {
            let mut f = zip.by_index(i).unwrap();
            let name = f.name().unwrap().to_string();
            f.enclosed_name().expect("a path inside the folder");
            let mut content = Vec::new();
            f.read_to_end(&mut content).unwrap();
            (name, content)
        })
        .collect()
}

/// Every table and column is either exported or left out on purpose, and every
/// column that names a person is known as one.
#[tokio::test]
async fn nothing_in_the_database_is_undecided() {
    let h = Harness::new().await;
    let columns: Vec<(String, String)> = sqlx::query_as(
        "select table_name::text, column_name::text from information_schema.columns
         where table_schema = 'public'",
    )
    .fetch_all(&h.t.owner)
    .await
    .unwrap();
    let left_out: BTreeSet<&str> = LEFT_OUT_TABLES.iter().map(|(t, _)| *t).collect();
    let mut real: BTreeMap<&str, BTreeSet<&str>> = BTreeMap::new();
    for (t, c) in &columns {
        real.entry(t).or_default().insert(c);
    }
    for t in real.keys() {
        let exported = TABLES.iter().any(|x| x.name == *t);
        assert!(
            exported != left_out.contains(t),
            "decide whether an export has the table {t}"
        );
    }
    for t in TABLES {
        let mut known: BTreeSet<&str> = t.columns.iter().copied().collect();
        assert_eq!(known.len(), t.columns.len(), "{}", t.name);
        for (_, c, _) in LEFT_OUT_COLUMNS.iter().filter(|(x, _, _)| *x == t.name) {
            assert!(known.insert(c), "{}.{c} is both", t.name);
        }
        if t.name != "workspaces" {
            known.insert("workspace_id");
        }
        assert_eq!(
            known, real[t.name],
            "decide about every column of {}",
            t.name
        );
        let people: Vec<String> = sqlx::query_scalar(
            "select a.attname::text from pg_constraint c
             join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
             where c.contype = 'f' and c.conrelid = $1::regclass
               and c.confrelid in ('users'::regclass, 'workspace_members'::regclass)
               and a.attname <> 'workspace_id'",
        )
        .bind(t.name)
        .fetch_all(&h.t.owner)
        .await
        .unwrap();
        for p in people {
            assert!(
                t.people.contains(&p.as_str()),
                "{}.{p} names a person",
                t.name
            );
        }
    }
    h.t.cleanup().await;
}

/// A workspace with something in every exported table.
async fn furnish(h: &Harness, b: &Board, cookie: &str, me: Uuid, other: Uuid) -> Vec<String> {
    let base = b.base();
    let mut cards = Vec::new();
    for (list, title) in [
        (0, "Brief"),
        (0, "رسالة العميل"),
        (1, "Draft \u{1F384} \"quoted\" \\ end"),
    ] {
        let r = h
            .post(
                &format!("{base}/lists/{}/cards", b.lists[list]),
                json!({ "title": title }),
                cookie,
            )
            .await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
        cards.push(
            r.body["card"]["id"]
                .as_str()
                .or(r.body["id"].as_str())
                .unwrap()
                .to_string(),
        );
    }
    let uploads = [
        (
            0usize,
            "Angebot für Müller.txt",
            "text/plain",
            b"line\n".repeat(2000),
        ),
        (0, "photo.png", "image/png", PNG.to_vec()),
        (1, "CON", "application/octet-stream", vec![0, 1, 2, 255]),
    ];
    for (card, name, kind, bytes) in uploads {
        let name: String = name.bytes().map(|b| format!("%{b:02X}")).collect();
        let (status, _, body) = h
            .raw(
                Method::POST,
                &format!(
                    "{base}/cards/{}/attachments/upload?name={name}",
                    cards[card]
                ),
                bytes,
                kind,
                cookie,
            )
            .await;
        assert_eq!(
            status,
            StatusCode::CREATED,
            "{}",
            String::from_utf8_lossy(&body)
        );
    }
    for (method, path, body) in [
        (
            Method::PATCH,
            format!("/cards/{}", cards[0]),
            json!({ "description": "# Goal\n\n**Bold** and <b>not</b> html\n- [x] done", "expected_version": 1 }),
        ),
        (
            Method::POST,
            format!("/cards/{}/comments", cards[0]),
            json!({ "body": "First" }),
        ),
        (
            Method::POST,
            format!("/cards/{}/archive", cards[2]),
            json!({}),
        ),
    ] {
        let r = h
            .call(method, &format!("{base}{path}"), Some(body), Some(cookie))
            .await;
        assert!(r.status.is_success(), "{path}: {}", r.body);
    }
    let logo = h
        .raw(
            Method::PUT,
            &format!("/api/workspaces/{}/logo", b.ws),
            PNG.to_vec(),
            "image/png",
            cookie,
        )
        .await;
    assert!(logo.0.is_success());

    // The rest directly, as the application role with its row-level security.
    let ws_id: Uuid = b.ws.parse().unwrap();
    let mut ws = h.t.db.begin_workspace(me, ws_id).await.unwrap();
    let (c0, c1) = (&cards[0], &cards[1]);
    let (board, list) = (&b.board, &b.lists[0]);
    let id = |n: u32| format!("00000000-0000-7000-8000-{n:012}");
    let (label, field, checklist) = (id(1), id(2), id(3));
    for sql in [
        "update workspaces set theme = '{\"accent\": \"#3355aa\"}', description = 'Für alle'".into(),
        format!("insert into workspace_extensions (workspace_id, extension_id, allowed, updated_by) values ('{ws_id}', 'voting', true, '{me}')"),
        format!("insert into board_extensions (workspace_id, board_id, extension_id, settings, updated_by) values ('{ws_id}', '{board}', 'voting', '{{\"max\": 3}}', '{me}')"),
        format!("insert into board_members (workspace_id, board_id, user_id, role, added_by) values ('{ws_id}', '{board}', '{other}', 'editor', '{me}') on conflict do nothing"),
        format!("insert into templates (id, workspace_id, owner_id, kind, scope, name, payload) values ('{}', '{ws_id}', '{me}', 'card', 'workspace', 'Bug', '{{\"title\": \"Bug\"}}'), ('{}', '{ws_id}', '{me}', 'card', 'personal', 'Mine', '{{}}')", id(4), id(5)),
        format!("insert into labels (id, workspace_id, board_id, name, color, created_by) values ('{label}', '{ws_id}', '{board}', 'Wichtig', 'red', '{me}')"),
        format!("insert into card_labels (workspace_id, card_id, label_id) values ('{ws_id}', '{c0}', '{label}')"),
        format!("insert into custom_fields (id, workspace_id, board_id, name, kind, options, position, created_by) values ('{field}', '{ws_id}', '{board}', 'Size', 'dropdown', '[{{\"id\": \"s\", \"label\": \"Small\"}}]', 'V', '{me}')"),
        format!("insert into card_field_values (workspace_id, board_id, card_id, field_id, value) values ('{ws_id}', '{board}', '{c0}', '{field}', '\"s\"')"),
        format!("insert into automations (id, workspace_id, board_id, name, kind, trigger, actions, events, created_by) values ('{}', '{ws_id}', '{board}', 'Finish', 'rule', '{{\"type\": \"card_moved\"}}', '[{{\"type\": \"complete\"}}]', '{{card_moved}}', '{me}')", id(6)),
        format!("insert into card_assignees (workspace_id, card_id, user_id, assigned_by) values ('{ws_id}', '{c0}', '{other}', '{me}') on conflict do nothing"),
        format!("insert into card_dependencies (workspace_id, card_id, blocker_id, created_by) values ('{ws_id}', '{c0}', '{c1}', '{me}')"),
        format!("insert into card_votes (workspace_id, card_id, user_id) values ('{ws_id}', '{c0}', '{me}')"),
        format!("insert into card_watchers (workspace_id, card_id, user_id) values ('{ws_id}', '{c0}', '{me}') on conflict do nothing"),
        format!("insert into list_watchers (workspace_id, list_id, user_id) values ('{ws_id}', '{list}', '{me}') on conflict do nothing"),
        format!("insert into time_entries (id, workspace_id, card_id, user_id, minutes, note) values ('{}', '{ws_id}', '{c0}', '{me}', 45, 'Call')", id(7)),
        format!("insert into checklists (id, workspace_id, card_id, title, position, created_by) values ('{checklist}', '{ws_id}', '{c0}', 'Launch', 'V', '{me}')"),
        format!("insert into checklist_items (id, workspace_id, checklist_id, card_id, text, position, done, done_by, done_at, assignee_id, due_at, created_by) values ('{}', '{ws_id}', '{checklist}', '{c0}', 'Test', 'V', true, '{me}', now(), '{other}', now(), '{me}')", id(8)),
        format!("insert into comments (id, workspace_id, card_id, author_id, parent_id, body) select '{}', workspace_id, card_id, '{me}', id, 'A reply' from comments limit 1", id(9)),
        format!("update cards set start_at = now(), start_has_time = true, due_at = now() + interval '1 day 0.123456 seconds', reminder_minutes = 60, priority = 4, estimate_minutes = 90, location_name = 'Cairo', location_lat = 30.0444, location_lng = 31.2357, recurrence = '{{\"every\": \"week\"}}' where id = '{c0}'"),
    ] {
        sqlx::query(&sql)
            .execute(&mut *ws.tx)
            .await
            .unwrap_or_else(|e| panic!("{e}\n{sql}"));
    }
    ws.commit().await.unwrap();
    cards
}

/// Puts a workspace into an empty database from the unpacked files alone.
async fn rebuild(h: &Harness, files: &BTreeMap<String, Vec<u8>>, doc: &Value) {
    let ws: Uuid = doc["workspace"]["id"].as_str().unwrap().parse().unwrap();
    let mut tx = h.t.owner.begin().await.unwrap();
    for p in doc["data"]["people"].as_array().unwrap() {
        let id = p["id"].as_str().unwrap();
        let email = p["email"]
            .as_str()
            .map_or_else(|| format!("{id}@former.invalid"), String::from);
        sqlx::query("insert into users (id, email, display_name, password_hash) values ($1::uuid, $2, $3, '!')")
            .bind(id)
            .bind(email)
            .bind(p["name"].as_str().unwrap())
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    for t in TABLES {
        // The app's own reactions (history, defaults, rules) already are in the
        // data. References between tables stay checked.
        sqlx::query(&format!(
            "alter table {0} disable trigger user, no force row level security",
            t.name
        ))
        .execute(&mut *tx)
        .await
        .unwrap();
        let columns = t
            .columns
            .iter()
            .map(|c| format!("\"{c}\""))
            .collect::<Vec<_>>()
            .join(", ");
        let (into, from) = if t.name == "workspaces" {
            ("", String::new())
        } else {
            (", workspace_id", format!(", '{ws}'::uuid"))
        };
        let rows = &doc["data"][t.name];
        let done = sqlx::query(&format!(
            "insert into {0} ({columns}{into}) select {columns}{from} from jsonb_populate_recordset(null::{0}, $1)",
            t.name
        ))
        .bind(rows)
        .execute(&mut *tx)
        .await
        .unwrap_or_else(|e| panic!("{}: {e}", t.name));
        assert_eq!(
            done.rows_affected() as usize,
            rows.as_array().unwrap().len()
        );
    }
    let logo = &doc["logo"];
    sqlx::query("alter table workspace_logos no force row level security")
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query("insert into workspace_logos (workspace_id, content_type, data) values ($1, $2, decode($3, 'base64'))")
        .bind(ws)
        .bind(logo["content_type"].as_str())
        .bind(logo["base64"].as_str())
        .execute(&mut *tx)
        .await
        .unwrap();
    for t in TABLES {
        sqlx::query(&format!(
            "alter table {0} enable trigger user, force row level security",
            t.name
        ))
        .execute(&mut *tx)
        .await
        .unwrap();
    }
    sqlx::query("alter table workspace_logos force row level security")
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let folder = h
        .state
        .settings
        .data_dir
        .join("attachments")
        .join(ws.to_string());
    std::fs::create_dir_all(&folder).unwrap();
    for (path, content) in files {
        if let Some(rest) = path.strip_prefix("attachments/") {
            let id = rest.split('/').next().unwrap();
            std::fs::write(folder.join(id), content).unwrap();
        }
    }
}

#[tokio::test]
async fn a_workspace_can_be_put_together_again_from_its_export() {
    let h = Harness::new().await;
    let (owner, me) = h.user("owner@example.test", None).await;
    let (_, other) = h.user("other@example.test", Some(&owner)).await;
    let (_, left) = h.user("left@example.test", Some(&owner)).await;
    let b = board_with_lists(&h, &owner, &["To do", "Doing"]).await;
    let ws_id: Uuid = b.ws.parse().unwrap();
    h.t.add_member(ws_id, other, "member").await;
    h.t.add_member(ws_id, left, "member").await;
    let cards = furnish(&h, &b, &owner, me, other).await;
    // Someone who wrote something and has left since.
    {
        let mut ws = h.t.db.begin_workspace(left, ws_id).await.unwrap();
        sqlx::query("insert into comments (id, workspace_id, card_id, author_id, body) values ($1, $2, $3::uuid, $4, 'Goodbye')")
            .bind(Uuid::now_v7())
            .bind(ws_id)
            .bind(&cards[0])
            .bind(left)
            .execute(&mut *ws.tx)
            .await
            .unwrap();
        ws.commit().await.unwrap();
    }
    let gone = h
        .call(
            Method::DELETE,
            &format!("/api/workspaces/{}/members/{left}", b.ws),
            None,
            Some(&owner),
        )
        .await;
    assert!(gone.status.is_success(), "{}", gone.body);

    let done = export(&h, &b.ws, &owner, "zip").await;
    assert_eq!(done["status"], "done", "{done}");
    assert_eq!(done["problems"], 0);
    let name = done["file_name"].as_str().unwrap();
    assert!(name.starts_with("kanban-craft-studio-20") && name.ends_with("Z.zip"));
    let files = unzip(&download(&h, &b.ws, &owner, &done).await);

    // The manifest names every file with its checksum, and nothing else.
    let manifest: Value = serde_json::from_slice(&files["manifest.json"]).unwrap();
    let listed: BTreeSet<&str> = manifest["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| {
            let path = f["path"].as_str().unwrap();
            assert_eq!(f["sha256"], sha(&files[path]), "{path}");
            assert_eq!(f["bytes"], files[path].len(), "{path}");
            path
        })
        .collect();
    let mut present: BTreeSet<&str> = files.keys().map(String::as_str).collect();
    present.remove("manifest.json");
    assert_eq!(listed, present);
    for key in [
        "format",
        "format_version",
        "exported_at",
        "app",
        "workspace",
    ] {
        assert!(!manifest[key].is_null(), "{key}");
    }
    assert_eq!(manifest["format"], tc_http::exports::FORMAT);
    assert_eq!(manifest["app"]["version"], env!("CARGO_PKG_VERSION"));

    // Something in every table, people who left by name only, files as uploaded.
    let doc: Value = serde_json::from_slice(&files["workspace.json"]).unwrap();
    for t in TABLES {
        let n = doc["data"][t.name].as_array().unwrap().len();
        assert!(n > 0, "{} is empty", t.name);
        assert_eq!(doc["counts"][t.name], n);
    }
    let people = doc["data"]["people"].as_array().unwrap();
    assert_eq!(people.len(), 3);
    let former = people.iter().find(|p| p["id"] == left.to_string()).unwrap();
    assert_eq!(former["member"], false);
    assert!(former["email"].is_null());
    let due = doc["data"]["cards"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == *cards[0])
        .unwrap()["due_at"]
        .as_str()
        .unwrap();
    assert!(due.ends_with("+00:00"), "UTC: {due}");
    let texts: Vec<&str> = doc["data"]["attachments"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["name"].as_str().unwrap())
        .collect();
    assert!(texts.contains(&"Angebot für Müller.txt") && texts.contains(&"CON"));
    for a in doc["data"]["attachments"].as_array().unwrap() {
        let folder = format!("attachments/{}/", a["id"].as_str().unwrap());
        let (_, content) = files
            .iter()
            .find(|(p, _)| p.starts_with(&folder))
            .expect("the file is there");
        assert_eq!(a["sha256"], sha(content));
    }

    // Another, empty installation gets the workspace from the file alone. What
    // it then exports is the same, to the last value.
    let dir = std::env::temp_dir().join(format!("kanban-craft-rebuild-{}", Uuid::new_v4()));
    let again = Harness::in_dir(dir.clone()).await;
    rebuild(&again, &files, &doc).await;
    let hash: String = sqlx::query_scalar("select password_hash from users where id = $1")
        .bind(me)
        .fetch_one(&h.t.owner)
        .await
        .unwrap();
    sqlx::query("update users set password_hash = $2 where id = $1")
        .bind(me)
        .bind(hash)
        .execute(&again.t.owner)
        .await
        .unwrap();
    let signed_in = again
        .call(
            Method::POST,
            "/api/auth/sign-in",
            Some(json!({ "email": "owner@example.test", "password": "correct horse battery" })),
            None,
        )
        .await;
    assert_eq!(signed_in.status, StatusCode::OK, "{}", signed_in.body);
    let cookie = signed_in.headers[header::SET_COOKIE]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string();
    let second = export(&again, &b.ws, &cookie, "zip").await;
    assert_eq!(second["status"], "done", "{second}");
    let copies = unzip(&download(&again, &b.ws, &cookie, &second).await);
    let copy: Value = serde_json::from_slice(&copies["workspace.json"]).unwrap();
    for (table, rows) in doc["data"].as_object().unwrap() {
        assert_eq!(copy["data"][table], *rows, "{table}");
    }
    assert_eq!(copy["logo"], doc["logo"]);
    for (path, content) in &files {
        if path.starts_with("attachments/") {
            assert_eq!(copies[path], *content, "{path}");
        }
    }
    // The app works with it: the board opens with its cards.
    let board = again.get(&b.base(), &cookie).await;
    assert_eq!(board.status, StatusCode::OK);
    assert!(board.body.to_string().contains("رسالة العميل"));
    again.t.cleanup().await;
    let _ = std::fs::remove_dir_all(dir);
    h.t.cleanup().await;
}

#[tokio::test]
async fn only_owners_and_admins_export_and_each_only_their_own_file() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.test", None).await;
    let b = board_with_lists(&h, &owner, &["To do"]).await;
    let ws_id: Uuid = b.ws.parse().unwrap();
    let mut others = BTreeMap::new();
    for role in ["admin", "member", "viewer"] {
        let (cookie, id) = h.user(&format!("{role}@example.test"), Some(&owner)).await;
        h.t.add_member(ws_id, id, role).await;
        others.insert(role, (cookie, id));
    }
    let (stranger, _) = h.user("stranger@example.test", Some(&owner)).await;
    let path = format!("/api/workspaces/{}/exports", b.ws);

    for (cookie, status) in [
        (&others["member"].0, StatusCode::FORBIDDEN),
        (&others["viewer"].0, StatusCode::FORBIDDEN),
        (&stranger, StatusCode::NOT_FOUND),
    ] {
        let r = h.post(&path, json!({ "format": "json" }), cookie).await;
        assert_eq!(r.status, status);
        assert_eq!(h.get(&path, cookie).await.status, status);
    }
    let r = h
        .call(Method::POST, &path, Some(json!({ "format": "json" })), None)
        .await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);
    let r = h.post(&path, json!({ "format": "exe" }), &owner).await;
    assert!(r.status.is_client_error());

    let done = export(&h, &b.ws, &owner, "json").await;
    assert!(done["available_until"].is_string());
    let doc: Value = serde_json::from_slice(&download(&h, &b.ws, &owner, &done).await).unwrap();
    assert_eq!(doc["files_included"], false);
    assert_eq!(doc["data"]["boards"][0]["id"], *b.board);

    // Another admin sees that it was made, but gets no file.
    let (admin, admin_id) = &others["admin"];
    let seen = h.get(&path, admin).await.body["exports"][0].clone();
    assert_eq!(seen["id"], done["id"]);
    assert_eq!(seen["mine"], false);
    assert_eq!(seen["downloaded"], true);
    assert!(seen["available_until"].is_null());
    let file = file_path(&b.ws, &done);
    for cookie in [admin, &others["member"].0, &stranger] {
        assert_ne!(h.get(&file, cookie).await.status, StatusCode::OK);
        let r = h
            .call(
                Method::DELETE,
                file.trim_end_matches("/file"),
                None,
                Some(cookie),
            )
            .await;
        assert!(r.status.is_client_error());
    }
    // Not through another workspace either.
    let elsewhere = board_with_lists(&h, &owner, &["To do"]).await;
    let r = h.get(&file.replace(&b.ws, &elsewhere.ws), &owner).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);

    // Losing the right takes the file away.
    let theirs = export(&h, &b.ws, admin, "json").await;
    let role = h
        .patch(
            &format!("/api/workspaces/{}/members/{admin_id}", b.ws),
            json!({ "role": "member" }),
            &owner,
        )
        .await;
    assert!(role.status.is_success(), "{}", role.body);
    let r = h.get(&file_path(&b.ws, &theirs), admin).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);

    // An archived workspace can still be exported, and stays as it is.
    let r = h
        .post(
            &format!("/api/workspaces/{}/archive", b.ws),
            json!({}),
            &owner,
        )
        .await;
    assert!(r.status.is_success());
    let before = h.get(&format!("/api/workspaces/{}", b.ws), &owner).await;
    assert_eq!(export(&h, &b.ws, &owner, "zip").await["status"], "done");
    let after = h.get(&format!("/api/workspaces/{}", b.ws), &owner).await;
    assert_eq!(before.body, after.body);

    // Removing the file is up to its owner; the record stays.
    let r = h
        .call(
            Method::DELETE,
            file.trim_end_matches("/file"),
            None,
            Some(&owner),
        )
        .await;
    assert_eq!(r.status, StatusCode::NO_CONTENT);
    assert_eq!(h.get(&file, &owner).await.status, StatusCode::NOT_FOUND);
    let all = h.get(&path, &owner).await.body["exports"].clone();
    assert_eq!(all.as_array().unwrap().len(), 3);
    h.t.cleanup().await;
}

#[tokio::test]
async fn an_export_holds_no_secrets_and_nothing_of_others() {
    let h = Harness::new().await;
    let (owner, me) = h.user("owner@example.test", None).await;
    let (member, member_id) = h.user("member@example.test", Some(&owner)).await;
    let b = board_with_lists(&h, &owner, &["To do"]).await;
    let ws_id: Uuid = b.ws.parse().unwrap();
    h.t.add_member(ws_id, member_id, "member").await;

    // Another workspace of the same person, with something recognisable.
    let foreign = h
        .post("/api/workspaces", json!({ "name": "FOREIGN-WS" }), &owner)
        .await
        .body["workspace"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let fb = board_in(&h, &owner, &foreign, &["FOREIGN-LIST"]).await;
    let r = h
        .post(
            &format!("{}/lists/{}/cards", fb.base(), fb.lists[0]),
            json!({ "title": "FOREIGN-CARD" }),
            &owner,
        )
        .await;
    assert!(r.status.is_success());
    // Secrets of several kinds.
    let token = h
        .post(
            "/api/me/tokens",
            json!({ "name": "SECRET-TOKEN-NAME", "scopes": [], "workspace_ids": null, "expires_in_days": 7 }),
            &owner,
        )
        .await;
    assert!(token.status.is_success(), "{}", token.body);
    let secret = token.body["secret"]
        .as_str()
        .or(token.body["token"].as_str())
        .expect("the new secret")
        .to_string();
    let invited = h
        .post(
            &format!("/api/workspaces/{}/invitations", b.ws),
            json!({ "role": "member", "email": "invited@example.test" }),
            &owner,
        )
        .await;
    assert!(invited.status.is_success(), "{}", invited.body);
    // A member's private things: a personal template and a saved filter.
    {
        let mut ws = h.t.db.begin_workspace(member_id, ws_id).await.unwrap();
        for sql in [
            format!("insert into templates (id, workspace_id, owner_id, kind, scope, name, payload) values ('{}', '{ws_id}', '{member_id}', 'card', 'personal', 'PRIVATE-TEMPLATE', '{{}}')", Uuid::now_v7()),
            format!("insert into saved_filters (id, workspace_id, board_id, user_id, name, query) values ('{}', '{ws_id}', '{}', '{member_id}', 'PRIVATE-FILTER', 'q=1')", Uuid::now_v7(), b.board),
        ] {
            sqlx::query(&sql).execute(&mut *ws.tx).await.unwrap();
        }
        ws.commit().await.unwrap();
    }

    let done = export(&h, &b.ws, &owner, "zip").await;
    let files = unzip(&download(&h, &b.ws, &owner, &done).await);
    let all: String = files
        .values()
        .map(|c| String::from_utf8_lossy(c).into_owned())
        .collect();
    let hashes: Vec<String> = sqlx::query_scalar(
        "select password_hash from users
         union all select encode(token_hash, 'hex') from sessions
         union all select encode(token_hash, 'hex') from access_tokens",
    )
    .fetch_all(&h.t.owner)
    .await
    .unwrap();
    assert!(hashes.len() >= 5);
    let cookie_value = owner.split_once('=').unwrap().1;
    let member_cookie = member.split_once('=').unwrap().1;
    for bad in hashes.iter().map(String::as_str).chain([
        cookie_value,
        member_cookie,
        secret.as_str(),
        "argon2",
        "SECRET-TOKEN-NAME",
        "password",
        "invited@example.test",
        "FOREIGN",
        foreign.as_str(),
        "PRIVATE-TEMPLATE",
        "PRIVATE-FILTER",
    ]) {
        // The note in the ZIP says itself that passwords aren't included.
        let hay = if bad == "password" {
            String::from_utf8_lossy(&files["workspace.json"]).into_owned()
        } else {
            all.clone()
        };
        assert!(!hay.contains(bad), "{bad} is in the export");
    }

    // Private boards: owners and admins open every board, so they have them all.
    let r = h
        .patch(
            &b.base(),
            json!({ "visibility": "private", "expected_version": 1 }),
            &owner,
        )
        .await;
    assert!(r.status.is_success(), "{}", r.body);
    let mut as_member = h.t.db.begin_export(member_id, ws_id).await.unwrap();
    let boards = TABLES.iter().find(|t| t.name == "boards").unwrap();
    let rows = as_member
        .export_table(boards)
        .await
        .unwrap()
        .next()
        .await
        .unwrap();
    assert!(
        rows.is_empty(),
        "row-level security also holds inside an export"
    );
    as_member.commit().await.unwrap();
    // And nothing can be written in one.
    let mut ro = h.t.db.begin_export(me, ws_id).await.unwrap();
    assert!(sqlx::query("update workspaces set name = 'x'")
        .execute(&mut *ro.tx)
        .await
        .is_err());
    drop(ro);
    h.t.cleanup().await;
}

#[tokio::test]
async fn files_that_are_gone_are_named_and_time_ends_a_download() {
    let dir = std::env::temp_dir().join(format!("kanban-craft-export-{}", Uuid::new_v4()));
    let h = Harness::with(|s| {
        s.data_dir = dir.clone();
        s.export_keep = Duration::from_millis(1500);
    })
    .await;
    let (owner, me) = h.user("owner@example.test", None).await;
    let (_, other) = h.user("other@example.test", Some(&owner)).await;
    let b = board_with_lists(&h, &owner, &["To do", "Doing"]).await;
    h.t.add_member(b.ws.parse().unwrap(), other, "member").await;
    furnish(&h, &b, &owner, me, other).await;
    let folder = dir.join("attachments").join(&b.ws);
    let mut stored: Vec<_> = std::fs::read_dir(&folder)
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect();
    stored.sort();
    std::fs::remove_file(&stored[0]).unwrap();
    std::fs::write(&stored[1], b"changed on disk").unwrap();

    let done = export(&h, &b.ws, &owner, "zip").await;
    assert_eq!(done["status"], "done");
    assert_eq!(done["problems"], 2);
    let files = unzip(&download(&h, &b.ws, &owner, &done).await);
    let manifest: Value = serde_json::from_slice(&files["manifest.json"]).unwrap();
    let kinds: BTreeSet<&str> = manifest["problems"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["problem"].as_str().unwrap())
        .collect();
    assert_eq!(kinds, BTreeSet::from(["changed", "missing"]));

    // While it waits there is one file, and after its time none.
    let exports = dir.join("exports");
    let count = || std::fs::read_dir(&exports).unwrap().count();
    assert_eq!(count(), 1);
    tokio::time::sleep(Duration::from_millis(1800)).await;
    assert_eq!(count(), 0);
    let r = h.get(&file_path(&b.ws, &done), &owner).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);

    // What a stopped server left is removed at the next start, and only that.
    let left = exports.join(format!("{}.part", Uuid::new_v4()));
    let not_ours = exports.join("notes.txt");
    std::fs::write(&left, b"x").unwrap();
    std::fs::write(&not_ours, b"x").unwrap();
    h.state.exports.clean_up().await;
    assert!(!left.exists() && not_ours.exists());
    h.t.cleanup().await;
    let _ = std::fs::remove_dir_all(dir);
}

/// Twenty thousand cards and as many comments: complete, one at a time, and it
/// can be stopped.
#[tokio::test]
async fn a_large_workspace_is_exported_completely() {
    const CARDS: usize = 20_000;
    let h = Harness::new().await;
    let (owner, me) = h.user("owner@example.test", None).await;
    let b = board_with_lists(&h, &owner, &["To do"]).await;
    let ws_id: Uuid = b.ws.parse().unwrap();
    let mut ws = h.t.db.begin_workspace(me, ws_id).await.unwrap();
    for sql in [
        format!(
            "insert into cards (id, workspace_id, board_id, list_id, title, description, position, created_by)
             select gen_random_uuid(), '{ws_id}', '{}', '{}', 'Card ' || n, repeat('Text ', 40),
                    lpad(to_hex(n), 6, '0') || 'V', '{me}'
             from generate_series(1, {CARDS}) n",
            b.board, b.lists[0]
        ),
        format!(
            "insert into comments (id, workspace_id, card_id, author_id, body)
             select gen_random_uuid(), '{ws_id}', id, '{me}', 'About ' || title from cards"
        ),
    ] {
        sqlx::query(&sql).execute(&mut *ws.tx).await.unwrap();
    }
    ws.commit().await.unwrap();

    let path = format!("/api/workspaces/{}/exports", b.ws);
    let first = h.post(&path, json!({ "format": "zip" }), &owner).await;
    assert_eq!(first.status, StatusCode::ACCEPTED);
    let id = first.body["id"].clone();
    let second = h.post(&path, json!({ "format": "zip" }), &owner).await;
    assert_eq!(second.code(), "export_running");
    let running = h.get(&path, &owner).await.body["exports"][0].clone();
    assert_eq!(running["status"], "running");
    assert!(running["progress"]["step"].is_string());
    let r = h
        .get(&format!("{path}/{}/file", id.as_str().unwrap()), &owner)
        .await;
    assert_eq!(r.code(), "export_running");
    let r = h
        .call(
            Method::DELETE,
            &format!("{path}/{}", id.as_str().unwrap()),
            None,
            Some(&owner),
        )
        .await;
    assert_eq!(r.status, StatusCode::NO_CONTENT);
    assert_eq!(
        finished(&h, &b.ws, &owner, &id).await["status"],
        "cancelled"
    );

    let done = export(&h, &b.ws, &owner, "zip").await;
    let files = unzip(&download(&h, &b.ws, &owner, &done).await);
    let doc: Value = serde_json::from_slice(&files["workspace.json"]).unwrap();
    let cards = doc["data"]["cards"].as_array().unwrap();
    assert_eq!(cards.len(), CARDS);
    assert_eq!(doc["counts"]["comments"], CARDS);
    let ids: BTreeSet<&str> = cards.iter().map(|c| c["id"].as_str().unwrap()).collect();
    assert_eq!(ids.len(), CARDS);
    // In the order of the list.
    assert!(cards
        .windows(2)
        .all(|w| w[0]["position"].as_str() < w[1]["position"].as_str()));
    h.t.cleanup().await;
}
