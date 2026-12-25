//! Workspace export (FR-PRV-01, ADR-0032): one JSON document, or a ZIP file
//! with that document, the uploaded files and a manifest of checksums.
//!
//! An export runs in the background. The data is read in one read-only snapshot
//! and written to the data folder row by row, so neither a large workspace nor a
//! large file is ever held in memory. The finished file waits there for the
//! person who asked for it, for `settings.export_keep`, and is then removed. A
//! restart removes what is left (see [`Exports::clean_up`]).
//!
//! What is in it: [`tc_store::export::TABLES`]. The format is described in
//! `docs/guides/workspace-export.md`; raise [`FORMAT_VERSION`] when it changes.

use crate::collab::{attachment_path, disposition};
use crate::error::ApiError;
use crate::session::AuthUser;
use crate::AppState;
use axum::body::Body;
use axum::extract::{Path, Request, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use base64::prelude::{Engine, BASE64_STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Seek, Write};
use std::path::{Path as FsPath, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use tc_core::permissions::{can, Action};
use tc_store::export::{ExportFile, Outcome, TABLES};
use tc_store::{StoreError, WorkspaceTx};
use time::format_description::well_known::Rfc3339;
use time::OffsetDateTime;
use tokio::io::AsyncWriteExt;
use tower::ServiceExt;
use tower_http::services::ServeFile;
use uuid::Uuid;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

pub const FORMAT: &str = "kanban-craft-workspace";
pub const FORMAT_VERSION: u32 = 1;

/// Exports being made at the same time, for everyone together.
const MAX_RUNNING: usize = 2;
/// Finished files that wait for one person; the oldest makes room.
const MAX_WAITING: usize = 3;

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    Json,
    Zip,
}

impl Format {
    fn as_str(self) -> &'static str {
        match self {
            Self::Json => "json",
            Self::Zip => "zip",
        }
    }
}

/// `data` counts tables, `files` and `check` count bytes.
#[derive(Clone, Copy, Serialize)]
struct Progress {
    step: &'static str,
    done: u64,
    total: u64,
}

struct Job {
    id: Uuid,
    workspace: Uuid,
    user: Uuid,
    format: Format,
    name: String,
    cancelled: AtomicBool,
    progress: Mutex<Progress>,
    /// When the finished file goes; `None` while it is being made.
    ready_until: Mutex<Option<OffsetDateTime>>,
}

impl Job {
    fn step(&self, step: &'static str, total: u64) {
        *lock(&self.progress) = Progress {
            step,
            done: 0,
            total,
        };
    }
    fn advance(&self, by: u64) -> Result<(), Failure> {
        lock(&self.progress).done += by;
        if self.cancelled.load(Ordering::Relaxed) {
            return Err(Failure::Cancelled);
        }
        Ok(())
    }
    fn running(&self) -> bool {
        lock(&self.ready_until).is_none()
    }
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

enum Failure {
    Cancelled,
    Store(StoreError),
    Io(std::io::Error),
}

impl Failure {
    fn code(&self) -> &'static str {
        match self {
            Self::Cancelled => "cancelled",
            Self::Store(_) => "export_database",
            // ERROR_DISK_FULL on Windows, ENOSPC elsewhere.
            Self::Io(e) if matches!(e.raw_os_error(), Some(112) | Some(28)) => "export_disk_full",
            Self::Io(_) => "export_storage",
        }
    }
}

impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Cancelled => write!(f, "cancelled"),
            Self::Store(e) => write!(f, "{e}"),
            Self::Io(e) => write!(f, "{e}"),
        }
    }
}

impl From<StoreError> for Failure {
    fn from(e: StoreError) -> Self {
        Self::Store(e)
    }
}
impl From<std::io::Error> for Failure {
    fn from(e: std::io::Error) -> Self {
        Self::Io(e)
    }
}
impl From<zip::result::ZipError> for Failure {
    fn from(e: zip::result::ZipError) -> Self {
        Self::Io(e.into())
    }
}

/// The exports of this server: those being made, and finished files.
pub struct Exports {
    dir: PathBuf,
    jobs: Mutex<HashMap<Uuid, Arc<Job>>>,
}

impl Exports {
    pub fn new(data_dir: &FsPath) -> Self {
        Self {
            dir: data_dir.join("exports"),
            jobs: Mutex::default(),
        }
    }

    fn path(&self, id: Uuid, kind: &str) -> PathBuf {
        self.dir.join(format!("{id}.{kind}"))
    }

    /// Removes files a stopped server left behind. Only names made here.
    pub async fn clean_up(&self) {
        let Ok(mut entries) = tokio::fs::read_dir(&self.dir).await else {
            return;
        };
        while let Ok(Some(e)) = entries.next_entry().await {
            let name = e.file_name().to_string_lossy().into_owned();
            let ours = name.split_once('.').is_some_and(|(id, kind)| {
                Uuid::parse_str(id).is_ok() && ["data", "part", "ready"].contains(&kind)
            });
            if ours {
                let _ = tokio::fs::remove_file(e.path()).await;
            }
        }
    }

    async fn discard(&self, id: Uuid) {
        lock(&self.jobs).remove(&id);
        for kind in ["data", "part", "ready"] {
            let _ = tokio::fs::remove_file(self.path(id, kind)).await;
        }
    }
}

async fn manager(
    state: &AppState,
    user: Uuid,
    ws: Uuid,
) -> Result<tc_store::WorkspaceTx, ApiError> {
    let ws = state.db.begin_workspace(user, ws).await?;
    if !can(ws.role, Action::ExportWorkspace) {
        return Err(ApiError::forbidden());
    }
    Ok(ws)
}

/// `Studio Nord` at 03:15 UTC → `kanban-craft-studio-nord-20261225-031500Z.zip`.
fn file_name(workspace: &str, at: OffsetDateTime, format: Format) -> String {
    let mut slug = String::new();
    for c in workspace.chars() {
        if c.is_alphanumeric() {
            slug.extend(c.to_lowercase());
        } else if !slug.is_empty() && !slug.ends_with('-') {
            slug.push('-');
        }
        if slug.chars().count() >= 40 {
            break;
        }
    }
    let slug = slug.trim_matches('-');
    let slug = if slug.is_empty() { "workspace" } else { slug };
    format!(
        "kanban-craft-{slug}-{:04}{:02}{:02}-{:02}{:02}{:02}Z.{}",
        at.year(),
        u8::from(at.month()),
        at.day(),
        at.hour(),
        at.minute(),
        at.second(),
        format.as_str()
    )
}

#[derive(Deserialize)]
pub struct StartBody {
    format: Format,
}

pub async fn start(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ws_id): Path<Uuid>,
    Json(body): Json<StartBody>,
) -> Result<Response, ApiError> {
    let mut ws = manager(&state, user.id, ws_id).await?;
    let id = Uuid::now_v7();
    let name = file_name(
        &ws.workspace().await?.name,
        OffsetDateTime::now_utc(),
        body.format,
    );
    let job = Arc::new(Job {
        id,
        workspace: ws_id,
        user: user.id,
        format: body.format,
        name: name.clone(),
        cancelled: AtomicBool::new(false),
        progress: Mutex::new(Progress {
            step: "data",
            done: 0,
            total: 1,
        }),
        ready_until: Mutex::new(None),
    });
    let mut oldest = Vec::new();
    {
        let mut jobs = lock(&state.exports.jobs);
        if jobs.values().any(|j| j.workspace == ws_id && j.running()) {
            return Err(ApiError::new(StatusCode::CONFLICT, "export_running"));
        }
        if jobs.values().filter(|j| j.running()).count() >= MAX_RUNNING {
            return Err(ApiError::new(StatusCode::CONFLICT, "export_busy"));
        }
        let mut mine: Vec<Uuid> = jobs
            .values()
            .filter(|j| j.user == user.id && !j.running())
            .map(|j| j.id)
            .collect();
        // Ids grow with time.
        mine.sort();
        if mine.len() >= MAX_WAITING {
            oldest.extend_from_slice(&mine[..=mine.len() - MAX_WAITING]);
        }
        jobs.insert(id, job.clone());
    }
    let recorded = async {
        ws.record_export(id, body.format.as_str(), &name).await?;
        ws.commit().await
    }
    .await;
    if let Err(e) = recorded {
        lock(&state.exports.jobs).remove(&id);
        return Err(e.into());
    }
    for old in oldest {
        state.exports.discard(old).await;
    }
    tracing::info!(export = %id, workspace = %ws_id, user = %user.id, format = body.format.as_str(), "workspace export started");
    tokio::spawn(run(state.clone(), job, user.display_name));
    Ok((StatusCode::ACCEPTED, Json(json!({ "id": id }))).into_response())
}

/// Makes the file, records the result, and removes the file when its time is up.
async fn run(state: AppState, job: Arc<Job>, person: String) {
    let made = make(&state, &job, &person).await;
    let (outcome, done) = match &made {
        Ok(m) => (
            Outcome {
                status: "done",
                error: None,
                size_bytes: Some(m.bytes as i64),
                sha256: Some(&m.sha256),
                problems: m.problems,
            },
            true,
        ),
        Err(e) => {
            let cancelled = matches!(e, Failure::Cancelled);
            if !cancelled {
                tracing::error!(export = %job.id, error = %e, "workspace export failed");
            }
            (
                Outcome {
                    status: if cancelled { "cancelled" } else { "failed" },
                    error: (!cancelled).then(|| e.code()),
                    size_bytes: None,
                    sha256: None,
                    problems: 0,
                },
                false,
            )
        }
    };
    let bytes = outcome.size_bytes.unwrap_or(0);
    // Checked again: someone who has lost the right meanwhile gets nothing.
    let recorded = async {
        let mut ws = manager(&state, job.user, job.workspace).await?;
        ws.finish_export(job.id, outcome).await?;
        ws.commit().await?;
        Ok::<(), ApiError>(())
    }
    .await;
    if !done || recorded.is_err() {
        state.exports.discard(job.id).await;
        return;
    }
    tracing::info!(export = %job.id, workspace = %job.workspace, bytes, "workspace export ready");
    let keep = state.settings.export_keep;
    *lock(&job.ready_until) = Some(OffsetDateTime::now_utc() + keep);
    tokio::time::sleep(keep).await;
    state.exports.discard(job.id).await;
}

struct Made {
    bytes: u64,
    sha256: String,
    problems: i32,
}

async fn make(state: &AppState, job: &Arc<Job>, person: &str) -> Result<Made, Failure> {
    let exports = &state.exports;
    tokio::fs::create_dir_all(&exports.dir).await?;
    let (data, part) = (exports.path(job.id, "data"), exports.path(job.id, "part"));
    let mut ws = state.db.begin_export(job.user, job.workspace).await?;
    if !can(ws.role, Action::ExportWorkspace) {
        return Err(StoreError::Forbidden.into());
    }
    let head = head(&mut ws, job, person).await?;
    let counts = write_data(&mut ws, job, &data, &head).await?;
    let files = match job.format {
        Format::Zip => ws.export_files().await?,
        Format::Json => Vec::new(),
    };
    // The snapshot isn't needed for the files, which never change.
    ws.commit().await?;

    let (job, format) = (job.clone(), job.format);
    let folder = attachment_path(state, job.workspace, job.id)
        .parent()
        .map(PathBuf::from)
        .unwrap_or_default();
    let ready = exports.path(job.id, "ready");
    tokio::task::spawn_blocking(move || {
        let mut problems = 0;
        if format == Format::Zip {
            problems = write_zip(&job, &data, &part, &folder, head, counts, &files)?;
            std::fs::remove_file(&data)?;
        } else {
            std::fs::rename(&data, &part)?;
        }
        job.step("check", std::fs::metadata(&part)?.len());
        let mut sink = std::io::sink();
        let (bytes, sha256) = copy(&job, &mut File::open(&part)?, &mut sink)?;
        std::fs::rename(&part, &ready)?;
        Ok(Made {
            bytes,
            sha256,
            problems,
        })
    })
    .await
    .unwrap_or_else(|e| Err(Failure::Io(std::io::Error::other(e))))
}

/// What the document and the manifest begin with.
async fn head(
    ws: &mut WorkspaceTx,
    job: &Job,
    person: &str,
) -> Result<Map<String, Value>, Failure> {
    let workspace = ws.workspace().await?;
    let at = OffsetDateTime::now_utc()
        .replace_nanosecond(0)
        .unwrap_or_else(|_| OffsetDateTime::now_utc());
    let head = json!({
        "format": FORMAT,
        "format_version": FORMAT_VERSION,
        "exported_at": at.format(&Rfc3339).unwrap_or_default(),
        "exported_by": { "id": job.user, "name": person },
        "app": { "name": "Kanban Craft", "version": env!("CARGO_PKG_VERSION") },
        "workspace": { "id": workspace.id, "name": workspace.name },
        "files_included": job.format == Format::Zip,
    });
    match head {
        Value::Object(m) => Ok(m),
        _ => Ok(Map::new()),
    }
}

/// Writes the document, one row on each line. Returns the rows of each table.
async fn write_data(
    ws: &mut WorkspaceTx,
    job: &Job,
    path: &FsPath,
    head: &Map<String, Value>,
) -> Result<Map<String, Value>, Failure> {
    job.step("data", TABLES.len() as u64 + 1);
    let mut out =
        tokio::io::BufWriter::with_capacity(1 << 16, tokio::fs::File::create(path).await?);
    out.write_all(b"{\n").await?;
    for (k, v) in head {
        out.write_all(format!("{}: {v},\n", json!(k)).as_bytes())
            .await?;
    }
    let logo = match ws.export_logo().await? {
        Some(l) => json!({
            "content_type": l.content_type,
            "sha256": format!("{:x}", Sha256::digest(&l.data)),
            "base64": BASE64_STANDARD.encode(&l.data),
        }),
        None => Value::Null,
    };
    out.write_all(format!("\"logo\": {logo},\n\"data\": {{").as_bytes())
        .await?;
    let mut counts = Map::new();
    for i in 0..=TABLES.len() {
        let (name, mut rows) = match i.checked_sub(1) {
            None => ("people", ws.export_people().await?),
            Some(i) => (TABLES[i].name, ws.export_table(&TABLES[i]).await?),
        };
        let comma = if i == 0 { "" } else { "," };
        out.write_all(format!("{comma}\n\"{name}\": [").as_bytes())
            .await?;
        let mut n = 0u64;
        loop {
            let batch = rows.next().await?;
            if batch.is_empty() {
                break;
            }
            for row in &batch {
                out.write_all(if n == 0 { b"\n" } else { b",\n" }).await?;
                out.write_all(row.as_bytes()).await?;
                n += 1;
            }
            job.advance(0)?;
        }
        out.write_all(b"\n]").await?;
        counts.insert(name.into(), n.into());
        job.advance(1)?;
    }
    out.write_all(format!("\n}},\n\"counts\": {}\n}}\n", Value::Object(counts.clone())).as_bytes())
        .await?;
    out.flush().await?;
    out.into_inner().sync_all().await?;
    Ok(counts)
}

/// Copies, counts and hashes, 128 KB at a time.
fn copy(job: &Job, from: &mut impl Read, to: &mut impl Write) -> Result<(u64, String), Failure> {
    let mut buffer = vec![0u8; 1 << 17];
    let (mut bytes, mut hash) = (0u64, Sha256::new());
    loop {
        let n = from.read(&mut buffer)?;
        if n == 0 {
            return Ok((bytes, format!("{:x}", hash.finalize())));
        }
        hash.update(&buffer[..n]);
        to.write_all(&buffer[..n])?;
        bytes += n as u64;
        job.advance(n as u64)?;
    }
}

/// A name every file system takes; the real one is in the data.
fn safe_name(name: &str) -> String {
    let clean: String = name
        .chars()
        .map(|c| {
            if c.is_control() || "<>:\"/\\|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let clean = clean.trim().trim_end_matches(['.', ' ']);
    let (stem, ext) = match clean.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() && e.chars().count() <= 10 => (s, format!(".{e}")),
        _ => (clean, String::new()),
    };
    let stem: String = stem.chars().take(80).collect();
    // `CON`, `NUL`, `COM1`… can't be file names on Windows.
    let device = stem.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = ["CON", "PRN", "AUX", "NUL"].contains(&device.as_str())
        || (device.len() == 4
            && (device.starts_with("COM") || device.starts_with("LPT"))
            && device.ends_with(|c: char| c.is_ascii_digit()));
    match (stem.is_empty(), reserved) {
        (true, _) => format!("file{ext}"),
        (_, true) => format!("_{stem}{ext}"),
        _ => format!("{stem}{ext}"),
    }
}

/// Types that are compressed already.
fn stored(content_type: &str) -> bool {
    let t = content_type;
    (t.starts_with("image/") && t != "image/svg+xml" && t != "image/bmp")
        || t.starts_with("video/")
        || t.starts_with("audio/")
        || ["zip", "gzip", "7z", "rar", "pdf", "openxmlformats"]
            .iter()
            .any(|x| t.contains(x))
}

const README: &str = "Kanban Craft workspace export\r\n\
\r\n\
workspace.json   Everything in the workspace: boards, lists, cards, comments, history and more.\r\n\
attachments\\     The uploaded files. Each is in a folder named after its id in workspace.json.\r\n\
manifest.json    When and by which version this was made, and size and SHA-256 of every file.\r\n\
\r\n\
All times are UTC. Passwords, access tokens and invitation links are not included.\r\n\
Keep this file private: it holds everything the workspace holds.\r\n";

/// Returns how many uploaded files couldn't be copied as they were uploaded.
fn write_zip(
    job: &Job,
    data: &FsPath,
    part: &FsPath,
    folder: &FsPath,
    mut manifest: Map<String, Value>,
    counts: Map<String, Value>,
    files: &[ExportFile],
) -> Result<i32, Failure> {
    let data_bytes = std::fs::metadata(data)?.len();
    let total: i64 = files.iter().filter_map(|f| f.size_bytes).sum();
    job.step("files", data_bytes + total.max(0) as u64);
    let now = OffsetDateTime::now_utc();
    let stamp = zip::DateTime::from_date_and_time(
        now.year() as u16,
        now.month().into(),
        now.day(),
        now.hour(),
        now.minute(),
        now.second(),
    )
    .unwrap_or_default();
    let options = |bytes: u64, store: bool| {
        SimpleFileOptions::default()
            .last_modified_time(stamp)
            // Sizes from 4 GB need the larger form.
            .large_file(bytes >= u64::from(u32::MAX))
            .compression_method(if store {
                CompressionMethod::Stored
            } else {
                CompressionMethod::Deflated
            })
    };
    let mut zip = ZipWriter::new(BufWriter::with_capacity(1 << 17, File::create(part)?));
    let mut listed = Vec::new();
    let mut problems = Vec::new();

    zip.start_file("README.txt", options(0, false))?;
    zip.write_all(README.as_bytes())?;
    listed.push(json!({ "path": "README.txt", "bytes": README.len(), "sha256": format!("{:x}", Sha256::digest(README)) }));

    zip.start_file("workspace.json", options(data_bytes, false))?;
    let (bytes, sha256) = copy(job, &mut File::open(data)?, &mut zip)?;
    listed.push(json!({ "path": "workspace.json", "bytes": bytes, "sha256": sha256 }));

    for f in files {
        let problem =
            |what: &str| json!({ "attachment_id": f.id, "name": f.name, "problem": what });
        let Ok(source) = File::open(folder.join(f.id.to_string())) else {
            problems.push(problem("missing"));
            continue;
        };
        let size = source.metadata()?.len();
        let path = format!("attachments/{}/{}", f.id, safe_name(&f.name));
        let store = stored(f.content_type.as_deref().unwrap_or(""));
        zip.start_file(path.as_str(), options(size, store))?;
        let (bytes, sha256) = copy(job, &mut BufReader::new(source), &mut zip)?;
        if f.sha256.as_ref().is_some_and(|s| *s != sha256) {
            problems.push(problem("changed"));
        }
        listed
            .push(json!({ "path": path, "attachment_id": f.id, "bytes": bytes, "sha256": sha256 }));
    }
    let n = problems.len() as i32;
    manifest.insert("counts".into(), Value::Object(counts));
    manifest.insert("files".into(), listed.into());
    manifest.insert("problems".into(), problems.into());
    zip.start_file("manifest.json", options(0, false))?;
    serde_json::to_writer_pretty(&mut zip, &Value::Object(manifest))
        .map_err(std::io::Error::from)?;
    let mut out = zip.finish()?;
    out.flush()?;
    out.stream_position()?;
    out.get_ref().sync_all()?;
    Ok(n)
}

pub async fn list(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(ws_id): Path<Uuid>,
) -> Result<Response, ApiError> {
    let mut ws = manager(&state, user.id, ws_id).await?;
    let records = ws.exports().await?;
    ws.commit().await?;
    let jobs = lock(&state.exports.jobs);
    let exports: Vec<Value> = records
        .into_iter()
        .map(|r| {
            let job = jobs.get(&r.id);
            let until = job.and_then(|j| *lock(&j.ready_until));
            let progress = job.filter(|j| j.running()).map(|j| *lock(&j.progress));
            // The server stopped while it was being made.
            let lost = r.status == "running" && job.is_none();
            let mine = r.user_id == Some(user.id);
            json!({
                "id": r.id,
                "format": r.format,
                "status": if lost { "failed" } else if progress.is_some() { "running" } else { &r.status },
                "error": if lost { Some("export_interrupted") } else { r.error.as_deref() },
                "file_name": r.file_name,
                "size_bytes": r.size_bytes,
                "sha256": r.sha256,
                "problems": r.problems,
                "by": r.user_name,
                "mine": mine,
                "created_at": r.created_at.format(&Rfc3339).ok(),
                "finished_at": r.finished_at.and_then(|t| t.format(&Rfc3339).ok()),
                "downloaded": r.downloaded_at.is_some(),
                "progress": progress,
                "available_until": until.filter(|_| mine).and_then(|t| t.format(&Rfc3339).ok()),
            })
        })
        .collect();
    Ok(Json(
        json!({ "exports": exports, "keep_minutes": state.settings.export_keep.as_secs() / 60 }),
    )
    .into_response())
}

/// One's own finished export, by the one who made it.
fn own(state: &AppState, user: Uuid, ws: Uuid, id: Uuid) -> Result<Arc<Job>, ApiError> {
    lock(&state.exports.jobs)
        .get(&id)
        .filter(|j| j.user == user && j.workspace == ws)
        .cloned()
        .ok_or_else(ApiError::not_found)
}

pub async fn download(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, id)): Path<(Uuid, Uuid)>,
    req: Request,
) -> Result<Response, ApiError> {
    let mut ws = manager(&state, user.id, ws_id).await?;
    let job = own(&state, user.id, ws_id, id)?;
    if job.running() {
        return Err(ApiError::new(StatusCode::CONFLICT, "export_running"));
    }
    // Reads the file piece by piece, and answers requests to continue.
    let mut res = ServeFile::new(state.exports.path(id, "ready"))
        .oneshot(req)
        .await
        .map_err(|_| ApiError::internal())?
        .map(Body::new);
    if !res.status().is_success() {
        return Err(ApiError::not_found());
    }
    ws.mark_export_downloaded(id).await?;
    ws.commit().await?;
    tracing::info!(export = %id, workspace = %ws_id, user = %user.id, "workspace export downloaded");
    let h = res.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static(match job.format {
            Format::Json => "application/json",
            Format::Zip => "application/zip",
        }),
    );
    if let Ok(v) = HeaderValue::from_str(&disposition("attachment", &job.name)) {
        h.insert(header::CONTENT_DISPOSITION, v);
    }
    h.insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    Ok(res)
}

/// Cancels an export that is being made, or removes a finished file.
pub async fn remove(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, id)): Path<(Uuid, Uuid)>,
) -> Result<Response, ApiError> {
    manager(&state, user.id, ws_id).await?.commit().await?;
    let job = own(&state, user.id, ws_id, id)?;
    if job.running() {
        job.cancelled.store(true, Ordering::Relaxed);
    } else {
        state.exports.discard(id).await;
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

pub const DEFAULT_KEEP: Duration = Duration::from_secs(3600);

#[cfg(test)]
mod tests {
    use super::*;
    use time::macros::datetime;

    #[test]
    fn file_names_say_what_and_when() {
        let at = datetime!(2026-12-25 03:15:09 UTC);
        assert_eq!(
            file_name("Studio Nord", at, Format::Zip),
            "kanban-craft-studio-nord-20261225-031509Z.zip"
        );
        assert_eq!(
            file_name("  ../\"x\"  ", at, Format::Json),
            "kanban-craft-x-20261225-031509Z.json"
        );
        assert_eq!(
            file_name("🎄", at, Format::Json),
            "kanban-craft-workspace-20261225-031509Z.json"
        );
        assert!(
            file_name(&"é".repeat(100), at, Format::Json)
                .chars()
                .count()
                <= 80
        );
    }

    #[test]
    fn names_in_the_zip_can_be_unpacked_anywhere() {
        assert_eq!(safe_name("brief.pdf"), "brief.pdf");
        assert_eq!(safe_name("..\\..\\a/b:c?.txt"), ".._.._a_b_c_.txt");
        assert_eq!(safe_name("CON.txt"), "_CON.txt");
        assert_eq!(safe_name("com1"), "_com1");
        assert_eq!(safe_name(" . . "), "file");
        assert_eq!(safe_name("a. "), "a");
        let long = safe_name(&format!("{}.docx", "x".repeat(250)));
        assert_eq!(long.len(), 85);
        assert!(long.ends_with(".docx"));
    }
}
