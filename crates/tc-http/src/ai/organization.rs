//! Claude for Crafty, paid for by the organization (ADR-0042).
//!
//! * Only an administrator of the installation sees or changes any of this. The
//!   key goes in and never comes out again: every answer says whether there is
//!   one, not what it is.
//! * It is kept sealed in the data folder, not in the database, so no backup,
//!   export or copy of the database can call Claude.
//! * Saving a key asks nobody. Only "Test connection" and questions about a
//!   board go to Anthropic.
//! * Every call takes its place within the limits first, at its highest
//!   possible cost, and is corrected afterwards. Whatever goes wrong, nothing is
//!   sent again, no other connection steps in and nothing is bought.

use super::claude::{self, Claude, Known, MODELS, PRICES_FROM};
use super::provider::{Ask, Provider, Said, Stop, System, Turn, Usage};
use super::{limited, lock, Ai, Run, Through};
use crate::auth::{note, ClientInfo};
use crate::session::AtBrowser;
use crate::{ApiError, AppState};
use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::{get, post, put};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::ops::RangeInclusive;
use std::time::Duration;
use tc_store::ai_system::{CallResult, NewCall, SystemProvider, SystemSettings, UsageSum};
use tc_store::security::NewEvent;
use tc_store::Db;
use time::format_description::well_known::Rfc3339;
use uuid::Uuid;

/// Longer than this no answer takes; a place is held for ten minutes at most.
pub const LONGEST: Duration = Duration::from_secs(5 * 60);

/// The provider as it is set up, for one workspace.
pub struct Offer {
    pub settings: SystemProvider,
    pub model: &'static Known,
    pub credential: Uuid,
}

/// What a call is for.
pub struct Use {
    pub request: Uuid,
    /// Every workspace it reads from; none for a test.
    pub workspaces: Vec<Uuid>,
    pub board: Option<Uuid>,
    pub kind: &'static str,
}

/// A call that is counted and may be made, once.
pub struct Reserved {
    pub owner: System,
    id: Uuid,
    user: Uuid,
    model: &'static Known,
    most: i64,
    max_tokens: u32,
}

/// What a call has used so far.
#[derive(Debug, Default)]
pub struct Meter {
    sent: bool,
    used: Usage,
}

impl Meter {
    pub fn note(&mut self, said: &Said<'_>) {
        match said {
            Said::Sent => self.sent = true,
            Said::Used(u) => self.used = *u,
            Said::Text(_) => {}
        }
    }
}

fn off() -> ApiError {
    ApiError::new(StatusCode::CONFLICT, "org_ai_off")
}

/// The database's word for why there is no place, as one of ours.
fn no_place(code: &str) -> ApiError {
    let too_many = |code| ApiError::new(StatusCode::TOO_MANY_REQUESTS, code);
    match code {
        "org_ai_busy" => too_many("org_ai_busy"),
        "org_ai_user_limit" => too_many("org_ai_user_limit"),
        "org_ai_day_limit" => too_many("org_ai_day_limit"),
        "org_ai_budget" => too_many("org_ai_budget"),
        "already_sent" => ApiError::new(StatusCode::CONFLICT, "already_sent"),
        _ => off(),
    }
}

impl Reserved {
    /// The number the call has to be counted with, tokens and cost.
    fn result(&self, m: &Meter) -> (Usage, i64, bool) {
        let u = m.used;
        if !m.sent {
            (Usage::default(), 0, true)
        } else if u.complete {
            (u, self.model.cost(u.input, u.output, u.us), true)
        } else if u.input > 0 {
            // It broke off: the rest of the answer may have been written anyway.
            let most = self.model.cost(u.input, self.max_tokens.into(), u.us);
            (u, most.min(self.most), false)
        } else {
            (u, self.most, false)
        }
    }

    pub async fn settle(self, db: &Db, outcome: &str, meter: &Meter) {
        let (used, cost, exact) = self.result(meter);
        let result = CallResult {
            outcome,
            input_tokens: used.input,
            output_tokens: used.output,
            cost,
            exact,
        };
        if let Err(e) = db.settle_ai_call(self.user, self.id, &result).await {
            // Stays counted with the most it can have cost.
            tracing::error!(error = %e, "the use of Claude could not be corrected");
        }
    }
}

impl Ai {
    pub(super) fn claude(&self) -> Option<&Claude> {
        self.organization.as_ref()
    }

    /// What this workspace may use, if anything. Says nothing about limits.
    pub(super) async fn offer(&self, db: &Db, workspace: Uuid) -> Result<Option<Offer>, ApiError> {
        if self.organization.is_none() {
            return Ok(None);
        }
        let Some(settings) = db.system_ai_for(workspace).await? else {
            return Ok(None);
        };
        let (Some(model), Some(credential)) = (Known::find(&settings.model), settings.credential)
        else {
            return Ok(None);
        };
        Ok(Some(Offer {
            settings,
            model,
            credential,
        }))
    }

    /// The only way to a [`System`]: the key, together with a place for exactly
    /// this request within every limit.
    pub(super) async fn reserve(
        &self,
        db: &Db,
        who: &AtBrowser,
        offer: &Offer,
        what: &Use,
        ask: &Ask,
    ) -> Result<Reserved, ApiError> {
        let key = self
            .vault
            .key(offer.credential)
            .await
            .ok_or_else(|| ApiError::new(StatusCode::CONFLICT, "org_key_unreadable"))?;
        let call = NewCall {
            id: Uuid::now_v7(),
            request: what.request,
            credential: offer.credential,
            workspaces: &what.workspaces,
            board: what.board,
            kind: what.kind,
            model: offer.model.id,
            cost: offer.model.most(ask),
        };
        db.reserve_ai_call(who.user.id, &call)
            .await?
            .map_err(|code| no_place(&code))?;
        Ok(Reserved {
            owner: System { key },
            id: call.id,
            user: who.user.id,
            model: offer.model,
            most: call.cost,
            max_tokens: ask.max_tokens,
        })
    }

    /// Which of these workspaces may use it now. `None`: this installation is
    /// set up without it.
    pub(super) async fn offered(
        &self,
        db: &Db,
        among: &[Uuid],
    ) -> Result<(Vec<Uuid>, Option<Offer>), ApiError> {
        if self.organization.is_none() {
            return Ok((Vec::new(), None));
        }
        let allowed = db.system_ai_allowed(among).await?;
        let offer = match allowed.first() {
            Some(w) => self.offer(db, *w).await?,
            None => None,
        };
        Ok(if offer.is_some() {
            (allowed, offer)
        } else {
            (Vec::new(), None)
        })
    }

    /// Ends answers and conversations that go through the organization and
    /// have anything from a workspace that is `gone`.
    fn stop_organization(&self, gone: impl Fn(Uuid) -> bool) {
        let through = |t: &Through| matches!(t, Through::Organization(_));
        let any = |all: &[Uuid]| all.iter().any(|w| gone(*w));
        let ends = |r: &&Run| through(&r.through) && any(&r.workspaces);
        for run in lock(&self.runs).values().filter(ends) {
            let _ = run.stop.send(Some("org_ai_off"));
        }
        self.chats
            .forget(|c| through(&c.through) && any(&c.workspaces));
    }

    /// Removes sealed keys that nothing points to, for example after a restore.
    pub async fn tidy(&self, db: &Db) {
        match db.system_ai().await {
            Ok(p) => self.vault.drop_keys(p.credential),
            Err(e) => tracing::warn!(error = %e, "old provider keys were not looked for"),
        }
    }
}

// ------------------------------------------------------- the administrator's

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/", get(show).put(save))
        .route("/claude/key", put(set_key).delete(remove_key))
        .route("/claude/test", post(test))
}

/// Every handler here starts with this.
fn admin(who: &AtBrowser) -> Result<Uuid, ApiError> {
    if who.user.is_instance_admin {
        Ok(who.user.id)
    } else {
        Err(ApiError::forbidden())
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Limits {
    /// Millionths of a US dollar in a calendar month.
    monthly_budget: i64,
    requests_per_day: i32,
    user_requests_per_day: i32,
    concurrent: i32,
    max_input_chars: i32,
    max_output_tokens: i32,
}

const BUDGET: RangeInclusive<i64> = 0..=1_000_000_000;
/// The same as in the database.
const RANGES: [(&str, RangeInclusive<i32>); 5] = [
    ("requests_per_day", 1..=10_000),
    ("user_requests_per_day", 1..=1_000),
    ("concurrent", 1..=20),
    ("max_input_chars", 20_000..=200_000),
    ("max_output_tokens", 500..=8_000),
];

impl Limits {
    fn of(p: &SystemProvider) -> Self {
        Self {
            monthly_budget: p.monthly_budget,
            requests_per_day: p.requests_per_day,
            user_requests_per_day: p.user_requests_per_day,
            concurrent: p.concurrent,
            max_input_chars: p.max_input_chars,
            max_output_tokens: p.max_output_tokens,
        }
    }

    fn check(&self) -> Result<(), ApiError> {
        let values = [
            self.requests_per_day,
            self.user_requests_per_day,
            self.concurrent,
            self.max_input_chars,
            self.max_output_tokens,
        ];
        let bad = RANGES
            .iter()
            .zip(values)
            .find(|((_, range), v)| !range.contains(v))
            .map(|((name, _), _)| *name)
            .or((!BUDGET.contains(&self.monthly_budget)).then_some("monthly_budget"));
        bad.map_or(Ok(()), |field| Err(invalid("invalid_limit", field)))
    }
}

fn invalid(code: &'static str, field: &'static str) -> ApiError {
    ApiError {
        status: StatusCode::UNPROCESSABLE_ENTITY,
        code,
        field: Some(field),
    }
}

async fn state_of(state: &AppState, admin: Uuid) -> Result<Json<Value>, ApiError> {
    let (ai, db) = (&state.ai, &state.db);
    let p = db.system_ai().await?;
    let readable = match p.credential {
        Some(id) => ai.vault.key(id).await.is_some(),
        None => false,
    };
    let at = |t: Option<time::OffsetDateTime>| t.and_then(|t| t.format(&Rfc3339).ok());
    let usage = db.system_ai_usage(admin).await?;
    let part = |d: &str| -> Vec<&UsageSum> { usage.iter().filter(|u| u.dimension == d).collect() };
    let problem = db.system_ai_problem(admin).await?;
    let mut ranges: Value = RANGES
        .iter()
        .map(|(name, r)| ((*name).to_owned(), json!([r.start(), r.end()])))
        .collect::<serde_json::Map<_, _>>()
        .into();
    ranges["monthly_budget"] = json!([BUDGET.start(), BUDGET.end()]);
    Ok(Json(json!({
        // Switched off for the whole installation, in its settings.
        "available": ai.claude().is_some(),
        "stand_in": ai.claude().is_some_and(Claude::is_stand_in),
        "provider": if p.enabled { claude::ID } else { "disabled" },
        "default": p.is_default,
        "model": p.model,
        "models": MODELS.iter().map(|m| {
            let (input, output) = m.prices();
            json!({ "id": m.id, "name": m.name, "input_price": input, "output_price": output, "kept_days": m.kept_days })
        }).collect::<Vec<_>>(),
        "prices_from": PRICES_FROM,
        "key": {
            "configured": p.credential.is_some(),
            // Sealed with another installation's or an older key: enter it again.
            "readable": readable,
            "hint": p.key_hint,
            "set_at": at(p.key_set_at),
            "verified_at": at(p.verified_at),
        },
        "limits": Limits::of(&p),
        "ranges": ranges,
        "workspaces": db.system_ai_workspaces(admin).await?,
        "revision": p.revision,
        "usage": {
            "month": part("month").first(),
            "today": part("today").first(),
            "workspaces": part("workspace"),
            "users": part("user"),
            "models": part("model"),
        },
        "problem": problem.map(|(code, t)| json!({ "code": code, "at": at(Some(t)) })),
    })))
}

async fn show(State(state): State<AppState>, who: AtBrowser) -> Result<Json<Value>, ApiError> {
    let admin = admin(&who)?;
    state_of(&state, admin).await
}

#[derive(Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Choice {
    Disabled,
    ClaudeApi,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SaveBody {
    provider: Choice,
    default: bool,
    model: String,
    workspaces: Vec<Uuid>,
    limits: Limits,
    /// The state this was decided on.
    revision: i32,
}

async fn save(
    State(state): State<AppState>,
    who: AtBrowser,
    client: ClientInfo,
    Json(body): Json<SaveBody>,
) -> Result<Json<Value>, ApiError> {
    let admin = admin(&who)?;
    let on = body.provider == Choice::ClaudeApi;
    if on && state.ai.claude().is_none() {
        return Err(off());
    }
    let model = Known::find(&body.model).ok_or_else(|| invalid("invalid_model", "model"))?;
    if body.workspaces.len() > 1000 {
        return Err(invalid("invalid_workspaces", "workspaces"));
    }
    body.limits.check()?;
    let l = body.limits;
    state
        .db
        .save_system_ai(
            admin,
            body.revision,
            &SystemSettings {
                enabled: on,
                is_default: body.default,
                model: model.id,
                monthly_budget: l.monthly_budget,
                requests_per_day: l.requests_per_day,
                user_requests_per_day: l.user_requests_per_day,
                concurrent: l.concurrent,
                max_input_chars: l.max_input_chars,
                max_output_tokens: l.max_output_tokens,
                workspaces: &body.workspaces,
            },
        )
        .await?;
    state
        .ai
        .stop_organization(|ws| !on || !body.workspaces.contains(&ws));
    note(
        &state,
        NewEvent::own("ai_provider_changed", admin)
            .from_device(client.device())
            .with(json!({
                "on": on, "model": model.name, "workspaces": body.workspaces.len(),
                "budget": l.monthly_budget,
            })),
    )
    .await;
    state_of(&state, admin).await
}

/// Puts a key in place, or another one in place of it. What is there goes on
/// working until the new one is safely kept.
async fn set_key(
    State(state): State<AppState>,
    who: AtBrowser,
    client: ClientInfo,
    // Not into a type of its own: an error about it could repeat what was sent.
    body: Result<Json<Value>, axum::extract::rejection::JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let admin = admin(&who)?;
    if state.ai.claude().is_none() {
        return Err(off());
    }
    let key = body
        .ok()
        .and_then(|Json(v)| v["key"].as_str().map(claude::check_key))
        .unwrap_or(Err("ai_key_format"))
        .map_err(|code| invalid(code, "key"))?;
    let hint: String = {
        let k = key.expose();
        k[k.len() - 4..].to_owned()
    };
    let replaced = state.db.system_ai().await?.credential.is_some();
    let id = Uuid::new_v4();
    let vault = &state.ai.vault;
    vault
        .keep_key(id, &key)
        .await
        .map_err(|_| ApiError::new(StatusCode::CONFLICT, "org_key_store"))?;
    if let Err(e) = state.db.set_system_ai_key(admin, Some((id, &hint))).await {
        vault.drop_key(id);
        return Err(e.into());
    }
    vault.drop_keys(Some(id));
    state.ai.stop_organization(|_| true);
    note(
        &state,
        NewEvent::own("ai_key_set", admin)
            .from_device(client.device())
            .with(json!({ "replaced": replaced })),
    )
    .await;
    state_of(&state, admin).await
}

/// From here on nobody can use it, whatever is going on.
async fn remove_key(
    State(state): State<AppState>,
    who: AtBrowser,
    client: ClientInfo,
) -> Result<Json<Value>, ApiError> {
    let admin = admin(&who)?;
    state.db.set_system_ai_key(admin, None).await?;
    state.ai.stop_organization(|_| true);
    state.ai.vault.drop_keys(None);
    note(
        &state,
        NewEvent::own("ai_key_removed", admin).from_device(client.device()),
    )
    .await;
    state_of(&state, admin).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TestBody {
    /// The administrator has read that this can cost something.
    billable_ok: bool,
}

/// One tiny question to Claude, counted like any other. It works before the
/// provider is switched on, so that it can be tried first.
async fn test(
    State(state): State<AppState>,
    who: AtBrowser,
    client: ClientInfo,
    Json(body): Json<TestBody>,
) -> Result<Json<Value>, ApiError> {
    let admin = admin(&who)?;
    if !body.billable_ok {
        return Err(invalid("not_acknowledged", "billable_ok"));
    }
    limited(&state, "organization-test", admin, 5)?;
    if state.ai.claude().is_none() {
        return Err(off());
    }
    let settings = state.db.system_ai().await?;
    let credential = settings
        .credential
        .ok_or_else(|| ApiError::new(StatusCode::CONFLICT, "ai_key_missing"))?;
    let offer = Offer {
        model: Known::find(&settings.model).unwrap_or(&MODELS[0]),
        settings,
        credential,
    };
    let ask = Ask {
        model: offer.model.id.into(),
        instructions: "This is a connection test. Answer with the single word OK.".into(),
        turns: vec![Turn {
            person: true,
            text: "Is the connection working?".into(),
        }],
        max_tokens: 500,
    };
    let what = Use {
        request: Uuid::new_v4(),
        workspaces: Vec::new(),
        board: None,
        kind: "test",
    };
    let work = {
        let state = state.clone();
        // Goes on when the page is closed, so that it is counted as it was.
        async move {
            let place = state
                .ai
                .reserve(&state.db, &who, &offer, &what, &ask)
                .await?;
            let mut meter = Meter::default();
            let done = match state.ai.claude() {
                None => Err(Stop::Organization("org_ai_off")),
                Some(claude) => {
                    let mut on = |said: Said<'_>| meter.note(&said);
                    tokio::time::timeout(LONGEST, claude.answer(&place.owner, ask, &mut on))
                        .await
                        .unwrap_or(Err(Stop::Organization("org_unreachable")))
                }
            };
            // An answer that was cut short shows as well that it works.
            let done = match done {
                Err(Stop::TooLong) => Ok(()),
                other => other,
            };
            let outcome = done.map_or_else(Stop::code, |()| "done");
            place.settle(&state.db, outcome, &meter).await;
            Ok::<_, ApiError>(done)
        }
    };
    let done = tokio::spawn(work)
        .await
        .map_err(|_| ApiError::internal())??;
    let mut event = NewEvent::own("ai_provider_tested", admin).from_device(client.device());
    if done.is_err() {
        event = event.failed();
    }
    note(&state, event).await;
    done?;
    state_of(&state, admin).await
}

#[cfg(test)]
mod tests {
    use super::super::provider::Secret;
    use super::*;

    fn place(most: i64) -> Reserved {
        Reserved {
            owner: System {
                key: Secret::new("k".into()),
            },
            id: Uuid::nil(),
            user: Uuid::nil(),
            model: &MODELS[0],
            most,
            max_tokens: 2000,
        }
    }

    #[test]
    fn what_is_not_known_counts_as_the_most_it_can_be() {
        let (p, mut m) = (place(9_000), Meter::default());
        // Never sent: free.
        assert_eq!(p.result(&m), (Usage::default(), 0, true));
        m.note(&Said::Sent);
        assert_eq!(p.result(&m).1, 9_000);
        let used = |input, output, complete| Usage {
            input,
            output,
            us: false,
            complete,
        };
        // Broke off: the whole answer may have been written.
        m.note(&Said::Used(used(20_000, 3, false)));
        assert_eq!(p.result(&m).1, 2_000 + 1_000);
        assert!(!p.result(&m).2);
        m.note(&Said::Used(used(20_000, 600, true)));
        assert_eq!(p.result(&m), (used(20_000, 600, true), 2_300, true));
        // Turned away.
        m.note(&Said::Used(used(0, 0, true)));
        assert_eq!(p.result(&m).1, 0);
    }
}
