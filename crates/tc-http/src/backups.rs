//! Backups for the administrator, without commands (ADR-0044).
//!
//! The work is done by the scripts that come with Kanban Craft and are rehearsed
//! with every release (`scripts/backup-db.ps1`, `scripts/restore-db.ps1`). This
//! module starts them, says how far they are, and explains what went wrong.
//!
//! * Only where the scripts belong to this very server: its own folder, whose
//!   settings name the database it runs on. Elsewhere the page says so.
//! * Only an administrator of the installation, at their browser. Whatever gives
//!   data away or replaces it asks for their password again.
//! * One job at a time. A restore stops this server, so it is handed to
//!   `scripts/restore-from-app.ps1`, which starts it again and leaves a note.
//! * There is no upload: loading a database file made by somebody else can run
//!   their commands, so a file from another computer is put into the folder by
//!   somebody who can open it.

use crate::account::check_password;
use crate::auth::{note, ClientInfo};
use crate::collab::disposition;
use crate::session::AtBrowser;
use crate::{ApiError, AppState};
use axum::body::Body;
use axum::extract::{Path, Request, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::Response;
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path as FsPath, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use tc_core::ValidationError;
use tc_store::security::NewEvent;
use time::format_description::well_known::Rfc3339;
use time::OffsetDateTime;
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::process::Command;
use tower::ServiceExt;
use tower_http::services::ServeFile;
use uuid::Uuid;

/// A job that takes longer than this is stuck.
const LONGEST: Duration = Duration::from_secs(6 * 3600);
/// How long a file waits for the browser that asked for it.
const DOWNLOAD_KEEP: Duration = Duration::from_secs(30 * 60);
/// The last words of a script, for whoever helps the administrator.
const DETAIL: usize = 4000;
const AUTOMATIC: &str = "automatic";

/// Where the backup scripts are, if they are this server's own.
#[derive(Debug, Clone, Default)]
pub enum Setup {
    /// Switched off in the settings.
    #[default]
    Off,
    /// Not a Windows installation with its scripts and database beside it.
    NotHere,
    Here {
        home: PathBuf,
        database: String,
    },
}

impl Setup {
    /// `home` is the folder of an installation; its settings must name the very
    /// database this server uses, so that nobody backs up or replaces another one.
    pub fn find(home: PathBuf, database_url: &str) -> Self {
        let own = std::fs::read_to_string(home.join(".env"))
            .ok()
            .and_then(|text| {
                text.lines()
                    .find_map(|l| l.trim().strip_prefix("TC_DATABASE_URL="))
                    .map(|v| v.trim().trim_matches('"').to_string())
            });
        let database = database_url
            .rsplit('/')
            .next()
            .and_then(|d| d.split('?').next())
            .unwrap_or_default();
        let plain = !database.is_empty()
            && database
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_');
        if cfg!(windows)
            && plain
            && own.as_deref() == Some(database_url)
            && home.join(r"scripts\restore-from-app.ps1").is_file()
        {
            Self::Here {
                database: database.to_string(),
                home,
            }
        } else {
            Self::NotHere
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Kind {
    Backup,
    Check,
    Restore,
    /// Removes what earlier restores kept aside.
    Tidy,
}

#[derive(Clone, Serialize)]
struct Running {
    kind: Kind,
    /// The backup it is about.
    name: Option<String>,
    step: Option<&'static str>,
    #[serde(with = "time::serde::rfc3339")]
    started_at: OffsetDateTime,
}

#[derive(Clone, Serialize, Deserialize)]
struct Finished {
    kind: Kind,
    name: Option<String>,
    /// `None` when it worked.
    problem: Option<String>,
    /// What the script said, when it didn't.
    detail: Option<String>,
    automatic: bool,
    #[serde(with = "time::serde::rfc3339")]
    at: OffsetDateTime,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Every {
    Off,
    Day,
    Week,
}

#[derive(Clone, Serialize, Deserialize)]
struct Schedule {
    every: Every,
    /// 1 is Monday; only for `week`.
    weekday: i32,
    /// Minutes after midnight, in `timezone`.
    minute: i32,
    timezone: String,
    /// How many automatic backups are kept; others are never removed.
    keep: usize,
    /// Nothing is made up for the time before.
    #[serde(with = "time::serde::rfc3339")]
    since: OffsetDateTime,
}

impl Default for Schedule {
    fn default() -> Self {
        Self {
            every: Every::Off,
            weekday: 7,
            minute: 2 * 60,
            timezone: "UTC".into(),
            keep: 7,
            since: OffsetDateTime::UNIX_EPOCH,
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct Checked {
    #[serde(with = "time::serde::rfc3339")]
    at: OffsetDateTime,
    ok: bool,
}

/// `backups.json` beside the backups: what the pages remember.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Memory {
    schedule: Schedule,
    last: Option<Finished>,
    checked: HashMap<String, Checked>,
}

/// What `restore-from-app.ps1` notes while this server may be stopped.
#[derive(Deserialize)]
struct RestoreNote {
    backup: String,
    state: String,
    #[serde(default)]
    line: String,
    #[serde(default)]
    detail: String,
    #[serde(with = "time::serde::rfc3339")]
    started_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    at: OffsetDateTime,
}

struct Download {
    user: Uuid,
    name: String,
    file: PathBuf,
}

pub struct Backups {
    setup: Setup,
    running: Mutex<Option<Running>>,
    memory: Mutex<Memory>,
    downloads: Mutex<HashMap<Uuid, Download>>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn conflict(code: &'static str) -> ApiError {
    ApiError::new(StatusCode::CONFLICT, code)
}

/// `<database>-<yyyyMMdd>-<HHmmss>[-label]`, never a path.
fn valid_name(name: &str) -> bool {
    (1..=160).contains(&name.len())
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// The label after the time in a backup's name.
fn label(name: &str) -> &str {
    let b = name.as_bytes();
    let digits = |from: usize, n: usize| {
        b.get(from..from + n)
            .is_some_and(|s| s.iter().all(u8::is_ascii_digit))
    };
    for i in 0..b.len().saturating_sub(15) {
        if b[i] == b'-' && digits(i + 1, 8) && b[i + 9] == b'-' && digits(i + 10, 6) {
            return name[i + 16..].trim_start_matches('-');
        }
    }
    ""
}

fn made_by(label: &str) -> &'static str {
    match label {
        AUTOMATIC => "automatic",
        "before-restore" => "before_restore",
        l if l.starts_with("before-migration") => "before_update",
        _ => "person",
    }
}

/// How far a script is, from the headings it prints.
fn step(line: &str) -> Option<&'static str> {
    let rest = line.trim().strip_prefix("==> ")?;
    [
        ("Backing up", "saving"),
        ("Verifying", "verifying"),
        ("Checking", "checking"),
        ("Loading", "loading"),
        ("Bringing", "updating"),
        ("Exchanging", "exchanging"),
        ("Starting", "starting"),
    ]
    .iter()
    .find(|(says, _)| rest.starts_with(says))
    .map(|(_, step)| *step)
}

/// What a script's own words mean for the page.
fn problem(text: &str) -> &'static str {
    // The console wraps long lines.
    let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let has = |s: &str| words.contains(s);
    if has("No space left") || has("not enough space") || has("disk is full") {
        "disk_full"
    } else if has("newer version of Kanban Craft") {
        "newer_version"
    } else if has("damaged or was changed")
        || has("not a readable")
        || has("is damaged")
        || has("could not be loaded completely")
        || has("as many rows as noted")
    {
        "damaged"
    } else if has("is not beside it") || has("Uploaded files are missing or damaged") {
        "files_missing"
    } else if has("not of Kanban Craft") || has("not describe a Kanban Craft backup") {
        "foreign"
    } else if has("connection(s) still use") {
        "in_use"
    } else if has("Another restore is running") {
        "busy"
    } else if has("The present data could not be backed up") {
        "safety_backup"
    } else {
        "failed"
    }
}

fn tail(text: &str) -> String {
    let from = text
        .char_indices()
        .rev()
        .nth(DETAIL - 1)
        .map_or(0, |(i, _)| i);
    text[from..].trim().to_string()
}

fn powershell(home: &FsPath, script: &str) -> Command {
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
    let mut c =
        Command::new(PathBuf::from(root).join(r"System32\WindowsPowerShell\v1.0\powershell.exe"));
    c.args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
    ])
    .arg(home.join("scripts").join(script))
    .current_dir(home)
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null());
    #[cfg(windows)]
    c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: a console of its own
    c
}

impl Backups {
    pub fn new(setup: &Setup) -> Self {
        let me = Self {
            setup: setup.clone(),
            running: Mutex::new(None),
            memory: Mutex::new(Memory::default()),
            downloads: Mutex::default(),
        };
        if let Some(folder) = me.folder() {
            if let Ok(text) = std::fs::read_to_string(folder.join("backups.json")) {
                *lock(&me.memory) = serde_json::from_str(&text).unwrap_or_default();
            }
            // Files that waited for a browser when the server stopped.
            for f in std::fs::read_dir(&folder).into_iter().flatten().flatten() {
                if f.file_name().to_string_lossy().starts_with(".download-") {
                    let _ = std::fs::remove_file(f.path());
                }
            }
        }
        me
    }

    fn home(&self) -> Option<(&FsPath, &str)> {
        match &self.setup {
            Setup::Here { home, database } => Some((home, database)),
            _ => None,
        }
    }

    fn folder(&self) -> Option<PathBuf> {
        self.home().map(|(h, _)| h.join(r".data\backups"))
    }

    fn remember(&self, change: impl FnOnce(&mut Memory)) {
        let mut m = lock(&self.memory);
        change(&mut m);
        let Some(folder) = self.folder() else { return };
        let saved = std::fs::create_dir_all(&folder)
            .and_then(|()| serde_json::to_vec_pretty(&*m).map_err(std::io::Error::other))
            .and_then(|text| {
                let part = folder.join("backups.json.part");
                std::fs::write(&part, text)?;
                std::fs::rename(part, folder.join("backups.json"))
            });
        if let Err(e) = saved {
            tracing::error!(error = %e, "backup settings not saved");
        }
    }

    fn restore_note(&self) -> Option<RestoreNote> {
        let (home, _) = self.home()?;
        let text = std::fs::read_to_string(home.join(r".data\restore-status.json")).ok()?;
        serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()
    }

    /// The restore that was handed over, while it runs and when it has ended.
    fn follow_restore(&self) {
        let Some(note) = self.restore_note() else {
            return;
        };
        let mut running = lock(&self.running);
        if note.state == "running" {
            // An old note is from a computer that went off in the middle; what was
            // left behind is put right when Kanban Craft starts (common.ps1).
            let longest = match step(&note.line) {
                Some("starting") => time::Duration::minutes(15),
                _ => time::Duration::hours(6),
            };
            if OffsetDateTime::now_utc() - note.at < longest {
                *running = Some(Running {
                    kind: Kind::Restore,
                    name: Some(note.backup),
                    step: step(&note.line),
                    started_at: note.started_at,
                });
            } else if running.as_ref().is_some_and(|r| r.kind == Kind::Restore) {
                *running = None;
            }
            return;
        }
        if running.as_ref().is_some_and(|r| {
            r.kind == Kind::Restore
                && Some(&note.backup) == r.name.as_ref()
                && note.at >= r.started_at
        }) {
            *running = None;
        }
        drop(running);
        let known = lock(&self.memory)
            .last
            .as_ref()
            .is_some_and(|l| l.at >= note.at);
        if !known {
            let ok = note.state == "done";
            self.remember(|m| {
                m.last = Some(Finished {
                    kind: Kind::Restore,
                    name: Some(note.backup),
                    problem: (!ok).then(|| problem(&note.detail).to_string()),
                    detail: (!ok).then(|| tail(&note.detail)),
                    automatic: false,
                    at: note.at,
                })
            });
        }
    }

    fn begin(&self, kind: Kind, name: Option<&str>) -> Result<(), ApiError> {
        self.follow_restore();
        let mut running = lock(&self.running);
        if running.is_some() {
            return Err(conflict("backup_busy"));
        }
        *running = Some(Running {
            kind,
            name: name.map(Into::into),
            step: None,
            started_at: OffsetDateTime::now_utc(),
        });
        Ok(())
    }

    fn end(&self, kind: Kind, name: Option<String>, automatic: bool, result: &Result<(), String>) {
        let at = OffsetDateTime::now_utc();
        self.remember(|m| {
            if let (Kind::Check, Some(n)) = (kind, &name) {
                m.checked.insert(
                    n.clone(),
                    Checked {
                        at,
                        ok: result.is_ok(),
                    },
                );
            }
            m.last = Some(Finished {
                kind,
                name,
                problem: result.as_ref().err().map(|t| problem(t).to_string()),
                detail: result.as_ref().err().map(|t| tail(t)),
                automatic,
                at,
            });
        });
        *lock(&self.running) = None;
    }

    async fn listen(self: Arc<Self>, from: impl AsyncRead + Unpin, all: Arc<Mutex<String>>) {
        let mut lines = BufReader::new(from).split(b'\n');
        while let Ok(Some(line)) = lines.next_segment().await {
            let line = String::from_utf8_lossy(&line).trim_end().to_string();
            if let (Some(step), Some(r)) = (step(&line), lock(&self.running).as_mut()) {
                r.step = Some(step);
            }
            let mut all = lock(&all);
            all.push_str(&line);
            all.push('\n');
        }
    }

    /// Runs a script to its end. What it said is the error when it failed.
    async fn run(self: &Arc<Self>, script: &str, args: &[&str]) -> Result<String, String> {
        let (home, _) = self.home().ok_or("not here")?;
        let mut child = powershell(home, script)
            .args(args)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        let all = Arc::new(Mutex::new(String::new()));
        let (out, err) = (child.stdout.take(), child.stderr.take());
        let done = async {
            tokio::join!(
                async {
                    if let Some(o) = out {
                        self.clone().listen(o, all.clone()).await
                    }
                },
                async {
                    if let Some(e) = err {
                        self.clone().listen(e, all.clone()).await
                    }
                },
            );
            child.wait().await
        };
        let ended = tokio::time::timeout(LONGEST, done).await;
        let text = lock(&all).clone();
        match ended {
            Ok(Ok(status)) if status.success() => Ok(text),
            Ok(Ok(_)) => Err(text),
            Ok(Err(e)) => Err(format!("{text}\n{e}")),
            Err(_) => {
                let _ = child.start_kill();
                Err(format!("{text}\nIt took too long and was stopped."))
            }
        }
    }

    /// Makes a backup; the place for it was taken with [`Self::begin`].
    async fn make(self: &Arc<Self>, automatic: bool) -> bool {
        let Some((_, database)) = self.home() else {
            return false;
        };
        let mut args = vec!["-Database", database];
        if automatic {
            args.extend(["-Label", AUTOMATIC]);
        }
        let made = self.run("backup-db.ps1", &args).await;
        let name = made.as_ref().ok().and_then(|text| {
            let file = text.lines().rev().find(|l| !l.trim().is_empty())?;
            Some(
                PathBuf::from(file.trim())
                    .file_stem()?
                    .to_str()?
                    .to_string(),
            )
        });
        let made = made.map(|_| ());
        if let Err(text) = &made {
            tracing::error!(automatic, reason = problem(text), "backup failed");
        }
        self.end(Kind::Backup, name, automatic, &made);
        made.is_ok()
    }

    /// Automatic backups beyond the number to keep; the oldest go first. Those a
    /// person made, and those made before an update or a restore, always stay.
    fn remove_old(&self) {
        let keep = lock(&self.memory).schedule.keep.max(1);
        let mut automatic: Vec<_> = self
            .list()
            .into_iter()
            .filter(|b| b.made_by == "automatic")
            .collect();
        automatic.sort_by_key(|b| std::cmp::Reverse(b.created_at));
        for old in automatic.iter().skip(keep) {
            if let Err(e) = self.remove(&old.name) {
                tracing::warn!(backup = %old.name, error = %e, "old backup not removed");
            }
        }
    }

    fn remove(&self, name: &str) -> std::io::Result<()> {
        let folder = self.folder().ok_or(std::io::ErrorKind::NotFound)?;
        // The database last: without it the others are no backup.
        for ending in ["attachments.zip", "json", "dump"] {
            match std::fs::remove_file(folder.join(format!("{name}.{ending}"))) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
                _ => {}
            }
        }
        self.remember(|m| {
            m.checked.remove(name);
        });
        Ok(())
    }

    fn list(&self) -> Vec<Found> {
        let Some(folder) = self.folder() else {
            return vec![];
        };
        let checked = lock(&self.memory).checked.clone();
        let mut all: Vec<Found> = std::fs::read_dir(&folder)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|f| {
                let path = f.path();
                let name = path.file_stem()?.to_str()?.to_string();
                if path.extension()? != "dump" || !valid_name(&name) {
                    return None;
                }
                let bytes = f.metadata().ok()?.len();
                let changed = OffsetDateTime::from(f.metadata().ok()?.modified().ok()?);
                let note = std::fs::read_to_string(folder.join(format!("{name}.json")))
                    .ok()
                    .and_then(|t| {
                        serde_json::from_str::<Note>(t.trim_start_matches('\u{feff}')).ok()
                    });
                let zip = std::fs::metadata(folder.join(format!("{name}.attachments.zip")))
                    .map_or(0, |m| m.len());
                Some(Found {
                    made_by: made_by(label(&name)),
                    created_at: note
                        .as_ref()
                        .and_then(|n| OffsetDateTime::parse(&n.created_at, &Rfc3339).ok())
                        .unwrap_or(changed),
                    bytes: bytes + zip,
                    files: note
                        .as_ref()
                        .and_then(|n| n.attachments.as_ref())
                        .map_or(0, |a| a.count),
                    files_missing: zip == 0
                        && note.as_ref().is_some_and(|n| n.attachments.is_some()),
                    verified: note.as_ref().is_some_and(|n| n.verified),
                    contents: note.as_ref().map(|n| contents(&n.rows)),
                    checked: checked.get(&name).cloned(),
                    name,
                })
            })
            .collect();
        all.sort_by_key(|b| std::cmp::Reverse(b.created_at));
        all
    }
}

/// The note beside a backup (`backup-db.ps1`).
#[derive(Deserialize)]
struct Note {
    created_at: String,
    #[serde(default)]
    verified: bool,
    #[serde(default)]
    rows: String,
    attachments: Option<NoteFiles>,
}

#[derive(Deserialize)]
struct NoteFiles {
    count: u64,
}

#[derive(Serialize)]
struct Found {
    name: String,
    made_by: &'static str,
    #[serde(with = "time::serde::rfc3339")]
    created_at: OffsetDateTime,
    bytes: u64,
    files: u64,
    files_missing: bool,
    /// It was loaded once and compared when it was made.
    verified: bool,
    contents: Option<HashMap<&'static str, u64>>,
    /// The administrator's latest check.
    checked: Option<Checked>,
}

/// "boards=3, cards=12, …" for the tables people know.
fn contents(rows: &str) -> HashMap<&'static str, u64> {
    let wanted = ["users", "workspaces", "boards", "cards"];
    rows.split(", ")
        .filter_map(|r| {
            let (table, n) = r.split_once('=')?;
            Some((*wanted.iter().find(|w| **w == table)?, n.parse().ok()?))
        })
        .collect()
}

// ------------------------------------------------------------------ automatic

/// Makes the automatic backups. One that was due while the computer was off is
/// made when Kanban Craft runs again.
pub fn spawn_automatic(state: AppState) {
    if state.backups.home().is_none() {
        return;
    }
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(60));
        loop {
            tick.tick().await;
            state.backups.follow_restore();
            if let Err(e) = automatic(&state).await {
                tracing::warn!(error = %e, "automatic backup not made");
            }
        }
    });
}

/// Makes a backup if one is due. Tests call it, too.
pub async fn automatic(state: &AppState) -> Result<bool, tc_store::StoreError> {
    let me = &state.backups;
    let schedule = lock(&me.memory).schedule.clone();
    if schedule.every == Every::Off || me.home().is_none() {
        return Ok(false);
    }
    let (due, _) = around(state, &schedule).await?;
    if due <= schedule.since || me.begin(Kind::Backup, None).is_err() {
        return Ok(false);
    }
    // Tried once for each time it is due, whether it works or not.
    me.remember(|m| m.schedule.since = OffsetDateTime::now_utc());
    let made = me.make(true).await;
    if made {
        me.remove_old();
    }
    Ok(made)
}

async fn around(
    state: &AppState,
    s: &Schedule,
) -> Result<(OffsetDateTime, OffsetDateTime), tc_store::StoreError> {
    let weekday = (s.every == Every::Week).then_some(s.weekday);
    state.db.around(&s.timezone, weekday, s.minute).await
}

// --------------------------------------------------------------------- routes

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/", get(show).post(start))
        .route("/schedule", put(set_schedule))
        .route("/kept/remove", post(remove_kept))
        .route("/downloads/{id}", get(download))
        .route("/{name}", delete(remove))
        .route("/{name}/check", post(check))
        .route("/{name}/restore", post(restore))
        .route("/{name}/download", post(prepare_download))
}

fn admin(who: &AtBrowser) -> Result<(), ApiError> {
    if who.user.is_instance_admin {
        Ok(())
    } else {
        Err(ApiError::forbidden())
    }
}

/// An administrator, where backups can be made.
fn operator(state: &AppState, who: &AtBrowser) -> Result<(), ApiError> {
    admin(who)?;
    match state.backups.setup {
        Setup::Here { .. } => Ok(()),
        _ => Err(conflict("backups_not_here")),
    }
}

/// The name of a backup that is there.
fn existing(state: &AppState, name: &str) -> Result<(), ApiError> {
    let there = valid_name(name)
        && state
            .backups
            .folder()
            .is_some_and(|f| f.join(format!("{name}.dump")).is_file());
    if there {
        Ok(())
    } else {
        Err(ApiError::not_found())
    }
}

async fn view(state: &AppState) -> Result<Json<Value>, ApiError> {
    let me = state.backups.clone();
    let reason = match me.setup {
        Setup::Here { .. } => None,
        Setup::Off => Some("off"),
        Setup::NotHere => Some("not_here"),
    };
    if let Some(reason) = reason {
        return Ok(Json(json!({ "available": false, "reason": reason })));
    }
    me.follow_restore();
    let of_disk = me.clone();
    let list = tokio::task::spawn_blocking(move || of_disk.list())
        .await
        .map_err(|_| ApiError::internal())?;
    let (schedule, last) = {
        let m = lock(&me.memory);
        (m.schedule.clone(), m.last.clone())
    };
    let next = match schedule.every {
        Every::Off => None,
        _ => around(state, &schedule).await?.1.format(&Rfc3339).ok(),
    };
    let running = lock(&me.running).clone();
    Ok(Json(json!({
        "available": true,
        "folder": me.folder(),
        "backups": list,
        "running": running,
        "last": last,
        "schedule": {
            "every": schedule.every,
            "weekday": schedule.weekday,
            "minute": schedule.minute,
            "timezone": schedule.timezone,
            "keep": schedule.keep,
            "next": next,
        },
        "kept": state.db.kept_by_restores().await?.len(),
    })))
}

async fn show(State(state): State<AppState>, who: AtBrowser) -> Result<Json<Value>, ApiError> {
    admin(&who)?;
    view(&state).await
}

async fn start(
    State(state): State<AppState>,
    who: AtBrowser,
    client: ClientInfo,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    operator(&state, &who)?;
    state.backups.begin(Kind::Backup, None)?;
    let work = state.clone();
    tokio::spawn(async move {
        if work.backups.make(false).await {
            note(
                &work,
                NewEvent::own("backup_made", who.user.id).from_device(client.device()),
            )
            .await;
        }
    });
    Ok((StatusCode::ACCEPTED, view(&state).await?))
}

/// Loads a backup beside the data, compares it, and removes the copy again.
async fn check(
    State(state): State<AppState>,
    who: AtBrowser,
    Path(name): Path<String>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    operator(&state, &who)?;
    existing(&state, &name)?;
    state.backups.begin(Kind::Check, Some(&name))?;
    let me = state.backups.clone();
    tokio::spawn(async move {
        let file = format!("{name}.dump");
        let checked = me.run("restore-db.ps1", &["-Backup", &file]).await;
        me.end(Kind::Check, Some(name), false, &checked.map(|_| ()));
    });
    Ok((StatusCode::ACCEPTED, view(&state).await?))
}

#[derive(Deserialize)]
struct RestoreBody {
    password: String,
    /// They read that newer work is lost and everybody has to sign in again.
    acknowledged: bool,
    #[serde(default)]
    end_integrations: bool,
}

async fn restore(
    State(state): State<AppState>,
    who: AtBrowser,
    Path(name): Path<String>,
    Json(body): Json<RestoreBody>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    operator(&state, &who)?;
    existing(&state, &name)?;
    if !body.acknowledged {
        return Err(ValidationError::new("acknowledged", "not_acknowledged").into());
    }
    check_password(&state, &who.user, body.password, "password").await?;
    let me = &state.backups;
    me.begin(Kind::Restore, Some(&name))?;
    let (home, database) = me.home().ok_or_else(|| conflict("backups_not_here"))?;
    let mut c = powershell(home, "restore-from-app.ps1");
    c.args(["-Backup", &name, "-ConfirmDatabase", database]);
    if body.end_integrations {
        c.arg("-EndIntegrations");
    }
    // It hands the work to a program of its own and ends at once.
    let handed = c.status().await;
    if !handed.is_ok_and(|s| s.success()) {
        *lock(&me.running) = None;
        tracing::error!("the restore could not be started");
        return Err(conflict("restore_not_started"));
    }
    tracing::warn!(user_id = %who.user.id, backup = %name, "restore started");
    Ok((StatusCode::ACCEPTED, view(&state).await?))
}

async fn remove_kept(
    State(state): State<AppState>,
    who: AtBrowser,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    operator(&state, &who)?;
    state.backups.begin(Kind::Tidy, None)?;
    let me = state.backups.clone();
    tokio::spawn(async move {
        let database = me.home().map(|(_, d)| d.to_string()).unwrap_or_default();
        let done = me
            .run(
                "restore-db.ps1",
                &["-RemoveOld", "-ConfirmDatabase", &database],
            )
            .await;
        me.end(Kind::Tidy, None, false, &done.map(|_| ()));
    });
    Ok((StatusCode::ACCEPTED, view(&state).await?))
}

async fn remove(
    State(state): State<AppState>,
    who: AtBrowser,
    client: ClientInfo,
    Path(name): Path<String>,
) -> Result<Json<Value>, ApiError> {
    operator(&state, &who)?;
    existing(&state, &name)?;
    if lock(&state.backups.running).is_some() {
        return Err(conflict("backup_busy"));
    }
    let (me, gone) = (state.backups.clone(), name.clone());
    tokio::task::spawn_blocking(move || me.remove(&gone))
        .await
        .map_err(|_| ApiError::internal())?
        .map_err(|_| conflict("backup_not_removed"))?;
    note(
        &state,
        NewEvent::own("backup_deleted", who.user.id)
            .from_device(client.device())
            .with(json!({ "name": name })),
    )
    .await;
    view(&state).await
}

#[derive(Deserialize)]
struct ScheduleBody {
    every: Every,
    weekday: i32,
    minute: i32,
    timezone: String,
    keep: usize,
}

async fn set_schedule(
    State(state): State<AppState>,
    who: AtBrowser,
    client: ClientInfo,
    Json(b): Json<ScheduleBody>,
) -> Result<Json<Value>, ApiError> {
    operator(&state, &who)?;
    let wrong = |field| ApiError::from(ValidationError::new(field, "invalid_schedule"));
    if !(1..=7).contains(&b.weekday) {
        return Err(wrong("weekday"));
    }
    if !(0..24 * 60).contains(&b.minute) {
        return Err(wrong("minute"));
    }
    if !(1..=365).contains(&b.keep) {
        return Err(wrong("keep"));
    }
    if b.timezone.len() > 64 || !state.db.known_timezone(&b.timezone).await? {
        return Err(wrong("timezone"));
    }
    state.backups.remember(|m| {
        m.schedule = Schedule {
            every: b.every,
            weekday: b.weekday,
            minute: b.minute,
            timezone: b.timezone,
            keep: b.keep,
            since: OffsetDateTime::now_utc(),
        }
    });
    note(
        &state,
        NewEvent::own("backup_schedule_changed", who.user.id)
            .from_device(client.device())
            .with(json!({ "every": b.every, "keep": b.keep })),
    )
    .await;
    view(&state).await
}

#[derive(Deserialize)]
struct PasswordBody {
    password: String,
}

/// Puts the parts of a backup into one file, for the browser to fetch.
async fn prepare_download(
    State(state): State<AppState>,
    who: AtBrowser,
    client: ClientInfo,
    Path(name): Path<String>,
    Json(body): Json<PasswordBody>,
) -> Result<Json<Value>, ApiError> {
    operator(&state, &who)?;
    existing(&state, &name)?;
    check_password(&state, &who.user, body.password, "password").await?;
    let id = Uuid::new_v4();
    let folder = state.backups.folder().ok_or_else(ApiError::not_found)?;
    let file = folder.join(format!(".download-{id}.zip"));
    let (to, of) = (file.clone(), name.clone());
    let packed = tokio::task::spawn_blocking(move || pack(&folder, &of, &to))
        .await
        .map_err(|_| ApiError::internal())?;
    if let Err(e) = packed {
        tracing::error!(error = %e, "backup not packed");
        let _ = std::fs::remove_file(&file);
        return Err(conflict("backup_not_packed"));
    }
    lock(&state.backups.downloads).insert(
        id,
        Download {
            user: who.user.id,
            name: name.clone(),
            file: file.clone(),
        },
    );
    let me = state.backups.clone();
    tokio::spawn(async move {
        tokio::time::sleep(DOWNLOAD_KEEP).await;
        lock(&me.downloads).remove(&id);
        let _ = tokio::fs::remove_file(file).await;
    });
    note(
        &state,
        NewEvent::own("backup_downloaded", who.user.id)
            .from_device(client.device())
            .with(json!({ "name": name })),
    )
    .await;
    Ok(Json(json!({ "id": id })))
}

fn pack(folder: &FsPath, name: &str, to: &FsPath) -> std::io::Result<()> {
    let mut zip = zip::ZipWriter::new(std::fs::File::create(to)?);
    // They are compressed already.
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Stored)
        .large_file(true);
    for ending in ["dump", "attachments.zip", "json"] {
        let file = format!("{name}.{ending}");
        match std::fs::File::open(folder.join(&file)) {
            Ok(mut from) => {
                zip.start_file(file, options)?;
                std::io::copy(&mut from, &mut zip)?;
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && ending != "dump" => {}
            Err(e) => return Err(e),
        }
    }
    zip.finish()?;
    Ok(())
}

async fn download(
    State(state): State<AppState>,
    who: AtBrowser,
    Path(id): Path<Uuid>,
    req: Request,
) -> Result<Response, ApiError> {
    operator(&state, &who)?;
    let (file, name) = lock(&state.backups.downloads)
        .get(&id)
        .filter(|d| d.user == who.user.id)
        .map(|d| (d.file.clone(), d.name.clone()))
        .ok_or_else(ApiError::not_found)?;
    let mut res = ServeFile::new(file)
        .oneshot(req)
        .await
        .map_err(|_| ApiError::internal())?
        .map(Body::new);
    if !res.status().is_success() {
        return Err(ApiError::not_found());
    }
    let h = res.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/zip"),
    );
    if let Ok(v) = HeaderValue::from_str(&disposition("attachment", &format!("{name}.zip"))) {
        h.insert(header::CONTENT_DISPOSITION, v);
    }
    h.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    Ok(res)
}

/// What every workspace has chosen to delete by itself, and what would go now.
pub async fn retention_overview(
    State(state): State<AppState>,
    who: AtBrowser,
) -> Result<Json<Value>, ApiError> {
    admin(&who)?;
    // Names only of the workspaces they are in, as everywhere in these pages.
    let names: HashMap<Uuid, Option<String>> = state
        .db
        .system_ai_workspaces(who.user.id)
        .await?
        .into_iter()
        .map(|w| (w.id, w.name))
        .collect();
    let workspaces: Vec<Value> = state
        .db
        .retention_overview()
        .await?
        .into_iter()
        .map(|r| {
            json!({
                "id": r.workspace_id,
                "name": names.get(&r.workspace_id).cloned().flatten(),
                "paused": r.archived,
                "archived_days": r.archived_days,
                "activity_days": r.activity_days,
                "next_run_at": r.next_run_at.and_then(|t| t.format(&Rfc3339).ok()),
                "last_success_at": r.last_success_at.and_then(|t| t.format(&Rfc3339).ok()),
                "boards": r.boards,
                "lists": r.lists,
                "cards": r.cards,
                "files": r.files,
                "activities": r.activities,
            })
        })
        .collect();
    Ok(Json(json!({
        "security_log_days": state.db.security_log_days().await?,
        "workspaces": workspaces,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_say_who_made_a_backup() {
        for (name, by) in [
            ("kanban_craft-20270108-020000", "person"),
            ("kanban_craft-20270108-020000-automatic", "automatic"),
            (
                "kanban_craft-20270108-020000-before-restore",
                "before_restore",
            ),
            (
                "kanban_craft-20270108-020000-before-migration-23",
                "before_update",
            ),
            ("kanban_craft-20270108-020000-friday", "person"),
            ("notes", "person"),
        ] {
            assert_eq!(made_by(label(name)), by, "{name}");
        }
        assert!(!valid_name("..\\secret") && !valid_name("") && !valid_name("a.b"));
    }

    #[test]
    fn a_scripts_words_become_reasons() {
        for (says, reason) in [
            (
                "ERROR: x.dump is damaged or was\r\n changed: its checksum",
                "damaged",
            ),
            (
                "This backup is from a newer version of Kanban Craft (30",
                "newer_version",
            ),
            (
                "3 uploaded file(s), but a.zip is not beside it.",
                "files_missing",
            ),
            (
                "2 connection(s) still use the database kanban_craft.",
                "in_use",
            ),
            ("could not write: No space left on device", "disk_full"),
            ("Something else", "failed"),
        ] {
            assert_eq!(problem(says), reason);
        }
        assert_eq!(
            step("==> Verifying by restoring into temporary database x"),
            Some("verifying")
        );
        assert_eq!(step("Rows: 3"), None);
    }

    #[test]
    fn only_an_installations_own_database_is_backed_up() {
        let home = std::env::temp_dir().join(format!("kc-home-{}", Uuid::new_v4()));
        std::fs::create_dir_all(home.join("scripts")).unwrap();
        std::fs::write(home.join(r"scripts\restore-from-app.ps1"), "").unwrap();
        let url = "postgres://tc_app:x@127.0.0.1:54329/kanban_craft";
        std::fs::write(
            home.join(".env"),
            format!("TC_BIND=1\nTC_DATABASE_URL={url}\n"),
        )
        .unwrap();
        if cfg!(windows) {
            assert!(matches!(
                Setup::find(home.clone(), url),
                Setup::Here { database, .. } if database == "kanban_craft"
            ));
        }
        assert!(matches!(
            Setup::find(home.clone(), &format!("{url}_e2e")),
            Setup::NotHere
        ));
        std::fs::remove_dir_all(home).unwrap();
    }
}
