//! v0.3.0: automations over HTTP, and the server's scheduler.
//!
//! * Builder endpoints: list, create, edit, duplicate, turn on/off, delete,
//!   test (a dry run that is rolled back), run now and press a button, run
//!   history, suggestions. Managing automations needs board edit rights.
//! * The scheduler ([`spawn_worker`], [`tick`]) runs inside the server: it
//!   queues scheduled and due-date runs (once per slot, thanks to unique job
//!   keys), then works the durable job queue in PostgreSQL. Each run opens a
//!   workspace transaction *as the person the automation runs as* and checks
//!   their board rights again; if they lost them, the automation is switched
//!   off and the reason recorded. Failed runs are retried with back-off up to
//!   the job's limit; refusals are not retried.

use crate::boards::require_board;
use crate::session::AuthUser;
use crate::{ApiError, AppState};
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Duration;
use tc_core::permissions::BoardAction;
use tc_store::automation::{AutomationInput, Limits, RunOutcome, RunRequest};
use tc_store::StoreError;
use time::OffsetDateTime;
use uuid::Uuid;

/// Scheduler settings.
#[derive(Clone, Debug)]
pub struct AutomationSettings {
    /// Run the scheduler in this process.
    pub worker: bool,
    pub poll: Duration,
    pub limits: Limits,
}

impl Default for AutomationSettings {
    fn default() -> Self {
        Self {
            worker: true,
            poll: Duration::from_secs(5),
            limits: Limits::default(),
        }
    }
}

type Ids3 = (Uuid, Uuid, Uuid);

fn limits(state: &AppState) -> Limits {
    state.settings.automation.limits
}

// --------------------------------------------------------------- builder

pub async fn list(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id)): Path<(Uuid, Uuid)>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    let board = require_board(&mut ws, board_id, BoardAction::View).await?;
    let automations = ws.automations(board_id).await?;
    let can_edit = crate::boards::board_allows(&ws, &board, BoardAction::Edit);
    ws.commit().await?;
    Ok(Json(json!({ "automations": automations, "can_edit": can_edit })).into_response())
}

pub async fn create(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id)): Path<(Uuid, Uuid)>,
    Json(input): Json<AutomationInput>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::Edit).await?;
    let a = ws.save_automation(board_id, None, &input).await?;
    ws.commit().await?;
    Ok((StatusCode::CREATED, Json(json!({ "automation": a }))).into_response())
}

#[derive(Deserialize)]
pub struct UpdateBody {
    #[serde(flatten)]
    input: AutomationInput,
    /// Refused when the rule isn't at this version any more.
    #[serde(default)]
    expected_version: Option<i32>,
}

pub async fn update(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, id)): Path<Ids3>,
    Json(body): Json<UpdateBody>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::Edit).await?;
    ws.expect_automation(board_id, id, body.expected_version)
        .await?;
    let a = ws.save_automation(board_id, Some(id), &body.input).await?;
    ws.commit().await?;
    Ok(Json(json!({ "automation": a })).into_response())
}

pub async fn delete(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, id)): Path<Ids3>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::Edit).await?;
    ws.delete_automation(board_id, id).await?;
    ws.commit().await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

pub async fn duplicate(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, id)): Path<Ids3>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::Edit).await?;
    let a = ws.duplicate_automation(board_id, id).await?;
    ws.commit().await?;
    Ok((StatusCode::CREATED, Json(json!({ "automation": a }))).into_response())
}

#[derive(Deserialize)]
pub struct EnabledBody {
    enabled: bool,
    /// Refused when the rule isn't at this version any more.
    #[serde(default)]
    expected_version: Option<i32>,
}

pub async fn set_enabled(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, id)): Path<Ids3>,
    Json(body): Json<EnabledBody>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::Edit).await?;
    ws.expect_automation(board_id, id, body.expected_version)
        .await?;
    let a = ws
        .set_automation_enabled(board_id, id, body.enabled)
        .await?;
    ws.commit().await?;
    Ok(Json(json!({ "automation": a })).into_response())
}

#[derive(Deserialize, Default)]
pub struct RunBody {
    #[serde(default)]
    card_id: Option<Uuid>,
}

/// Runs an automation now as the caller: a button press, or "run now".
pub async fn run_now(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, id)): Path<Ids3>,
    Json(body): Json<RunBody>,
) -> Result<Response, ApiError> {
    let outcome = interactive(&state, user.id, ws_id, board_id, id, body.card_id, false).await?;
    Ok(Json(json!({ "outcome": outcome })).into_response())
}

/// A dry run: what would happen, with nothing changed.
pub async fn test(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id, id)): Path<Ids3>,
    Json(body): Json<RunBody>,
) -> Result<Response, ApiError> {
    let outcome = interactive(&state, user.id, ws_id, board_id, id, body.card_id, true).await?;
    Ok(Json(json!({ "outcome": outcome })).into_response())
}

async fn interactive(
    state: &AppState,
    user: Uuid,
    ws_id: Uuid,
    board_id: Uuid,
    id: Uuid,
    card: Option<Uuid>,
    dry_run: bool,
) -> Result<RunOutcome, ApiError> {
    let mut ws = state.db.begin_workspace(user, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::Edit).await?;
    let a = ws.automation(board_id, id).await?;
    if a.kind == "card_button" && card.is_none() {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "card_required",
        ));
    }
    if let Some(c) = card {
        ws.card_ref(board_id, c).await?;
    }
    let reason = if dry_run {
        "test"
    } else if a.kind.ends_with("button") {
        "button"
    } else {
        "manual"
    };
    let req = RunRequest {
        automation_id: id,
        reason: reason.into(),
        card_id: card,
        activity_id: None,
        item_id: None,
        depth: 0,
        dry_run,
        started_at: OffsetDateTime::now_utc(),
        limits: limits(state),
    };
    let outcome = ws.run_automation(board_id, &req).await?;
    if dry_run {
        // Nothing of a test is kept: not even its history row.
        ws.tx.rollback().await.map_err(StoreError::from)?;
    } else {
        let notified = ws.notified.clone();
        ws.commit().await?;
        state.hub.notify(&notified);
        if !outcome.steps.is_empty() {
            state.hub.board(board_id, "board", None, None);
        }
    }
    Ok(outcome)
}

#[derive(Deserialize, Default)]
pub struct RunsQuery {
    automation: Option<Uuid>,
    limit: Option<i64>,
}

pub async fn runs(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id)): Path<(Uuid, Uuid)>,
    Query(q): Query<RunsQuery>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::View).await?;
    let runs = ws
        .automation_runs(board_id, q.automation, q.limit.unwrap_or(50))
        .await?;
    ws.commit().await?;
    Ok(Json(json!({ "runs": runs })).into_response())
}

pub async fn suggestions(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path((ws_id, board_id)): Path<(Uuid, Uuid)>,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user.id, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::View).await?;
    let suggestions = ws.automation_suggestions(board_id).await?;
    let report = ws.board_report(board_id).await?;
    ws.commit().await?;
    Ok(Json(json!({ "suggestions": suggestions, "report": report })).into_response())
}

// ------------------------------------------------------------- scheduler

/// What one scheduler pass did (for logs and tests).
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct TickReport {
    pub queued: usize,
    pub missed: usize,
    pub ran: usize,
    pub failed: usize,
    pub retried: usize,
    pub disabled: usize,
}

/// Starts the scheduler loop (one per server process; several processes are
/// safe: jobs are claimed with `SKIP LOCKED` and queued once per key).
pub fn spawn_worker(state: AppState) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut tick_timer = tokio::time::interval(state.settings.automation.poll);
        tick_timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut passes: u64 = 0;
        loop {
            tick_timer.tick().await;
            passes += 1;
            match tick(&state).await {
                Ok(r) if r != TickReport::default() => tracing::info!(?r, "automation pass"),
                Ok(_) => {}
                Err(e) => tracing::warn!(error = %e, "automation pass failed"),
            }
            // Housekeeping roughly hourly.
            if passes.is_multiple_of(720) {
                if let Err(e) = state.db.prune_jobs().await {
                    tracing::warn!(error = %e, "job clean-up failed");
                }
            }
        }
    })
}

/// One scheduler pass: queue what is due, then work the queue.
pub async fn tick(state: &AppState) -> Result<TickReport, StoreError> {
    let mut report = TickReport::default();
    let due = state.db.automations_due().await?;
    for (id, ws_id, run_as, kind) in due {
        if let Err(e) = queue_due(state, id, ws_id, run_as, &kind, &mut report).await {
            tracing::warn!(automation = %id, error = %e, "could not queue automation");
        }
    }
    match state
        .db
        .send_checklist_notices(OffsetDateTime::now_utc(), 500)
        .await
    {
        Ok(told) => state.hub.notify(&told),
        Err(e) => tracing::warn!(error = %e, "could not send checklist notices"),
    }
    if let Err(e) = state.db.queue_retention().await {
        tracing::warn!(error = %e, "could not queue retention");
    }
    let worker = format!("kanban-craft-{}", std::process::id());
    loop {
        let jobs = state.db.claim_jobs(&worker, 20).await?;
        if jobs.is_empty() {
            break;
        }
        for job in jobs {
            let (id, ws_id, kind, payload, attempts, max_attempts) = (
                job.id,
                job.workspace_id,
                job.kind,
                job.payload,
                job.attempts,
                job.max_attempts,
            );
            let result = match kind.as_str() {
                "repeat" => repeat_job(state, ws_id, &payload.0).await,
                "retention" => crate::retention::run(state, ws_id)
                    .await
                    .map_err(JobError::from),
                _ => automation_job(state, ws_id, &payload.0, &mut report).await,
            };
            let (status, error, retry_at) = match result {
                Ok(()) => {
                    report.ran += 1;
                    ("done", None, None)
                }
                Err(JobError::Permanent(msg)) => {
                    report.failed += 1;
                    ("failed", Some(msg), None)
                }
                Err(JobError::Transient(msg)) if attempts < max_attempts => {
                    report.retried += 1;
                    let wait = 30 * 2i64.pow(attempts.clamp(1, 6) as u32 - 1);
                    (
                        "retry",
                        Some(msg),
                        Some(OffsetDateTime::now_utc() + time::Duration::seconds(wait)),
                    )
                }
                Err(JobError::Transient(msg)) => {
                    report.failed += 1;
                    record_failure(
                        state,
                        ws_id,
                        &payload.0,
                        &format!("Gave up after {attempts} attempts: {msg}"),
                    )
                    .await;
                    ("failed", Some(msg), None)
                }
            };
            state
                .db
                .finish_job(id, status, error.as_deref(), retry_at)
                .await?;
        }
    }
    Ok(report)
}

async fn queue_due(
    state: &AppState,
    id: Uuid,
    ws_id: Uuid,
    run_as: Uuid,
    kind: &str,
    report: &mut TickReport,
) -> Result<(), StoreError> {
    let mut ws = match state.db.begin_workspace(run_as, ws_id).await {
        Ok(ws) => ws,
        Err(StoreError::NotFound) => {
            disable(
                state,
                id,
                "schedule",
                "Turned off: the person it runs as is no longer a member of this workspace.",
            )
            .await;
            report.disabled += 1;
            return Ok(());
        }
        Err(e) => return Err(e),
    };
    let board = ws.automation_board(id).await?;
    let Some(board) = board else { return Ok(()) };
    if require_board(&mut ws, board, BoardAction::Edit)
        .await
        .is_err()
    {
        drop(ws);
        disable(
            state,
            id,
            "schedule",
            "Turned off: the person it runs as can no longer edit this board.",
        )
        .await;
        report.disabled += 1;
        return Ok(());
    }
    if kind == "scheduled" {
        if let Some((slot, recent, board)) = ws.advance_schedule(id).await? {
            let key = format!("sched:{id}:{}", slot.unix_timestamp());
            if recent {
                let payload = json!({ "automation_id": id, "run_as": run_as, "reason": "schedule", "depth": 0 });
                if ws.enqueue_run(payload, &key).await? {
                    report.queued += 1;
                }
            } else {
                ws.record_run(board, id, "missed", "schedule", None,
                    "Missed: Kanban Craft wasn't running at the scheduled time (more than a day ago).",
                    json!({ "slot": slot.unix_timestamp() })).await?;
                report.missed += 1;
            }
        }
    } else if kind == "item_overdue" {
        for (card, item, due_at) in ws.overdue_items(id).await? {
            let key = format!("item:{id}:{item}:{}", due_at.unix_timestamp());
            let payload = json!({ "automation_id": id, "run_as": run_as, "reason": "due", "card_id": card,
                "item_id": item, "depth": 0 });
            if ws.enqueue_run(payload, &key).await? {
                report.queued += 1;
            }
        }
    } else {
        for (_, card, due_at) in ws.due_candidates(id).await? {
            let key = format!("due:{id}:{card}:{}", due_at.unix_timestamp());
            let payload = json!({ "automation_id": id, "run_as": run_as, "reason": "due", "card_id": card, "depth": 0 });
            if ws.enqueue_run(payload, &key).await? {
                report.queued += 1;
            }
        }
    }
    ws.commit().await?;
    Ok(())
}

enum JobError {
    /// Worth retrying (database or connection trouble).
    Transient(String),
    /// Refused or impossible: not retried.
    Permanent(String),
}

impl From<StoreError> for JobError {
    fn from(e: StoreError) -> Self {
        match e {
            StoreError::Database(_) if e.sqlstate().as_deref() != Some("42501") => {
                JobError::Transient(e.to_string())
            }
            other => JobError::Permanent(friendly(&other)),
        }
    }
}

fn friendly(e: &StoreError) -> String {
    match e {
        StoreError::NotFound => {
            "Something it needed no longer exists (a list, label, card or field).".into()
        }
        StoreError::Conflict(code) | StoreError::Invalid(code) => format!("Refused: {code}."),
        StoreError::ReadOnly => "The workspace is archived (read-only).".into(),
        StoreError::Forbidden => "Not allowed for the person it runs as.".into(),
        StoreError::Database(_) => "Not allowed by the database's access rules.".into(),
        other => other.to_string(),
    }
}

async fn disable(state: &AppState, id: Uuid, reason: &str, message: &str) {
    if let Err(e) = state.db.disable_automation(id, reason, message).await {
        tracing::warn!(automation = %id, error = %e, "could not turn off automation");
    }
}

fn payload_uuid(p: &Value, key: &str) -> Option<Uuid> {
    p.get(key)
        .and_then(Value::as_str)
        .and_then(|s| s.parse().ok())
}

async fn automation_job(
    state: &AppState,
    ws_id: Uuid,
    p: &Value,
    report: &mut TickReport,
) -> Result<(), JobError> {
    let id =
        payload_uuid(p, "automation_id").ok_or_else(|| JobError::Permanent("bad job".into()))?;
    let run_as = payload_uuid(p, "run_as").ok_or_else(|| JobError::Permanent("bad job".into()))?;
    let reason = p
        .get("reason")
        .and_then(Value::as_str)
        .unwrap_or("event")
        .to_string();
    let mut ws = match state.db.begin_workspace(run_as, ws_id).await {
        Ok(ws) => ws,
        Err(StoreError::NotFound) => {
            disable(
                state,
                id,
                &reason,
                "Turned off: the person it runs as is no longer a member of this workspace.",
            )
            .await;
            report.disabled += 1;
            return Err(JobError::Permanent("author left the workspace".into()));
        }
        Err(e) => return Err(e.into()),
    };
    let board = ws.automation_board(id).await?;
    let Some(board) = board else { return Ok(()) };
    if require_board(&mut ws, board, BoardAction::Edit)
        .await
        .is_err()
    {
        drop(ws);
        disable(
            state,
            id,
            &reason,
            "Turned off: the person it runs as can no longer edit this board.",
        )
        .await;
        report.disabled += 1;
        return Err(JobError::Permanent("permission lost".into()));
    }
    let req = RunRequest {
        automation_id: id,
        reason: reason.clone(),
        card_id: payload_uuid(p, "card_id"),
        activity_id: payload_uuid(p, "activity_id"),
        item_id: payload_uuid(p, "item_id"),
        depth: p.get("depth").and_then(Value::as_i64).unwrap_or(0) as i32,
        dry_run: false,
        started_at: OffsetDateTime::now_utc(),
        limits: state.settings.automation.limits,
    };
    match ws.run_automation(board, &req).await {
        Ok(outcome) => {
            let notified = ws.notified.clone();
            ws.commit().await?;
            state.hub.notify(&notified);
            if !outcome.steps.is_empty() {
                state.hub.board(board, "board", None, None);
            }
            Ok(())
        }
        Err(e) => {
            drop(ws);
            let err = JobError::from(e);
            if let JobError::Permanent(msg) = &err {
                record_failure(state, ws_id, p, msg).await;
            }
            Err(err)
        }
    }
}

/// Records a failed run in its own transaction (the run itself was rolled back).
async fn record_failure(state: &AppState, ws_id: Uuid, p: &Value, message: &str) {
    let (Some(id), Some(run_as)) = (payload_uuid(p, "automation_id"), payload_uuid(p, "run_as"))
    else {
        return;
    };
    let reason = p
        .get("reason")
        .and_then(Value::as_str)
        .unwrap_or("event")
        .to_string();
    let result = async {
        let mut ws = state.db.begin_workspace(run_as, ws_id).await?;
        let board = ws.automation_board(id).await?.ok_or(StoreError::NotFound)?;
        ws.record_run(
            board,
            id,
            "failed",
            &reason,
            payload_uuid(p, "card_id"),
            message,
            json!({}),
        )
        .await?;
        ws.commit().await
    }
    .await;
    if let Err(e) = result {
        tracing::warn!(automation = %id, error = %e, "could not record a failed run");
    }
}

/// The next occurrence of a completed repeating card (repeating tasks).
async fn repeat_job(state: &AppState, ws_id: Uuid, p: &Value) -> Result<(), JobError> {
    let (Some(card), Some(board), Some(run_as)) = (
        payload_uuid(p, "card_id"),
        payload_uuid(p, "board_id"),
        payload_uuid(p, "run_as"),
    ) else {
        return Err(JobError::Permanent("bad job".into()));
    };
    let mut ws = match state.db.begin_workspace(run_as, ws_id).await {
        Ok(ws) => ws,
        Err(StoreError::NotFound) => return Ok(()),
        Err(e) => return Err(e.into()),
    };
    if require_board(&mut ws, board, BoardAction::Edit)
        .await
        .is_err()
        || ws
            .require_extension(board, "repeating-tasks")
            .await
            .is_err()
    {
        return Ok(());
    }
    let depth = p.get("depth").and_then(Value::as_i64).unwrap_or(0) + 1;
    ws.set_automation_depth(depth).await?;
    let created = ws.repeat_card(board, card).await?;
    ws.commit().await?;
    if let Some(c) = created {
        state.hub.board(board, "card", Some(c), None);
    }
    Ok(())
}
