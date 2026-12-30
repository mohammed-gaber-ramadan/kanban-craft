//! Workspace import (v0.6.0, ADR-0039): an exported JSON document or ZIP file
//! becomes a new workspace, owned by the person who imports it.
//!
//! The file is received to the data folder and checked in the background. What
//! it would make is shown first; nothing exists until the person starts the
//! import. Then uploaded files are copied and rows are written in one database
//! transaction, so a failed, cancelled or interrupted import leaves nothing.
//! What a stopped server left on disk is removed by [`Imports::clean_up`].
//!
//! Reading and checking the data itself is [`tc_store::import`]. This module
//! deals with files, archives, progress and the person's own steps. An AI
//! client can't import: every handler needs a person at a browser.

use crate::collab::attachment_path;
use crate::error::ApiError;
use crate::exports::FORMAT;
use crate::session::AtBrowser;
use crate::workspaces::require;
use crate::AppState;
use axum::body::{Body, HttpBody};
use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufReader, Read, Write};
use std::path::{Path as FsPath, PathBuf};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use tc_core::permissions::Action;
use tc_core::validation;
use tc_store::identity::User;
use tc_store::import::{
    check, refuse, scan, Checkup, FileCheck, Included, Index, NotIncluded, Plan, Refusal, Stop,
    Summary,
};
use tc_store::StoreError;
use time::format_description::well_known::Rfc3339;
use tokio::io::AsyncWriteExt;
use uuid::Uuid;
use zip::result::ZipError;
use zip::ZipArchive;

/// Files checked or imported at the same time, for everyone together.
const MAX_WORKING: usize = 2;
/// The data alone; the uploads have the workspace's own limit.
const MAX_DATA_BYTES: u64 = 512 * 1024 * 1024;
const MAX_MANIFEST_BYTES: u64 = 64 * 1024 * 1024;
const MAX_ENTRIES: usize = 250_000;
/// Batches waiting to be written.
const QUEUE: usize = 4;

/// `check` and `files` count bytes, `save` counts rows.
#[derive(Clone, Copy, Serialize)]
struct Progress {
    step: &'static str,
    done: u64,
    total: u64,
}

/// What a file holds, for the person to look at.
#[derive(Clone, Serialize)]
struct Preview {
    summary: Summary,
    /// Whether uploaded files can come along at all.
    with_files: bool,
    /// Who of the people in the file the importer seems to be.
    me: Option<Uuid>,
    /// A name none of their workspaces has yet.
    name: String,
    /// They already made a workspace from this very file.
    earlier: Option<Value>,
}

#[derive(Clone)]
enum Phase {
    Checking,
    Ready(Arc<Preview>),
    Refused(Refusal),
    Importing,
    Done(Arc<Value>),
    Failed(&'static str),
}

struct Job {
    id: Uuid,
    user: Uuid,
    file_name: String,
    bytes: u64,
    sha256: String,
    cancelled: AtomicBool,
    progress: Mutex<Progress>,
    phase: Mutex<Phase>,
}

impl Job {
    fn working(&self) -> bool {
        matches!(*lock(&self.phase), Phase::Checking | Phase::Importing)
    }
    fn step(&self, step: &'static str, total: u64) {
        *lock(&self.progress) = Progress {
            step,
            done: 0,
            total,
        };
    }
    /// Whether to go on.
    fn advance(&self, by: u64) -> bool {
        lock(&self.progress).done += by;
        !self.cancelled.load(Ordering::Relaxed)
    }
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// The imports of this server: files being received, checked and taken over.
pub struct Imports {
    dir: PathBuf,
    jobs: Mutex<HashMap<Uuid, Arc<Job>>>,
    /// People whose file is being received.
    receiving: Mutex<HashSet<Uuid>>,
}

impl Imports {
    pub fn new(data_dir: &FsPath) -> Self {
        Self {
            dir: data_dir.join("imports"),
            jobs: Mutex::default(),
            receiving: Mutex::default(),
        }
    }

    fn path(&self, id: Uuid, kind: &str) -> PathBuf {
        self.dir.join(format!("{id}.{kind}"))
    }

    async fn discard(&self, id: Uuid) {
        lock(&self.jobs).remove(&id);
        for kind in ["upload", "target"] {
            let _ = tokio::fs::remove_file(self.path(id, kind)).await;
        }
    }

    /// Removes what a stopped server left behind: received files, and uploads
    /// copied for a workspace that was never finished.
    pub async fn clean_up(&self, state: &AppState) {
        let Ok(mut entries) = tokio::fs::read_dir(&self.dir).await else {
            return;
        };
        while let Ok(Some(e)) = entries.next_entry().await {
            let name = e.file_name().to_string_lossy().into_owned();
            let kind = match name.split_once('.') {
                Some((id, kind)) if Uuid::parse_str(id).is_ok() => kind,
                _ => continue,
            };
            if kind == "target" {
                let workspace = tokio::fs::read_to_string(e.path())
                    .await
                    .ok()
                    .and_then(|s| s.trim().parse::<Uuid>().ok());
                if let Some(ws) = workspace {
                    // Asked first: a workspace that was finished keeps its files.
                    match state.db.import_completed(ws).await {
                        Ok(false) => remove_files(state, ws).await,
                        Ok(true) => {}
                        Err(_) => continue,
                    }
                }
            }
            if ["target", "upload"].contains(&kind) {
                let _ = tokio::fs::remove_file(e.path()).await;
            }
        }
    }
}

/// The folder of a workspace that doesn't exist. Only files named by an id.
async fn remove_files(state: &AppState, workspace: Uuid) {
    let folder = folder(state, workspace);
    if let Ok(mut entries) = tokio::fs::read_dir(&folder).await {
        while let Ok(Some(e)) = entries.next_entry().await {
            if Uuid::parse_str(&e.file_name().to_string_lossy()).is_ok() {
                let _ = tokio::fs::remove_file(e.path()).await;
            }
        }
        let _ = tokio::fs::remove_dir(&folder).await;
    }
}

fn folder(state: &AppState, workspace: Uuid) -> PathBuf {
    attachment_path(state, workspace, workspace)
        .parent()
        .map(PathBuf::from)
        .unwrap_or_default()
}

fn conflict(code: &'static str) -> ApiError {
    ApiError::new(StatusCode::CONFLICT, code)
}

// ----------------------------------------------------------------- receiving

#[derive(Deserialize)]
pub struct UploadQuery {
    name: String,
}

/// Takes a person's place while their file comes in, however that ends.
struct Receiving<'a>(&'a Imports, Uuid);
impl Drop for Receiving<'_> {
    fn drop(&mut self) {
        lock(&self.0.receiving).remove(&self.1);
    }
}

/// Receives a file (the request body) and starts to check it.
pub async fn upload(
    State(state): State<AppState>,
    who: AtBrowser,
    Query(q): Query<UploadQuery>,
    headers: HeaderMap,
    body: Body,
) -> Result<Response, ApiError> {
    let file_name = validation::attachment_name(&q.name)?;
    let id = take_in(&state, who.user, file_name, &headers, body).await?;
    Ok((StatusCode::ACCEPTED, Json(json!({ "id": id }))).into_response())
}

/// Receives a person's file and starts to check it, for the import page or for
/// an import their assistant prepared.
pub(crate) async fn take_in(
    state: &AppState,
    user: User,
    file_name: String,
    headers: &HeaderMap,
    body: Body,
) -> Result<Uuid, ApiError> {
    let limit = state.settings.workspace_storage_bytes + MAX_DATA_BYTES;
    let too_large = || ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "import_file_too_large");
    let declared = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok());
    if declared.is_some_and(|n| n > limit) {
        return Err(too_large());
    }
    let imports = state.imports.clone();
    let mut mine = Vec::new();
    {
        let jobs = lock(&imports.jobs);
        for j in jobs.values().filter(|j| j.user == user.id) {
            if j.working() {
                return Err(conflict("import_running"));
            }
            mine.push(j.id);
        }
        let mut receiving = lock(&imports.receiving);
        let working = jobs.values().filter(|j| j.working()).count() + receiving.len();
        if working >= MAX_WORKING {
            return Err(conflict("import_busy"));
        }
        if !receiving.insert(user.id) {
            return Err(conflict("import_running"));
        }
    }
    let _place = Receiving(&imports, user.id);
    // One file at a time: a new one takes the place of the last.
    for old in mine {
        imports.discard(old).await;
    }

    let id = Uuid::now_v7();
    let path = imports.path(id, "upload");
    let received = receive(&imports.dir, &path, body, limit).await;
    let (bytes, sha256) = match received {
        Ok(r) => r,
        Err(e) => {
            let _ = tokio::fs::remove_file(&path).await;
            return Err(match e {
                Received::TooLarge => too_large(),
                Received::Stopped => {
                    ApiError::new(StatusCode::BAD_REQUEST, "import_upload_stopped")
                }
                Received::Io(e) => {
                    tracing::error!(error = %e, "could not keep a file to import");
                    ApiError::new(StatusCode::INSUFFICIENT_STORAGE, io_code(&e))
                }
            });
        }
    };
    if bytes == 0 {
        let _ = tokio::fs::remove_file(&path).await;
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "empty_file",
        ));
    }
    let job = Arc::new(Job {
        id,
        user: user.id,
        file_name,
        bytes,
        sha256,
        cancelled: AtomicBool::new(false),
        progress: Mutex::new(Progress {
            step: "check",
            done: 0,
            total: bytes,
        }),
        phase: Mutex::new(Phase::Checking),
    });
    lock(&imports.jobs).insert(id, job.clone());
    tracing::info!(import = %id, user = %user.id, bytes, "file to import received");
    tokio::spawn(look(state.clone(), job, user.email));
    Ok(id)
}

enum Received {
    TooLarge,
    Stopped,
    Io(std::io::Error),
}
impl From<std::io::Error> for Received {
    fn from(e: std::io::Error) -> Self {
        Self::Io(e)
    }
}

async fn receive(
    dir: &FsPath,
    path: &FsPath,
    mut body: Body,
    limit: u64,
) -> Result<(u64, String), Received> {
    tokio::fs::create_dir_all(dir).await?;
    let mut file = tokio::fs::File::create(path).await?;
    let (mut bytes, mut hash) = (0u64, Sha256::new());
    while let Some(frame) = std::future::poll_fn(|cx| Pin::new(&mut body).poll_frame(cx)).await {
        let Ok(data) = frame.map_err(|_| Received::Stopped)?.into_data() else {
            continue;
        };
        bytes += data.len() as u64;
        if bytes > limit {
            return Err(Received::TooLarge);
        }
        hash.update(&data);
        file.write_all(&data).await?;
    }
    file.flush().await?;
    Ok((bytes, format!("{:x}", hash.finalize())))
}

/// ERROR_DISK_FULL on Windows, ENOSPC elsewhere.
fn io_code(e: &std::io::Error) -> &'static str {
    if matches!(e.raw_os_error(), Some(112) | Some(28)) {
        "import_disk_full"
    } else {
        "import_storage"
    }
}

// ------------------------------------------------------------------ the file

/// A received file: the document alone, or a ZIP file with the uploads.
enum Package {
    Json(PathBuf),
    Zip {
        path: PathBuf,
        /// What the export says the document's checksum is.
        data_sha256: String,
        /// Where each upload is, and its bytes and checksum.
        listed: HashMap<Uuid, Listed>,
        strange: Vec<String>,
    },
}

struct Listed {
    /// Its place in the archive; `None` when it isn't there.
    entry: Option<usize>,
    bytes: u64,
    sha256: String,
}

fn zip_error(e: ZipError) -> Stop {
    match e {
        ZipError::Io(e) => tidy(Stop::Io(e)),
        ZipError::UnsupportedArchive(_)
        | ZipError::CompressionMethodNotSupported(_)
        | ZipError::InvalidPassword => refuse("import_zip_unsupported"),
        _ => refuse("import_damaged"),
    }
}

/// Broken data shows up as an error while reading; that is about the file, not
/// about this computer's disk.
fn tidy(stop: Stop) -> Stop {
    use std::io::ErrorKind::{InvalidData, InvalidInput, UnexpectedEof};
    match stop {
        Stop::Io(e) if matches!(e.kind(), InvalidData | InvalidInput | UnexpectedEof) => {
            refuse("import_damaged")
        }
        other => other,
    }
}

fn open_zip(path: &FsPath) -> Result<ZipArchive<BufReader<File>>, Stop> {
    ZipArchive::new(BufReader::with_capacity(1 << 17, File::open(path)?)).map_err(zip_error)
}

/// `attachments/<id>/<name>`.
fn upload_id(name: &str) -> Option<Uuid> {
    let mut parts = name.split('/');
    let id = (parts.next() == Some("attachments")).then(|| parts.next())??;
    let file = parts.next()?;
    (!file.is_empty() && parts.next().is_none())
        .then(|| Uuid::parse_str(id).ok())
        .flatten()
}

/// Names that could end up outside a folder. Nothing is ever written under a
/// name from the archive, but such an archive isn't an export.
fn unsafe_name(name: &str) -> bool {
    name.is_empty()
        || name.starts_with('/')
        || name.contains(['\\', ':', '\0'])
        || name.split('/').any(|p| p == "..")
}

impl Package {
    fn open(path: &FsPath, storage: u64) -> Result<Self, Stop> {
        let mut start = [0u8; 4];
        let n = File::open(path)?.read(&mut start)?;
        if &start[..n] != b"PK\x03\x04" {
            if std::fs::metadata(path)?.len() > MAX_DATA_BYTES {
                return Err(refuse("import_too_large"));
            }
            return Ok(Self::Json(path.to_path_buf()));
        }
        let mut zip = open_zip(path)?;
        if zip.len() > MAX_ENTRIES {
            return Err(refuse("import_too_large"));
        }
        // Entries that share bytes are how a small file unpacks to a huge one.
        if zip.has_overlapping_files().map_err(zip_error)? {
            return Err(refuse("import_damaged"));
        }
        let (mut names, mut strange, mut total) = (HashMap::new(), Vec::new(), 0u64);
        for i in 0..zip.len() {
            let f = zip.by_index_raw(i).map_err(zip_error)?;
            let name = f.name().map_err(zip_error)?.into_owned();
            if unsafe_name(&name) || f.is_symlink() {
                return Err(refuse("import_unsafe"));
            }
            if f.encrypted() {
                return Err(refuse("import_encrypted"));
            }
            if f.is_dir() {
                continue;
            }
            total = total.saturating_add(f.size());
            let expected = ["README.txt", "manifest.json", "workspace.json"];
            if upload_id(&name).is_none() && !expected.contains(&name.as_str()) {
                strange.push(name.chars().take(120).collect());
            }
            names.insert(name, (i, f.size()));
        }
        if total > storage + MAX_DATA_BYTES + MAX_MANIFEST_BYTES {
            return Err(refuse("import_over_storage"));
        }
        let (Some((manifest, size)), Some((_, data))) =
            (names.get("manifest.json"), names.get("workspace.json"))
        else {
            return Err(refuse("import_not_export"));
        };
        if *size > MAX_MANIFEST_BYTES || *data > MAX_DATA_BYTES {
            return Err(refuse("import_too_large"));
        }
        let manifest: Value = serde_json::from_reader(BufReader::new(
            zip.by_index(*manifest)
                .map_err(zip_error)?
                .take(MAX_MANIFEST_BYTES),
        ))
        .map_err(|_| refuse("import_manifest"))?;
        if manifest["format"] != json!(FORMAT) {
            return Err(refuse("import_not_export"));
        }
        let mut data_sha256 = None;
        let mut listed = HashMap::new();
        let mut uploads = 0u64;
        for f in manifest["files"].as_array().into_iter().flatten() {
            let (Some(path), Some(bytes), Some(sha256)) = (
                f["path"].as_str(),
                f["bytes"].as_u64(),
                f["sha256"].as_str().filter(|s| s.len() == 64),
            ) else {
                return Err(refuse("import_manifest"));
            };
            if path == "workspace.json" {
                data_sha256 = Some(sha256.to_ascii_lowercase());
            }
            if let Some(id) = upload_id(path) {
                uploads = uploads.saturating_add(bytes);
                let entry = names.get(path).map(|(i, _)| *i);
                let one = Listed {
                    entry,
                    bytes,
                    sha256: sha256.to_ascii_lowercase(),
                };
                if listed.insert(id, one).is_some() {
                    return Err(refuse("import_manifest"));
                }
            }
        }
        if uploads > storage {
            return Err(refuse("import_over_storage"));
        }
        strange.extend(
            names
                .keys()
                .filter(|n| upload_id(n).is_some_and(|id| !listed.contains_key(&id)))
                .map(|n| n.chars().take(120).collect::<String>()),
        );
        strange.sort();
        strange.truncate(100);
        Ok(Self::Zip {
            path: path.to_path_buf(),
            data_sha256: data_sha256.ok_or_else(|| refuse("import_manifest"))?,
            listed,
            strange,
        })
    }

    fn data_bytes(&self) -> Result<u64, Stop> {
        Ok(match self {
            Self::Json(p) => std::fs::metadata(p)?.len(),
            Self::Zip { path, .. } => open_zip(path)?
                .by_name("workspace.json")
                .map_err(zip_error)?
                .size(),
        })
    }

    /// Reads the document once. From a ZIP file it has to be, to the last byte,
    /// what was exported.
    fn data<T>(&self, read: impl FnOnce(&mut dyn Read) -> Result<T, Stop>) -> Result<T, Stop> {
        match self {
            Self::Json(path) => read(&mut File::open(path)?).map_err(tidy),
            Self::Zip {
                path, data_sha256, ..
            } => {
                let mut zip = open_zip(path)?;
                let entry = zip.by_name("workspace.json").map_err(zip_error)?;
                let mut hashed = Hashed {
                    from: entry.take(MAX_DATA_BYTES),
                    hash: Sha256::new(),
                };
                let result = read(&mut hashed);
                if matches!(result, Err(Stop::Cancelled)) {
                    return result;
                }
                std::io::copy(&mut hashed, &mut std::io::sink()).map_err(|e| tidy(Stop::Io(e)))?;
                if format!("{:x}", hashed.hash.finalize()) != *data_sha256 {
                    return Err(refuse("import_checksum"));
                }
                result.map_err(tidy)
            }
        }
    }

    /// Checks every upload the data names against the export's own list.
    fn uploads(
        &self,
        index: &Index,
        largest: u64,
        each: &mut dyn FnMut(u64) -> bool,
    ) -> Result<Option<HashMap<Uuid, FileCheck>>, Stop> {
        let Self::Zip { path, listed, .. } = self else {
            return Ok(None);
        };
        let mut zip = open_zip(path)?;
        let mut out = HashMap::new();
        for (id, l) in listed.iter().filter(|(id, _)| index.has_attachment(**id)) {
            let checked = match l.entry {
                None => Err(NotIncluded::Missing),
                Some(_) if l.bytes > largest => Err(NotIncluded::TooLarge),
                Some(i) => match copy_upload(&mut zip, i, l, &mut std::io::sink(), each) {
                    Ok(image) => Ok(Included {
                        bytes: l.bytes,
                        sha256: l.sha256.clone(),
                        image,
                    }),
                    Err(Stop::Refused(_)) => Err(NotIncluded::Damaged),
                    Err(other) => return Err(other),
                },
            };
            out.insert(*id, checked);
        }
        Ok(Some(out))
    }
}

struct Hashed<R> {
    from: R,
    hash: Sha256,
}
impl<R: Read> Read for Hashed<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.from.read(buf)?;
        self.hash.update(&buf[..n]);
        Ok(n)
    }
}

/// Copies one upload out of the archive, never more than its declared size,
/// and refuses it when it isn't what the export listed. Answers what image its
/// first bytes prove.
fn copy_upload(
    zip: &mut ZipArchive<BufReader<File>>,
    entry: usize,
    listed: &Listed,
    to: &mut dyn Write,
    each: &mut dyn FnMut(u64) -> bool,
) -> Result<Option<&'static str>, Stop> {
    let mut from = zip
        .by_index(entry)
        .map_err(zip_error)?
        .take(listed.bytes + 1);
    let (mut buffer, mut hash) = (vec![0u8; 1 << 17], Sha256::new());
    let (mut bytes, mut head) = (0u64, Vec::new());
    loop {
        let n = from.read(&mut buffer).map_err(|e| tidy(Stop::Io(e)))?;
        if n == 0 {
            break;
        }
        if head.len() < 16 {
            head.extend_from_slice(&buffer[..n.min(16)]);
        }
        bytes += n as u64;
        hash.update(&buffer[..n]);
        to.write_all(&buffer[..n])?;
        if !each(n as u64) {
            return Err(Stop::Cancelled);
        }
    }
    if bytes != listed.bytes || format!("{:x}", hash.finalize()) != listed.sha256 {
        return Err(refuse("import_checksum"));
    }
    Ok(tc_store::branding::logo_type(&head))
}

// ------------------------------------------------------------------ checking

/// Reads the file without making anything, for the preview.
async fn look(state: AppState, job: Arc<Job>, email: String) {
    let (path, s) = (state.imports.path(job.id, "upload"), state.settings.clone());
    let worker = job.clone();
    let looked = tokio::task::spawn_blocking(move || {
        let job = worker;
        let package = Package::open(&path, s.workspace_storage_bytes)?;
        let data = package.data_bytes()?;
        let uploads: u64 = match &package {
            Package::Zip { listed, .. } => listed.values().map(|l| l.bytes).sum(),
            Package::Json(_) => 0,
        };
        job.step("check", data * 2 + uploads);
        let mut each = |n| job.advance(n);
        let index = package.data(|r| scan(r, &mut each))?;
        let files = package.uploads(&index, s.attachment_max_bytes, &mut each)?;
        let me = index.likely(job.user, &email);
        let plan = Plan {
            index: &index,
            workspace: Uuid::now_v7(),
            importer: job.user,
            me,
            origin: &s.public_url,
            files: files.as_ref(),
        };
        let mut checked = package.data(|r| {
            check(r, &plan, &mut each, &mut |_, rows| {
                drop(rows);
                Ok(())
            })
        })?;
        if let Package::Zip { strange, .. } = &package {
            checked.summary.unsupported.extend(strange.iter().cloned());
        }
        Ok((checked, me, files.is_some()))
    })
    .await
    .unwrap_or_else(|e| Err(Stop::Io(std::io::Error::other(e))));

    let phase = match looked {
        Ok((checked, me, with_files)) => {
            match preview(&state, &job, checked, me, with_files).await {
                Ok(p) => Phase::Ready(Arc::new(p)),
                Err(e) => failed(&job, &Stop::Store(e)),
            }
        }
        Err(e) => failed(&job, &e),
    };
    settle(&state, &job, phase).await;
}

async fn preview(
    state: &AppState,
    job: &Job,
    checked: Checkup,
    me: Option<Uuid>,
    with_files: bool,
) -> Result<Preview, StoreError> {
    let earlier = state.db.earlier_import(job.user, &job.sha256).await?;
    let taken: HashSet<String> = state
        .db
        .list_workspaces(job.user)
        .await?
        .into_iter()
        .map(|w| w.name.to_lowercase())
        .collect();
    Ok(Preview {
        name: free_name(&checked.summary.head.workspace_name, &taken),
        summary: checked.summary,
        with_files,
        me,
        earlier: earlier.map(|(id, name, at)| {
            json!({ "workspace_id": id, "name": name, "at": at.format(&Rfc3339).ok() })
        }),
    })
}

/// `Studio`, or `Studio (2)` when there is one already.
fn free_name(name: &str, taken: &HashSet<String>) -> String {
    let name = name.trim();
    if !taken.contains(&name.to_lowercase()) {
        return name.to_string();
    }
    let short: String = name.chars().take(90).collect();
    (2..1000)
        .map(|i| format!("{} ({i})", short.trim_end()))
        .find(|n| !taken.contains(&n.to_lowercase()))
        .unwrap_or(short)
}

fn failed(job: &Job, stop: &Stop) -> Phase {
    match stop {
        Stop::Refused(r) => Phase::Refused(r.clone()),
        Stop::Cancelled => Phase::Failed("cancelled"),
        Stop::Io(e) => {
            tracing::error!(import = %job.id, error = %e, "import failed");
            Phase::Failed(io_code(e))
        }
        Stop::Store(e) => {
            tracing::error!(import = %job.id, error = %e, "import failed");
            Phase::Failed("import_database")
        }
    }
}

/// Shows how a step ended, and forgets the file when nobody comes back to it.
async fn settle(state: &AppState, job: &Arc<Job>, phase: Phase) {
    let ready = matches!(phase, Phase::Ready(_));
    if job.cancelled.load(Ordering::Relaxed) && !matches!(phase, Phase::Done(_)) {
        state.imports.discard(job.id).await;
        return;
    }
    *lock(&job.phase) = phase;
    if !ready {
        let _ = tokio::fs::remove_file(state.imports.path(job.id, "upload")).await;
    }
    let (state, job) = (state.clone(), job.clone());
    tokio::spawn(async move {
        tokio::time::sleep(state.settings.export_keep).await;
        // Started meanwhile: that ends with its own wait.
        if !ready || matches!(*lock(&job.phase), Phase::Ready(_)) {
            state.imports.discard(job.id).await;
        }
    });
}

// ----------------------------------------------------------------- importing

#[derive(Deserialize)]
pub struct StartBody {
    name: String,
    /// Which of the people in the file the importer is.
    #[serde(default)]
    me: Option<Uuid>,
}

/// Makes the workspace. Asked twice for the same file, it is made once.
pub async fn start(
    State(state): State<AppState>,
    who: AtBrowser,
    Path(id): Path<Uuid>,
    Json(body): Json<StartBody>,
) -> Result<Response, ApiError> {
    let job = own(&state, who.user.id, id)?;
    let name = validation::workspace_name(&body.name)?;
    {
        let jobs = lock(&state.imports.jobs);
        let working = jobs.values().filter(|j| j.working()).count();
        let mut phase = lock(&job.phase);
        match &*phase {
            Phase::Importing | Phase::Done(_) => {
                return Ok((StatusCode::ACCEPTED, Json(json!({ "id": id }))).into_response());
            }
            Phase::Ready(_) if working >= MAX_WORKING => return Err(conflict("import_busy")),
            Phase::Ready(_) => *phase = Phase::Importing,
            _ => return Err(conflict("import_not_ready")),
        }
    }
    job.step("files", 0);
    tracing::info!(import = %id, user = %who.user.id, "workspace import started");
    tokio::spawn(run(state.clone(), job, name, body.me));
    Ok((StatusCode::ACCEPTED, Json(json!({ "id": id }))).into_response())
}

async fn run(state: AppState, job: Arc<Job>, name: String, me: Option<Uuid>) {
    let workspace = Uuid::now_v7();
    let phase = match make(&state, &job, workspace, &name, me).await {
        Ok(result) => {
            tracing::info!(import = %job.id, workspace = %workspace, "workspace import finished");
            Phase::Done(Arc::new(result))
        }
        Err(stop) => {
            remove_files(&state, workspace).await;
            failed(&job, &stop)
        }
    };
    let _ = tokio::fs::remove_file(state.imports.path(job.id, "target")).await;
    settle(&state, &job, phase).await;
}

async fn make(
    state: &AppState,
    job: &Arc<Job>,
    workspace: Uuid,
    name: &str,
    me: Option<Uuid>,
) -> Result<Value, Stop> {
    // Should the server stop now, the next one knows which files to remove.
    tokio::fs::write(state.imports.path(job.id, "target"), workspace.to_string()).await?;
    let (send, mut receive) = tokio::sync::mpsc::channel::<(&'static str, Vec<Value>)>(QUEUE);
    let (path, target, s) = (
        state.imports.path(job.id, "upload"),
        folder(state, workspace),
        state.settings.clone(),
    );
    let worker = job.clone();
    let reading = tokio::task::spawn_blocking(move || {
        let job = worker;
        let package = Package::open(&path, s.workspace_storage_bytes)?;
        let mut go_on = |_| !job.cancelled.load(Ordering::Relaxed);
        let index = package.data(|r| scan(r, &mut go_on))?;
        if me.is_some_and(|m| !index.knows(m)) {
            return Err(refuse("import_unknown_person"));
        }
        let files = package.uploads(&index, s.attachment_max_bytes, &mut go_on)?;
        let mut plan = Plan {
            index: &index,
            workspace,
            importer: job.user,
            me,
            origin: &s.public_url,
            files: files.as_ref(),
        };
        // The files first, so that the database waits for nothing.
        if let (Package::Zip { path, listed, .. }, Some(files)) = (&package, &files) {
            let good: Vec<_> = files.iter().filter(|(_, f)| f.is_ok()).collect();
            job.step(
                "files",
                good.iter()
                    .filter_map(|(id, _)| listed.get(id))
                    .map(|l| l.bytes)
                    .sum(),
            );
            std::fs::create_dir_all(&target)?;
            let mut zip = open_zip(path)?;
            for (id, _) in good {
                let (Some(l), Some(new)) = (listed.get(id), index.attachment(*id)) else {
                    continue;
                };
                let mut to = File::create(target.join(new.to_string()))?;
                let entry = l.entry.unwrap_or_default();
                copy_upload(&mut zip, entry, l, &mut to, &mut |n| job.advance(n))?;
                to.sync_all()?;
            }
        }
        plan.files = files.as_ref();
        job.step("save", index.rows());
        let mut checked = package.data(|r| {
            check(r, &plan, &mut go_on, &mut |table, rows| {
                job.advance(rows.len() as u64);
                // Closed when the database refused something.
                send.blocking_send((table, rows))
                    .map_err(|_| Stop::Cancelled)
            })
        })?;
        if let Package::Zip { strange, .. } = &package {
            checked.summary.unsupported.extend(strange.iter().cloned());
        }
        Ok((checked, files.is_some()))
    });

    let written = async {
        let Some(mut next) = receive.recv().await else {
            return Ok(None);
        };
        let mut ws = state.db.begin_import(job.user, workspace, name).await?;
        loop {
            ws.import_rows(next.0, &next.1).await?;
            next = match receive.recv().await {
                Some(n) => n,
                None => return Ok(Some(ws)),
            };
        }
    }
    .await;
    // The reader stops at its next batch if writing has failed.
    drop(receive);
    let read = reading
        .await
        .unwrap_or_else(|e| Err(Stop::Io(std::io::Error::other(e))));
    let ws = written.map_err(Stop::Store)?;
    let (checked, with_files) = read?;
    let mut ws = match ws {
        Some(ws) => ws,
        // An empty workspace has no rows to wait for.
        None => state.db.begin_import(job.user, workspace, name).await?,
    };
    let summary = &checked.summary;
    let source = json!({
        "workspace": summary.head.workspace_name, "exported_at": summary.head.exported_at,
        "app_version": summary.head.app_version, "format_version": summary.head.format_version,
    });
    let result = json!({
        "workspace_id": workspace, "name": name, "with_files": with_files, "summary": summary,
    });
    ws.finish_import(
        job.id,
        &checked,
        &job.file_name,
        &job.sha256,
        &source,
        &result,
    )
    .await?;
    if job.cancelled.load(Ordering::Relaxed) {
        return Err(Stop::Cancelled);
    }
    ws.commit().await?;
    freshen(state).await;
    Ok(result)
}

/// Many new rows: the next look at them should be quick. It can wait.
pub(crate) async fn freshen(state: &AppState) {
    if let Err(e) = state.db.refresh_statistics().await {
        tracing::warn!(error = %e, "could not refresh the statistics after an import");
    }
}

// ------------------------------------------------------------------- looking

fn own(state: &AppState, user: Uuid, id: Uuid) -> Result<Arc<Job>, ApiError> {
    lock(&state.imports.jobs)
        .get(&id)
        .filter(|j| j.user == user)
        .cloned()
        .ok_or_else(ApiError::not_found)
}

fn shown(job: &Job) -> Value {
    let mut out = json!({
        "id": job.id, "file_name": job.file_name, "bytes": job.bytes,
        "progress": *lock(&job.progress),
    });
    let (status, key, value) = match &*lock(&job.phase) {
        Phase::Checking => ("checking", "", Value::Null),
        Phase::Ready(p) => ("ready", "preview", json!(**p)),
        Phase::Refused(r) => ("refused", "refusal", json!(r)),
        Phase::Importing => ("importing", "", Value::Null),
        Phase::Done(r) => ("done", "result", (**r).clone()),
        Phase::Failed(code) => ("failed", "error", json!(code)),
    };
    out["status"] = json!(status);
    if !key.is_empty() {
        out[key] = value;
    }
    out
}

/// How a person's own import stands.
pub(crate) fn outcome(state: &AppState, user: Uuid, id: Uuid) -> Option<Value> {
    own(state, user, id).ok().map(|job| shown(&job))
}

/// One's own import, if there is one: closing the page doesn't stop it.
pub async fn list(State(state): State<AppState>, who: AtBrowser) -> Result<Response, ApiError> {
    let mine: Vec<Arc<Job>> = lock(&state.imports.jobs)
        .values()
        .filter(|j| j.user == who.user.id)
        .cloned()
        .collect();
    let limit = state.settings.workspace_storage_bytes + MAX_DATA_BYTES;
    Ok(Json(json!({
        "imports": mine.iter().map(|j| shown(j)).collect::<Vec<_>>(),
        "max_bytes": limit,
    }))
    .into_response())
}

pub async fn show(
    State(state): State<AppState>,
    who: AtBrowser,
    Path(id): Path<Uuid>,
) -> Result<Response, ApiError> {
    let job = own(&state, who.user.id, id)?;
    Ok(Json(shown(&job)).into_response())
}

/// Cancels, or forgets the file.
pub async fn remove(
    State(state): State<AppState>,
    who: AtBrowser,
    Path(id): Path<Uuid>,
) -> Result<Response, ApiError> {
    let job = own(&state, who.user.id, id)?;
    if job.working() {
        job.cancelled.store(true, Ordering::Relaxed);
    } else {
        state
            .handoffs
            .job_put_away(who.user.id, id, outcome(&state, who.user.id, id));
        state.imports.discard(id).await;
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// Where a workspace came from, and what was left for its owner to look at.
pub async fn record(
    State(state): State<AppState>,
    who: AtBrowser,
    Path(ws_id): Path<Uuid>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(who.user.id, ws_id).await?;
    require(&ws, Action::ExportWorkspace)?;
    let record = ws.import_record().await?;
    ws.commit().await?;
    Ok(Json(json!({ "import": record })).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_in_an_archive() {
        let id = Uuid::from_u128(7);
        assert_eq!(upload_id(&format!("attachments/{id}/a.png")), Some(id));
        for other in [
            format!("attachments/{id}"),
            format!("attachments/{id}/"),
            format!("attachments/{id}/a/b.png"),
            format!("x/{id}/a.png"),
            "attachments/../a.png".into(),
        ] {
            assert_eq!(upload_id(&other), None, "{other}");
        }
        for bad in ["", "/etc/passwd", "a/../../b", "..\\x", "C:/x", "a\0b"] {
            assert!(unsafe_name(bad), "{bad}");
        }
        assert!(!unsafe_name("attachments/x/notes..txt"));
    }

    #[test]
    fn a_new_workspace_gets_a_free_name() {
        let taken: HashSet<String> = ["studio", "studio (2)"].map(String::from).into();
        assert_eq!(free_name("Studio", &taken), "Studio (3)");
        assert_eq!(free_name(" Other ", &taken), "Other");
        assert!(
            free_name(&"é".repeat(100), &[("é").repeat(100)].into())
                .chars()
                .count()
                <= 100
        );
    }
}
