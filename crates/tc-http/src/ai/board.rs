//! What Crafty knows about a board: exactly what the person who asks
//! can see, with the counting done here and not by a model.
//!
//! Never in here: files, email addresses, custom fields, time entries, other
//! boards (except the visible end of a link), and anything that looks like a
//! password or a key. Descriptions and comments only when the person says so.

use super::actions::Known;
use crate::boards::require_board;
use crate::ApiError;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use tc_core::permissions::BoardAction;
use tc_store::ai::BoardExtras;
use tc_store::boards::{BoardCard, BoardDetail};
use tc_store::Db;
use uuid::Uuid;

const MAX_CARDS: usize = 250;
/// How much of the cards goes along, in characters, if nothing says less.
pub const MAX_CHARS: usize = 80_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Options {
    pub descriptions: bool,
    pub comments: bool,
}

/// Names cards `C1`, `C2`… A conversation keeps its names while the board changes.
#[derive(Debug, Clone, Default)]
pub struct Names(Vec<Uuid>);

impl Names {
    fn of(&mut self, card: Uuid) -> String {
        let at = self.0.iter().position(|c| *c == card).unwrap_or_else(|| {
            self.0.push(card);
            self.0.len() - 1
        });
        format!("C{}", at + 1)
    }
}

pub struct Snapshot {
    /// The counts, as the page shows them.
    pub facts: Value,
    /// Every card the model hears about, to turn `[C1]` into a link.
    pub sources: Vec<Value>,
    /// What is sent, word for word.
    pub text: String,
    pub sent: usize,
    pub left_out: usize,
    /// Whether the person may change this board, and what is on it to name.
    pub can_edit: bool,
    pub known: Known,
    /// The other boards that a linked card named here is on.
    pub other_boards: HashSet<Uuid>,
}

/// Reads the board as `user`; somebody without access gets what everybody
/// without access gets. `room` is for the cards, in characters.
#[allow(clippy::too_many_arguments)]
pub async fn read(
    db: &Db,
    user: Uuid,
    workspace: Uuid,
    board: Uuid,
    zone: &str,
    options: Options,
    room: usize,
    names: &mut Names,
) -> Result<Snapshot, ApiError> {
    let mut ws = db.begin_workspace(user, workspace).await?;
    let found = require_board(&mut ws, board, BoardAction::View).await?;
    let can_edit = !found.archived
        && require_board(&mut ws, board, BoardAction::Edit)
            .await
            .is_ok();
    let detail = ws.board_detail(board).await?;
    let extras = ws
        .board_extras(board, zone, options.descriptions, options.comments)
        .await?;
    ws.commit().await?;
    let mut s = describe(user, zone, &detail, &extras, room, names);
    s.can_edit = can_edit;
    Ok(s)
}

/// Whether the person can still see all of these boards.
pub async fn visible(db: &Db, user: Uuid, workspace: Uuid, boards: &[Uuid]) -> bool {
    let Ok(mut ws) = db.begin_workspace(user, workspace).await else {
        return false;
    };
    for b in boards {
        match require_board(&mut ws, *b, BoardAction::View).await {
            Ok(b) if !b.archived => {}
            _ => return false,
        }
    }
    true
}

/// Names of people and labels that go along, in characters each.
const MAX_NAMES: usize = 1_500;

/// As many of the names as fit.
fn some<'a>(names: impl Iterator<Item = &'a str>) -> Vec<String> {
    let mut size = 0;
    names
        .filter(|n| !n.trim().is_empty())
        .map(plain)
        .take_while(|n| {
            size += n.chars().count() + 3;
            size <= MAX_NAMES
        })
        .collect()
}

const PRIORITY: [&str; 5] = ["", "low", "medium", "high", "urgent"];

/// Leaves out a value that is nothing.
fn put(o: &mut Map<String, Value>, key: &str, v: Value) {
    let nothing = match &v {
        Value::Null => true,
        Value::Bool(b) => !b,
        Value::String(s) => s.is_empty(),
        Value::Array(a) => a.is_empty(),
        _ => false,
    };
    if !nothing {
        o.insert(key.into(), v);
    }
}

fn describe(
    user: Uuid,
    zone: &str,
    b: &BoardDetail,
    x: &BoardExtras,
    room: usize,
    names: &mut Names,
) -> Snapshot {
    let dates: HashMap<Uuid, _> = x.dates.iter().map(|d| (d.id, d)).collect();
    let here: HashMap<Uuid, &BoardCard> = b.cards.iter().map(|c| (c.id, c)).collect();
    let away: HashMap<Uuid, _> = x.elsewhere.iter().map(|c| (c.id, c)).collect();
    let people: HashMap<Uuid, &str> = b
        .people
        .iter()
        .map(|p| (p.id, p.display_name.as_str()))
        .collect();
    let labels: HashMap<Uuid, &str> = b.labels.iter().map(|l| (l.id, l.name.as_str())).collect();
    let person = |id: &Uuid| {
        if *id == user {
            "you (the person asking)".to_owned()
        } else {
            people.get(id).copied().unwrap_or("somebody").to_owned()
        }
    };

    let overdue = |c: &BoardCard| !c.due_complete && dates.get(&c.id).is_some_and(|d| d.past);
    let due_in = |c: &BoardCard| {
        dates
            .get(&c.id)
            .and_then(|d| d.due_in)
            .filter(|_| !c.due_complete && !overdue(c))
    };
    let blocked = |c: &BoardCard| !c.due_complete && c.blockers > 0;
    let mine = |c: &BoardCard| c.assignees.contains(&user);
    let count = |f: &dyn Fn(&BoardCard) -> bool| b.cards.iter().filter(|c| f(c)).count();
    let edges = |kind: &str| x.links.iter().filter(|l| l.kind == kind).count();
    let my_items = x.items.iter().filter(|i| i.assignee_id == Some(user));
    let facts = json!({
        "now": x.now,
        "weekday": x.weekday,
        "time_zone": zone,
        "cards": b.cards.len(),
        "open": count(&|c| !c.due_complete),
        "done": count(&|c| c.due_complete),
        "overdue": count(&overdue),
        "due_today": count(&|c| due_in(c) == Some(0)),
        "due_next_7_days": count(&|c| due_in(c).is_some_and(|d| (1..=7).contains(&d))),
        "no_due_date": count(&|c| !c.due_complete && c.due_at.is_none()),
        "blocked": count(&blocked),
        "unassigned": count(&|c| !c.due_complete && c.assignees.is_empty()),
        "urgent_or_high": count(&|c| !c.due_complete && c.priority >= 3),
        "mine": {
            "open": count(&|c| !c.due_complete && mine(c)),
            "overdue": count(&|c| mine(c) && overdue(c)),
            "due_today": count(&|c| mine(c) && due_in(c) == Some(0)),
            "blocked": count(&|c| mine(c) && blocked(c)),
            "checklist_items": my_items.count(),
        },
        "links": {
            "related": edges("related"),
            "duplicates": edges("duplicate"),
            "waiting": edges("blocked_by"),
        },
        "lists": b.lists.iter().map(|l| {
            let of = |done: bool| b.cards.iter().filter(|c| c.list_id == l.id && c.due_complete == done).count();
            json!({ "title": plain(&l.title), "open": of(false), "done": of(true) })
        }).collect::<Vec<_>>(),
    });

    // The cards that matter most first, in case not all of them fit.
    let mut order: Vec<&BoardCard> = b.cards.iter().collect();
    order.sort_by_key(|c| {
        (
            c.due_complete,
            !overdue(c),
            !due_in(c).is_some_and(|d| d <= 7),
            !(blocked(c) || mine(c)),
            -c.priority,
        )
    });

    let mut sources = Vec::new();
    let mut named: HashSet<Uuid> = HashSet::new();
    let mut other_boards = HashSet::new();
    let list_title: HashMap<Uuid, &str> =
        b.lists.iter().map(|l| (l.id, l.title.as_str())).collect();
    let mut source = |id: Uuid, names: &mut Names| -> Option<String> {
        let name = names.of(id);
        if !named.insert(id) {
            return Some(name);
        }
        if let Some(c) = here.get(&id) {
            sources.push(json!({
                "ref": name, "id": c.id, "board_id": b.board.id, "title": c.title,
                "list": list_title.get(&c.list_id), "done": c.due_complete, "overdue": overdue(c),
                "due": dates.get(&c.id).and_then(|d| d.due.clone()),
            }));
        } else {
            let c = away.get(&id)?;
            other_boards.insert(c.board_id);
            sources.push(json!({
                "ref": name, "id": c.id, "board_id": c.board_id, "title": c.title,
                "list": c.list_title, "board": c.board_title, "done": c.due_complete,
            }));
        }
        Some(name)
    };

    let mut cards = Vec::new();
    let mut size = 0;
    for c in &order {
        if cards.len() == MAX_CARDS {
            break;
        }
        let mut o = Map::new();
        put(&mut o, "ref", json!(names.of(c.id)));
        put(&mut o, "title", json!(plain(&c.title)));
        put(
            &mut o,
            "list",
            json!(plain(list_title.get(&c.list_id).copied().unwrap_or(""))),
        );
        put(&mut o, "done", json!(c.due_complete));
        put(
            &mut o,
            "priority",
            json!(PRIORITY.get(c.priority as usize).copied().unwrap_or("")),
        );
        let who: Vec<String> = c.assignees.iter().map(person).collect();
        put(&mut o, "assigned_to", json!(who));
        let tags: Vec<String> = c
            .labels
            .iter()
            .filter_map(|l| labels.get(l))
            .filter(|l| !l.is_empty())
            .map(|l| plain(l))
            .collect();
        put(&mut o, "labels", json!(tags));
        if let Some(d) = dates.get(&c.id) {
            put(&mut o, "start", json!(d.start));
            put(&mut o, "due", json!(d.due));
            put(&mut o, "overdue", json!(overdue(c)));
            put(&mut o, "due_today", json!(due_in(c) == Some(0)));
        }
        if c.checklist_total > 0 {
            let of = format!("{} of {} done", c.checklist_done, c.checklist_total);
            put(&mut o, "checklist", json!(of));
        }
        let mut linked =
            |key: &str, ids: Vec<Uuid>, o: &mut Map<String, Value>, names: &mut Names| {
                let refs: Vec<String> = ids.into_iter().filter_map(|i| source(i, names)).collect();
                put(o, key, json!(refs));
            };
        let from = |kind: &'static str| {
            let id = c.id;
            x.links
                .iter()
                .filter(move |l| l.kind == kind && l.card_id == id)
                .map(|l| l.other_id)
        };
        let to = |kind: &'static str| {
            let id = c.id;
            x.links
                .iter()
                .filter(move |l| l.kind == kind && l.other_id == id)
                .map(|l| l.card_id)
        };
        linked("blocked_by", from("blocked_by").collect(), &mut o, names);
        linked("blocks", to("blocked_by").collect(), &mut o, names);
        linked(
            "related",
            from("related").chain(to("related")).collect(),
            &mut o,
            names,
        );
        linked("duplicate_of", from("duplicate").collect(), &mut o, names);
        linked("has_duplicates", to("duplicate").collect(), &mut o, names);
        let items: Vec<Value> = x
            .items
            .iter()
            .filter(|i| i.card_id == c.id)
            .map(|i| {
                let mut o = Map::new();
                put(&mut o, "text", json!(plain(&i.text)));
                put(
                    &mut o,
                    "assigned_to",
                    json!(i.assignee_id.as_ref().map(person)),
                );
                put(&mut o, "due", json!(i.due));
                put(&mut o, "overdue", json!(i.past));
                put(&mut o, "due_today", json!(!i.past && i.due_in == Some(0)));
                Value::Object(o)
            })
            .collect();
        put(&mut o, "open_checklist_items", json!(items));
        if let Some((_, text)) = x.descriptions.iter().find(|(id, _)| *id == c.id) {
            put(&mut o, "description", json!(plain(text)));
        }
        let said: Vec<Value> = x
            .comments
            .iter()
            .filter(|m| m.card_id == c.id)
            .map(|m| json!({ "by": m.author, "at": m.at, "text": plain(&m.body) }))
            .collect();
        put(&mut o, "latest_comments", json!(said));
        let card = Value::Object(o);
        size += card.to_string().chars().count();
        if size > room && !cards.is_empty() {
            break;
        }
        source(c.id, names);
        cards.push(card);
    }

    let mut elsewhere = Vec::new();
    for c in &x.elsewhere {
        // Only the ones a sent card is linked to.
        if sources.iter().any(|s| s["id"] == json!(c.id)) {
            elsewhere.push(json!({
                "ref": names.of(c.id), "title": plain(&c.title), "board": plain(&c.board_title),
                "list": plain(&c.list_title), "done": c.due_complete,
            }));
        }
    }
    let left_out = b.cards.len() - cards.len();
    let known = Known {
        lists: b.lists.iter().map(|l| l.title.clone()).collect(),
        labels: b.labels.iter().map(|l| l.name.clone()).collect(),
        people: b.people.iter().map(|p| p.display_name.clone()).collect(),
        cards: sources
            .iter()
            .filter(|s| s["board_id"] == json!(b.board.id))
            .filter_map(|s| {
                let id = s["id"].as_str()?.parse().ok()?;
                Some((s["ref"].as_str()?.to_owned(), id))
            })
            .collect(),
    };
    let others = b.people.iter().filter(|p| p.id != user);
    let data = json!({
        "board": plain(&b.board.title),
        "counts": facts,
        "people": some(others.map(|p| p.display_name.as_str())),
        "labels": some(b.labels.iter().map(|l| l.name.as_str())),
        "cards": cards,
        "linked_cards_on_other_boards": elsewhere,
        "cards_left_out": left_out,
    });
    Snapshot {
        sent: cards.len(),
        text: serde_json::to_string(&data).unwrap_or_default(),
        facts,
        sources,
        left_out,
        can_edit: false,
        known,
        other_boards,
    }
}

/// Text as people wrote it, without what looks like a secret.
fn plain(text: &str) -> String {
    const MARKS: [&str; 14] = [
        "sk-",
        "kc_pat_",
        "kc_oat_",
        "kc_ort_",
        "ghp_",
        "gho_",
        "ghs_",
        "github_pat_",
        "glpat-",
        "xoxb-",
        "xoxp-",
        "AKIA",
        "AIza",
        "eyJ",
    ];
    const NAMES: [&str; 9] = [
        "password", "passwort", "passwd", "pwd", "secret", "token", "apikey", "api_key", "api-key",
    ];
    let named = |w: &str| {
        let w = w.to_ascii_lowercase();
        NAMES.iter().any(|n| w.ends_with(n))
    };
    let mut out = String::with_capacity(text.len());
    // After "password:" the next word is the password.
    let mut next_is_secret = false;
    for word in text.split_inclusive(char::is_whitespace) {
        let bare = word.trim_end();
        let space = &word[bare.len()..];
        let core = bare.trim_matches(|c: char| !c.is_alphanumeric() && c != '_' && c != '-');
        let marked = core.len() >= 16 && MARKS.iter().any(|m| core.contains(m));
        let split = bare.split_once(['=', ':']).filter(|(k, _)| {
            named(k.trim_matches(|c: char| !c.is_alphanumeric() && c != '_' && c != '-'))
        });
        if bare.is_empty() {
            out.push_str(space);
            continue;
        }
        let in_address = bare
            .split_once("://")
            .and_then(|(_, rest)| rest.split('/').next())
            .is_some_and(|host| host.contains('@'));
        if next_is_secret && !matches!(bare, "=" | ":" | "is") {
            out.push_str("[removed]");
            next_is_secret = false;
        } else if let Some((key, value)) = split {
            out.push_str(key);
            out.push_str(&bare[key.len()..key.len() + 1]);
            if value.is_empty() {
                next_is_secret = true;
            } else {
                out.push_str("[removed]");
            }
        } else if marked || in_address || bare.contains("-----BEGIN") {
            out.push_str("[removed]");
        } else {
            out.push_str(bare);
        }
        out.push_str(space);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::plain;

    #[test]
    fn secrets_are_left_out_and_words_are_not() {
        for same in [
            "Reset the password page",
            "Token list: 3 open",
            "Ship v2: today",
            "See https://example.com/a?b=c",
            "  Two  spaces\n- a list",
        ] {
            assert_eq!(plain(same), same);
        }
        for (text, clean) in [
            ("password: hunter2 please", "password: [removed] please"),
            ("DB_PASSWORD=hunter2", "DB_PASSWORD=[removed]"),
            ("use sk-abcdefghijklmnop123 now", "use [removed] now"),
            ("(kc_pat_0123456789abcdef)", "[removed]"),
            ("postgres://user:pass@db.example/x here", "[removed] here"),
        ] {
            assert_eq!(plain(text), clean);
        }
    }
}
