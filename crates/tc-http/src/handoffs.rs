//! Imports an assistant started, waiting for the person (ADR-0040).
//!
//! An AI client never imports: it asks for an import page. The file comes from
//! the person at that page, or once from the client through an upload address
//! that is good for this import only. Looking at it and saying yes happens on
//! the website, with the same steps, checks and limits as an import without an
//! assistant.
//!
//! Handoffs live in memory and end after [`MINUTES`]. They belong to one person
//! and one connection: nobody else can see, feed or finish them.

use crate::error::ApiError;
use crate::session::{hash_token, new_token, AtBrowser};
use crate::AppState;
use axum::body::Body;
use axum::extract::{Path, Query, Request, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;
use tc_core::permissions::BoardAction;
use tc_core::validation;
use time::OffsetDateTime;
use uuid::Uuid;

/// How long an import waits for the person.
pub const MINUTES: i64 = 30;
/// Waiting imports of one person.
const MOST_WAITING: usize = 5;
/// The largest CSV file, as on the website.
pub const MAX_CSV_BYTES: usize = 20 * 1024 * 1024;
/// CSV files held at a time, for everyone together.
const MOST_HELD: usize = 5 * MAX_CSV_BYTES;

#[derive(Clone, Debug, PartialEq)]
pub enum Kind {
    Cards {
        workspace: Uuid,
        board: Uuid,
        list: Option<Uuid>,
    },
    Workspace,
}

#[derive(Clone, PartialEq)]
enum Stage {
    Waiting,
    Receiving,
    /// A CSV file, or the id of a workspace import that has its file.
    HasFile,
    Imported(Value),
    Declined,
}

#[derive(Clone)]
pub struct Handoff {
    id: Uuid,
    user: Uuid,
    token: Uuid,
    via: String,
    pub kind: Kind,
    expires_at: OffsetDateTime,
    secret: Option<[u8; 32]>,
    file: Option<(String, axum::body::Bytes)>,
    job: Option<Uuid>,
    /// What the server found when the rows were checked last.
    checked: Value,
    stage: Stage,
}

pub struct New {
    pub user: Uuid,
    pub token: Uuid,
    pub via: String,
    pub kind: Kind,
    pub file: Option<(String, Vec<u8>)>,
}

pub struct Started {
    pub id: Uuid,
    pub expires_at: OffsetDateTime,
    /// Shown once, to the client that asked.
    pub secret: Option<String>,
    pub has_file: bool,
}

#[derive(Default)]
pub struct Handoffs(Mutex<HashMap<Uuid, Handoff>>);

fn conflict(code: &'static str) -> ApiError {
    ApiError::new(StatusCode::CONFLICT, code)
}

impl Handoffs {
    /// Without the ones that ended.
    fn all(&self) -> MutexGuard<'_, HashMap<Uuid, Handoff>> {
        let mut all = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let now = OffsetDateTime::now_utc();
        all.retain(|_, h| h.expires_at > now);
        all
    }

    pub fn start(&self, new: New) -> Result<Started, ApiError> {
        let mut all = self.all();
        let held: usize = all
            .values()
            .filter_map(|h| h.file.as_ref())
            .map(|f| f.1.len())
            .sum();
        // Asked again for the same, it is the same import; an address that got
        // lost is replaced.
        let same = all.values_mut().find(|h| {
            h.token == new.token
                && h.kind == new.kind
                && match (&new.file, &h.file, &h.stage) {
                    (None, None, Stage::Waiting) => true,
                    (Some(a), Some(b), Stage::HasFile) => a.0 == b.0 && a.1 == b.1,
                    _ => false,
                }
        });
        if let Some(h) = same {
            let secret = h.file.is_none().then(new_token);
            h.secret = secret.as_deref().map(hash_token);
            return Ok(Started {
                id: h.id,
                expires_at: h.expires_at,
                secret,
                has_file: h.file.is_some(),
            });
        }
        let open = |h: &&Handoff| !matches!(h.stage, Stage::Imported(_) | Stage::Declined);
        if all
            .values()
            .filter(open)
            .filter(|h| h.user == new.user)
            .count()
            >= MOST_WAITING
        {
            return Err(conflict("too_many_handoffs"));
        }
        if new
            .file
            .as_ref()
            .is_some_and(|f| held + f.1.len() > MOST_HELD)
        {
            return Err(conflict("import_busy"));
        }
        let id = Uuid::new_v4();
        let expires_at = OffsetDateTime::now_utc() + time::Duration::minutes(MINUTES);
        let has_file = new.file.is_some();
        let secret = (!has_file).then(new_token);
        all.insert(
            id,
            Handoff {
                id,
                user: new.user,
                token: new.token,
                via: new.via,
                kind: new.kind,
                expires_at,
                secret: secret.as_deref().map(hash_token),
                file: new.file.map(|(name, bytes)| (name, bytes.into())),
                job: None,
                checked: Value::Null,
                stage: if has_file {
                    Stage::HasFile
                } else {
                    Stage::Waiting
                },
            },
        );
        Ok(Started {
            id,
            expires_at,
            secret,
            has_file,
        })
    }

    pub fn of_token(&self, user: Uuid, token: Uuid, id: Uuid) -> Option<Handoff> {
        self.all()
            .get(&id)
            .filter(|h| h.user == user && h.token == token)
            .cloned()
    }

    fn of_user(&self, user: Uuid, id: Uuid) -> Result<Handoff, ApiError> {
        self.all()
            .get(&id)
            .filter(|h| h.user == user)
            .cloned()
            .ok_or_else(ApiError::not_found)
    }

    fn change(&self, id: Uuid, f: impl FnOnce(&mut Handoff)) {
        if let Some(h) = self.all().get_mut(&id) {
            f(h);
        }
    }

    /// The server checked or added rows on this handoff's own board.
    pub fn report(&self, user: Uuid, id: Uuid, board: (Uuid, Uuid), result: Report) {
        self.change(id, |h| {
            let here = matches!(h.kind, Kind::Cards { workspace, board: b, .. } if (workspace, b) == board);
            if h.user != user || !here || matches!(h.stage, Stage::Imported(_)) {
                return;
            }
            match result {
                Report::Checked(v) => h.checked = v,
                Report::Imported(v) => {
                    h.stage = Stage::Imported(v);
                    h.file = None;
                }
            }
        });
    }

    /// The person put a workspace import away: what came of it stays known, and
    /// without a result there is no file any more.
    pub fn job_put_away(&self, user: Uuid, job: Uuid, outcome: Option<Value>) {
        for h in self.all().values_mut() {
            if h.user != user || h.job != Some(job) {
                continue;
            }
            h.job = None;
            h.stage = match &outcome {
                Some(o) if o["status"] == "done" => Stage::Imported(o["result"].clone()),
                _ => Stage::Waiting,
            };
        }
    }

    /// Nothing of a person who signed out everywhere, or whose client is gone.
    pub fn forget_token(&self, token: Uuid) {
        self.all().retain(|_, h| h.token != token);
    }
}

pub enum Report {
    Checked(Value),
    Imported(Value),
}

impl Handoff {
    /// Where it stands, for the client that started it.
    pub fn for_client(&self, state: &AppState) -> Value {
        let job = self
            .job
            .and_then(|j| crate::imports::outcome(state, self.user, j));
        let mut out = json!({
            "file": self.file.as_ref().map(|f| &f.0),
            "checked": self.checked,
            "expires_at": self.expires_at.replace_nanosecond(0).ok()
                .and_then(|t| t.format(&time::format_description::well_known::Rfc3339).ok()),
        });
        if let Kind::Cards { board, .. } = self.kind {
            out["board_id"] = json!(board);
        }
        let status = match (&self.stage, &job) {
            (Stage::Imported(result), _) => {
                if self.kind == Kind::Workspace {
                    out["workspace_id"] = result["workspace_id"].clone();
                }
                out["result"] = result.clone();
                "imported"
            }
            (Stage::Declined, _) => "declined",
            (Stage::Waiting | Stage::Receiving, _) => "waiting_for_file",
            (Stage::HasFile, None) => "waiting_for_person",
            (Stage::HasFile, Some(job)) => match job["status"].as_str().unwrap_or("") {
                "done" => {
                    out["workspace_id"] = job["result"]["workspace_id"].clone();
                    out["result"] = job["result"].clone();
                    "imported"
                }
                "refused" => {
                    out["problem"] = job["refusal"].clone();
                    "file_refused"
                }
                "failed" => {
                    out["problem"] = job["error"].clone();
                    "failed"
                }
                "importing" => "importing",
                "checking" => "checking",
                _ => {
                    out["checked"] = job["preview"]["summary"].clone();
                    "waiting_for_person"
                }
            },
        };
        out["status"] = json!(status);
        out
    }
}

// ----------------------------------------------------------- from the client

#[derive(Deserialize)]
pub struct UploadQuery {
    #[serde(default)]
    name: Option<String>,
}

/// `POST /mcp/uploads/{id}`: the one file of one import, with the secret the
/// client got for it.
pub async fn upload(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Query(q): Query<UploadQuery>,
    req: Request,
) -> Result<Response, ApiError> {
    let (parts, body) = req.into_parts();
    let headers = &parts.headers;
    let minute = Duration::from_secs(60);
    let given = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(|v| hash_token(v.trim()))
        .unwrap_or_default();
    // Which part was wrong is nobody's business.
    let found = state
        .handoffs
        .all()
        .get(&id)
        .cloned()
        .filter(|h| h.secret == Some(given));
    let Some(h) = found else {
        let who = crate::security::client_ip_from_parts(&parts);
        return Err(
            if state
                .limiter
                .check(&format!("upload-bad:{who}"), 30, minute)
            {
                ApiError::not_found()
            } else {
                ApiError::new(StatusCode::TOO_MANY_REQUESTS, "rate_limited")
            },
        );
    };
    may_still(&state, &h).await?;
    {
        let mut all = state.handoffs.all();
        let now = all.get_mut(&id).ok_or_else(ApiError::not_found)?;
        if now.stage != Stage::Waiting {
            return Err(conflict("upload_used"));
        }
        now.stage = Stage::Receiving;
    }
    let received = take(&state, &h, q.name.as_deref(), headers, body).await;
    state.handoffs.change(id, |now| match &received {
        Ok((name, file, job)) => {
            now.stage = Stage::HasFile;
            now.secret = None;
            now.job = *job;
            if let Some(bytes) = file {
                now.file = Some((name.clone(), bytes.clone()));
            }
        }
        // It can be sent again.
        Err(_) => now.stage = Stage::Waiting,
    });
    received?;
    Ok((
        StatusCode::ACCEPTED,
        Json(json!({ "status": "waiting_for_person", "import_id": id })),
    )
        .into_response())
}

/// The connection, its rights and the person's own are looked at again.
async fn may_still(state: &AppState, h: &Handoff) -> Result<(), ApiError> {
    let (scope, ws) = match h.kind {
        Kind::Cards { workspace, .. } => ("write", Some(workspace)),
        Kind::Workspace => ("boards", None),
    };
    if !state.db.token_allows(h.token, h.user, scope, ws).await? {
        state.handoffs.forget_token(h.token);
        return Err(ApiError::not_found());
    }
    if let Kind::Cards {
        workspace, board, ..
    } = h.kind
    {
        let mut tx = state.db.begin_workspace(h.user, workspace).await?;
        crate::boards::require_board(&mut tx, board, BoardAction::Edit).await?;
    }
    Ok(())
}

type Taken = (String, Option<axum::body::Bytes>, Option<Uuid>);

async fn take(
    state: &AppState,
    h: &Handoff,
    name: Option<&str>,
    headers: &HeaderMap,
    body: Body,
) -> Result<Taken, ApiError> {
    if h.kind == Kind::Workspace {
        let name = validation::attachment_name(name.unwrap_or("workspace.zip"))?;
        let user = state
            .db
            .user_by_id(h.user)
            .await?
            .ok_or_else(ApiError::not_found)?;
        let job = crate::imports::take_in(state, user, name.clone(), headers, body).await?;
        return Ok((name, None, Some(job)));
    }
    let name = validation::attachment_name(name.unwrap_or("cards.csv"))?;
    let too_large = || ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "import_file_too_large");
    let bytes = axum::body::to_bytes(body, MAX_CSV_BYTES)
        .await
        .map_err(|_| too_large())?;
    if bytes.is_empty() {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "empty_file",
        ));
    }
    let held: usize = state
        .handoffs
        .all()
        .values()
        .filter_map(|h| h.file.as_ref())
        .map(|f| f.1.len())
        .sum();
    if held + bytes.len() > MOST_HELD {
        return Err(conflict("import_busy"));
    }
    Ok((name, Some(bytes), None))
}

// ---------------------------------------------------------- the person's page

/// What an assistant prepared, for the person it acts for.
pub async fn show(
    State(state): State<AppState>,
    who: AtBrowser,
    Path(id): Path<Uuid>,
) -> Result<Response, ApiError> {
    let h = state.handoffs.of_user(who.user.id, id)?;
    let (kind, ws, board, list) = match h.kind {
        Kind::Cards {
            workspace,
            board,
            list,
        } => ("cards", Some(workspace), Some(board), list),
        Kind::Workspace => ("workspace", None, None, None),
    };
    Ok(Json(json!({ "handoff": {
        "id": h.id,
        "kind": kind,
        "via": h.via,
        "workspace_id": ws,
        "board_id": board,
        "list_id": list,
        "file": h.file.as_ref().map(|(name, bytes)| json!({ "name": name, "bytes": bytes.len() })),
        "import_id": h.job,
        "ended": match h.stage { Stage::Imported(_) => Some("imported"), Stage::Declined => Some("declined"), _ => None },
        "expires_at": h.expires_at.format(&time::format_description::well_known::Rfc3339).ok(),
    } }))
    .into_response())
}

/// The CSV file, for the import page to read as if it had been chosen there.
pub async fn file(
    State(state): State<AppState>,
    who: AtBrowser,
    Path(id): Path<Uuid>,
) -> Result<Response, ApiError> {
    let (_, bytes) = state
        .handoffs
        .of_user(who.user.id, id)?
        .file
        .ok_or_else(ApiError::not_found)?;
    Ok((
        [
            (header::CONTENT_TYPE, "application/octet-stream"),
            (header::CONTENT_DISPOSITION, "attachment"),
        ],
        bytes,
    )
        .into_response())
}

#[derive(Deserialize)]
pub struct JobBody {
    import_id: Uuid,
}

/// The person chose the workspace file on the page themselves.
pub async fn attach(
    State(state): State<AppState>,
    who: AtBrowser,
    Path(id): Path<Uuid>,
    Json(body): Json<JobBody>,
) -> Result<Response, ApiError> {
    let h = state.handoffs.of_user(who.user.id, id)?;
    if h.kind != Kind::Workspace || matches!(h.stage, Stage::Imported(_) | Stage::Receiving) {
        return Err(conflict("upload_used"));
    }
    if crate::imports::outcome(&state, who.user.id, body.import_id).is_none() {
        return Err(ApiError::not_found());
    }
    state.handoffs.change(id, |h| {
        h.job = Some(body.import_id);
        h.stage = Stage::HasFile;
        h.secret = None;
    });
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// "Don't import".
pub async fn decline(
    State(state): State<AppState>,
    who: AtBrowser,
    Path(id): Path<Uuid>,
) -> Result<Response, ApiError> {
    state.handoffs.of_user(who.user.id, id)?;
    state.handoffs.change(id, |h| {
        if !matches!(h.stage, Stage::Imported(_)) {
            h.stage = Stage::Declined;
            h.file = None;
            h.secret = None;
        }
    });
    Ok(StatusCode::NO_CONTENT.into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn new(user: Uuid, token: Uuid) -> New {
        New {
            user,
            token,
            via: "Claude".into(),
            kind: Kind::Workspace,
            file: None,
        }
    }

    #[test]
    fn a_handoff_belongs_to_one_person_and_one_connection() {
        let all = Handoffs::default();
        let (me, other, token) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let id = all.start(new(me, token)).ok().unwrap().id;
        assert!(all.of_token(me, token, id).is_some());
        assert!(all.of_token(me, Uuid::new_v4(), id).is_none());
        assert!(all.of_token(other, token, id).is_none());
        assert!(all.of_user(other, id).is_err());
        all.forget_token(token);
        assert!(all.of_user(me, id).is_err());
    }

    #[test]
    fn only_so_many_wait_and_they_end() {
        let all = Handoffs::default();
        let (me, token) = (Uuid::new_v4(), Uuid::new_v4());
        for _ in 0..MOST_WAITING {
            assert!(all.start(new(me, Uuid::new_v4())).is_ok());
        }
        assert!(all.start(new(me, token)).is_err());
        // Asking again is no second import, but the first address ends.
        let you = Uuid::new_v4();
        let first = all.start(new(you, token)).ok().unwrap();
        let again = all.start(new(you, token)).ok().unwrap();
        assert_eq!(first.id, again.id);
        assert!(first.secret != again.secret);
        let past = OffsetDateTime::now_utc() - time::Duration::seconds(1);
        for h in all.0.lock().unwrap().values_mut() {
            h.expires_at = past;
        }
        assert!(all.start(new(me, token)).is_ok());
        assert_eq!(all.0.lock().unwrap().len(), 1);
    }
}
