//! Workspace import (v0.6.0, ADR-0039): what an export becomes in another
//! workspace, what is never taken over, and that nothing is left when it isn't
//! finished.

mod common;

use axum::http::{Method, StatusCode};
use common::exporting::{download, export, furnish, sha, unzip};
use common::{board_in, board_with_lists, Harness};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::io::{Cursor, Write};
use std::path::PathBuf;
use std::time::{Duration, Instant};
use tc_store::export::TABLES;
use uuid::Uuid;
use zip::write::SimpleFileOptions;

type Files = BTreeMap<String, Vec<u8>>;

fn dir() -> PathBuf {
    std::env::temp_dir().join(format!("kanban-craft-import-{}", Uuid::new_v4()))
}

async fn send(h: &Harness, cookie: &str, name: &str, bytes: Vec<u8>) -> (StatusCode, Value) {
    let name: String = name.bytes().map(|b| format!("%{b:02X}")).collect();
    let (status, _, body) = h
        .raw(
            Method::POST,
            &format!("/api/workspace-imports?name={name}"),
            bytes,
            "application/octet-stream",
            cookie,
        )
        .await;
    (status, serde_json::from_slice(&body).unwrap_or(Value::Null))
}

fn at(job: &Value) -> String {
    format!("/api/workspace-imports/{}", job["id"].as_str().unwrap())
}

/// Waits for the current step to end.
async fn settled(h: &Harness, cookie: &str, path: &str) -> Value {
    let start = Instant::now();
    loop {
        let r = h.get(path, cookie).await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        if r.body["status"] != "checking" && r.body["status"] != "importing" {
            return r.body;
        }
        assert!(start.elapsed() < Duration::from_secs(90), "{}", r.body);
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

async fn checked(h: &Harness, cookie: &str, name: &str, bytes: Vec<u8>) -> Value {
    let (status, body) = send(h, cookie, name, bytes).await;
    assert_eq!(status, StatusCode::ACCEPTED, "{body}");
    settled(h, cookie, &at(&body)).await
}

async fn imported(h: &Harness, cookie: &str, job: &Value, name: &str, me: Value) -> Value {
    let path = at(job);
    let r = h
        .post(
            &format!("{path}/start"),
            json!({ "name": name, "me": me }),
            cookie,
        )
        .await;
    assert_eq!(r.status, StatusCode::ACCEPTED, "{}", r.body);
    let done = settled(h, cookie, &path).await;
    assert_eq!(done["status"], "done", "{done}");
    done["result"].clone()
}

fn pack(files: &Files) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, content) in files {
        zip.start_file(name.as_str(), SimpleFileOptions::default())
            .unwrap();
        zip.write_all(content).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

/// A document as an export writes it: what is referred to comes first.
fn written(doc: &Value) -> Vec<u8> {
    let mut data: Vec<(&str, &Value)> = Vec::new();
    let tables = doc["data"].as_object().unwrap();
    for name in std::iter::once("people").chain(TABLES.iter().map(|t| t.name)) {
        data.extend(tables.get_key_value(name).map(|(k, v)| (k.as_str(), v)));
    }
    data.extend(
        tables
            .iter()
            .filter(|(k, _)| *k != "people" && !TABLES.iter().any(|t| t.name == **k))
            .map(|(k, v)| (k.as_str(), v)),
    );
    let object = |parts: &[(&str, String)]| {
        let parts: Vec<String> = parts.iter().map(|(k, v)| format!("\"{k}\": {v}")).collect();
        format!("{{{}}}", parts.join(",\n"))
    };
    let data = object(
        &data
            .iter()
            .map(|(k, v)| (*k, v.to_string()))
            .collect::<Vec<_>>(),
    );
    let head = [
        "format",
        "format_version",
        "exported_at",
        "exported_by",
        "app",
        "workspace",
        "logo",
    ];
    let mut parts: Vec<(&str, String)> = head.iter().map(|k| (*k, doc[*k].to_string())).collect();
    parts.push(("data", data));
    parts.push(("counts", doc["counts"].to_string()));
    object(&parts).into_bytes()
}

/// Puts a changed document back, with its checksum.
fn with_document(files: &Files, doc: &Value) -> Files {
    let mut out = files.clone();
    let data = written(doc);
    let mut manifest: Value = serde_json::from_slice(&files["manifest.json"]).unwrap();
    for f in manifest["files"].as_array_mut().unwrap() {
        if f["path"] == "workspace.json" {
            f["sha256"] = json!(sha(&data));
            f["bytes"] = json!(data.len());
        }
    }
    out.insert("workspace.json".into(), data);
    out.insert(
        "manifest.json".into(),
        serde_json::to_vec(&manifest).unwrap(),
    );
    out
}

/// Every old id that became another one, from two exports with the same rows.
fn ids(old: &Value, new: &Value) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for t in TABLES.iter().filter(|t| t.columns.contains(&"id")) {
        let (a, b) = (&old["data"][t.name], &new["data"][t.name]);
        assert_eq!(
            a.as_array().unwrap().len(),
            b.as_array().unwrap().len(),
            "{}",
            t.name
        );
        for (x, y) in a.as_array().unwrap().iter().zip(b.as_array().unwrap()) {
            let (x, y) = (x["id"].as_str().unwrap(), y["id"].as_str().unwrap());
            assert_ne!(x, y, "{} has new ids", t.name);
            map.insert(x.to_string(), y.to_string());
        }
    }
    map
}

fn renumbered(v: &Value, map: &HashMap<String, String>) -> Value {
    match v {
        Value::Array(a) => a.iter().map(|x| renumbered(x, map)).collect(),
        Value::Object(o) => o
            .iter()
            .map(|(k, x)| (k.clone(), renumbered(x, map)))
            .collect(),
        Value::String(s) => {
            let mut s = s.clone();
            for (a, b) in map {
                if s.contains(a.as_str()) {
                    s = s.replace(a.as_str(), b);
                }
            }
            json!(s)
        }
        _ => v.clone(),
    }
}

/// What the old rows are expected to be in the new workspace.
fn expected(doc: &Value, map: &HashMap<String, String>, me: &str) -> BTreeMap<String, Vec<Value>> {
    let names: HashMap<&str, &str> = doc["data"]["people"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| (p["id"].as_str().unwrap(), p["name"].as_str().unwrap()))
        .collect();
    let mut out = BTreeMap::new();
    for t in TABLES {
        let mut rows = Vec::new();
        for row in doc["data"][t.name].as_array().unwrap() {
            let mut new = renumbered(row, map);
            let someone = |c: &str| row[c].as_str().filter(|p| *p != me);
            // Rows about someone else have nobody to belong to.
            if (t.name == "workspace_members"
                || t.name == "board_members"
                || t.name == "card_assignees"
                || t.name.ends_with("_votes")
                || t.name.ends_with("_watchers"))
                && someone("user_id").is_some()
            {
                continue;
            }
            for c in t.people {
                if someone(c).is_none() {
                    continue;
                }
                let required = ["created_by", "owner_id"].contains(c)
                    && [
                        "templates",
                        "boards",
                        "lists",
                        "automations",
                        "cards",
                        "workspaces",
                    ]
                    .contains(&t.name);
                new[*c] = if required { json!(me) } else { Value::Null };
            }
            for (person, name) in [
                ("author_id", "author_name"),
                ("actor_id", "actor_name"),
                ("uploader_id", "uploader_name"),
                ("user_id", "user_name"),
            ] {
                if t.columns.contains(&name) {
                    new[name] = json!(someone(person).map(|p| names[p]));
                }
            }
            if t.name == "automations" {
                new["enabled"] = json!(false);
                new["next_run_at"] = Value::Null;
            }
            rows.push(new);
        }
        out.insert(t.name.to_string(), rows);
    }
    out
}

async fn count(h: &Harness, sql: &str) -> i64 {
    let mut tx = h.t.owner.begin().await.unwrap();
    sqlx::query("set local application_name = 'tc_system'")
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query_scalar(sql).fetch_one(&mut *tx).await.unwrap()
}

/// What an import must never make.
async fn quiet(h: &Harness) -> [i64; 6] {
    let mut out = [0; 6];
    for (i, table) in [
        "users",
        "notifications",
        "jobs",
        "workspace_invitations",
        "sessions",
        "access_tokens",
    ]
    .iter()
    .enumerate()
    {
        out[i] = count(h, &format!("select count(*) from {table}")).await;
    }
    out
}

struct Exported {
    h: Harness,
    dir: PathBuf,
    owner: String,
    me: Uuid,
    other: Uuid,
    ws: String,
    zip: Vec<u8>,
    files: Files,
    doc: Value,
}

async fn exported() -> Exported {
    let dir = dir();
    let h = Harness::in_dir(dir.clone()).await;
    let (owner, me) = h.user("owner@example.test", None).await;
    let (theirs, other) = h.user("other@example.test", Some(&owner)).await;
    let b = board_with_lists(&h, &owner, &["To do", "Doing"]).await;
    h.t.add_member(b.ws.parse().unwrap(), other, "admin").await;
    let cards = furnish(&h, &b, &owner, me, other).await;
    // A private board, and an archived one.
    for (title, change) in [
        (
            "Salaries",
            json!({ "visibility": "private", "expected_version": 1 }),
        ),
        ("Old plans", Value::Null),
    ] {
        let extra = board_in(&h, &owner, &b.ws, &[title]).await;
        let r = if change.is_null() {
            h.post(&format!("{}/archive", extra.base()), json!({}), &owner)
                .await
        } else {
            h.patch(&extra.base(), change, &owner).await
        };
        assert!(r.status.is_success(), "{}", r.body);
    }
    // Something another person wrote, and texts that name ids.
    let image: Uuid = {
        let r = h
            .get(&format!("{}/cards/{}", b.base(), cards[0]), &owner)
            .await;
        r.body["extras"]["attachments"]
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["name"] == "photo.png")
            .expect("the picture")["id"]
            .as_str()
            .unwrap()
            .parse()
            .unwrap()
    };
    let said = format!(
        "For @[Someone](user:{other}) and @[Me](user:{me}): ![photo.png]({}/cards/{}/attachments/{image}/file) and /w/{}/b/{}?card={}",
        b.base(), cards[0], b.ws, b.board, cards[1]
    );
    let r = h
        .post(
            &format!("{}/cards/{}/comments", b.base(), cards[1]),
            json!({ "body": said }),
            &theirs,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let done = export(&h, &b.ws, &owner, "zip").await;
    let zip = download(&h, &b.ws, &owner, &done).await;
    let files = unzip(&zip);
    let doc = serde_json::from_slice(&files["workspace.json"]).unwrap();
    Exported {
        h,
        dir,
        owner,
        me,
        other,
        ws: b.ws,
        zip,
        files,
        doc,
    }
}

impl Exported {
    async fn end(self) {
        self.h.t.cleanup().await;
        let _ = std::fs::remove_dir_all(self.dir);
    }
}

#[tokio::test]
async fn a_zip_export_becomes_a_new_workspace_with_everything_in_it() {
    let x = exported().await;
    let (h, owner, me) = (&x.h, &x.owner, x.me.to_string());
    let before = quiet(h).await;
    let workspaces = count(h, "select count(*) from workspaces").await;

    // Looking at it makes nothing.
    let job = checked(h, owner, "studio.zip", x.zip.clone()).await;
    assert_eq!(job["status"], "ready", "{job}");
    let p = &job["preview"];
    assert_eq!(p["with_files"], true);
    assert_eq!(p["name"], "Studio (2)");
    assert_eq!(p["me"], json!(me));
    assert_eq!(p["earlier"], Value::Null);
    let s = &p["summary"];
    assert_eq!(s["head"]["workspace_name"], "Studio");
    assert_eq!(s["head"]["app_version"], env!("CARGO_PKG_VERSION"));
    assert_eq!(s["created"]["cards"], 3);
    assert_eq!(s["archived"]["cards"], 1);
    assert_eq!(s["files"]["included"], 3);
    assert_eq!(s["warnings"], json!([]), "{s}");
    assert_eq!(s["unsupported"], json!([]));
    // Whom two assignments were for.
    assert_eq!(s["unassigned_total"], 2, "{s}");
    let other = s["people"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == json!(x.other))
        .unwrap();
    assert_eq!(
        (&other["cards"], &other["items"], &other["role"]),
        (&json!(1), &json!(1), &json!("admin"))
    );
    assert_eq!(
        count(h, "select count(*) from workspaces").await,
        workspaces
    );

    let result = imported(h, owner, &job, "Second studio", json!(me)).await;
    assert_eq!(result["summary"]["created"], s["created"]);
    let ws = result["workspace_id"].as_str().unwrap();
    assert_eq!(
        quiet(h).await,
        before,
        "no accounts, notices, jobs or invitations"
    );
    assert_eq!(
        count(
            h,
            &format!("select count(*) from workspace_members where workspace_id = '{ws}'")
        )
        .await,
        1,
        "nobody else gets in"
    );

    // The new workspace exports to the same data, with ids of its own.
    let again = export(h, ws, owner, "zip").await;
    assert_eq!(again["problems"], 0, "{again}");
    let copies = unzip(&download(h, ws, owner, &again).await);
    let copy: Value = serde_json::from_slice(&copies["workspace.json"]).unwrap();
    let mut map = ids(&x.doc, &copy);
    map.insert(x.ws.clone(), ws.to_string());
    for (table, mut rows) in expected(&x.doc, &map, &me) {
        let mut got = copy["data"][&table].as_array().unwrap().clone();
        if table == "workspaces" {
            assert_eq!(got[0]["name"], "Second studio");
            assert_eq!(got[0]["theme"]["accent"], rows[0]["theme"]["accent"]);
            assert_eq!(got[0]["description"], rows[0]["description"]);
            continue;
        }
        if table == "workspace_members" || table == "board_members" {
            continue;
        }
        if table == "comments" {
            // Texts are looked at below: someone else is named, not linked.
            for r in rows.iter_mut().chain(got.iter_mut()) {
                r["body"] = Value::Null;
            }
        }
        if table == "templates" {
            // Written in full now; furnished with a title only.
            for r in rows.iter_mut().chain(got.iter_mut()) {
                r["payload"] = r["payload"]["title"].clone();
            }
        }
        assert_eq!(json!(got), json!(rows), "{table}");
    }
    assert_eq!(copy["logo"], x.doc["logo"]);
    // The private board is private, and the importer is the one who opens it.
    let boards = copy["data"]["boards"].as_array().unwrap();
    let private: Vec<&Value> = boards
        .iter()
        .filter(|b| b["visibility"] == "private")
        .collect();
    assert_eq!(private.len(), 1);
    let members = copy["data"]["board_members"].as_array().unwrap();
    assert_eq!(members.len(), 1, "{members:?}");
    assert_eq!(
        (
            &members[0]["board_id"],
            &members[0]["user_id"],
            &members[0]["role"]
        ),
        (&private[0]["id"], &json!(me), &json!("admin"))
    );
    assert_eq!(
        boards
            .iter()
            .filter(|b| b["archived_at"].is_string())
            .count(),
        1
    );
    let said = copy["data"]["comments"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["body"].as_str().unwrap().starts_with("For"))
        .unwrap();
    assert_eq!(said["author_id"], Value::Null);
    assert_eq!(said["author_name"], "User");
    let said = said["body"].as_str().unwrap();
    assert!(
        said.starts_with(&format!("For @Someone and @[Me](user:{me}):")),
        "{said}"
    );
    assert!(said.contains(&format!("/w/{ws}/b/")), "{said}");
    for old in map.keys() {
        assert!(!said.contains(old.as_str()), "{said}");
    }
    // Pictures in texts show the new workspace's own file.
    let picture = said
        .split_once("![photo.png](")
        .unwrap()
        .1
        .split_once(')')
        .unwrap()
        .0;
    let (status, _, bytes) = h
        .raw(Method::GET, picture, Vec::new(), "text/plain", owner)
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(bytes, common::exporting::PNG);

    // Files are the same, byte for byte.
    let contents = |files: &Files| {
        let mut all: Vec<String> = files
            .iter()
            .filter(|(p, _)| p.starts_with("attachments/"))
            .map(|(p, c)| format!("{} {}", p.rsplit('/').next().unwrap(), sha(c)))
            .collect();
        all.sort();
        all
    };
    assert_eq!(contents(&copies), contents(&x.files));

    // The first workspace is as it was.
    let first = export(h, &x.ws, owner, "json").await;
    let first: Value = serde_json::from_slice(&download(h, &x.ws, owner, &first).await).unwrap();
    assert_eq!(first["data"], x.doc["data"]);

    // Where it came from stays on record, for those who manage it.
    let r = h.get(&format!("/api/workspaces/{ws}/import"), owner).await;
    assert_eq!(r.body["import"]["file_name"], "studio.zip", "{}", r.body);
    assert_eq!(r.body["import"]["source"]["workspace"], "Studio");
    let r = h
        .get(&format!("/api/workspaces/{}/import", x.ws), owner)
        .await;
    assert_eq!(r.body["import"], Value::Null);
    // The same file again is recognised, not refused.
    let job = checked(h, owner, "copy.zip", x.zip.clone()).await;
    assert_eq!(job["preview"]["earlier"]["name"], "Second studio", "{job}");
    x.end().await;
}

#[tokio::test]
async fn data_alone_names_the_files_that_did_not_come_along() {
    let x = exported().await;
    let (h, owner) = (&x.h, &x.owner);
    let json_file = written(&x.doc);
    let job = checked(h, owner, "studio.json", json_file).await;
    assert_eq!(job["status"], "ready", "{job}");
    assert_eq!(job["preview"]["with_files"], false);
    let files = &job["preview"]["summary"]["files"];
    assert_eq!(
        (&files["listed"], &files["included"]),
        (&json!(3), &json!(0))
    );

    // As nobody in the file: every assignment is left for the owner to look at.
    let result = imported(h, owner, &job, "Data only", Value::Null).await;
    let ws = result["workspace_id"].as_str().unwrap();
    let left = &result["summary"]["unassigned"][0];
    let card = format!(
        "/api/workspaces/{ws}/boards/{}/cards/{}",
        left["board_id"].as_str().unwrap(),
        left["card_id"].as_str().unwrap()
    );
    let r = h.get(&card, owner).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let list = h.get(&card, owner).await.body["extras"]["attachments"]
        .as_array()
        .unwrap()
        .clone();
    assert_eq!(list.len(), 2);
    for a in &list {
        assert_eq!(a["unavailable"], true, "{a}");
        let r = h
            .get(
                &format!("{card}/attachments/{}/file", a["id"].as_str().unwrap()),
                owner,
            )
            .await;
        assert_eq!(r.status, StatusCode::NOT_FOUND);
    }
    // They use no storage, and an export says again that they are missing.
    assert_eq!(
        count(h, "select count(*) from attachments where unavailable").await,
        3
    );
    let done = export(h, ws, owner, "zip").await;
    assert_eq!(done["problems"], 3, "{done}");
    // A card with one can still be copied.
    let r = h
        .post(
            &format!("{card}/duplicate"),
            json!({ "to_list_id": r.body["card"]["list_id"], "title": "Copy" }),
            owner,
        )
        .await;
    assert!(r.status.is_success(), "{}", r.body);
    x.end().await;
}

#[tokio::test]
async fn exports_of_earlier_versions_are_taken_over() {
    let x = exported().await;
    let (h, owner) = (&x.h, &x.owner);
    // What 0.4.0 and 0.5.0 didn't know yet.
    let mut doc = x.doc.clone();
    doc["app"]["version"] = json!("0.4.0");
    let data = doc["data"].as_object_mut().unwrap();
    data.remove("card_links");
    for (table, columns) in [
        (
            "checklist_items",
            &["reminder_minutes", "linked_card_id"][..],
        ),
        ("comments", &["author_name"]),
        ("activities", &["actor_name"]),
        ("attachments", &["uploader_name"]),
        ("time_entries", &["user_name"]),
    ] {
        for row in data[table].as_array_mut().unwrap() {
            for c in columns {
                assert!(row.as_object_mut().unwrap().remove(*c).is_some(), "{c}");
            }
        }
    }
    doc["counts"].as_object_mut().unwrap().remove("card_links");
    let old = with_document(&x.files, &doc);
    let job = checked(h, owner, "old.zip", pack(&old)).await;
    assert_eq!(job["status"], "ready", "{job}");
    let s = &job["preview"]["summary"];
    assert_eq!(s["warnings"], json!([]), "{s}");
    assert_eq!(s["head"]["app_version"], "0.4.0");
    let done = imported(h, owner, &job, "Old", json!(x.me)).await;
    assert_eq!(done["summary"]["created"]["checklist_items"], 2);

    // Something a later version added is named, and the rest is taken over.
    let mut doc = x.doc.clone();
    doc["data"]["zz_wishes"] = json!([{ "id": 1 }]);
    doc["data"]["cards"][0]["mood"] = json!("sunny");
    let job = checked(h, owner, "new.json", written(&doc)).await;
    assert_eq!(
        job["preview"]["summary"]["unsupported"],
        json!(["cards.mood", "zz_wishes"]),
        "{job}"
    );
    x.end().await;
}

#[tokio::test]
async fn what_is_not_a_whole_export_is_refused() {
    let x = exported().await;
    let (h, owner) = (&x.h, &x.owner);
    let doc = |change: &dyn Fn(&mut Value)| {
        let mut d = x.doc.clone();
        change(&mut d);
        written(&d)
    };
    let whole = doc(&|_| {});
    let zipped = |change: &dyn Fn(&mut Files)| {
        let mut f = x.files.clone();
        change(&mut f);
        pack(&f)
    };
    let some_id = Uuid::now_v7().to_string();
    let link = {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for name in ["manifest.json", "workspace.json"] {
            zip.start_file(name, SimpleFileOptions::default()).unwrap();
            zip.write_all(&x.files[name]).unwrap();
        }
        zip.add_symlink("link", "/etc/passwd", SimpleFileOptions::default())
            .unwrap();
        zip.finish().unwrap().into_inner()
    };
    let cases: Vec<(&str, &str, Vec<u8>)> = vec![
        ("text", "import_not_export", b"Title,List\na,b\n".to_vec()),
        ("other json", "import_not_export", b"{\"a\": 1}".to_vec()),
        ("a program", "import_not_export", b"MZ\x90\0\x03".to_vec()),
        (
            "other format",
            "import_not_export",
            doc(&|d| d["format"] = json!("other")),
        ),
        (
            "newer",
            "import_newer_format",
            doc(&|d| d["format_version"] = json!(2)),
        ),
        (
            "version zero",
            "import_unknown_format",
            doc(&|d| d["format_version"] = json!("x")),
        ),
        (
            "cut off",
            "import_incomplete",
            whole[..whole.len() / 2].to_vec(),
        ),
        (
            "no workspace",
            "import_incomplete",
            doc(&|d| d["data"]["workspaces"] = json!([])),
        ),
        (
            "a card of no list",
            "import_damaged",
            doc(&|d| d["data"]["cards"][0]["list_id"] = json!(some_id)),
        ),
        (
            "an id twice",
            "import_damaged",
            doc(&|d| d["data"]["cards"][1]["id"] = d["data"]["cards"][0]["id"].clone()),
        ),
        (
            "no date",
            "import_damaged",
            doc(&|d| d["data"]["cards"][0]["created_at"] = json!("yesterday")),
        ),
        (
            "too long",
            "import_damaged",
            doc(&|d| d["data"]["cards"][0]["title"] = json!("x".repeat(600))),
        ),
        (
            "another role",
            "import_damaged",
            doc(&|d| d["data"]["boards"][0]["visibility"] = json!("public")),
        ),
        (
            "a cut zip",
            "import_damaged",
            x.zip[..x.zip.len() - 40].to_vec(),
        ),
        (
            "no manifest",
            "import_not_export",
            zipped(&|f| drop(f.remove("manifest.json"))),
        ),
        (
            "a strange manifest",
            "import_manifest",
            zipped(&|f| drop(f.insert("manifest.json".into(), b"[".to_vec()))),
        ),
        (
            "changed data",
            "import_checksum",
            zipped(&|f| f.get_mut("workspace.json").unwrap().push(b' ')),
        ),
        (
            "out of the folder",
            "import_unsafe",
            zipped(&|f| drop(f.insert("../../evil.txt".into(), b"x".to_vec()))),
        ),
        ("a link", "import_unsafe", link),
    ];
    for (what, code, bytes) in cases {
        let job = checked(h, owner, "file.zip", bytes).await;
        assert_eq!(job["status"], "refused", "{what}: {job}");
        assert_eq!(job["refusal"]["code"], code, "{what}: {job}");
        // Nothing technical, and it can't be started.
        assert!(!job.to_string().contains("serde") && !job.to_string().contains("line "));
        let r = h
            .post(
                &format!("{}/start", at(&job)),
                json!({ "name": "X" }),
                owner,
            )
            .await;
        assert_eq!(r.code(), "import_not_ready", "{what}");
    }
    // The place is told, for a report.
    let job = checked(
        h,
        owner,
        "x.json",
        doc(&|d| d["data"]["cards"][1]["list_id"] = json!(some_id)),
    )
    .await;
    assert_eq!(
        job["refusal"],
        json!({ "code": "import_damaged", "table": "cards", "row": 2, "column": "list_id" })
    );
    let (status, body) = send(h, owner, "empty.json", Vec::new()).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    assert_eq!(count(h, "select count(*) from workspaces").await, 1);
    assert_eq!(left_over(&x.dir, &x.ws), 0);
    x.end().await;
}

/// Files of imports, and uploads of workspaces that don't exist.
fn left_over(dir: &std::path::Path, ws: &str) -> usize {
    let entries = |p: PathBuf| std::fs::read_dir(p).map(|d| d.flatten().collect::<Vec<_>>());
    entries(dir.join("imports")).map_or(0, |e| e.len())
        + entries(dir.join("attachments")).map_or(0, |e| {
            e.iter()
                .filter(|e| e.file_name().to_string_lossy() != ws)
                .count()
        })
}

#[tokio::test]
async fn missing_and_damaged_files_are_named_and_the_rest_comes_along() {
    let x = exported().await;
    let (h, owner) = (&x.h, &x.owner);
    let mut files = x.files.clone();
    let find = |name: &str| x.files.keys().find(|k| k.ends_with(name)).cloned().unwrap();
    let (missing, damaged) = (find("photo.png"), find("Müller.txt"));
    files.remove(&missing);
    files.get_mut(&damaged).unwrap()[3] ^= 1;
    files.insert("notes/readme.md".into(), b"mine".to_vec());
    let job = checked(h, owner, "studio.zip", pack(&files)).await;
    assert_eq!(job["status"], "ready", "{job}");
    let s = &job["preview"]["summary"];
    assert_eq!(s["files"]["included"], 1, "{s}");
    let codes: Vec<(&str, &str)> = s["warnings"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| {
            (
                w["code"].as_str().unwrap(),
                w["name"].as_str().unwrap_or(""),
            )
        })
        .collect();
    assert!(codes.contains(&("file_missing", "photo.png")), "{codes:?}");
    assert!(
        codes.contains(&("file_damaged", "Angebot für Müller.txt")),
        "{codes:?}"
    );
    assert_eq!(s["unsupported"], json!(["notes/readme.md"]));
    let result = imported(h, owner, &job, "Rest", Value::Null).await;
    let ws = result["workspace_id"].as_str().unwrap();
    let stored = std::fs::read_dir(x.dir.join("attachments").join(ws))
        .unwrap()
        .count();
    assert_eq!(stored, 1);
    x.end().await;
}

#[tokio::test]
async fn an_import_belongs_to_one_person_and_can_be_stopped() {
    let x = exported().await;
    let (h, owner) = (&x.h, &x.owner);
    let (stranger, _) = h.user("stranger@example.test", Some(owner)).await;
    let r = h
        .call(Method::GET, "/api/workspace-imports", None, None)
        .await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);

    let job = checked(h, owner, "studio.zip", x.zip.clone()).await;
    let path = at(&job);
    // Nobody else sees it, starts it or stops it.
    assert_eq!(h.get(&path, &stranger).await.status, StatusCode::NOT_FOUND);
    let start = format!("{path}/start");
    let body = json!({ "name": "Mine", "me": x.me });
    let r = h.post(&start, body.clone(), &stranger).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    let r = h.call(Method::DELETE, &path, None, Some(&stranger)).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    let r = h.get("/api/workspace-imports", &stranger).await;
    assert_eq!(r.body["imports"], json!([]));
    // A name has to be given.
    let r = h.post(&start, json!({ "name": "  " }), owner).await;
    assert!(r.status.is_client_error());
    assert_eq!(h.get(&path, owner).await.body["status"], "ready");

    // Pressed twice, it is made once.
    let (a, b) = tokio::join!(
        h.post(&start, body.clone(), owner),
        h.post(&start, body.clone(), owner)
    );
    assert_eq!(
        (a.status, b.status),
        (StatusCode::ACCEPTED, StatusCode::ACCEPTED)
    );
    assert_eq!(settled(h, owner, &path).await["status"], "done");
    assert_eq!(
        h.post(&start, body, owner).await.status,
        StatusCode::ACCEPTED
    );
    assert_eq!(
        count(h, "select count(*) from workspaces where name = 'Mine'").await,
        1
    );
    // Another person takes the same file as nobody in it: as an outsider.
    let job = checked(h, &stranger, "studio.zip", x.zip.clone()).await;
    assert_eq!(job["preview"]["me"], Value::Null);
    assert_eq!(job["preview"]["earlier"], Value::Null);
    // Someone who isn't in the file can't be chosen.
    let r = h
        .post(
            &format!("{}/start", at(&job)),
            json!({ "name": "Y", "me": Uuid::now_v7() }),
            &stranger,
        )
        .await;
    assert_eq!(r.status, StatusCode::ACCEPTED);
    let end = settled(h, &stranger, &at(&job)).await;
    assert_eq!(end["refusal"]["code"], "import_unknown_person", "{end}");

    // Cancelled before it starts: gone, and the file with it.
    let job = checked(h, owner, "studio.zip", x.zip.clone()).await;
    let r = h.call(Method::DELETE, &at(&job), None, Some(owner)).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT);
    assert_eq!(h.get(&at(&job), owner).await.status, StatusCode::NOT_FOUND);
    let imports = std::fs::read_dir(x.dir.join("imports")).unwrap().count();
    assert_eq!(imports, 0);
    x.end().await;
}

/// Cancelled while it writes, and stopped with the server.
#[tokio::test]
async fn an_unfinished_import_leaves_nothing() {
    let x = exported().await;
    let (h, owner) = (&x.h, &x.owner);
    // Large enough to be in the middle of it.
    let mut doc = x.doc.clone();
    let rows = doc["data"]["activities"].as_array_mut().unwrap();
    let one = rows[0].clone();
    for _ in 0..60_000 {
        let mut a = one.clone();
        a["id"] = json!(Uuid::now_v7());
        rows.push(a);
    }
    doc["counts"]["activities"] = json!(rows.len());
    let big = pack(&with_document(&x.files, &doc));
    let job = checked(h, owner, "big.zip", big).await;
    assert_eq!(job["status"], "ready", "{job}");
    let path = at(&job);
    let r = h
        .post(&format!("{path}/start"), json!({ "name": "Never" }), owner)
        .await;
    assert_eq!(r.status, StatusCode::ACCEPTED);
    let start = Instant::now();
    loop {
        let now = h.get(&path, owner).await.body;
        assert_eq!(now["status"], "importing", "{now}");
        if now["progress"]["step"] == "save" && now["progress"]["done"].as_u64() > Some(500) {
            break;
        }
        assert!(start.elapsed() < Duration::from_secs(60));
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    // Others work on while it writes, and don't see it.
    assert_eq!(
        h.get("/api/workspaces", owner).await.body["workspaces"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let (_, second) = send(h, owner, "x.json", b"{}".to_vec()).await;
    assert_eq!(second["error"]["code"], "import_running", "{second}");
    let r = h.call(Method::DELETE, &path, None, Some(owner)).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT);
    while h.get(&path, owner).await.status != StatusCode::NOT_FOUND {
        assert!(start.elapsed() < Duration::from_secs(60));
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(count(h, "select count(*) from workspaces").await, 1);
    assert_eq!(count(h, "select count(*) from workspace_imports").await, 0);
    assert_eq!(left_over(&x.dir, &x.ws), 0);

    // A server that stopped in the middle: its transaction is gone, its files
    // are found at the next start. Those of a real workspace stay.
    let (never, id) = (Uuid::now_v7(), Uuid::now_v7());
    let folder = x.dir.join("attachments").join(never.to_string());
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join(Uuid::now_v7().to_string()), b"half").unwrap();
    let imports = x.dir.join("imports");
    std::fs::write(imports.join(format!("{id}.upload")), b"PK").unwrap();
    std::fs::write(imports.join(format!("{id}.target")), never.to_string()).unwrap();
    std::fs::write(imports.join("notes.txt"), b"mine").unwrap();
    let job = checked(h, owner, "studio.zip", x.zip.clone()).await;
    let done = imported(h, owner, &job, "Kept", Value::Null).await;
    let kept = done["workspace_id"].as_str().unwrap();
    std::fs::write(imports.join(format!("{}.target", Uuid::now_v7())), kept).unwrap();
    h.state.imports.clean_up(&h.state).await;
    assert!(!folder.exists());
    assert_eq!(
        std::fs::read_dir(x.dir.join("attachments").join(kept))
            .unwrap()
            .count(),
        3
    );
    let rest: Vec<_> = std::fs::read_dir(&imports)
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    assert_eq!(rest, ["notes.txt"]);
    x.end().await;
}

/// The database's own guard: rows go into a workspace being imported, and
/// nowhere else.
#[tokio::test]
async fn import_rows_are_refused_for_a_workspace_that_exists() {
    let x = exported().await;
    let ws: Uuid = x.ws.parse().unwrap();
    let mut tx = x.h.t.db.begin_workspace(x.me, ws).await.unwrap();
    let row = json!({ "id": Uuid::now_v7(), "title": "Slipped in", "created_by": x.me });
    let r = sqlx::query("select tc_import_rows('boards', $1)")
        .bind(json!([row]))
        .execute(&mut *tx.tx)
        .await;
    assert!(r.unwrap_err().to_string().contains("not being imported"));
    drop(tx);
    x.end().await;
}
