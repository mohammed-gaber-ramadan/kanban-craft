//! The board's filters and view sorts on the server, for clients that can't run
//! the website's code (AI assistants and the project agent).
//!
//! A saved filter is the filter part of a board's address (`q=…&p=4,3`). The
//! website reads it in `web/src/lib/view-state.ts` and matches cards in
//! `web/src/lib/filters.ts`; this must give the same cards. Both sides are
//! tested with the same examples: `web/src/lib/filter-cases.json`.

use serde_json::Value;
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use time::format_description::well_known::Rfc3339;
use time::{Date, OffsetDateTime};

pub const DUE: [&str; 5] = ["overdue", "today", "week", "upcoming", "none"];
pub const RELATIONS: [&str; 6] = ["blocked", "blocking", "related", "duplicate", "any", "none"];
pub const SORTS: [&str; 7] = [
    "manual", "priority", "due", "created", "updated", "title", "votes",
];
pub const FIELD_OPS: [&str; 5] = ["has", "none", "is", "gt", "lt"];
const MAX_FIELDS: usize = 10;

#[derive(Debug, Clone, PartialEq, Default)]
pub struct FieldFilter {
    pub id: String,
    pub op: String,
    pub value: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Filter {
    pub q: String,
    pub members: Vec<String>,
    pub unassigned: bool,
    pub labels: Vec<String>,
    pub priorities: Vec<u8>,
    pub due: Vec<String>,
    pub mine: bool,
    /// `Some(true)`: complete ones; `Some(false)`: open ones.
    pub done: Option<bool>,
    pub fields: Vec<FieldFilter>,
    pub relations: Vec<String>,
}

// ------------------------------------------------------------- the address

fn is_id(raw: &str) -> bool {
    raw.len() == 36 && raw.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
}

/// Percent-decoding; `None` when the result isn't text.
fn decode(raw: &str, plus: bool) -> Option<String> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = |at: usize| {
            bytes
                .get(at)
                .and_then(|b| (*b as char).to_digit(16))
                .map(|d| d as u8)
        };
        match bytes[i] {
            b'%' => match (hex(i + 1), hex(i + 2)) {
                (Some(a), Some(b)) => {
                    out.push(a * 16 + b);
                    i += 2;
                }
                // In an address a stray % stays; as a value it is malformed.
                _ if plus => out.push(b'%'),
                _ => return None,
            },
            b'+' if plus => out.push(b' '),
            b => out.push(b),
        }
        i += 1;
    }
    if plus {
        Some(String::from_utf8_lossy(&out).into_owned())
    } else {
        String::from_utf8(out).ok()
    }
}

fn encode(raw: &str, keep: &[u8], plus: bool) -> String {
    raw.bytes()
        .map(|b| match b {
            b if b.is_ascii_alphanumeric() || keep.contains(&b) => (b as char).to_string(),
            b' ' if plus => "+".into(),
            b => format!("%{b:02X}"),
        })
        .collect()
}

fn list(raw: &str) -> impl Iterator<Item = &str> {
    raw.split(',').filter(|x| !x.is_empty())
}

impl Filter {
    /// Reads the filter part of a board's address; what makes no sense in it is
    /// left out, as on the website.
    pub fn parse(query: &str) -> Self {
        let mut given: HashMap<String, String> = HashMap::new();
        for pair in query.trim_start_matches('?').split('&') {
            let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
            let key = decode(k, true).unwrap_or_default();
            given
                .entry(key)
                .or_insert_with(|| decode(v, true).unwrap_or_default());
        }
        let get = |k: &str| given.get(k).map_or("", String::as_str);
        let ids = |k: &str| -> Vec<String> {
            list(get(k))
                .filter(|x| is_id(x))
                .map(str::to_owned)
                .collect()
        };
        let mut priorities = Vec::new();
        for p in list(get("p")).filter_map(|p| p.trim().parse::<u8>().ok()) {
            if p <= 4 && !priorities.contains(&p) {
                priorities.push(p);
            }
        }
        let fields = list(get("cf"))
            .filter_map(|item| {
                let mut parts = item.splitn(3, ':');
                let (id, op) = (parts.next()?, parts.next()?);
                if !is_id(id) || !FIELD_OPS.contains(&op) {
                    return None;
                }
                let value = match parts.next() {
                    Some(raw) => {
                        let v: String = decode(raw, false)?.chars().take(100).collect();
                        Some(v).filter(|v| !v.is_empty())
                    }
                    None => None,
                };
                Some(FieldFilter {
                    id: id.into(),
                    op: op.into(),
                    value,
                })
            })
            .take(MAX_FIELDS)
            .collect();
        let wanted: Vec<&str> = list(get("r")).collect();
        Self {
            q: get("q").chars().take(100).collect(),
            members: ids("m"),
            unassigned: get("u") == "1",
            labels: ids("l"),
            priorities,
            due: list(get("d"))
                .filter(|d| DUE.contains(d))
                .map(str::to_owned)
                .collect(),
            mine: get("mine") == "1",
            done: match get("s") {
                "open" => Some(false),
                "done" => Some(true),
                _ => None,
            },
            fields,
            relations: RELATIONS
                .iter()
                .filter(|r| wanted.contains(r))
                .map(|r| (*r).to_owned())
                .collect(),
        }
    }

    /// The same text the website saves for this filter.
    pub fn to_query(&self) -> String {
        let mut pairs: Vec<(&str, String)> = Vec::new();
        let q = self.q.trim();
        if !q.is_empty() {
            pairs.push(("q", q.into()));
        }
        if !self.members.is_empty() {
            pairs.push(("m", self.members.join(",")));
        }
        if self.unassigned {
            pairs.push(("u", "1".into()));
        }
        if !self.labels.is_empty() {
            pairs.push(("l", self.labels.join(",")));
        }
        if !self.priorities.is_empty() {
            let mut p = self.priorities.clone();
            p.sort_unstable_by(|a, b| b.cmp(a));
            let p: Vec<String> = p.iter().map(u8::to_string).collect();
            pairs.push(("p", p.join(",")));
        }
        if !self.due.is_empty() {
            pairs.push(("d", self.due.join(",")));
        }
        if self.mine {
            pairs.push(("mine", "1".into()));
        }
        if let Some(done) = self.done {
            pairs.push(("s", if done { "done" } else { "open" }.into()));
        }
        if !self.fields.is_empty() {
            let f: Vec<String> = self
                .fields
                .iter()
                .map(|f| match &f.value {
                    Some(v) => format!("{}:{}:{}", f.id, f.op, encode(v, b"-_.!~*'()", false)),
                    None => format!("{}:{}", f.id, f.op),
                })
                .collect();
            pairs.push(("cf", f.join(",")));
        }
        if !self.relations.is_empty() {
            pairs.push(("r", self.relations.join(",")));
        }
        pairs
            .iter()
            .map(|(k, v)| format!("{k}={}", encode(v, b"*-._", true)))
            .collect::<Vec<_>>()
            .join("&")
    }
}

// ---------------------------------------------------------------- matching

/// What matching needs besides the card itself.
pub struct Context<'a> {
    pub me: &'a str,
    pub now: OffsetDateTime,
    /// The person's own date now, and of each card that has a due date.
    pub today: Date,
    pub due_days: &'a HashMap<String, Date>,
    /// Cards whose text matched on the server.
    pub text_matches: &'a HashSet<String>,
    pub fields: &'a [Value],
    pub dependencies: bool,
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v[key].as_str().unwrap_or("")
}

fn has_any(v: &Value, key: &str, wanted: &[String]) -> bool {
    v[key].as_array().is_some_and(|a| {
        a.iter()
            .any(|x| x.as_str().is_some_and(|x| wanted.iter().any(|w| w == x)))
    })
}

fn time_of(v: &Value) -> Option<OffsetDateTime> {
    OffsetDateTime::parse(v.as_str()?, &Rfc3339).ok()
}

fn priority(card: &Value) -> u8 {
    card["priority"].as_u64().map_or(0, |p| p.min(255) as u8)
}

/// Overdue, today, week (the rest of Monday to Sunday), upcoming, none; or past:
/// a complete card due before today.
pub fn due_category(
    card: &Value,
    now: OffsetDateTime,
    today: Date,
    day: Option<Date>,
) -> &'static str {
    let Some(due) = time_of(&card["due_at"]) else {
        return "none";
    };
    if card["due_complete"] != true && due < now {
        return "overdue";
    }
    let day = day.unwrap_or_else(|| due.date());
    let to_sunday = 6 - i64::from(today.weekday().number_days_from_monday());
    match (day - today).whole_days() {
        n if n < 0 => "past",
        0 => "today",
        n if n <= to_sunday => "week",
        _ => "upcoming",
    }
}

fn has_relation(card: &Value, r: &str, dependencies: bool) -> bool {
    let some = |key: &str| card[key].as_u64().unwrap_or(0) > 0;
    match r {
        "blocked" => dependencies && some("blockers"),
        "blocking" => dependencies && some("blocking"),
        "related" => some("related"),
        "duplicate" => card["duplicate"] == true,
        "any" => {
            some("duplicates")
                || RELATIONS[..4]
                    .iter()
                    .any(|r| has_relation(card, r, dependencies))
        }
        "none" => !has_relation(card, "any", dependencies),
        _ => false,
    }
}

fn blank(v: &Value) -> bool {
    v.is_null() || v == ""
}

/// A value as JavaScript's `String(value)` writes it.
fn written(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.as_f64().map_or_else(|| n.to_string(), |f| f.to_string()),
        other => other.to_string(),
    }
}

fn as_number(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

fn match_field(field: Option<&Value>, value: &Value, f: &FieldFilter) -> bool {
    match f.op.as_str() {
        "has" => return !blank(value),
        "none" => return blank(value),
        _ => {}
    }
    let Some(want) = f.value.as_deref().filter(|_| !blank(value)) else {
        return false;
    };
    let kind = field.map_or("", |x| text(x, "kind"));
    if f.op == "is" {
        return match kind {
            "checkbox" => (*value == Value::Bool(true)).to_string() == want,
            "text" | "long_text" | "link" => {
                written(value).to_lowercase().contains(&want.to_lowercase())
            }
            _ => written(value).to_lowercase() == want.to_lowercase(),
        };
    }
    let order = if kind == "number" {
        match (as_number(value), want.trim().parse::<f64>().ok()) {
            (Some(a), Some(b)) => a.partial_cmp(&b),
            _ => None,
        }
    } else {
        Some(written(value).as_str().cmp(want))
    };
    order
        == Some(if f.op == "gt" {
            Ordering::Greater
        } else {
            Ordering::Less
        })
}

pub fn matches(card: &Value, f: &Filter, ctx: &Context) -> bool {
    let q = f.q.trim().to_lowercase();
    if !q.is_empty()
        && !text(card, "title").to_lowercase().contains(&q)
        && !ctx.text_matches.contains(text(card, "id"))
    {
        return false;
    }
    if !f.members.is_empty() || f.unassigned {
        let nobody = card["assignees"].as_array().is_none_or(Vec::is_empty);
        if !((f.unassigned && nobody) || has_any(card, "assignees", &f.members)) {
            return false;
        }
    }
    if f.mine && !has_any(card, "assignees", &[ctx.me.to_owned()]) {
        return false;
    }
    if !f.labels.is_empty() && !has_any(card, "labels", &f.labels) {
        return false;
    }
    if !f.priorities.is_empty() && !f.priorities.contains(&priority(card)) {
        return false;
    }
    if !f.due.is_empty() {
        let day = ctx.due_days.get(text(card, "id")).copied();
        let now = due_category(card, ctx.now, ctx.today, day);
        if !f.due.iter().any(|d| d == now) {
            return false;
        }
    }
    if f.done
        .is_some_and(|done| done != (card["due_complete"] == true))
    {
        return false;
    }
    if !f.relations.is_empty()
        && !f
            .relations
            .iter()
            .any(|r| has_relation(card, r, ctx.dependencies))
    {
        return false;
    }
    f.fields.iter().all(|ff| {
        let field = ctx.fields.iter().find(|x| text(x, "id") == ff.id);
        match_field(field, &card["fields"][&ff.id], ff)
    })
}

// ----------------------------------------------------------------- sorting

/// Text as people order it: any case, and 2 before 10.
fn natural(a: &str, b: &str) -> Ordering {
    let (a, b) = (a.to_lowercase(), b.to_lowercase());
    let (mut x, mut y) = (a.as_str(), b.as_str());
    let digits = |t: &str| t.bytes().take_while(u8::is_ascii_digit).count();
    loop {
        let (n, m) = (digits(x), digits(y));
        if n > 0 && m > 0 {
            let (p, q) = (
                x[..n].trim_start_matches('0'),
                y[..m].trim_start_matches('0'),
            );
            let o = p.len().cmp(&q.len()).then_with(|| p.cmp(q));
            if o != Ordering::Equal {
                return o;
            }
            (x, y) = (&x[n..], &y[m..]);
            continue;
        }
        match (x.chars().next(), y.chars().next()) {
            (Some(p), Some(q)) if p == q => {
                (x, y) = (&x[p.len_utf8()..], &y[q.len_utf8()..]);
            }
            (p, q) => return p.cmp(&q),
        }
    }
}

fn empty_last<T>(a: Option<T>, b: Option<T>, order: impl Fn(T, T) -> Ordering) -> Ordering {
    match (a, b) {
        (Some(a), Some(b)) => order(a, b),
        (None, None) => Ordering::Equal,
        (None, _) => Ordering::Greater,
        _ => Ordering::Less,
    }
}

fn by_field(field: &Value, a: &Value, b: &Value) -> Ordering {
    let id = text(field, "id");
    let of = |c: &Value| Some(c["fields"][id].clone()).filter(|v| !blank(v));
    empty_last(of(a), of(b), |x, y| match text(field, "kind") {
        "number" => as_number(&x)
            .partial_cmp(&as_number(&y))
            .unwrap_or(Ordering::Equal),
        "checkbox" => (y == true).cmp(&(x == true)),
        "dropdown" => {
            let at = |v: &Value| {
                field["options"]
                    .as_array()
                    .and_then(|o| o.iter().position(|o| &o["id"] == v))
            };
            at(&x).cmp(&at(&y))
        }
        _ => natural(&written(&x), &written(&y)),
    })
}

/// Cards in the order of a view sort (`manual`, `due`, …, `field:<id>`).
pub fn sort(cards: &mut [&Value], key: &str, fields: &[Value]) {
    let by_position = |a: &Value, b: &Value| text(a, "position").cmp(text(b, "position"));
    let field = key
        .strip_prefix("field:")
        .and_then(|id| fields.iter().find(|f| text(f, "id") == id));
    let votes = |c: &Value| c["votes"].as_u64().unwrap_or(0);
    // Ids start with the time of creation.
    let created = |c: &Value| {
        text(c, "id")
            .replace('-', "")
            .chars()
            .take(12)
            .collect::<String>()
    };
    cards.sort_by(|a, b| {
        let first = match key {
            _ if field.is_some() => field.map_or(Ordering::Equal, |f| by_field(f, a, b)),
            "votes" => votes(b).cmp(&votes(a)),
            "priority" => priority(b).cmp(&priority(a)),
            "due" => empty_last(time_of(&a["due_at"]), time_of(&b["due_at"]), |x, y| {
                x.cmp(&y)
            }),
            "created" => return created(b).cmp(&created(a)),
            "updated" => time_of(&b["updated_at"]).cmp(&time_of(&a["updated_at"])),
            "title" => natural(text(a, "title"), text(b, "title")),
            _ => Ordering::Equal,
        };
        first.then_with(|| by_position(a, b))
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn cases() -> Value {
        serde_json::from_str(include_str!("../../../web/src/lib/filter-cases.json")).unwrap()
    }

    /// The examples `web/src/lib/filters.shared.test.ts` runs too.
    #[test]
    fn the_same_cards_as_on_the_website() {
        let all = cases();
        let cards = all["cards"].as_array().unwrap();
        let fields = all["fields"].as_array().unwrap();
        let now = time_of(&all["now"]).unwrap();
        let days: HashMap<String, Date> = cards
            .iter()
            .filter_map(|c| Some((text(c, "id").to_owned(), time_of(&c["due_at"])?.date())))
            .collect();
        let found: HashSet<String> = all["text_matches"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_owned())
            .collect();
        let name = |c: &Value| text(c, "title").to_owned();
        for case in all["filters"].as_array().unwrap() {
            let f = Filter::parse(text(case, "query"));
            let ctx = Context {
                me: text(&all, "me"),
                now,
                today: now.date(),
                due_days: &days,
                text_matches: &found,
                fields,
                dependencies: case["dependencies"] != false,
            };
            let shown: Vec<String> = cards
                .iter()
                .filter(|c| matches(c, &f, &ctx))
                .map(name)
                .collect();
            assert_eq!(json!(shown), case["cards"], "{case}");
            assert_eq!(
                json!(f.to_query()),
                *case.get("saved").unwrap_or(&case["query"]),
                "{case}"
            );
        }
        for case in all["sorts"].as_array().unwrap() {
            let mut sorted: Vec<&Value> = cards.iter().collect();
            sort(&mut sorted, text(case, "sort"), fields);
            let shown: Vec<String> = sorted.into_iter().map(name).collect();
            assert_eq!(json!(shown), case["cards"], "{case}");
        }
    }
}
