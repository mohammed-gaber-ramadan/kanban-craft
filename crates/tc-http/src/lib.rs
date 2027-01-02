//! Kanban Craft HTTP layer (Axum).
//!
//! Request path: security headers → tracing → CSRF guard (state-changing API
//! requests) → session extractor → workspace context (membership checked in
//! `tc-store`) → handler.

pub mod account;
pub mod ai;
mod approvals;
pub mod auth;
pub mod automation;
pub mod backups;
mod board_filter;
mod boards;
mod card_imports;
mod cards;
mod collab;
mod error;
pub mod exports;
mod extensions;
mod fields;
pub mod handoffs;
mod health;
pub mod imports;
pub mod mail;
pub mod mcp;
mod members;
mod oauth;
mod overview;
mod productivity;
mod rate_limit;
pub mod realtime;
pub mod retention;
mod security;
mod session;
mod templates;
mod tokens;
pub mod tunnel;
mod workspaces;

use axum::extract::DefaultBodyLimit;
use axum::routing::{delete, get, patch, post, put};
use axum::Router;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tc_store::Db;
use tower_http::compression::predicate::{DefaultPredicate, NotForContentType, Predicate};
use tower_http::compression::CompressionLayer;
use tower_http::services::{ServeDir, ServeFile};
use tower_http::trace::TraceLayer;

pub use error::ApiError;
pub use rate_limit::RateLimiter;

#[derive(Clone, Debug)]
pub struct RateLimits {
    pub signin_per_minute_ip: u32,
    pub signin_per_minute_account: u32,
    pub register_per_hour_ip: u32,
    /// Asking for a recovery link.
    pub reset_per_hour_ip: u32,
    pub reset_per_hour_account: u32,
}

impl Default for RateLimits {
    fn default() -> Self {
        Self {
            signin_per_minute_ip: 10,
            signin_per_minute_account: 5,
            register_per_hour_ip: 10,
            reset_per_hour_ip: 20,
            reset_per_hour_account: 5,
        }
    }
}

#[derive(Clone, Debug)]
pub struct HttpSettings {
    /// Secure (HTTPS-only, `__Host-` prefixed) session cookie.
    pub cookie_secure: bool,
    pub session_idle: Duration,
    pub session_absolute: Duration,
    /// Origins allowed to send state-changing requests, e.g. `http://localhost:8787`.
    pub allowed_origins: Vec<String>,
    pub rate_limits: RateLimits,
    /// Folder with the built web app; `None` serves the API only.
    pub web_dir: Option<PathBuf>,
    /// Data folder: uploaded attachments live in `<data_dir>/attachments/`.
    pub data_dir: PathBuf,
    /// Largest single uploaded file.
    pub attachment_max_bytes: u64,
    /// Total uploaded bytes allowed per workspace.
    pub workspace_storage_bytes: u64,
    /// How long a finished workspace export waits to be downloaded.
    pub export_keep: Duration,
    /// The automation scheduler and its limits.
    pub automation: automation::AutomationSettings,
    /// The MCP endpoint for AI clients (`/mcp`), opened with access tokens.
    pub mcp: bool,
    /// Hosts whose web apps may connect with OAuth, besides programs on the
    /// person's own computer.
    pub oauth_hosts: Vec<String>,
    /// OpenAI's tunnel, where this server can run it (`None`: not here).
    pub tunnel: Option<tunnel::Setup>,
    /// People's own AI plans for Crafty, where that is possible.
    pub personal_ai: ai::Setup,
    /// The backup scripts of this installation, for its administrators.
    pub backups: backups::Setup,
    /// Where Claude is, for administrators who set it up; `None`: nobody can.
    pub claude: Option<ai::ClaudeService>,
    /// Map image tiles (`https://…/{z}/{x}/{y}.png`), chosen by the administrator;
    /// `None` keeps the map view offline (no outside requests).
    pub map_tiles: Option<String>,
    /// The mail server for recovery links; `None` sends no email at all.
    pub mail: Option<mail::MailSettings>,
    /// This installation's address, for links in emails (`https://kanban.example`).
    pub public_url: String,
}

impl Default for HttpSettings {
    fn default() -> Self {
        Self {
            cookie_secure: false,
            session_idle: Duration::from_secs(14 * 24 * 3600),
            session_absolute: Duration::from_secs(30 * 24 * 3600),
            allowed_origins: vec!["http://localhost:8787".into()],
            rate_limits: RateLimits::default(),
            web_dir: None,
            data_dir: std::env::temp_dir().join("kanban-craft-data"),
            attachment_max_bytes: 25 * 1024 * 1024,
            workspace_storage_bytes: 2 * 1024 * 1024 * 1024,
            export_keep: exports::DEFAULT_KEEP,
            automation: automation::AutomationSettings::default(),
            mcp: true,
            oauth_hosts: vec!["chatgpt.com".into()],
            tunnel: None,
            personal_ai: ai::Setup::Off,
            backups: backups::Setup::Off,
            claude: None,
            map_tiles: None,
            mail: None,
            public_url: "http://localhost:8787".into(),
        }
    }
}

#[derive(Clone)]
pub struct AppState {
    pub db: Db,
    pub settings: Arc<HttpSettings>,
    pub limiter: Arc<RateLimiter>,
    /// Real-time event hub (WebSocket subscribers).
    pub hub: Arc<realtime::Hub>,
    /// The program that connects ChatGPT to a server on one's own computer.
    pub tunnel: Arc<tunnel::Tunnel>,
    /// Workspace exports being made, and finished files.
    pub exports: Arc<exports::Exports>,
    /// Files being checked and taken over as new workspaces.
    pub imports: Arc<imports::Imports>,
    /// Imports people's assistants prepared for them.
    pub handoffs: Arc<handoffs::Handoffs>,
    /// Crafty and people's own AI connections.
    pub ai: Arc<ai::Ai>,
    /// The backup being made, checked or loaded, and the automatic ones.
    pub backups: Arc<backups::Backups>,
}

impl AppState {
    pub fn new(db: Db, settings: HttpSettings) -> Self {
        let tunnel = tunnel::Tunnel::new(settings.tunnel.clone(), &settings.data_dir);
        Self {
            db,
            tunnel: Arc::new(tunnel),
            exports: Arc::new(exports::Exports::new(&settings.data_dir)),
            imports: Arc::new(imports::Imports::new(&settings.data_dir)),
            handoffs: Arc::default(),
            backups: Arc::new(backups::Backups::new(&settings.backups)),
            ai: Arc::new(ai::Ai::new(
                &settings.personal_ai,
                settings.claude.as_ref(),
                &settings.data_dir,
            )),
            settings: Arc::new(settings),
            limiter: Arc::new(RateLimiter::default()),
            hub: Arc::new(realtime::Hub::default()),
        }
    }

    /// Some of this person's sessions may have ended: what was open in them closes.
    pub(crate) fn sessions_changed(&self, user: uuid::Uuid) {
        self.hub.check_sessions(user);
        let state = self.clone();
        tokio::spawn(async move { state.ai.check_sessions(&state.db, user).await });
    }
}

pub fn router(state: AppState) -> Router {
    let api = Router::new()
        .route("/instance", get(auth::instance))
        .route("/auth/register", post(auth::register))
        .route("/auth/sign-in", post(auth::sign_in))
        .route("/auth/sign-out", post(auth::sign_out))
        .route("/auth/password-reset", post(account::request_reset))
        .route("/auth/password-reset/check", post(account::check_reset))
        .route(
            "/auth/password-reset/complete",
            post(account::complete_reset),
        )
        .route("/me", get(auth::me))
        // My account
        .route(
            "/me/profile",
            get(account::profile).put(account::update_profile),
        )
        .route("/me/password", post(account::change_password))
        .route("/me/sessions", get(account::sessions))
        .route("/me/sessions/end", post(account::end_sessions))
        .route("/me/sessions/{session}", delete(account::end_session))
        .route("/me/security-events", get(account::my_events))
        .route(
            "/me/deletion",
            get(account::assess).post(account::delete_account),
        )
        // Access tokens for AI clients (MCP).
        .route("/me/tokens", get(tokens::list).post(tokens::create))
        .route("/me/tokens/{token}/revoke", post(tokens::revoke))
        // What AI clients ask the person to approve or to import.
        .route("/me/approvals", get(approvals::list))
        .route("/me/approvals/{approval}", get(approvals::show))
        .route("/me/approvals/{approval}/approve", post(approvals::approve))
        .route("/me/approvals/{approval}/decline", post(approvals::decline))
        .route(
            "/me/handoffs/{handoff}",
            get(handoffs::show).delete(handoffs::decline),
        )
        .route("/me/handoffs/{handoff}/file", get(handoffs::file))
        .route("/me/handoffs/{handoff}/import", put(handoffs::attach))
        // Approving a client that signs in with OAuth (ChatGPT).
        .route("/oauth/review", post(oauth::review))
        .route("/oauth/decision", post(oauth::decide))
        .nest("/chatgpt/tunnel", tunnel::router())
        // Work across boards, and Crafty for it (read only)
        .route("/me/overview", post(overview::show))
        .route("/me/agent/look", post(ai::look_across))
        .route("/me/agent/ask", post(ai::ask_across))
        // A person's own AI plan, and Crafty that uses it
        .nest("/me/ai", ai::router())
        .route("/admin/personal-ai", put(ai::set_allowed))
        .nest("/admin/ai-providers", ai::organization::router())
        .route("/workspaces/{ws}/boards/{board}/agent", get(ai::preview))
        .route("/workspaces/{ws}/boards/{board}/agent/ask", post(ai::ask))
        .route(
            "/workspaces/{ws}/boards/{board}/agent/actions/{action}",
            post(ai::act),
        )
        .route("/admin/registration", put(auth::set_registration))
        .route(
            "/admin/installation",
            get(account::show_installation).put(account::update_installation),
        )
        .route("/admin/security-events", get(account::all_events))
        .nest("/admin/backups", backups::router())
        .route("/admin/retention", get(backups::retention_overview))
        // Workspaces
        .route(
            "/workspaces",
            get(workspaces::list).post(workspaces::create),
        )
        .route(
            "/workspaces/{ws}",
            get(workspaces::detail).patch(workspaces::update),
        )
        .route("/workspaces/{ws}/archive", post(workspaces::archive))
        .route("/workspaces/{ws}/restore", post(workspaces::restore))
        // Deleting old archived items and activity
        .route(
            "/workspaces/{ws}/retention",
            get(retention::show).put(retention::update),
        )
        .route(
            "/workspaces/{ws}/retention/preview",
            post(retention::preview),
        )
        // A copy of a workspace's data
        .route(
            "/workspaces/{ws}/exports",
            get(exports::list).post(exports::start),
        )
        .route("/workspaces/{ws}/exports/{export}", delete(exports::remove))
        .route(
            "/workspaces/{ws}/exports/{export}/file",
            get(exports::download),
        )
        // Cards from a CSV file
        .route(
            "/workspaces/{ws}/boards/{board}/card-imports",
            post(card_imports::add).layer(DefaultBodyLimit::max(card_imports::MAX_BYTES)),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/card-imports/check",
            post(card_imports::check).layer(DefaultBodyLimit::max(card_imports::MAX_BYTES)),
        )
        // An exported workspace, taken over as a new one
        .route(
            "/workspace-imports",
            get(imports::list).post(imports::upload),
        )
        .route(
            "/workspace-imports/{import}",
            get(imports::show).delete(imports::remove),
        )
        .route("/workspace-imports/{import}/start", post(imports::start))
        .route("/workspaces/{ws}/import", get(imports::record))
        // Members, invitations, ownership
        .route("/workspaces/{ws}/members", get(members::list))
        .route(
            "/workspaces/{ws}/members/{user}",
            patch(members::change_role).delete(members::remove),
        )
        .route(
            "/workspaces/{ws}/transfer-ownership",
            post(members::transfer_ownership),
        )
        .route("/workspaces/{ws}/invitations", post(members::invite))
        .route(
            "/workspaces/{ws}/invitations/{invitation}/revoke",
            post(members::revoke),
        )
        .route("/invitations/preview", post(members::preview))
        .route("/invitations/accept", post(members::accept))
        // Boards
        .route(
            "/workspaces/{ws}/boards",
            get(boards::list).post(boards::create),
        )
        .route(
            "/workspaces/{ws}/boards/{board}",
            get(boards::detail)
                .patch(boards::update)
                .delete(boards::delete),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/archive",
            post(boards::archive),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/restore",
            post(boards::restore),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/favorite",
            put(boards::favorite).delete(boards::unfavorite),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/copy",
            post(templates::copy_board),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/archived",
            get(boards::archived_items),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/members",
            get(members::board_members),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/members/{user}",
            put(members::set_board_member).delete(members::remove_board_member),
        )
        // Lists
        .route(
            "/workspaces/{ws}/boards/{board}/lists",
            post(boards::create_list),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/lists/{list}",
            patch(boards::rename_list),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/lists/{list}/move",
            post(boards::move_list),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/lists/{list}/archive",
            post(boards::archive_list),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/lists/{list}/restore",
            post(boards::restore_list),
        )
        // Cards
        .route(
            "/workspaces/{ws}/boards/{board}/lists/{list}/cards",
            post(cards::create),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}",
            get(collab::card_detail).patch(cards::update),
        )
        // Card essentials
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/assignees/{user}",
            put(collab::assign).delete(collab::unassign),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/labels",
            post(collab::create_label),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/labels/{label}",
            patch(collab::update_label).delete(collab::delete_label),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/labels/{label}",
            put(collab::add_card_label).delete(collab::remove_card_label),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/dates",
            put(collab::set_dates),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/checklists",
            post(collab::add_checklist),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/checklists/{checklist}",
            patch(collab::rename_checklist).delete(collab::delete_checklist),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/checklists/{checklist}/items",
            post(collab::add_item),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/checklist-items/{item}",
            patch(collab::update_item).delete(collab::delete_item),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/checklist-items/{item}/card",
            post(collab::item_to_card),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/attachments",
            post(collab::add_link),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/attachments/upload",
            post(collab::upload).layer(DefaultBodyLimit::max(
                usize::try_from(state.settings.attachment_max_bytes).unwrap_or(usize::MAX),
            )),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/attachments/{attachment}",
            delete(collab::delete_attachment),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/attachments/{attachment}/file",
            get(collab::download),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/comments",
            post(collab::add_comment),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/comments/{comment}",
            patch(collab::edit_comment).delete(collab::delete_comment),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/watch",
            put(collab::watch).delete(collab::unwatch),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/lists/{list}/watch",
            put(collab::watch_list).delete(collab::unwatch_list),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/lists/{list}/pin",
            put(collab::pin_list).delete(collab::unpin_list),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/lists/{list}/copy",
            post(collab::copy_list),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/lists/{list}/transfer",
            post(collab::transfer_list),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/lists/{list}/move-cards",
            post(collab::move_all_cards),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/lists/{list}/sort",
            post(collab::sort_list),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/lists/{list}/archive-cards",
            post(collab::archive_cards),
        )
        .route(
            "/workspaces/{ws}/cards/{card}/locate",
            get(collab::locate_card),
        )
        .route(
            "/workspaces/{ws}/cards/{card}/preview",
            get(fields::card_preview),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/dependencies",
            get(fields::board_dependencies),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/links",
            post(fields::add_link),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/links/{other}",
            delete(fields::remove_link),
        )
        // Phase 1E: search, personal views, board history, saved filters,
        // priority and bulk changes.
        .route("/search", get(productivity::search))
        .route("/my-work", get(productivity::my_work))
        .route("/dashboard", get(productivity::dashboard))
        .route("/workspaces/{ws}/cards", get(productivity::find_cards))
        .route(
            "/workspaces/{ws}/checklist-items",
            get(productivity::items_due),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/search",
            get(productivity::board_search),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/activity",
            get(productivity::board_activity),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/filters",
            get(productivity::list_filters).post(productivity::create_filter),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/filters/{filter}",
            patch(productivity::update_filter).delete(productivity::delete_filter),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/bulk",
            post(productivity::bulk),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/priority",
            put(productivity::set_priority),
        )
        // v0.3.0: custom fields, card extras, extensions, templates, branding
        // and automation.
        .route(
            "/workspaces/{ws}/boards/{board}/fields",
            get(fields::list).post(fields::create),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/fields-order",
            put(fields::reorder),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/fields/{field}",
            patch(fields::update).delete(fields::delete),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/fields/{field}",
            put(fields::set_value),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/more",
            get(fields::card_more),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/location",
            put(fields::set_location).delete(fields::clear_location),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/estimate",
            put(fields::set_estimate),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/time",
            post(fields::add_time),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/time/{entry}",
            delete(fields::delete_time),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/blockers/{blocker}",
            put(fields::add_blocker).delete(fields::remove_blocker),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/vote",
            put(fields::add_vote).delete(fields::remove_vote),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/recurrence",
            put(fields::set_recurrence),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/lists/{list}/wip",
            put(fields::set_wip),
        )
        .route("/extensions", get(extensions::catalogue))
        .route(
            "/workspaces/{ws}/extensions",
            get(extensions::workspace_list),
        )
        .route(
            "/workspaces/{ws}/extensions/{ext}",
            put(extensions::workspace_set),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/extensions",
            get(extensions::board_list),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/extensions/{ext}",
            patch(extensions::board_set),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/calendar.ics",
            get(extensions::calendar_file),
        )
        .route("/workspaces/{ws}/theme", put(extensions::set_theme))
        .route(
            "/workspaces/{ws}/logo",
            get(extensions::logo)
                .put(extensions::set_logo)
                .delete(extensions::delete_logo)
                .layer(DefaultBodyLimit::max(tc_store::branding::LOGO_MAX_BYTES)),
        )
        .route(
            "/workspaces/{ws}/templates",
            get(templates::list).post(templates::create),
        )
        .route(
            "/workspaces/{ws}/templates/{template}",
            patch(templates::update).delete(templates::delete),
        )
        .route(
            "/workspaces/{ws}/templates/{template}/duplicate",
            post(templates::duplicate),
        )
        .route(
            "/workspaces/{ws}/templates/{template}/use",
            post(templates::use_template),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/automations",
            get(automation::list).post(automation::create),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/automation-runs",
            get(automation::runs),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/automation-suggestions",
            get(automation::suggestions),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/automations/{automation}",
            put(automation::update).delete(automation::delete),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/automations/{automation}/enabled",
            put(automation::set_enabled),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/automations/{automation}/duplicate",
            post(automation::duplicate),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/automations/{automation}/run",
            post(automation::run_now),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/automations/{automation}/test",
            post(automation::test),
        )
        .route("/notifications", get(collab::notifications))
        .route("/notifications/read", post(collab::mark_read))
        .route(
            "/notifications/preferences",
            put(collab::set_notice_preferences),
        )
        .route("/ws", get(realtime::connect))
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/move",
            post(cards::move_card),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/transfer",
            post(collab::transfer_card),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/duplicate",
            post(cards::duplicate),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/archive",
            post(cards::archive),
        )
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/restore",
            post(cards::restore),
        )
        .fallback(error::api_not_found)
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            realtime::publish_writes,
        ))
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            security::csrf_guard,
        ))
        .layer(axum::middleware::from_fn(security::no_store))
        .layer(DefaultBodyLimit::max(256 * 1024));

    let mut app = Router::new();
    if state.settings.mcp {
        app = app.route("/mcp/uploads/{handoff}", post(handoffs::upload));
    }
    let app = app
        .route("/healthz", get(health::healthz))
        .route("/readyz", get(health::readyz))
        .route(ai::CALLBACK, get(ai::callback))
        .nest("/api", api.clone())
        .merge(oauth::router(&state))
        .with_state(state.clone());
    // The same API, called from inside: by connected assistants, and for what a
    // person confirms in Crafty.
    let inside = api.with_state(state.clone());
    let mut app = app
        .layer(axum::Extension(ai::Inside(inside.clone())))
        .merge(mcp::router(state.clone(), inside));

    if let Some(dir) = &state.settings.web_dir {
        let index = dir.join("index.html");
        app = app.fallback_service(ServeDir::new(dir).fallback(ServeFile::new(index)));
    }

    app.layer(axum::middleware::from_fn_with_state(
        state.clone(),
        security::security_headers,
    ))
    .layer(
        CompressionLayer::new().br(true).gzip(true).compress_when(
            DefaultPredicate::new()
                .and(NotForContentType::const_new("application/zip"))
                // Read while it is written: nothing may hold it back.
                .and(NotForContentType::const_new("application/x-ndjson")),
        ),
    )
    .layer(TraceLayer::new_for_http().make_span_with(security::make_span))
}
