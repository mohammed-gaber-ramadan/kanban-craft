//! Retention (FR-PRV-03, ADR-0035): the settings page of a workspace, the job
//! that deletes in small pieces, and cleaning up the files of what is gone.

use crate::auth::{note, ClientInfo};
use crate::collab::attachment_path;
use crate::session::AtBrowser;
use crate::{ApiError, AppState};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::path::Path as FilePath;
use std::time::{Duration, Instant};
use tc_core::validation::{days_within, ACTIVITY_DAYS, ARCHIVED_DAYS};
use tc_store::security::NewEvent;
use tc_store::{StoreError, WorkspaceTx};
use uuid::Uuid;

/// Cards in one piece of work (activity entries: five times as many).
const PIECE: i32 = 200;
/// A run stops after this and goes on in the next one, so automations, which
/// share the queue, are never kept waiting long.
const RUN_FOR: Duration = Duration::from_secs(20);

fn require_manager(ws: &WorkspaceTx) -> Result<(), ApiError> {
    if ws.role.is_manager() {
        Ok(())
    } else {
        Err(ApiError::forbidden())
    }
}

#[derive(Deserialize)]
pub struct PolicyBody {
    /// `null` keeps everything.
    archived_days: Option<i32>,
    activity_days: Option<i32>,
    /// The person saw what will be deleted and agreed. Needed whenever
    /// anything is to be deleted at all.
    #[serde(default)]
    confirmed: bool,
}

impl PolicyBody {
    fn checked(&self) -> Result<(Option<i32>, Option<i32>), ApiError> {
        Ok((
            self.archived_days
                .map(|d| days_within("archived_days", d, ARCHIVED_DAYS))
                .transpose()?,
            self.activity_days
                .map(|d| days_within("activity_days", d, ACTIVITY_DAYS))
                .transpose()?,
        ))
    }
}

pub async fn show(
    State(state): State<AppState>,
    AtBrowser { user, .. }: AtBrowser,
    Path(ws_id): Path<Uuid>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_manager(&ws)?;
    let policy = ws.retention().await?;
    let runs = ws.retention_runs(5).await?;
    let archived = ws.archived;
    ws.commit().await?;
    Ok(Json(json!({
        "policy": policy,
        "runs": runs,
        "paused": archived,
        "limits": {
            "archived_days": [ARCHIVED_DAYS.start(), ARCHIVED_DAYS.end()],
            "activity_days": [ACTIVITY_DAYS.start(), ACTIVITY_DAYS.end()],
        },
    }))
    .into_response())
}

/// What a choice would delete if it ran now. Changes nothing.
pub async fn preview(
    State(state): State<AppState>,
    AtBrowser { user, .. }: AtBrowser,
    Path(ws_id): Path<Uuid>,
    Json(body): Json<PolicyBody>,
) -> Result<Response, ApiError> {
    let (archived, activity) = body.checked()?;
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_manager(&ws)?;
    let preview = ws.retention_preview(archived, activity).await?;
    ws.commit().await?;
    Ok(Json(json!({ "preview": preview })).into_response())
}

pub async fn update(
    State(state): State<AppState>,
    AtBrowser { user, .. }: AtBrowser,
    client: ClientInfo,
    Path(ws_id): Path<Uuid>,
    Json(body): Json<PolicyBody>,
) -> Result<Response, ApiError> {
    let (archived, activity) = body.checked()?;
    if (archived.is_some() || activity.is_some()) && !body.confirmed {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "not_confirmed",
        ));
    }
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_manager(&ws)?;
    let before = ws.retention().await?;
    let policy = ws.set_retention(archived, activity).await?;
    ws.commit().await?;
    if (before.archived_days, before.activity_days) != (archived, activity) {
        tracing::info!(workspace_id = %ws_id, actor = %user.id, "retention changed");
        note(
            &state,
            NewEvent::own("retention_changed", user.id)
                .within(ws_id)
                .from_device(client.device())
                .with(json!({ "archived_days": archived, "activity_days": activity })),
        )
        .await;
    }
    Ok(Json(json!({ "policy": policy })).into_response())
}

/// One run for one workspace, from the job queue. Every piece is its own
/// transaction and asks again what is old enough, so stopping halfway, running
/// twice or changing the settings meanwhile does no harm.
pub(crate) async fn run(state: &AppState, ws_id: Uuid) -> Result<(), StoreError> {
    let run = state.db.begin_retention(ws_id).await?;
    let started = Instant::now();
    let mut removed = 0;
    let result = loop {
        match state.db.step_retention(run, PIECE).await {
            Ok(0) => break Ok(false),
            Ok(n) => {
                removed += n;
                if started.elapsed() > RUN_FOR {
                    break Ok(true);
                }
                // Room for whoever is working on a board.
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            Err(e) => break Err(e),
        }
    };
    match &result {
        Ok(more) => {
            state.db.end_retention(run, None, *more).await?;
            tracing::info!(workspace_id = %ws_id, removed, more, "retention run finished");
        }
        Err(_) => {
            state
                .db
                .end_retention(run, Some("database_error"), false)
                .await?
        }
    }
    if removed > 0 {
        remove_files(state).await;
        // Open archives and activity lists reload.
        state.hub.access(ws_id, None);
    }
    result.map(|_| ())
}

/// The attached files there should be, compared with those on disk.
pub struct FileCheck {
    pub expected: usize,
    /// `<workspace>/<file>` below the attachments folder.
    pub missing: Vec<String>,
    pub changed: Vec<String>,
}

pub async fn check_files(db: &tc_store::Db, data_dir: &FilePath) -> Result<FileCheck, StoreError> {
    let rows = db.attachment_files().await?;
    let mut out = FileCheck {
        expected: rows.len(),
        missing: Vec::new(),
        changed: Vec::new(),
    };
    for f in rows {
        let name = format!("{}/{}", f.workspace_id, f.attachment_id);
        let path = data_dir.join("attachments").join(&name);
        let read = tokio::task::spawn_blocking(move || -> std::io::Result<(u64, String)> {
            let mut hash = Sha256::new();
            let size = std::io::copy(&mut std::fs::File::open(path)?, &mut hash)?;
            Ok((size, hex(&hash.finalize())))
        })
        .await;
        match read {
            Ok(Ok((size, sha256))) => {
                let same_size = f.size_bytes.is_none_or(|s| s as u64 == size);
                if !same_size || f.sha256.is_some_and(|s| s != sha256) {
                    out.changed.push(name);
                }
            }
            _ => out.missing.push(name),
        }
    }
    Ok(out)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Removes the files of attachments that no longer exist. A file that can't be
/// removed now stays noted and is tried again.
pub async fn remove_files(state: &AppState) {
    loop {
        let rows = match state.db.removed_files(500).await {
            Ok(rows) => rows,
            Err(e) => {
                tracing::warn!(error = %e, "could not list files to clean up");
                return;
            }
        };
        let mut done = Vec::with_capacity(rows.len());
        for (id, ws) in &rows {
            match tokio::fs::remove_file(attachment_path(state, *ws, *id)).await {
                Ok(()) => done.push(*id),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => done.push(*id),
                Err(e) => tracing::warn!(attachment = %id, error = %e, "file not removed yet"),
            }
        }
        if done.is_empty() {
            return;
        }
        if let Err(e) = state.db.forget_removed_files(&done).await {
            tracing::warn!(error = %e, "could not note cleaned-up files");
            return;
        }
        if done.len() < rows.len() || rows.len() < 500 {
            return;
        }
    }
}
