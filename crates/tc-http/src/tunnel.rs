//! OpenAI's Secure MCP Tunnel for a Kanban Craft that runs on one's own Windows
//! computer (ADR-0031): fetches OpenAI's `tunnel-client`, keeps its settings,
//! and starts, watches and stops it.
//!
//! * The program only makes outgoing connections, to `api.openai.com`. Nothing
//!   listens for others and no port is forwarded.
//! * It carries `/mcp` and the sign-in addresses of this server, never `/api`,
//!   and every request still needs a connection a person approved.
//! * Only the instance administrator controls it, only from this computer.
//! * OpenAI's API key is kept encrypted for the Windows account (DPAPI). It is
//!   never sent back to the browser or written to a log.

use crate::security::client_ip_from_parts;
use crate::session::AuthUser;
use crate::{ApiError, AppState};
use axum::extract::{FromRequestParts, State};
use axum::http::request::Parts;
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use time::OffsetDateTime;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::{Child, Command};
use tokio::sync::watch;

/// The release that was tested; the download is refused if it isn't this file.
const VERSION: &str = "0.0.23";
const URL: &str = "https://github.com/openai/tunnel-client/releases/download/v0.0.23/tunnel-client-v0.0.23-windows-amd64.zip";
const SHA256: &str = "9a6916c05318ec1eca4caeb2b1706e6f888560476633784aa93b887519bc5e36";
const BYTES: u64 = 29_739_647;
const PROGRAM: &str = "tunnel-client.exe";

/// How often the running program is asked how it is doing.
const WATCH: Duration = Duration::from_millis(1500);
/// The longest wait before a program that ended is started again.
const LONGEST_PAUSE: Duration = Duration::from_secs(60);

/// What this server offers; there is none where a tunnel makes no sense.
#[derive(Debug, Clone)]
pub struct Setup {
    /// This server's MCP address, as the program on this computer reaches it.
    pub mcp_url: String,
    /// Another program than the downloaded one, with its first arguments.
    pub program: Option<Vec<String>>,
    /// Another service than `api.openai.com`.
    pub control_plane: Option<String>,
}

#[derive(Default, Clone, Serialize, Deserialize)]
struct Saved {
    tunnel_id: String,
    /// Started by the person: it starts again with Kanban Craft.
    on: bool,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Phase {
    Off,
    Starting,
    Connected,
    Retrying,
}

struct Now {
    phase: Phase,
    /// Why it isn't connected, for the page to explain.
    problem: Option<&'static str>,
    since: OffsetDateTime,
    installing: bool,
    install_problem: Option<&'static str>,
    /// Set while a program is looked after; `true` asks it to end.
    stop: Option<watch::Sender<bool>>,
    task: Option<tokio::task::JoinHandle<()>>,
}

pub struct Tunnel {
    setup: Option<Setup>,
    folder: PathBuf,
    now: Mutex<Now>,
}

fn problem(status: StatusCode, code: &'static str) -> ApiError {
    ApiError::new(status, code)
}

fn valid_tunnel_id(id: &str) -> bool {
    let word = |s: &str| {
        s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
    };
    let Some(rest) = id.strip_prefix("tunnel_") else {
        return false;
    };
    match rest.split_once('_') {
        Some((space, rest)) => space.len() == 4 && word(space) && rest.len() == 32 && word(rest),
        None => rest.len() == 32 && word(rest),
    }
}

/// A program of Windows itself, never one that happens to be on the path.
fn system_program(name: &str) -> PathBuf {
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
    PathBuf::from(root).join("System32").join(name)
}

/// A helper without a window, ended with us.
fn quiet(program: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut c = Command::new(program);
    c.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    c
}

/// Encrypts or decrypts for this Windows account. The secret travels through
/// the helper's input and output, never through its command line.
pub(crate) async fn dpapi(protect: bool, input: &str) -> std::io::Result<String> {
    let script = if protect {
        "Add-Type -AssemblyName System.Security; $b=[Text.Encoding]::UTF8.GetBytes([Console]::In.ReadToEnd()); [Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$null,'CurrentUser')))"
    } else {
        "Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); [Console]::Out.Write([Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser')))"
    };
    let mut child = quiet(system_program(r"WindowsPowerShell\v1.0\powershell.exe"))
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    if let Some(mut to) = child.stdin.take() {
        to.write_all(input.as_bytes()).await?;
    }
    let out = child.wait_with_output().await?;
    let text = String::from_utf8(out.stdout).unwrap_or_default();
    if out.status.success() && !text.is_empty() {
        Ok(text)
    } else {
        Err(std::io::Error::other("the key could not be protected"))
    }
}

/// `GET` from the program's own health address on this computer.
async fn health(address: &str) -> Option<Value> {
    let host = address
        .trim()
        .strip_prefix("http://")?
        .trim_end_matches('/');
    let ask = async {
        let mut s = tokio::net::TcpStream::connect(host).await.ok()?;
        let request = format!("GET /health?details=true HTTP/1.0\r\nHost: {host}\r\n\r\n");
        s.write_all(request.as_bytes()).await.ok()?;
        let mut answer = Vec::new();
        s.take(1 << 20).read_to_end(&mut answer).await.ok()?;
        let text = String::from_utf8(answer).ok()?;
        serde_json::from_str(text.split_once("\r\n\r\n")?.1).ok()
    };
    tokio::time::timeout(Duration::from_secs(3), ask)
        .await
        .ok()?
}

/// What a health report means for the person.
fn read_health(report: &Value) -> (Phase, Option<&'static str>) {
    let service = &report["components"]["control-plane"];
    match service["status"].as_str() {
        Some("ok") => (Phase::Connected, None),
        Some("degraded") | Some("failed") => (
            Phase::Retrying,
            Some(match service["details"]["http_status"].as_u64() {
                Some(401) => "key_refused",
                Some(403) => "not_allowed",
                Some(404) => "unknown_tunnel",
                Some(_) => "service",
                None => "offline",
            }),
        ),
        _ if report["components"]["mcp"]["details"]["startup_probe"]["state"] == "failed" => {
            (Phase::Retrying, Some("server_unreachable"))
        }
        _ => (Phase::Starting, None),
    }
}

impl Tunnel {
    pub fn new(setup: Option<Setup>, data_dir: &Path) -> Self {
        let folder = std::path::absolute(data_dir.join("chatgpt"))
            .unwrap_or_else(|_| data_dir.join("chatgpt"));
        Self {
            setup,
            folder,
            now: Mutex::new(Now {
                phase: Phase::Off,
                problem: None,
                since: OffsetDateTime::now_utc(),
                installing: false,
                install_problem: None,
                stop: None,
                task: None,
            }),
        }
    }

    fn now(&self) -> MutexGuard<'_, Now> {
        self.now.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn set(&self, phase: Phase, problem: Option<&'static str>) {
        let mut now = self.now();
        if now.phase != phase || now.problem != problem {
            tracing::info!(
                state = ?serde_json::to_value(phase).unwrap_or_default(),
                problem,
                "ChatGPT tunnel"
            );
            now.phase = phase;
            now.problem = problem;
            now.since = OffsetDateTime::now_utc();
        }
    }

    fn saved(&self) -> Option<Saved> {
        serde_json::from_slice(&std::fs::read(self.folder.join("tunnel.json")).ok()?).ok()
    }

    fn save(&self, saved: &Saved) -> std::io::Result<()> {
        std::fs::create_dir_all(&self.folder)?;
        std::fs::write(
            self.folder.join("tunnel.json"),
            serde_json::to_vec_pretty(saved)?,
        )
    }

    fn key_file(&self) -> PathBuf {
        self.folder.join("key.dat")
    }

    fn program_folder(&self) -> PathBuf {
        self.folder.join(format!("tunnel-client-{VERSION}"))
    }

    /// The program and its first arguments, when it is there.
    fn program(&self) -> Option<Vec<String>> {
        if let Some(p) = self.setup.as_ref().and_then(|s| s.program.clone()) {
            return Some(p);
        }
        let exe = self.program_folder().join(PROGRAM);
        exe.is_file().then(|| vec![exe.display().to_string()])
    }

    fn status(&self) -> Value {
        let saved = self.saved();
        let has_key = self.key_file().is_file();
        let installed = self.program().is_some();
        let now = self.now();
        json!({
            "available": true,
            "installed": installed,
            "installing": now.installing,
            "install_problem": now.install_problem,
            "version": VERSION,
            "download_bytes": BYTES,
            "tunnel_id": saved.as_ref().map(|s| &s.tunnel_id),
            "has_key": has_key,
            "on": saved.as_ref().is_some_and(|s| s.on),
            "state": now.phase,
            "problem": now.problem,
            "since": now.since.format(&time::format_description::well_known::Rfc3339).ok(),
        })
    }

    // ------------------------------------------------------------ fetching

    /// Fetches OpenAI's program with tools that belong to Windows, checks that
    /// it is exactly the tested file, and unpacks only what is needed.
    async fn fetch(&self) -> Result<(), &'static str> {
        std::fs::create_dir_all(&self.folder).map_err(|_| "disk")?;
        let zip = self.folder.join("download.zip");
        let part = self.folder.join("unpacking");
        let done = self.unpack(&zip, &part).await;
        // Whatever happened, only a complete program stays.
        let _ = std::fs::remove_file(&zip);
        let _ = std::fs::remove_dir_all(&part);
        done
    }

    async fn unpack(&self, zip: &Path, part: &Path) -> Result<(), &'static str> {
        let fetched = quiet(system_program("curl.exe"))
            .args(["--fail", "--silent", "--location", "--proto", "=https"])
            .args([
                "--proto-redir",
                "=https",
                "--max-time",
                "900",
                "--retry",
                "2",
            ])
            .arg("--output")
            .arg(zip)
            .arg(URL)
            .status()
            .await;
        if !fetched.is_ok_and(|s| s.success()) {
            return Err("download");
        }
        let file = zip.to_owned();
        let digest = tokio::task::spawn_blocking(move || {
            std::fs::read(file).map(|b| {
                Sha256::digest(b)
                    .iter()
                    .map(|x| format!("{x:02x}"))
                    .collect::<String>()
            })
        })
        .await;
        if !matches!(digest, Ok(Ok(d)) if d == SHA256) {
            tracing::warn!("the downloaded tunnel program was not the expected file");
            return Err("checksum");
        }
        let _ = std::fs::remove_dir_all(part);
        std::fs::create_dir_all(part).map_err(|_| "disk")?;
        let unpacked = quiet(system_program("tar.exe"))
            .arg("-xf")
            .arg(zip)
            .arg("-C")
            .arg(part)
            .args([PROGRAM, "LICENSE", "NOTICE"])
            .status()
            .await;
        if !unpacked.is_ok_and(|s| s.success()) || !part.join(PROGRAM).is_file() {
            return Err("unpack");
        }
        let to = self.program_folder();
        let _ = std::fs::remove_dir_all(&to);
        std::fs::rename(part, to).map_err(|_| "disk")
    }

    // ------------------------------------------------------------- running

    /// Ends a program an earlier Kanban Craft left behind when it was cut off.
    async fn end_leftover(&self) {
        let file = self.folder.join("client.pid");
        let pid = std::fs::read_to_string(&file)
            .ok()
            .and_then(|t| t.trim().parse::<u32>().ok());
        let _ = std::fs::remove_file(&file);
        let Some(pid) = pid else { return };
        let found = quiet(system_program("tasklist.exe"))
            .args(["/FI", &format!("PID eq {pid}"), "/FO", "CSV", "/NH"])
            .stdout(Stdio::piped())
            .output()
            .await;
        // The number may belong to something else by now.
        let ours = found.is_ok_and(|o| {
            String::from_utf8_lossy(&o.stdout)
                .to_ascii_lowercase()
                .starts_with(&format!("\"{PROGRAM}\""))
        });
        if ours {
            let _ = quiet(system_program("taskkill.exe"))
                .args(["/PID", &pid.to_string(), "/F"])
                .status()
                .await;
        }
    }

    fn spawn(&self, setup: &Setup, tunnel_id: &str, key: &str) -> std::io::Result<Child> {
        let program = self
            .program()
            .ok_or_else(|| std::io::Error::other("not installed"))?;
        let address = self.folder.join("health.url");
        let _ = std::fs::remove_file(&address);
        let log = self.folder.join("client.log");
        let _ = std::fs::remove_file(&log);
        let mut c = quiet(&program[0]);
        // A clean environment: none of this server's own settings and secrets.
        c.args(&program[1..])
            .arg("run")
            .current_dir(&self.folder)
            .env_clear()
            .env("CONTROL_PLANE_API_KEY", key)
            .env("CONTROL_PLANE_TUNNEL_ID", tunnel_id)
            .env("MCP_SERVER_URL", &setup.mcp_url)
            // The sign-in addresses of this server are `http` on this computer.
            .env("HARPOON_ALLOW_PLAINTEXT_HTTP", "true")
            .env("HEALTH_LISTEN_ADDR", "127.0.0.1:0")
            .env("HEALTH_URL_FILE", &address)
            .env("ADMIN_UI_ENABLED", "false")
            .env("LOG_LEVEL", "warn")
            .env("LOG_FILE", &log);
        if let Some(url) = &setup.control_plane {
            c.env("CONTROL_PLANE_BASE_URL", url);
        }
        for name in [
            "SystemRoot",
            "SystemDrive",
            "TEMP",
            "TMP",
            "USERPROFILE",
            "APPDATA",
            "LOCALAPPDATA",
            "HTTPS_PROXY",
            "NO_PROXY",
        ] {
            if let Some(v) = std::env::var_os(name) {
                c.env(name, v);
            }
        }
        let child = c.spawn()?;
        if let Some(pid) = child.id() {
            let _ = std::fs::write(self.folder.join("client.pid"), pid.to_string());
        }
        Ok(child)
    }

    /// Keeps the program running until asked to stop.
    async fn look_after(
        self: Arc<Self>,
        setup: Setup,
        tunnel_id: String,
        key: String,
        mut stop: watch::Receiver<bool>,
    ) {
        self.end_leftover().await;
        let mut pause = Duration::from_secs(2);
        loop {
            match self.spawn(&setup, &tunnel_id, &key) {
                Ok(mut child) => {
                    let started = tokio::time::Instant::now();
                    if self.watch(&mut child, &mut stop).await {
                        let _ = child.kill().await;
                        break;
                    }
                    if started.elapsed() > Duration::from_secs(120) {
                        pause = Duration::from_secs(2);
                    }
                }
                Err(e) => tracing::warn!(error = %e, "the tunnel program didn't start"),
            }
            self.set(Phase::Retrying, Some("program_ended"));
            tokio::select! {
                _ = tokio::time::sleep(pause) => {}
                _ = stop.wait_for(|s| *s) => break,
            }
            pause = (pause * 2).min(LONGEST_PAUSE);
        }
        let _ = std::fs::remove_file(self.folder.join("client.pid"));
        self.set(Phase::Off, None);
    }

    /// Reports on a running program; `true` when asked to stop, `false` when
    /// the program ended by itself.
    async fn watch(&self, child: &mut Child, stop: &mut watch::Receiver<bool>) -> bool {
        let address = self.folder.join("health.url");
        loop {
            tokio::select! {
                _ = tokio::time::sleep(WATCH) => {}
                _ = child.wait() => return false,
                _ = stop.wait_for(|s| *s) => return true,
            }
            if let Ok(at) = std::fs::read_to_string(&address) {
                if let Some(report) = health(&at).await {
                    let (phase, problem) = read_health(&report);
                    self.set(phase, problem);
                }
            }
        }
    }

    async fn start(self: &Arc<Self>) -> Result<(), ApiError> {
        let setup = self.setup.clone().ok_or_else(ApiError::not_found)?;
        let failed = || problem(StatusCode::INTERNAL_SERVER_ERROR, "tunnel_storage");
        if self.program().is_none() {
            return Err(problem(StatusCode::CONFLICT, "tunnel_not_installed"));
        }
        let mut saved = self
            .saved()
            .ok_or(problem(StatusCode::CONFLICT, "tunnel_not_set_up"))?;
        let kept = std::fs::read_to_string(self.key_file())
            .map_err(|_| problem(StatusCode::CONFLICT, "tunnel_not_set_up"))?;
        // Kept by another Windows account, or on another computer.
        let key = dpapi(false, &kept)
            .await
            .map_err(|_| problem(StatusCode::CONFLICT, "tunnel_key_unreadable"))?;
        self.stop().await;
        saved.on = true;
        self.save(&saved).map_err(|_| failed())?;
        let (tx, rx) = watch::channel(false);
        self.set(Phase::Starting, None);
        let task = tokio::spawn(self.clone().look_after(setup, saved.tunnel_id, key, rx));
        let mut now = self.now();
        now.stop = Some(tx);
        now.task = Some(task);
        Ok(())
    }

    /// Ends the program and waits until it is gone. It stays "on" for the next
    /// start unless the person switched it off.
    pub async fn stop(&self) {
        let (stop, task) = {
            let mut now = self.now();
            (now.stop.take(), now.task.take())
        };
        if let Some(stop) = stop {
            let _ = stop.send(true);
        }
        if let Some(task) = task {
            let _ = tokio::time::timeout(Duration::from_secs(10), task).await;
        }
    }

    /// Starts again what was on when Kanban Craft was last stopped.
    pub async fn resume(self: Arc<Self>) {
        if self.setup.is_some() && self.saved().is_some_and(|s| s.on) {
            if let Err(e) = self.start().await {
                tracing::warn!(reason = e.code, "the ChatGPT tunnel was not started");
            }
        }
    }
}

// -------------------------------------------------------------------- API

/// The administrator, at this computer.
struct Operator;

impl FromRequestParts<AppState> for Operator {
    type Rejection = ApiError;
    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let AuthUser(user) = AuthUser::from_request_parts(parts, state).await?;
        let here = client_ip_from_parts(parts)
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback());
        if !user.is_instance_admin || !here {
            return Err(problem(StatusCode::FORBIDDEN, "forbidden"));
        }
        if state.tunnel.setup.is_none() {
            return Err(ApiError::not_found());
        }
        Ok(Self)
    }
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/", get(status).put(configure).delete(forget))
        .route("/install", post(install))
        .route("/start", post(start))
        .route("/stop", post(stop))
}

/// How ChatGPT can reach this server, for everyone; the controls only for whom
/// they work.
async fn status(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    operator: Result<Operator, ApiError>,
) -> Json<Value> {
    let public = state
        .settings
        .allowed_origins
        .iter()
        .find(|o| o.starts_with("https://") && !o.starts_with("https://localhost"))
        .map(|o| format!("{o}{}", crate::mcp::PATH));
    let mut out = if operator.is_ok() {
        state.tunnel.status()
    } else {
        json!({
            "available": false,
            "reason": if state.tunnel.setup.is_none() { "server" }
                      else if user.is_instance_admin { "elsewhere" }
                      else { "admin" },
        })
    };
    out["public_url"] = json!(public);
    Json(out)
}

async fn install(State(state): State<AppState>, _: Operator) -> Result<Json<Value>, ApiError> {
    let tunnel = state.tunnel.clone();
    {
        let mut now = tunnel.now();
        if now.installing {
            return Err(problem(StatusCode::CONFLICT, "tunnel_installing"));
        }
        now.installing = true;
        now.install_problem = None;
    }
    // Goes on by itself; the page asks how it is going.
    let work = tunnel.clone();
    tokio::spawn(async move {
        let result = work.fetch().await;
        if let Err(why) = result {
            tracing::warn!(reason = why, "the tunnel program was not installed");
        }
        let mut now = work.now();
        now.installing = false;
        now.install_problem = result.err();
    });
    Ok(Json(tunnel.status()))
}

#[derive(Deserialize)]
struct ConfigureBody {
    tunnel_id: String,
    /// Left out: keep the one that is saved.
    #[serde(default)]
    api_key: Option<String>,
}

async fn configure(
    State(state): State<AppState>,
    _: Operator,
    Json(body): Json<ConfigureBody>,
) -> Result<Json<Value>, ApiError> {
    let invalid = |code, field| ApiError {
        status: StatusCode::UNPROCESSABLE_ENTITY,
        code,
        field: Some(field),
    };
    let tunnel = &state.tunnel;
    let id = body.tunnel_id.trim();
    if !valid_tunnel_id(id) {
        return Err(invalid("invalid_tunnel_id", "tunnel_id"));
    }
    let key = body.api_key.as_deref().map(str::trim).unwrap_or_default();
    if key.is_empty() && !tunnel.key_file().is_file() {
        return Err(invalid("api_key_required", "api_key"));
    }
    // An administrator's key could do far more than this needs.
    if !key.is_empty()
        && (!key.starts_with("sk-")
            || key.starts_with("sk-admin")
            || key.len() > 512
            || !key.bytes().all(|b| b.is_ascii_graphic()))
    {
        return Err(invalid("invalid_api_key", "api_key"));
    }
    let failed = |_| problem(StatusCode::INTERNAL_SERVER_ERROR, "tunnel_storage");
    std::fs::create_dir_all(&tunnel.folder).map_err(failed)?;
    if !key.is_empty() {
        let kept = dpapi(true, key).await.map_err(failed)?;
        std::fs::write(tunnel.key_file(), kept).map_err(failed)?;
    }
    let on = tunnel.saved().is_some_and(|s| s.on);
    tunnel
        .save(&Saved {
            tunnel_id: id.to_owned(),
            on,
        })
        .map_err(failed)?;
    tracing::info!("ChatGPT tunnel settings saved");
    if on {
        tunnel.start().await?;
    }
    Ok(Json(tunnel.status()))
}

async fn start(State(state): State<AppState>, _: Operator) -> Result<Json<Value>, ApiError> {
    state.tunnel.start().await?;
    Ok(Json(state.tunnel.status()))
}

async fn stop(State(state): State<AppState>, _: Operator) -> Result<Json<Value>, ApiError> {
    let tunnel = &state.tunnel;
    tunnel.stop().await;
    if let Some(mut saved) = tunnel.saved() {
        saved.on = false;
        tunnel
            .save(&saved)
            .map_err(|_| problem(StatusCode::INTERNAL_SERVER_ERROR, "tunnel_storage"))?;
    }
    Ok(Json(tunnel.status()))
}

/// Stops and forgets the tunnel id and the key. The program itself stays.
async fn forget(State(state): State<AppState>, _: Operator) -> Result<Json<Value>, ApiError> {
    let tunnel = &state.tunnel;
    tunnel.stop().await;
    for name in ["key.dat", "tunnel.json", "client.log", "health.url"] {
        match std::fs::remove_file(tunnel.folder.join(name)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                return Err(problem(StatusCode::INTERNAL_SERVER_ERROR, "tunnel_storage"))
            }
            _ => {}
        }
    }
    tracing::info!("ChatGPT tunnel settings removed");
    Ok(Json(tunnel.status()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tunnel_ids_are_recognised() {
        let id = "0123456789abcdef0123456789abcdef";
        assert!(valid_tunnel_id(&format!("tunnel_{id}")));
        assert!(valid_tunnel_id(&format!("tunnel_us01_{id}")));
        for bad in [
            id.to_owned(),
            format!("tunnel_{}", &id[1..]),
            format!("tunnel_{}", id.to_uppercase()),
            format!("tunnel_abc_{id}"),
            format!("tunnel_{id} --x"),
        ] {
            assert!(!valid_tunnel_id(&bad), "{bad}");
        }
    }

    #[test]
    fn health_reports_become_plain_reasons() {
        let report = |status: &str, http: Option<u64>| json!({ "components": { "control-plane": { "status": status, "details": { "http_status": http } } } });
        assert!(read_health(&report("ok", None)) == (Phase::Connected, None));
        for (http, why) in [
            (Some(401), "key_refused"),
            (Some(403), "not_allowed"),
            (Some(404), "unknown_tunnel"),
            (Some(500), "service"),
            (None, "offline"),
        ] {
            assert!(read_health(&report("degraded", http)) == (Phase::Retrying, Some(why)));
        }
        assert!(read_health(&report("unknown", None)) == (Phase::Starting, None));
        let gone = json!({ "components": { "mcp": { "details": { "startup_probe": { "state": "failed" } } } } });
        assert!(read_health(&gone) == (Phase::Retrying, Some("server_unreachable")));
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn the_key_is_unreadable_on_disk_and_comes_back() {
        let kept = dpapi(true, "sk-secret-für-Test").await.unwrap();
        assert!(!kept.contains("secret"));
        assert_eq!(dpapi(false, &kept).await.unwrap(), "sk-secret-für-Test");
        assert!(dpapi(false, "AAAA").await.is_err());
    }
}
