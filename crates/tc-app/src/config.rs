//! Environment-based configuration (Docker-ready: every setting is an env var,
//! and each secret also accepts a `<NAME>_FILE` variant pointing at a file).

use anyhow::{bail, Context};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::time::Duration;
use tc_http::mail::MailSettings;
use tc_http::{HttpSettings, RateLimits};

pub struct Config {
    pub env: String,
    pub bind: SocketAddr,
    pub database_url: String,
    database_owner_url: Option<String>,
    pub max_connections: u32,
    pub allowed_origins: Vec<String>,
    pub web_dir: Option<PathBuf>,
    pub data_dir: PathBuf,
    pub cookie_secure: bool,
    pub session_idle: Duration,
    pub session_absolute: Duration,
    pub migrate_on_start: bool,
    pub log_json: bool,
    pub log_filter: String,
    pub rate_limits: RateLimits,
    pub attachment_max_mb: u64,
    pub workspace_storage_mb: u64,
    pub automation: tc_http::automation::AutomationSettings,
    pub map_tiles: Option<String>,
    pub mcp: bool,
    pub oauth_hosts: Vec<String>,
    pub tunnel: Option<tc_http::tunnel::Setup>,
    pub personal_ai: tc_http::ai::Setup,
    pub claude: Option<tc_http::ai::ClaudeService>,
    pub backups: tc_http::backups::Setup,
    /// The address in links this server sends or prints.
    pub public_url: String,
}

/// People's own ChatGPT plans (ADR-0041). OpenAI offers this to open-source apps
/// that run on their user's own computer, so that is the only place it works.
fn personal_ai(bind: &SocketAddr, origins: &[String]) -> anyhow::Result<tc_http::ai::Setup> {
    use tc_http::ai::{Service, Setup};
    if !parse("TC_PERSONAL_AI", true)? {
        return Ok(Setup::Off);
    }
    let own = |o: &String| {
        ["http://localhost", "http://127.0.0.1"].iter().any(|h| {
            o.strip_prefix(h)
                .is_some_and(|rest| rest.is_empty() || rest.starts_with(':'))
        })
    };
    if bind.ip() != std::net::Ipv4Addr::LOCALHOST || !origins.iter().all(own) {
        return Ok(Setup::NotLocal);
    }
    Ok(Setup::Local {
        own: format!("http://127.0.0.1:{}", bind.port()),
        service: Box::new(match var("TC_PERSONAL_AI_SERVICE") {
            None => Service::openai(),
            Some(at) => Service::stand_in(&at).context(
                "TC_PERSONAL_AI_SERVICE is only for a stand-in on this computer, like http://127.0.0.1:4010",
            )?,
        }),
    })
}

/// Claude for the organization (ADR-0042). An administrator sets it up in the
/// app; `TC_ORGANIZATION_AI=false` takes even that away. No key is ever read
/// from here.
fn claude() -> anyhow::Result<Option<tc_http::ai::ClaudeService>> {
    use tc_http::ai::ClaudeService;
    if !parse("TC_ORGANIZATION_AI", true)? {
        return Ok(None);
    }
    Ok(Some(match var("TC_CLAUDE_SERVICE") {
        None => ClaudeService::anthropic(),
        Some(at) => ClaudeService::stand_in(&at).context(
            "TC_CLAUDE_SERVICE is only for a stand-in on this computer, like http://127.0.0.1:4011",
        )?,
    }))
}

/// The backup pages work where the scripts are: in the folder Kanban Craft runs in.
fn backups(database_url: &str) -> anyhow::Result<tc_http::backups::Setup> {
    if !parse("TC_BACKUPS", true)? {
        return Ok(tc_http::backups::Setup::Off);
    }
    let home = match var("TC_BACKUP_HOME") {
        Some(p) => PathBuf::from(p),
        None => std::env::current_dir().context("cannot read the current folder")?,
    };
    Ok(tc_http::backups::Setup::find(home, database_url))
}

/// The email server for recovery links. No `TC_SMTP_HOST`, no email.
fn mail() -> anyhow::Result<Option<MailSettings>> {
    let Some(host) = var("TC_SMTP_HOST") else {
        return Ok(None);
    };
    let login = match (var("TC_SMTP_USERNAME"), var("TC_SMTP_PASSWORD")) {
        (Some(u), Some(p)) => Some((u, p)),
        (None, None) => None,
        _ => bail!("TC_SMTP_USERNAME and TC_SMTP_PASSWORD go together: set both or neither"),
    };
    let port = match var("TC_SMTP_PORT") {
        None => None,
        Some(p) => Some(p.parse().context("TC_SMTP_PORT must be a port number")?),
    };
    MailSettings::new(
        &host,
        port,
        &var("TC_SMTP_SECURITY").unwrap_or_else(|| "starttls".into()),
        login,
        &var("TC_MAIL_FROM").context("TC_MAIL_FROM is required when TC_SMTP_HOST is set")?,
    )
    .map(Some)
    .map_err(|e| anyhow::anyhow!(e))
}

fn var(name: &str) -> Option<String> {
    if let Ok(path) = std::env::var(format!("{name}_FILE")) {
        return std::fs::read_to_string(path)
            .ok()
            .map(|s| s.trim().to_string());
    }
    std::env::var(name)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn parse<T: std::str::FromStr>(name: &str, default: T) -> anyhow::Result<T> {
    match var(name) {
        Some(v) => v
            .parse::<T>()
            .map_err(|_| anyhow::anyhow!("{name} has an invalid value")),
        None => Ok(default),
    }
}

impl Config {
    pub fn from_env() -> anyhow::Result<Self> {
        let env = var("TC_ENV").unwrap_or_else(|| "development".into());
        if env != "development" && env != "production" && env != "test" {
            bail!("TC_ENV must be development, production or test");
        }
        let production = env == "production";
        let cookie_secure = parse("TC_COOKIE_SECURE", production)?;
        if production && !cookie_secure && !parse("TC_ALLOW_INSECURE_COOKIES", false)? {
            bail!("production requires TC_COOKIE_SECURE=true (HTTPS); set TC_ALLOW_INSECURE_COOKIES=true only for a trusted network");
        }
        let bind: SocketAddr = parse("TC_BIND", "127.0.0.1:8787".parse().unwrap())?;
        let default_origin = format!("http://localhost:{}", bind.port());
        let allowed_origins = var("TC_ALLOWED_ORIGINS")
            .map(|s| {
                s.split(',')
                    .map(|o| o.trim().trim_end_matches('/').to_string())
                    .filter(|o| !o.is_empty())
                    .collect()
            })
            .unwrap_or_else(|| vec![default_origin]);
        let web_dir = var("TC_WEB_DIR")
            .map(PathBuf::from)
            .filter(|p| p.join("index.html").exists());
        let idle_days: u64 = parse("TC_SESSION_IDLE_DAYS", 14)?;
        let absolute_days: u64 = parse("TC_SESSION_ABSOLUTE_DAYS", 30)?;
        if idle_days == 0 || absolute_days == 0 || idle_days > absolute_days {
            bail!("session lifetimes must satisfy 0 < TC_SESSION_IDLE_DAYS <= TC_SESSION_ABSOLUTE_DAYS");
        }
        let mcp = parse("TC_MCP", true)?;
        // OpenAI's tunnel is for a server on one's own Windows computer; one
        // that others reach has its own address, and isn't theirs to control.
        let tunnel = (cfg!(windows) && mcp && bind.ip().is_loopback()).then(|| {
            let own = allowed_origins.iter().find(|o| {
                [
                    format!("http://localhost:{}", bind.port()),
                    format!("http://{bind}"),
                ]
                .contains(o)
            });
            let base = own.cloned().unwrap_or_else(|| format!("http://{bind}"));
            tc_http::tunnel::Setup {
                mcp_url: format!("{base}/mcp"),
                program: var("TC_TUNNEL_PROGRAM").map(|p| p.split('|').map(Into::into).collect()),
                control_plane: var("TC_TUNNEL_SERVICE"),
            }
        });
        let public_url = var("TC_PUBLIC_URL")
            .map(|u| u.trim_end_matches('/').to_string())
            .or_else(|| allowed_origins.first().cloned())
            .unwrap_or_else(|| format!("http://localhost:{}", bind.port()));
        if !(public_url.starts_with("https://") || public_url.starts_with("http://"))
            || public_url.contains(['#', '?', ' ', '"', '<', '>'])
        {
            bail!("TC_PUBLIC_URL must be this installation's address, like https://kanban.example.com");
        }
        let database_url = var("TC_DATABASE_URL").context("TC_DATABASE_URL is required")?;
        Ok(Self {
            personal_ai: personal_ai(&bind, &allowed_origins)?,
            claude: claude()?,
            backups: backups(&database_url)?,
            bind,
            public_url,
            database_url,
            database_owner_url: var("TC_DATABASE_OWNER_URL"),
            max_connections: parse("TC_DATABASE_MAX_CONNECTIONS", 20)?,
            allowed_origins,
            web_dir,
            data_dir: PathBuf::from(var("TC_DATA_DIR").unwrap_or_else(|| ".data/app".into())),
            cookie_secure,
            session_idle: Duration::from_secs(idle_days * 86_400),
            session_absolute: Duration::from_secs(absolute_days * 86_400),
            migrate_on_start: parse("TC_MIGRATE_ON_START", true)?,
            log_json: var("TC_LOG_FORMAT")
                .map(|f| f != "pretty")
                .unwrap_or(production),
            log_filter: var("TC_LOG").unwrap_or_else(|| "info,sqlx=warn".into()),
            rate_limits: RateLimits {
                signin_per_minute_ip: parse("TC_RATE_SIGNIN_PER_MINUTE_IP", 10)?,
                signin_per_minute_account: parse("TC_RATE_SIGNIN_PER_MINUTE_ACCOUNT", 5)?,
                register_per_hour_ip: parse("TC_RATE_REGISTER_PER_HOUR_IP", 10)?,
                reset_per_hour_ip: parse("TC_RATE_RESET_PER_HOUR_IP", 20)?,
                reset_per_hour_account: parse("TC_RATE_RESET_PER_HOUR_ACCOUNT", 5)?,
            },
            attachment_max_mb: parse("TC_ATTACHMENT_MAX_MB", 25)?,
            workspace_storage_mb: parse("TC_WORKSPACE_STORAGE_MB", 2048)?,
            automation: tc_http::automation::AutomationSettings {
                worker: parse("TC_AUTOMATION_WORKER", true)?,
                poll: Duration::from_secs(
                    parse::<u64>("TC_AUTOMATION_POLL_SECONDS", 5)?.clamp(1, 300),
                ),
                limits: tc_store::automation::Limits {
                    max_cards: parse::<usize>("TC_AUTOMATION_MAX_CARDS", 200)?.clamp(1, 2000),
                    runs_per_hour: parse::<i64>("TC_AUTOMATION_RUNS_PER_HOUR", 500)?
                        .clamp(1, 100_000),
                },
            },
            map_tiles: var("TC_MAP_TILES"),
            mcp,
            tunnel,
            oauth_hosts: var("TC_OAUTH_HOSTS")
                .unwrap_or_else(|| "chatgpt.com".into())
                .split(',')
                .map(|h| h.trim().to_ascii_lowercase())
                .filter(|h| !h.is_empty())
                .collect(),
            env,
        })
    }

    pub fn database_owner_url(&self) -> anyhow::Result<String> {
        self.database_owner_url
            .clone()
            .context("TC_DATABASE_OWNER_URL is required to run migrations")
    }

    pub fn http_settings(&self) -> anyhow::Result<HttpSettings> {
        Ok(HttpSettings {
            cookie_secure: self.cookie_secure,
            session_idle: self.session_idle,
            session_absolute: self.session_absolute,
            allowed_origins: self.allowed_origins.clone(),
            rate_limits: self.rate_limits.clone(),
            web_dir: self.web_dir.clone(),
            data_dir: self.data_dir.clone(),
            attachment_max_bytes: self.attachment_max_mb.clamp(1, 1024) * 1024 * 1024,
            workspace_storage_bytes: self.workspace_storage_mb.max(1) * 1024 * 1024,
            export_keep: tc_http::exports::DEFAULT_KEEP,
            automation: self.automation.clone(),
            map_tiles: self.map_tiles.clone(),
            mcp: self.mcp,
            oauth_hosts: self.oauth_hosts.clone(),
            tunnel: self.tunnel.clone(),
            backups: self.backups.clone(),
            personal_ai: self.personal_ai.clone(),
            claude: self.claude.clone(),
            mail: mail()?,
            public_url: self.public_url.clone(),
        })
    }
}
