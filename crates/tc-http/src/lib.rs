//! Kanban Craft HTTP layer (Axum).
//!
//! Request path: security headers → tracing → CSRF guard (state-changing API
//! requests) → session extractor → workspace context (membership checked in
//! `tc-store`) → handler.

pub mod auth;
mod boards;
mod cards;
mod collab;
mod error;
mod health;
mod members;
mod rate_limit;
pub mod realtime;
mod security;
mod session;
mod workspaces;

use axum::extract::DefaultBodyLimit;
use axum::routing::{delete, get, patch, post, put};
use axum::Router;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tc_store::Db;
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
}

impl Default for RateLimits {
    fn default() -> Self {
        Self {
            signin_per_minute_ip: 10,
            signin_per_minute_account: 5,
            register_per_hour_ip: 10,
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
}

impl AppState {
    pub fn new(db: Db, settings: HttpSettings) -> Self {
        Self {
            db,
            settings: Arc::new(settings),
            limiter: Arc::new(RateLimiter::default()),
            hub: Arc::new(realtime::Hub::default()),
        }
    }
}

pub fn router(state: AppState) -> Router {
    let api = Router::new()
        .route("/instance", get(auth::instance))
        .route("/auth/register", post(auth::register))
        .route("/auth/sign-in", post(auth::sign_in))
        .route("/auth/sign-out", post(auth::sign_out))
        .route("/me", get(auth::me))
        .route("/admin/registration", put(auth::set_registration))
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
        .route("/notifications", get(collab::notifications))
        .route("/notifications/read", post(collab::mark_read))
        .route("/ws", get(realtime::connect))
        .route(
            "/workspaces/{ws}/boards/{board}/cards/{card}/move",
            post(cards::move_card),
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

    let mut app = Router::new()
        .route("/healthz", get(health::healthz))
        .route("/readyz", get(health::readyz))
        .nest("/api", api)
        .with_state(state.clone());

    if let Some(dir) = &state.settings.web_dir {
        let index = dir.join("index.html");
        app = app.fallback_service(ServeDir::new(dir).fallback(ServeFile::new(index)));
    }

    app.layer(axum::middleware::from_fn_with_state(
        state.clone(),
        security::security_headers,
    ))
    .layer(CompressionLayer::new().br(true).gzip(true))
    .layer(TraceLayer::new_for_http().make_span_with(security::make_span))
}
