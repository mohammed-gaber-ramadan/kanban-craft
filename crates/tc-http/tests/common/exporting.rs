//! Making exports and looking into them, for the export and import tests.
#![allow(dead_code)]

use super::{Board, Harness};
use axum::http::{header, Method, StatusCode};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::io::{Cursor, Read};
use std::time::{Duration, Instant};
use uuid::Uuid;

pub const PNG: &[u8] = b"\x89PNG\r\n\x1a\nnot much of a picture";

/// Runs an export to its end; returns its line in the list.
pub async fn export(h: &Harness, ws: &str, cookie: &str, format: &str) -> Value {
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

pub async fn finished(h: &Harness, ws: &str, cookie: &str, id: &Value) -> Value {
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

pub fn file_path(ws: &str, export: &Value) -> String {
    format!(
        "/api/workspaces/{ws}/exports/{}/file",
        export["id"].as_str().unwrap()
    )
}

pub async fn download(h: &Harness, ws: &str, cookie: &str, export: &Value) -> Vec<u8> {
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

pub fn sha(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub fn unzip(bytes: &[u8]) -> BTreeMap<String, Vec<u8>> {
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

/// A workspace with something in every exported table.
pub async fn furnish(h: &Harness, b: &Board, cookie: &str, me: Uuid, other: Uuid) -> Vec<String> {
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
    let (label, field, checklist, option) = (id(1), id(2), id(3), id(12));
    for sql in [
        "update workspaces set theme = '{\"accent\": \"#3355aa\"}', description = 'Für alle'".into(),
        format!("insert into workspace_extensions (workspace_id, extension_id, allowed, updated_by) values ('{ws_id}', 'voting', true, '{me}')"),
        format!("insert into board_extensions (workspace_id, board_id, extension_id, settings, updated_by) values ('{ws_id}', '{board}', 'voting', '{{\"show_on_tiles\": false}}', '{me}')"),
        format!("insert into board_members (workspace_id, board_id, user_id, role, added_by) values ('{ws_id}', '{board}', '{other}', 'editor', '{me}') on conflict do nothing"),
        format!("insert into templates (id, workspace_id, owner_id, kind, scope, name, payload) values ('{}', '{ws_id}', '{me}', 'card', 'workspace', 'Bug', '{{\"title\": \"Bug\"}}'), ('{}', '{ws_id}', '{me}', 'card', 'personal', 'Mine', '{{\"title\": \"Mine\"}}')", id(4), id(5)),
        format!("insert into labels (id, workspace_id, board_id, name, color, created_by) values ('{label}', '{ws_id}', '{board}', 'Wichtig', 'red', '{me}')"),
        format!("insert into card_labels (workspace_id, card_id, label_id) values ('{ws_id}', '{c0}', '{label}')"),
        format!("insert into custom_fields (id, workspace_id, board_id, name, kind, options, position, created_by) values ('{field}', '{ws_id}', '{board}', 'Size', 'dropdown', '[{{\"id\": \"{option}\", \"label\": \"Small\", \"color\": \"green\"}}]', 'V', '{me}')"),
        format!("insert into card_field_values (workspace_id, board_id, card_id, field_id, value) values ('{ws_id}', '{board}', '{c0}', '{field}', '\"{option}\"')"),
        format!("insert into automations (id, workspace_id, board_id, name, kind, trigger, actions, events, created_by) values ('{}', '{ws_id}', '{board}', 'Finish', 'rule', '{{\"type\": \"card_moved\", \"to_list_id\": null}}', '[{{\"type\": \"complete\", \"done\": true}}]', '{{card_moved}}', '{me}')", id(6)),
        format!("insert into card_assignees (workspace_id, card_id, user_id, assigned_by) values ('{ws_id}', '{c0}', '{other}', '{me}') on conflict do nothing"),
        format!("insert into card_dependencies (workspace_id, card_id, blocker_id, created_by) values ('{ws_id}', '{c0}', '{c1}', '{me}')"),
        format!("insert into card_votes (workspace_id, card_id, user_id) values ('{ws_id}', '{c0}', '{me}')"),
        format!("insert into card_watchers (workspace_id, card_id, user_id) values ('{ws_id}', '{c0}', '{me}') on conflict do nothing"),
        format!("insert into list_watchers (workspace_id, list_id, user_id) values ('{ws_id}', '{list}', '{me}') on conflict do nothing"),
        format!("insert into time_entries (id, workspace_id, card_id, user_id, minutes, note) values ('{}', '{ws_id}', '{c0}', '{me}', 45, 'Call')", id(7)),
        format!("insert into checklists (id, workspace_id, card_id, title, position, created_by) values ('{checklist}', '{ws_id}', '{c0}', 'Launch', 'V', '{me}')"),
        format!("insert into checklist_items (id, workspace_id, checklist_id, card_id, text, position, done, done_by, done_at, assignee_id, due_at, reminder_minutes, created_by) values ('{}', '{ws_id}', '{checklist}', '{c0}', 'Test', 'V', true, '{me}', now(), '{other}', now(), 60, '{me}')", id(8)),
        format!("insert into checklist_items (id, workspace_id, checklist_id, card_id, text, position, linked_card_id, created_by) values ('{}', '{ws_id}', '{checklist}', '{c0}', 'Became a card', 'k', '{c1}', '{me}')", id(10)),
        format!("insert into card_links (id, workspace_id, kind, card_id, other_id, created_by) values ('{}', '{ws_id}', 'duplicate', '{c1}', '{c0}', '{me}')", id(11)),
        format!("insert into comments (id, workspace_id, card_id, author_id, parent_id, body) select '{}', workspace_id, card_id, '{me}', id, 'A reply' from comments limit 1", id(9)),
        format!("update cards set start_at = now(), start_has_time = true, due_at = now() + interval '1 day 0.123456 seconds', reminder_minutes = 60, priority = 4, estimate_minutes = 90, location_name = 'Cairo', location_lat = 30.0444, location_lng = 31.2357, recurrence = '{{\"unit\": \"week\", \"every\": 1}}' where id = '{c0}'"),
    ] {
        sqlx::query(&sql)
            .execute(&mut *ws.tx)
            .await
            .unwrap_or_else(|e| panic!("{e}\n{sql}"));
    }
    ws.commit().await.unwrap();
    cards
}
