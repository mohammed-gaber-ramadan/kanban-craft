//! Work across boards and workspaces (ADR-0046): which of them somebody means,
//! which of those they may see, and the facts about them. Needs no AI; the
//! briefing on Home and My work, the reports to copy and Crafty all read here.
//!
//! What somebody may see is decided where it always is: each workspace is
//! opened in the person's own context, its boards pass the same role check as
//! the board page, and row-level security holds below that. A board or a
//! workspace they can't see looks like one that doesn't exist.

use crate::ai::limited;
use crate::boards::board_allows;
use crate::session::AtBrowser;
use crate::{ApiError, AppState};
use axum::extract::State;
use axum::http::StatusCode;
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use tc_core::permissions::BoardAction;
use tc_store::overview::{Card, Clock, Numbers, Overview, Want, QUIET_DAYS};
use tc_store::Db;
use uuid::Uuid;

/// More than this in one choice is not a choice any more.
const MAX_CHOSEN: usize = 300;
/// Cards, items and so on that go to the page, altogether.
const SHOWN: usize = 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Due {
    Overdue,
    Today,
    Week,
    Month,
    None,
}

impl Due {
    pub fn id(self) -> &'static str {
        match self {
            Self::Overdue => "overdue",
            Self::Today => "today",
            Self::Week => "week",
            Self::Month => "month",
            Self::None => "none",
        }
    }
}

/// What a question or a briefing is about. Without a workspace or a board it is
/// everything the person can open.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Scope {
    pub workspaces: Vec<Uuid>,
    pub boards: Vec<Uuid>,
    /// Only cards assigned to them.
    pub mine: bool,
    pub due: Option<Due>,
    pub priority: Option<i16>,
    pub blocked: bool,
}

impl Scope {
    /// In one order, so that the same choice is the same scope.
    pub fn checked(mut self) -> Result<Self, ApiError> {
        let bad = self.workspaces.len() + self.boards.len() > MAX_CHOSEN
            || self.priority.is_some_and(|p| !(0..=4).contains(&p));
        if bad {
            return Err(ApiError {
                status: StatusCode::UNPROCESSABLE_ENTITY,
                code: "invalid_scope",
                field: Some("scope"),
            });
        }
        for ids in [&mut self.workspaces, &mut self.boards] {
            ids.sort_unstable();
            ids.dedup();
        }
        Ok(self)
    }

    /// Whether it leaves out some cards of the boards it is about.
    pub fn narrowed(&self) -> bool {
        self.mine || self.due.is_some() || self.priority.is_some() || self.blocked
    }
}

pub struct Place {
    pub id: Uuid,
    pub title: String,
    pub background: String,
    pub private: bool,
}

/// A workspace the person is in, with the boards they can open.
pub struct Space {
    pub id: Uuid,
    pub name: String,
    pub archived: bool,
    pub theme: Value,
    pub logo_version: Option<i64>,
    pub boards: Vec<Place>,
}

/// Everything this person could ask about.
pub async fn spaces(db: &Db, user: Uuid) -> Result<Vec<Space>, ApiError> {
    let mut out = Vec::new();
    for w in db.list_workspaces(user).await? {
        // Removed in this very moment: then it isn't theirs any more.
        let Ok(mut ws) = db.begin_workspace(user, w.id).await else {
            continue;
        };
        let boards = ws.list_boards(false, None).await?;
        let boards = boards
            .into_iter()
            .filter(|b| board_allows(&ws, b, BoardAction::View))
            .map(|b| Place {
                id: b.id,
                title: b.title,
                background: b.background,
                private: b.visibility == "private",
            })
            .collect();
        ws.commit().await?;
        out.push(Space {
            id: w.id,
            name: w.name,
            archived: w.archived,
            theme: w.theme.0,
            logo_version: w.logo_version,
            boards,
        });
    }
    Ok(out)
}

/// The boards a scope means, workspace by workspace.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Chosen {
    pub boards: Vec<(Uuid, Vec<Uuid>)>,
    /// Chosen, but not there for this person (any more). Never which ones.
    pub missing: usize,
}

impl Chosen {
    pub fn workspaces(&self) -> Vec<Uuid> {
        self.boards.iter().map(|(w, _)| *w).collect()
    }

    pub fn all(&self) -> Vec<(Uuid, Uuid)> {
        self.boards
            .iter()
            .flat_map(|(w, all)| all.iter().map(|b| (*w, *b)))
            .collect()
    }
}

pub fn choose(spaces: &[Space], scope: &Scope) -> Chosen {
    let everything = scope.workspaces.is_empty() && scope.boards.is_empty();
    let workspaces: HashSet<Uuid> = scope.workspaces.iter().copied().collect();
    let boards: HashSet<Uuid> = scope.boards.iter().copied().collect();
    let mut out = Chosen::default();
    let mut found = 0;
    for s in spaces {
        let whole = everything || workspaces.contains(&s.id);
        found += usize::from(workspaces.contains(&s.id));
        found += s.boards.iter().filter(|b| boards.contains(&b.id)).count();
        let here: Vec<Uuid> = s
            .boards
            .iter()
            .filter(|b| whole || boards.contains(&b.id))
            .map(|b| b.id)
            .collect();
        if !here.is_empty() {
            out.boards.push((s.id, here));
        }
    }
    out.missing = workspaces.len() + boards.len() - found;
    out
}

/// Whether the person can still see all of these boards, `(workspace, board)`.
pub async fn visible(db: &Db, user: Uuid, boards: &[(Uuid, Uuid)]) -> bool {
    let mut by: HashMap<Uuid, HashSet<Uuid>> = HashMap::new();
    for (w, b) in boards {
        by.entry(*w).or_default().insert(*b);
    }
    for (w, wanted) in by {
        let Ok(mut ws) = db.begin_workspace(user, w).await else {
            return false;
        };
        let Ok(all) = ws.list_boards(false, None).await else {
            return false;
        };
        let seen = all
            .iter()
            .filter(|b| wanted.contains(&b.id) && board_allows(&ws, b, BoardAction::View))
            .count();
        if seen != wanted.len() {
            return false;
        }
    }
    true
}

/// A board with its numbers.
pub struct Project {
    pub id: Uuid,
    pub workspace: Uuid,
    pub title: String,
    pub numbers: Numbers,
    /// Days since anything happened there.
    pub quiet: Option<i32>,
    /// Only for all of a board's cards, not for some of them.
    pub health: Option<Health>,
}

/// How a board is doing, by rules anybody can check (ADR-0046).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Health {
    pub state: &'static str,
    /// What was found, and how often.
    pub reasons: Vec<(&'static str, i64)>,
}

/// From this many overdue cards on, a board needs attention whatever they are.
const MANY_OVERDUE: i64 = 3;

pub fn health(n: &Numbers, quiet: Option<i32>) -> Health {
    let quiet = i64::from(quiet.unwrap_or(0));
    let silent = n.open > 0 && quiet >= i64::from(QUIET_DAYS);
    let reasons: Vec<(&'static str, i64)> = [
        ("overdue_important", n.overdue_important),
        ("overdue", n.overdue),
        ("blocked_soon", n.blocked_soon),
        ("blocked", n.blocked),
        ("unassigned_important", n.unassigned_important),
        ("deadline_conflicts", n.conflicts),
        ("quiet_days", if silent { quiet } else { 0 }),
    ]
    .into_iter()
    .filter(|(_, n)| *n > 0)
    .collect();
    let state = if n.open == 0 {
        "no_open_work"
    } else if n.overdue_important > 0 || n.overdue >= MANY_OVERDUE || n.blocked_soon > 0 {
        "needs_attention"
    } else if reasons.is_empty() {
        "on_track"
    } else {
        "watch"
    };
    Health { state, reasons }
}

/// The facts about the chosen boards.
pub struct Seen {
    pub clock: Clock,
    pub zone: String,
    pub scope: Scope,
    /// Worst first.
    pub projects: Vec<Project>,
    /// What each workspace said, in their order.
    pub parts: Vec<(Uuid, Overview)>,
}

/// What a question may say about where to look first.
#[derive(Default)]
pub struct Hints {
    pub words: Vec<String>,
    pub named: Vec<Uuid>,
}

impl Hints {
    /// Longer words of a question, and the boards it names.
    pub fn of(question: &str, spaces: &[Space]) -> Self {
        const COMMON: [&str; 36] = [
            "what",
            "which",
            "when",
            "where",
            "with",
            "have",
            "that",
            "this",
            "these",
            "those",
            "from",
            "about",
            "card",
            "cards",
            "task",
            "tasks",
            "board",
            "boards",
            "project",
            "projects",
            "work",
            "show",
            "list",
            "week",
            "today",
            "tomorrow",
            "overdue",
            "late",
            "blocked",
            "urgent",
            "deadlines",
            "assigned",
            "report",
            "make",
            "only",
            "days",
        ];
        let low = question.to_lowercase();
        let words = low
            .split(|c: char| !c.is_alphanumeric())
            .filter(|w| w.chars().count() >= 4 && !COMMON.contains(w))
            .take(8)
            // The beginning of a word in a title: "late" isn't in "Translate".
            .flat_map(|w| [format!("{w}%"), format!("% {w}%")])
            .collect();
        let named = spaces
            .iter()
            .flat_map(|s| &s.boards)
            .filter(|b| b.title.chars().count() >= 3 && low.contains(&b.title.to_lowercase()))
            .map(|b| b.id)
            .take(50)
            .collect();
        Self { words, named }
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn read(
    db: &Db,
    user: Uuid,
    zone: &str,
    spaces: &[Space],
    chosen: &Chosen,
    scope: &Scope,
    hints: &Hints,
    cards: i64,
) -> Result<Seen, ApiError> {
    db.known_time_zone(zone).await?;
    let clock = db.clock(zone).await?;
    let mut projects = Vec::new();
    let mut parts = Vec::new();
    let look = |at: usize| async move {
        let Some((id, boards)) = chosen.boards.get(at) else {
            return Ok(None);
        };
        let want = Want {
            boards,
            zone,
            mine: scope.mine,
            due: scope.due.map(Due::id),
            priority: scope.priority,
            blocked: scope.blocked,
            words: &hints.words,
            named: &hints.named,
            cards,
        };
        let mut ws = db.begin_workspace(user, *id).await?;
        let o = ws.overview(&want).await?;
        ws.commit().await?;
        Ok::<_, ApiError>(Some((*id, o)))
    };
    // Three workspaces at a time: quicker, without one person taking every
    // connection to the database.
    let mut found = Vec::new();
    for at in (0..chosen.boards.len()).step_by(3) {
        let (a, b, c) = tokio::try_join!(look(at), look(at + 1), look(at + 2))?;
        found.extend([a, b, c].into_iter().flatten());
    }
    for (id, o) in found {
        let boards = chosen.boards.iter().find(|(w, _)| *w == id);
        let (Some(space), Some((_, boards))) = (spaces.iter().find(|s| s.id == id), boards) else {
            continue;
        };
        for b in space.boards.iter().filter(|b| boards.contains(&b.id)) {
            // No row, but still there: it has no (fitting) cards. Without a
            // last day it was closed to them a moment ago.
            let Some((_, quiet)) = o.last.iter().find(|(x, _)| *x == b.id) else {
                continue;
            };
            let numbers = o.boards.iter().find(|n| n.board_id == b.id);
            let numbers = numbers.cloned().unwrap_or_default();
            projects.push(Project {
                id: b.id,
                workspace: id,
                title: b.title.clone(),
                quiet: *quiet,
                health: (!scope.narrowed()).then(|| health(&numbers, *quiet)),
                numbers,
            });
        }
        parts.push((id, o));
    }
    let weight = |p: &Project| {
        let n = &p.numbers;
        let state = p.health.as_ref().map_or(0, |h| match h.state {
            "needs_attention" => 0,
            "watch" => 1,
            "on_track" => 2,
            _ => 3,
        });
        (state, -n.overdue_important, -n.overdue, -n.blocked, -n.open)
    };
    projects.sort_by(|a, b| {
        (weight(a), a.title.to_lowercase(), a.id).cmp(&(weight(b), b.title.to_lowercase(), b.id))
    });
    Ok(Seen {
        clock,
        zone: zone.to_owned(),
        scope: scope.clone(),
        projects,
        parts,
    })
}

/// The cards of all workspaces, the ones that matter most first.
fn by_weight(c: &Card) -> impl Ord {
    (
        !c.named,
        !c.hit,
        c.rank > 3,
        c.tier,
        -c.priority,
        c.due.is_none(),
        c.due.clone(),
        c.rank,
        c.id,
    )
}

impl Seen {
    pub fn cards(&self) -> Vec<(Uuid, &Card)> {
        let mut all: Vec<(Uuid, &Card)> = self
            .parts
            .iter()
            .flat_map(|(w, o)| o.cards.iter().map(|c| (*w, c)))
            .collect();
        all.sort_by_key(|(_, c)| by_weight(c));
        all
    }

    /// Everybody with open work, once, in whichever workspaces it is.
    pub fn people(&self) -> Vec<tc_store::overview::Load> {
        let mut all: HashMap<Uuid, tc_store::overview::Load> = HashMap::new();
        for p in self.parts.iter().flat_map(|(_, o)| &o.people) {
            let sum = all.entry(p.user_id).or_default();
            sum.user_id = p.user_id;
            if sum.name.is_empty() {
                sum.name.clone_from(&p.name);
            }
            sum.open += p.open;
            sum.overdue += p.overdue;
            sum.due_week += p.due_week;
            sum.blocked += p.blocked;
            sum.estimated += p.estimated;
            sum.without_estimate += p.without_estimate;
            sum.logged += p.logged;
            sum.shared += p.shared;
            sum.items += p.items;
        }
        let mut all: Vec<_> = all.into_values().collect();
        all.sort_by(|a, b| {
            (-a.open, a.name.to_lowercase(), a.user_id).cmp(&(
                -b.open,
                b.name.to_lowercase(),
                b.user_id,
            ))
        });
        all
    }

    /// Every number, counted here and nowhere else.
    pub fn facts(&self) -> Value {
        let sum = |f: &dyn Fn(&Numbers) -> i64| -> i64 {
            self.projects.iter().map(|p| f(&p.numbers)).sum()
        };
        let parts = || self.parts.iter().map(|(_, o)| o);
        let items = |f: &dyn Fn(&tc_store::overview::ItemNumbers) -> i64| -> i64 {
            parts().flat_map(|o| &o.item_numbers).map(f).sum()
        };
        let done = |f: &dyn Fn(&tc_store::overview::FinishedNumbers) -> i64| -> i64 {
            parts().flat_map(|o| &o.finished_numbers).map(f).sum()
        };
        let in_state = |s: &str| {
            let of = |p: &&Project| p.health.as_ref().is_some_and(|h| h.state == s);
            self.projects.iter().filter(of).count()
        };
        let changes: i64 = parts().flat_map(|o| &o.changed).map(|(_, n)| n).sum();
        let waiting = parts().flat_map(|o| &o.holding).filter(|h| h.mine).count();
        let mine = json!({
            "open": sum(&|n| n.mine_open),
            "overdue": sum(&|n| n.mine_overdue),
            "due_today": sum(&|n| n.mine_today),
            "due_next_7_days": sum(&|n| n.mine_week),
            "blocked": sum(&|n| n.mine_blocked),
            "no_due_date": sum(&|n| n.mine_no_due),
            "others_wait_for": waiting,
            "estimated_minutes": sum(&|n| n.mine_estimated),
            "remaining_minutes": sum(&|n| n.mine_remaining),
            "without_estimate": sum(&|n| n.mine_without_estimate),
            "logged_minutes": sum(&|n| n.mine_logged),
            "checklist_items": items(&|n| n.open),
            "checklist_items_overdue": items(&|n| n.overdue),
            "checklist_items_due_today": items(&|n| n.due_today),
            "checklist_items_due_next_7_days": items(&|n| n.due_week),
        });
        let completed = json!({
            "today": done(&|n| n.today),
            "yesterday": done(&|n| n.yesterday),
            "this_week": done(&|n| n.this_week),
            "last_7_days": done(&|n| n.last_week),
            "mine_today": done(&|n| n.mine_today),
            "mine_yesterday": done(&|n| n.mine_yesterday),
            "mine_this_week": done(&|n| n.mine_this_week),
        });
        let health = if self.scope.narrowed() {
            Value::Null
        } else {
            json!({
                "needs_attention": in_state("needs_attention"),
                "watch": in_state("watch"),
                "on_track": in_state("on_track"),
                "no_open_work": in_state("no_open_work"),
            })
        };
        json!({
            "now": self.clock.now,
            "weekday": self.clock.weekday,
            "time_zone": self.zone,
            "yesterday": self.clock.yesterday,
            "week_start": self.clock.week_start,
            "week_ago": self.clock.week_ago,
            "week_ahead": self.clock.week_ahead,
            "workspaces": self.parts.len(),
            "boards": self.projects.len(),
            "open": sum(&|n| n.open),
            "done": sum(&|n| n.done),
            "overdue": sum(&|n| n.overdue),
            "due_today": sum(&|n| n.due_today),
            "due_next_7_days": sum(&|n| n.due_week),
            "no_due_date": sum(&|n| n.no_due),
            "blocked": sum(&|n| n.blocked),
            "unassigned": sum(&|n| n.unassigned),
            "urgent_or_high": sum(&|n| n.important),
            "urgent_or_high_unassigned": sum(&|n| n.unassigned_important),
            "due_before_what_they_wait_for": sum(&|n| n.conflicts),
            "unchanged_for_14_days": sum(&|n| n.quiet),
            "over_estimate": sum(&|n| n.over_estimate),
            "estimated_minutes": sum(&|n| n.estimated),
            "without_estimate": sum(&|n| n.without_estimate),
            "logged_minutes": sum(&|n| n.logged),
            "changes_since_yesterday": changes,
            "mine": mine,
            "completed": completed,
            "health": health,
        })
    }
}

pub fn health_json(h: Option<&Health>) -> Value {
    h.map_or(Value::Null, |h| {
        let reasons: Vec<Value> = h
            .reasons
            .iter()
            .map(|(code, n)| json!({ "code": code, "count": n }))
            .collect();
        json!({ "state": h.state, "reasons": reasons })
    })
}

/// The choice there is, as the page shows it. `allowed`: workspaces where the
/// organization's AI may be used.
pub fn spaces_json(spaces: &[Space], allowed: &[Uuid]) -> Value {
    spaces
        .iter()
        .map(|s| {
            json!({
                "id": s.id, "name": s.name, "archived": s.archived, "theme": s.theme,
                "logo_version": s.logo_version, "organization": allowed.contains(&s.id),
                "boards": s.boards.iter().map(|b| json!({
                    "id": b.id, "title": b.title, "background": b.background, "private": b.private,
                })).collect::<Vec<_>>(),
            })
        })
        .collect()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OverviewBody {
    tz: String,
    #[serde(default)]
    scope: Scope,
}

type Of<'a, T> = Vec<(Uuid, &'a T)>;

/// One kind of row of every workspace, with the workspace it is from.
fn every<'a, T>(seen: &'a Seen, rows: impl Fn(&'a Overview) -> &'a Vec<T>) -> Of<'a, T> {
    seen.parts
        .iter()
        .flat_map(|(w, o)| rows(o).iter().map(|x| (*w, x)))
        .collect()
}

/// The facts without any AI: for the briefing and the reports to copy.
pub async fn show(
    State(state): State<AppState>,
    who: AtBrowser,
    Json(body): Json<OverviewBody>,
) -> Result<Json<Value>, ApiError> {
    limited(&state, "overview", who.user.id, 60)?;
    let (db, user) = (&state.db, who.user.id);
    let scope = body.scope.checked()?;
    let spaces = spaces(db, user).await?;
    let chosen = choose(&spaces, &scope);
    let limit = i64::try_from(SHOWN).unwrap_or(0);
    let seen = read(
        db,
        user,
        &body.tz,
        &spaces,
        &chosen,
        &scope,
        &Hints::default(),
        limit,
    )
    .await?;
    let facts = seen.facts();
    let covered: HashSet<Uuid> = seen.projects.iter().map(|p| p.id).collect();
    let card = |w: &Uuid, c: &Card| {
        // What it waits for, where that is among the boards this is about.
        let waits_for: Vec<&str> = seen
            .parts
            .iter()
            .flat_map(|(_, o)| &o.edges)
            .filter(|e| e.card == c.id && covered.contains(&e.blocker_board))
            .map(|e| e.blocker_title.as_str())
            .collect();
        json!({
            "id": c.id, "workspace_id": w, "board_id": c.board_id, "title": c.title, "list": c.list,
            "priority": c.priority, "done": c.done, "due": c.due, "due_in": c.due_in, "overdue": c.overdue,
            "mine": c.mine, "people": c.people, "blocked": c.blockers > 0, "conflict": c.conflict,
            "estimate": c.estimate, "logged": c.logged, "waits_for": waits_for,
        })
    };
    let mut items = every(&seen, |o| &o.items);
    items.sort_by(|(_, a), (_, b)| (a.due.is_none(), &a.due).cmp(&(b.due.is_none(), &b.due)));
    let mut finished = every(&seen, |o| &o.finished);
    finished.sort_by(|(_, a), (_, b)| b.at.cmp(&a.at));
    let mut finished_items = every(&seen, |o| &o.finished_items);
    finished_items.sort_by(|(_, a), (_, b)| b.at.cmp(&a.at));
    let mut holding = every(&seen, |o| &o.holding);
    holding.sort_by_key(|(_, h)| -h.waiting);
    let mut changes = every(&seen, |o| &o.changes);
    changes.sort_by(|(_, a), (_, b)| b.at.cmp(&a.at));
    let over = every(&seen, |o| &o.over);
    let people = if scope.mine {
        Vec::new()
    } else {
        seen.people()
    };
    let cards: Vec<Value> = seen
        .cards()
        .iter()
        .take(SHOWN)
        .map(|(w, c)| card(w, c))
        .collect();
    let left_out = facts["open"].as_i64().unwrap_or(0) - i64::try_from(cards.len()).unwrap_or(0);
    Ok(Json(json!({
        "user_id": user,
        "facts": facts,
        "places": spaces_json(&spaces, &[]),
        "missing": chosen.missing,
        "projects": seen.projects.iter().map(|p| { let n = &p.numbers; json!({
            "id": p.id, "workspace_id": p.workspace, "title": p.title, "open": n.open, "done": n.done,
            "overdue": n.overdue, "due_today": n.due_today, "due_week": n.due_week, "blocked": n.blocked,
            "unassigned": n.unassigned, "no_due": n.no_due, "estimated": n.estimated, "logged": n.logged,
            "without_estimate": n.without_estimate, "quiet": p.quiet,
            "health": health_json(p.health.as_ref()),
        }) }).collect::<Vec<_>>(),
        "cards": cards,
        "left_out": left_out.max(0),
        "over_estimate": over.iter().take(SHOWN).map(|(w, c)| card(w, c)).collect::<Vec<_>>(),
        "items": items.iter().take(SHOWN).map(|(w, i)| json!({
            "id": i.id, "text": i.text, "card_id": i.card_id, "card": i.card_title, "workspace_id": w,
            "board_id": i.board_id, "due": i.due, "due_in": i.due_in, "overdue": i.overdue,
        })).collect::<Vec<_>>(),
        "completed": finished.iter().take(SHOWN).map(|(w, f)| json!({
            "id": f.id, "workspace_id": w, "board_id": f.board_id, "title": f.title, "at": f.at,
            "days_ago": f.days_ago, "this_week": f.this_week, "mine": f.mine, "by": f.by_name,
        })).collect::<Vec<_>>(),
        "completed_items": finished_items.iter().take(SHOWN).map(|(w, f)| json!({
            "id": f.id, "text": f.text, "card_id": f.card_id, "card": f.card_title, "workspace_id": w,
            "board_id": f.board_id, "at": f.at, "days_ago": f.days_ago, "this_week": f.this_week,
        })).collect::<Vec<_>>(),
        "holding": holding.iter().take(SHOWN).map(|(w, h)| json!({
            "id": h.id, "workspace_id": w, "board_id": h.board_id, "title": h.title, "overdue": h.overdue,
            "due": h.due, "due_in": h.due_in, "mine": h.mine, "waiting": h.waiting,
        })).collect::<Vec<_>>(),
        "changes": changes.iter().take(SHOWN).map(|(w, c)| json!({
            "kind": c.kind, "who": c.who, "me": c.me, "card_id": c.card_id, "card": c.card_title,
            "workspace_id": w, "board_id": c.board_id, "at": c.at, "times": c.times,
        })).collect::<Vec<_>>(),
        "people": people.iter().take(SHOWN).map(|p| json!({
            "id": p.user_id, "name": p.name, "open": p.open, "shared": p.shared, "overdue": p.overdue,
            "due_week": p.due_week, "blocked": p.blocked, "items": p.items, "estimated": p.estimated,
            "without_estimate": p.without_estimate, "logged": p.logged,
        })).collect::<Vec<_>>(),
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn n(f: impl Fn(&mut Numbers)) -> Numbers {
        let mut n = Numbers {
            open: 5,
            ..Numbers::default()
        };
        f(&mut n);
        n
    }

    #[test]
    fn a_boards_health_follows_from_what_was_counted() {
        let state = |x: Numbers, quiet| health(&x, quiet).state;
        assert_eq!(state(n(|_| ()), Some(1)), "on_track");
        assert_eq!(state(n(|x| x.open = 0), Some(90)), "no_open_work");
        assert_eq!(state(n(|x| x.overdue = 2), Some(0)), "watch");
        assert_eq!(state(n(|x| x.overdue = 3), Some(0)), "needs_attention");
        let one = n(|x| {
            x.overdue = 1;
            x.overdue_important = 1;
        });
        assert_eq!(state(one.clone(), Some(0)), "needs_attention");
        assert_eq!(
            health(&one, Some(20)).reasons,
            [("overdue_important", 1), ("overdue", 1), ("quiet_days", 20)]
        );
        assert_eq!(state(n(|x| x.blocked = 1), Some(0)), "watch");
        let soon = n(|x| {
            x.blocked = 1;
            x.blocked_soon = 1;
        });
        assert_eq!(state(soon, Some(0)), "needs_attention");
        assert_eq!(state(n(|_| ()), Some(QUIET_DAYS)), "watch");
        assert_eq!(state(n(|_| ()), None), "on_track");
    }

    #[test]
    fn a_choice_means_only_what_is_there() {
        let id = Uuid::from_u128;
        let board = |n| Place {
            id: id(n),
            title: format!("Board {n}"),
            background: String::new(),
            private: false,
        };
        let space = |n, boards: Vec<Place>| Space {
            id: id(n),
            name: String::new(),
            archived: false,
            theme: Value::Null,
            logo_version: None,
            boards,
        };
        let all = [
            space(1, vec![board(11), board(12)]),
            space(2, vec![board(21)]),
            space(3, vec![]),
        ];
        let pick = |w: &[u128], b: &[u128]| {
            let scope = Scope {
                workspaces: w.iter().map(|x| id(*x)).collect(),
                boards: b.iter().map(|x| id(*x)).collect(),
                ..Scope::default()
            };
            choose(&all, &scope)
        };
        assert_eq!(pick(&[], &[]).all().len(), 3);
        assert_eq!(pick(&[1], &[12, 21]).all().len(), 3);
        assert_eq!(pick(&[], &[12]).all(), [(id(1), id(12))]);
        assert_eq!(pick(&[3], &[]), Chosen::default());
        let c = pick(&[2, 9], &[99]);
        assert_eq!((c.all().len(), c.missing), (1, 2));
        // Everything chosen is gone: that is nothing, not everything.
        assert!(pick(&[9], &[]).boards.is_empty());
    }
}
