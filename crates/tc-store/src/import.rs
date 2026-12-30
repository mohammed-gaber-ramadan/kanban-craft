//! Reading an exported workspace back, as a new one (ADR-0039).
//!
//! The document is untrusted. It is read twice, one row at a time:
//!
//! 1. [`scan`] gives every id a new one, and learns what later rows need to know.
//! 2. [`check`] checks each row against [`RULES`], renumbers it and hands it on
//!    in batches. The preview throws those batches away; the import writes them
//!    with [`WorkspaceTx::import_rows`], all in one transaction.
//!
//! So the preview shows what the import will do: it is the same code.
//!
//! What is damaged (missing parents, repeated ids, wrong types) refuses the
//! file. What this installation doesn't know or can't take over is left out,
//! with a warning that says so.
//!
//! No account is created and nobody gets access. The importer can say which of
//! the people they are; everyone else keeps their name on what they wrote, and
//! loses assignments and memberships.

use crate::automation::{check_input, AutomationInput};
use crate::branding::check_theme;
use crate::copies::{map_images, Image};
use crate::export::TABLES;
use crate::fields::{self, FieldOption};
use crate::templates::{check_payload, TemplateBoard, TemplateCard};
use crate::{extensions, Db, StoreError, WorkspaceTx};
use base64::prelude::{Engine, BASE64_STANDARD};
use serde::de::{self, DeserializeSeed, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::{Deserializer, Serialize};
use serde_json::{json, Map, Value};
use sqlx::types::Json;
use std::cell::Cell;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::io::{BufReader, Read};
use tc_core::validation;
use tc_core::WorkspaceRole;
use time::format_description::well_known::Rfc3339;
use time::OffsetDateTime;
use uuid::Uuid;

pub const FORMAT: &str = "kanban-craft-workspace";
/// The newest version of the format this program reads (and writes).
pub const FORMAT_VERSION: u64 = 1;

/// Rows in one file, all tables together.
pub const MAX_ROWS: u64 = 1_500_000;
/// The most text one row can take up in the file. The largest real one, a
/// template, is half a megabyte.
const MAX_ROW_BYTES: u64 = 8 * 1024 * 1024;
/// Rows handed on together.
const BATCH: usize = 500;
/// Named warnings, assignments to look at and people listed in a result.
const MAX_LISTED: usize = 500;

// ------------------------------------------------------------------ results

/// Why a file can't be imported, and where in it.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Refusal {
    pub code: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub table: Option<&'static str>,
    /// Counted from 1.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub column: Option<&'static str>,
}

#[derive(Debug)]
pub enum Stop {
    Refused(Refusal),
    Cancelled,
    Io(std::io::Error),
    Store(StoreError),
}

impl From<StoreError> for Stop {
    fn from(e: StoreError) -> Self {
        Self::Store(e)
    }
}
impl From<std::io::Error> for Stop {
    fn from(e: std::io::Error) -> Self {
        Self::Io(e)
    }
}

pub fn refuse(code: &'static str) -> Stop {
    Stop::Refused(Refusal {
        code,
        ..Refusal::default()
    })
}

/// What the document begins with.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Head {
    pub format_version: u64,
    pub exported_at: Option<String>,
    pub exported_by: Option<String>,
    pub app_version: Option<String>,
    pub workspace_name: String,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct Person {
    pub id: Uuid,
    pub name: String,
    pub email: Option<String>,
    /// Their role there, when they were a member.
    pub role: Option<String>,
    /// Cards and checklist items assigned to them.
    pub cards: u64,
    pub items: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Warning {
    pub code: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub count: u64,
}

/// An assignment that couldn't be taken over.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Unassigned {
    pub board_id: Uuid,
    pub card_id: Uuid,
    pub card: String,
    /// The checklist item, when it wasn't the card itself.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub item: Option<String>,
    pub person: String,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct Archived {
    pub boards: u64,
    pub lists: u64,
    pub cards: u64,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct Files {
    /// Uploads named in the data, and those whose file came along.
    pub listed: u64,
    pub included: u64,
    pub bytes: u64,
}

/// What an import makes (or made).
#[derive(Debug, Clone, Default, Serialize)]
pub struct Summary {
    pub head: Head,
    pub description: String,
    pub logo: bool,
    /// Rows of each table in the new workspace.
    pub created: BTreeMap<&'static str, u64>,
    /// Rows of each table in the file.
    pub in_file: BTreeMap<&'static str, u64>,
    pub archived: Archived,
    pub files: Files,
    pub people: Vec<Person>,
    pub people_total: u64,
    pub unassigned: Vec<Unassigned>,
    pub unassigned_total: u64,
    pub warnings: Vec<Warning>,
    /// Tables and columns this version doesn't know.
    pub unsupported: Vec<String>,
}

// ------------------------------------------------------------------- reading

/// Receives a document's parts in the order they are in.
trait Sink {
    fn row(&mut self, table: Source, n: u64, row: Map<String, Value>) -> Result<(), Stop>;
    fn unknown_table(&mut self, _name: &str) {}
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Source {
    People,
    /// Its place in [`TABLES`].
    Table(usize),
}

impl Source {
    fn name(self) -> &'static str {
        match self {
            Self::People => "people",
            Self::Table(i) => TABLES[i].name,
        }
    }
}

struct Document {
    head: Head,
    logo: Value,
    counts: Value,
    read: BTreeMap<&'static str, u64>,
}

/// Counts what is read, so that one endless row can't fill the memory, and lets
/// the caller show progress and stop.
struct Watched<'a, R> {
    from: R,
    row: &'a Cell<u64>,
    each: &'a mut dyn FnMut(u64) -> bool,
}

impl<R: Read> Read for Watched<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.from.read(buf)?;
        self.row.set(self.row.get() + n as u64);
        if self.row.get() > MAX_ROW_BYTES {
            return Err(std::io::Error::other(TooLong));
        }
        if !(self.each)(n as u64) {
            return Err(std::io::Error::other(Cancelled));
        }
        Ok(n)
    }
}

#[derive(Debug)]
struct TooLong;
#[derive(Debug)]
struct Cancelled;
impl std::fmt::Display for TooLong {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("a row is too long")
    }
}
impl std::fmt::Display for Cancelled {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("cancelled")
    }
}
impl std::error::Error for TooLong {}
impl std::error::Error for Cancelled {}

struct Reading<'a> {
    sink: &'a mut dyn Sink,
    row: &'a Cell<u64>,
    doc: Document,
    has_format: bool,
    has_data: bool,
    rows: u64,
    stop: Option<Stop>,
}

impl Reading<'_> {
    /// Ends the reading; serde only carries its own errors.
    fn end<E: de::Error>(&mut self, why: Stop) -> E {
        self.stop = Some(why);
        E::custom("stopped")
    }
}

fn read(
    from: impl Read,
    sink: &mut dyn Sink,
    each: &mut dyn FnMut(u64) -> bool,
) -> Result<Document, Stop> {
    let row = Cell::new(0);
    let mut r = Reading {
        sink,
        row: &row,
        doc: Document {
            head: Head::default(),
            logo: Value::Null,
            counts: Value::Null,
            read: BTreeMap::new(),
        },
        has_format: false,
        has_data: false,
        rows: 0,
        stop: None,
    };
    let from = BufReader::with_capacity(
        1 << 16,
        Watched {
            from,
            row: &row,
            each,
        },
    );
    let mut json = serde_json::Deserializer::from_reader(from);
    let result = json.deserialize_map(Top(&mut r)).and_then(|()| json.end());
    if let Some(stop) = r.stop.take() {
        return Err(stop);
    }
    if let Err(e) = result {
        if e.is_io() {
            let e = std::io::Error::from(e);
            let inner = e.get_ref();
            return Err(if inner.is_some_and(|i| i.is::<Cancelled>()) {
                Stop::Cancelled
            } else if inner.is_some_and(|i| i.is::<TooLong>()) {
                refuse("import_damaged")
            } else {
                Stop::Io(e)
            });
        }
        return Err(refuse(match (r.has_format, e.is_eof()) {
            (false, _) => "import_not_export",
            (true, true) => "import_incomplete",
            (true, false) => "import_damaged",
        }));
    }
    if !r.has_format {
        return Err(refuse("import_not_export"));
    }
    if !r.has_data {
        return Err(refuse("import_incomplete"));
    }
    Ok(r.doc)
}

/// A short text of the head; anything else is ignored.
fn short(v: &Value) -> Option<String> {
    v.as_str()
        .map(|s| s.chars().filter(|c| !c.is_control()).take(100).collect())
}

struct Top<'a, 'b>(&'a mut Reading<'b>);

impl<'de> Visitor<'de> for Top<'_, '_> {
    type Value = ();
    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("a workspace export")
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<(), A::Error> {
        let r = self.0;
        while let Some(key) = map.next_key::<String>()? {
            r.row.set(0);
            match key.as_str() {
                "format" => {
                    if map.next_value::<Value>()? != json!(FORMAT) {
                        return Err(r.end(refuse("import_not_export")));
                    }
                    r.has_format = true;
                }
                "format_version" => {
                    let v = map.next_value::<Value>()?.as_u64().unwrap_or(0);
                    if v > FORMAT_VERSION {
                        return Err(r.end(refuse("import_newer_format")));
                    }
                    if v == 0 {
                        return Err(r.end(refuse("import_unknown_format")));
                    }
                    r.doc.head.format_version = v;
                }
                "exported_at" => {
                    let v = map.next_value::<Value>()?;
                    r.doc.head.exported_at = v
                        .as_str()
                        .filter(|s| OffsetDateTime::parse(s, &Rfc3339).is_ok())
                        .map(str::to_owned);
                }
                "exported_by" => {
                    r.doc.head.exported_by = short(&map.next_value::<Value>()?["name"]);
                }
                "app" => r.doc.head.app_version = short(&map.next_value::<Value>()?["version"]),
                "workspace" => {
                    r.doc.head.workspace_name =
                        short(&map.next_value::<Value>()?["name"]).unwrap_or_default();
                }
                "logo" => r.doc.logo = map.next_value()?,
                "counts" => r.doc.counts = map.next_value()?,
                "data" => {
                    if !r.has_format || r.doc.head.format_version == 0 || r.has_data {
                        return Err(r.end(refuse("import_not_export")));
                    }
                    map.next_value_seed(Data(r))?;
                    r.has_data = true;
                }
                _ => {
                    map.next_value::<IgnoredAny>()?;
                }
            }
        }
        Ok(())
    }
}

struct Data<'a, 'b>(&'a mut Reading<'b>);

impl<'de> DeserializeSeed<'de> for Data<'_, '_> {
    type Value = ();
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<(), D::Error> {
        d.deserialize_map(self)
    }
}

impl<'de> Visitor<'de> for Data<'_, '_> {
    type Value = ();
    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("the tables")
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<(), A::Error> {
        let r = self.0;
        // What is referred to comes first, so the order is part of the format.
        let mut next = 0;
        while let Some(name) = map.next_key::<String>()? {
            r.row.set(0);
            let place = if name == "people" {
                Some(0)
            } else {
                TABLES.iter().position(|t| t.name == name).map(|i| i + 1)
            };
            let source = match place {
                Some(p) if p < next => {
                    return Err(r.end(Stop::Refused(Refusal {
                        code: "import_damaged",
                        table: Some(if p == 0 { "people" } else { TABLES[p - 1].name }),
                        ..Refusal::default()
                    })));
                }
                Some(p) => {
                    next = p + 1;
                    Some(p.checked_sub(1).map_or(Source::People, Source::Table))
                }
                None => {
                    r.sink
                        .unknown_table(&name.chars().take(60).collect::<String>());
                    None
                }
            };
            map.next_value_seed(Rows(r, source))?;
        }
        Ok(())
    }
}

struct Rows<'a, 'b>(&'a mut Reading<'b>, Option<Source>);

impl<'de> DeserializeSeed<'de> for Rows<'_, '_> {
    type Value = ();
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<(), D::Error> {
        d.deserialize_seq(self)
    }
}

impl<'de> Visitor<'de> for Rows<'_, '_> {
    type Value = ();
    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("rows")
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<(), A::Error> {
        let Self(r, source) = self;
        let mut n = 0;
        loop {
            r.row.set(0);
            let Some(source) = source else {
                if seq.next_element::<IgnoredAny>()?.is_none() {
                    return Ok(());
                }
                continue;
            };
            let Some(mut row) = seq.next_element::<Map<String, Value>>()? else {
                r.doc.read.insert(source.name(), n);
                return Ok(());
            };
            n += 1;
            r.rows += 1;
            if r.rows > MAX_ROWS {
                return Err(r.end(refuse("import_too_large")));
            }
            row.values_mut().for_each(without_nul);
            if let Err(stop) = r.sink.row(source, n, row) {
                return Err(r.end(stop));
            }
        }
    }
}

/// PostgreSQL can't store the character U+0000.
fn without_nul(v: &mut Value) {
    match v {
        Value::String(s) if s.contains('\0') => *s = s.replace('\0', ""),
        Value::Array(a) => a.iter_mut().for_each(without_nul),
        Value::Object(o) => {
            if o.keys().any(|k| k.contains('\0')) {
                o.retain(|k, _| !k.contains('\0'));
            }
            o.values_mut().for_each(without_nul);
        }
        _ => {}
    }
}

// --------------------------------------------------------------- first pass

/// What [`scan`] learned: a new id for each one in the file, and what is
/// referred to before it appears.
pub struct Index {
    /// Old id → its table and new id.
    ids: HashMap<Uuid, (u8, Uuid)>,
    /// Card → its board. Attachment → its card.
    cards: HashMap<Uuid, Uuid>,
    attachments: HashMap<Uuid, Uuid>,
    people: BTreeMap<Uuid, Person>,
    /// "Blocked by" links that would make a circle.
    circles: HashSet<(Uuid, Uuid)>,
}

impl Index {
    fn new_id(&self, table: &str, old: Uuid) -> Option<Uuid> {
        self.ids
            .get(&old)
            .filter(|(t, _)| TABLES[*t as usize].name == table)
            .map(|(_, new)| *new)
    }

    /// Which of the people in the file someone is, as far as it can be told.
    pub fn likely(&self, user: Uuid, email: &str) -> Option<Uuid> {
        if self.people.contains_key(&user) {
            return Some(user);
        }
        self.people
            .values()
            .find(|p| {
                p.email
                    .as_deref()
                    .is_some_and(|e| e.eq_ignore_ascii_case(email))
            })
            .map(|p| p.id)
    }

    /// The rows with an id, for showing progress.
    pub fn rows(&self) -> u64 {
        self.ids.len() as u64
    }

    /// The new id of an upload.
    pub fn attachment(&self, old: Uuid) -> Option<Uuid> {
        self.new_id("attachments", old)
    }

    pub fn knows(&self, person: Uuid) -> bool {
        self.people.contains_key(&person)
    }

    /// The uploads named in the data.
    pub fn has_attachment(&self, id: Uuid) -> bool {
        self.attachments.contains_key(&id)
    }
}

struct Scan {
    index: Index,
    blocked: Vec<(Uuid, Uuid)>,
}

fn id_of(row: &Map<String, Value>, column: &str) -> Option<Uuid> {
    row.get(column)?.as_str()?.parse().ok()
}

fn damaged(source: Source, row: u64, column: &'static str) -> Stop {
    Stop::Refused(Refusal {
        code: "import_damaged",
        table: Some(source.name()),
        row: Some(row),
        column: Some(column),
    })
}

impl Sink for Scan {
    fn row(&mut self, source: Source, n: u64, row: Map<String, Value>) -> Result<(), Stop> {
        let ix = &mut self.index;
        let Source::Table(t) = source else {
            let id = id_of(&row, "id").ok_or_else(|| damaged(source, n, "id"))?;
            let name = short(row.get("name").unwrap_or(&Value::Null))
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| damaged(source, n, "name"))?;
            let email = row
                .get("email")
                .and_then(Value::as_str)
                .and_then(|e| validation::normalize_email(e).ok());
            let person = Person {
                id,
                name,
                email,
                ..Person::default()
            };
            if ix.people.insert(id, person).is_some() {
                return Err(damaged(source, n, "id"));
            }
            return Ok(());
        };
        let table = TABLES[t].name;
        if TABLES[t].columns.contains(&"id") {
            let id = id_of(&row, "id").ok_or_else(|| damaged(source, n, "id"))?;
            // Ids grow with time, and rows are in order: the order stays.
            if ix.ids.insert(id, (t as u8, Uuid::now_v7())).is_some() {
                return Err(damaged(source, n, "id"));
            }
            match table {
                "cards" => {
                    let board =
                        id_of(&row, "board_id").ok_or_else(|| damaged(source, n, "board_id"))?;
                    ix.cards.insert(id, board);
                }
                "attachments" => {
                    let card =
                        id_of(&row, "card_id").ok_or_else(|| damaged(source, n, "card_id"))?;
                    ix.attachments.insert(id, card);
                }
                _ => {}
            }
        }
        match table {
            "workspace_members" => {
                let role = row.get("role").and_then(Value::as_str);
                if let (Some(p), Some(role)) = (
                    id_of(&row, "user_id").and_then(|u| ix.people.get_mut(&u)),
                    role.filter(|r| WorkspaceRole::parse(r).is_some()),
                ) {
                    p.role = Some(role.to_string());
                }
            }
            "card_dependencies" => {
                if let (Some(card), Some(blocker)) =
                    (id_of(&row, "card_id"), id_of(&row, "blocker_id"))
                {
                    self.blocked.push((card, blocker));
                }
            }
            _ => {}
        }
        Ok(())
    }
}

/// Links between cards that all wait for each other, directly or not. Those are
/// what is left when cards nobody waits for are taken away, again and again.
fn circles(edges: &[(Uuid, Uuid)]) -> HashSet<(Uuid, Uuid)> {
    let mut waits: HashMap<Uuid, usize> = HashMap::new();
    let mut waiting: HashMap<Uuid, Vec<Uuid>> = HashMap::new();
    for (card, blocker) in edges {
        *waits.entry(*card).or_default() += 1;
        waits.entry(*blocker).or_default();
        waiting.entry(*blocker).or_default().push(*card);
    }
    let mut free: Vec<Uuid> = waits
        .iter()
        .filter(|(_, n)| **n == 0)
        .map(|(id, _)| *id)
        .collect();
    while let Some(id) = free.pop() {
        waits.remove(&id);
        for card in waiting.remove(&id).unwrap_or_default() {
            if let Some(n) = waits.get_mut(&card) {
                *n -= 1;
                if *n == 0 {
                    free.push(card);
                }
            }
        }
    }
    edges
        .iter()
        .filter(|(a, b)| waits.contains_key(a) && waits.contains_key(b))
        .copied()
        .collect()
}

/// The first pass. `each` is told how many bytes were read, and answers whether
/// to go on.
pub fn scan(from: impl Read, each: &mut dyn FnMut(u64) -> bool) -> Result<Index, Stop> {
    let mut scan = Scan {
        index: Index {
            ids: HashMap::new(),
            cards: HashMap::new(),
            attachments: HashMap::new(),
            people: BTreeMap::new(),
            circles: HashSet::new(),
        },
        blocked: Vec::new(),
    };
    let doc = read(from, &mut scan, each)?;
    if doc.read.get("workspaces") != Some(&1) {
        return Err(refuse("import_incomplete"));
    }
    scan.index.circles = circles(&scan.blocked);
    Ok(scan.index)
}

// -------------------------------------------------------------------- rules

/// What a column holds.
#[derive(Clone, Copy)]
enum Kind {
    Id,
    /// The id of a row that came before.
    Ref(&'static str),
    /// Someone. The column for their name, if they aren't the importer.
    Person(Option<&'static str>),
    /// Someone there must be: the importer.
    Owner,
    /// One line, of so many characters.
    Line(usize, usize),
    /// Several lines, with links and pictures.
    Words(usize),
    Int(i64, i64),
    Float(f64),
    Bool,
    Time,
    Date,
    Position,
    One(&'static [&'static str]),
    /// Checked by the table's own code.
    Any,
}

/// When there is no value.
#[derive(Clone, Copy)]
enum Missing {
    Refuse,
    Null,
    /// A default, as JSON.
    Use(&'static str),
}

#[derive(Clone, Copy)]
struct Column {
    name: &'static str,
    kind: Kind,
    missing: Missing,
    /// A value that isn't allowed becomes the default, with this warning.
    /// Without one it refuses the file.
    lenient: Option<&'static str>,
}

const fn must(name: &'static str, kind: Kind) -> Column {
    Column {
        name,
        kind,
        missing: Missing::Refuse,
        lenient: None,
    }
}
const fn may(name: &'static str, kind: Kind) -> Column {
    Column {
        name,
        kind,
        missing: Missing::Null,
        lenient: None,
    }
}
const fn or(name: &'static str, kind: Kind, default: &'static str) -> Column {
    Column {
        name,
        kind,
        missing: Missing::Use(default),
        lenient: None,
    }
}
impl Column {
    const fn else_warn(self, code: &'static str) -> Self {
        Self {
            lenient: Some(code),
            ..self
        }
    }
}

const VERSION: Column = or("version", Kind::Int(1, i32::MAX as i64), "1");
const REMINDER: Kind = Kind::Int(0, 20160);

use Kind::*;

/// For each table the columns written. Columns that aren't here (or aren't in
/// the file) are neither trusted nor needed.
#[rustfmt::skip]
const RULES: &[(&str, &[Column])] = &[
    ("workspace_extensions", &[
        must("extension_id", Line(1, 41)), or("allowed", Bool, "true"),
        may("updated_by", Person(None)), must("updated_at", Time),
    ]),
    ("templates", &[
        must("id", Id), must("owner_id", Owner), must("kind", One(&["card", "board"])),
        must("scope", One(&["personal", "workspace"])), or("category", Line(1, 40), "\"general\""),
        must("name", Line(1, 100)), or("description", Words(1000), "\"\""), must("payload", Any),
        must("created_at", Time), must("updated_at", Time),
    ]),
    ("boards", &[
        must("id", Id), must("title", Line(1, 120)), or("description", Words(2000), "\"\""),
        or("background", One(validation::BOARD_BACKGROUNDS), "\"nordic-blue\"").else_warn("background_unknown"),
        must("visibility", One(&["workspace", "private"])),
        must("created_by", Owner), must("created_at", Time), must("updated_at", Time),
        may("archived_at", Time), VERSION,
    ]),
    ("board_members", &[
        must("board_id", Ref("boards")), must("user_id", Any),
        must("role", One(&["admin", "editor", "viewer"])),
        may("added_by", Person(None)), must("added_at", Time),
    ]),
    ("board_extensions", &[
        must("board_id", Ref("boards")), must("extension_id", Line(1, 41)), or("enabled", Bool, "true"),
        or("settings", Any, "{}"), may("updated_by", Person(None)), must("updated_at", Time),
    ]),
    ("lists", &[
        must("id", Id), must("board_id", Ref("boards")), must("title", Line(1, 120)),
        must("position", Position), or("pinned", Bool, "false"), may("wip_limit", Int(1, 999)),
        must("created_by", Owner), must("created_at", Time), must("updated_at", Time),
        may("archived_at", Time), VERSION,
    ]),
    ("labels", &[
        must("id", Id), must("board_id", Ref("boards")), or("name", Line(0, 60), "\"\""),
        or("color", One(validation::LABEL_COLORS), "\"gray\"").else_warn("color_unknown"),
        may("created_by", Person(None)), must("created_at", Time),
    ]),
    ("custom_fields", &[
        must("id", Id), must("board_id", Ref("boards")), must("name", Line(1, 60)),
        must("kind", One(fields::FIELD_KINDS)), or("options", Any, "[]"), may("default_value", Any),
        or("show_on_card", Bool, "true"), must("position", Position),
        may("created_by", Person(None)), must("created_at", Time), must("updated_at", Time),
    ]),
    ("automations", &[
        must("id", Id), must("board_id", Ref("boards")), must("name", Line(1, 100)),
        must("kind", One(crate::automation::KINDS)), must("trigger", Any), or("conditions", Any, "{}"),
        must("actions", Any), may("schedule", Any), may("last_run_at", Time),
        must("created_by", Owner), may("updated_by", Person(None)),
        must("created_at", Time), must("updated_at", Time), VERSION,
    ]),
    ("cards", &[
        must("id", Id), must("board_id", Ref("boards")), must("list_id", Ref("lists")),
        must("title", Line(1, 512)), or("description", Words(20_000), "\"\""), must("position", Position),
        or("priority", Int(0, 4), "0").else_warn("priority_unknown"),
        may("start_at", Time).else_warn("date_invalid"), or("start_has_time", Bool, "false"),
        may("due_at", Time).else_warn("date_invalid"), or("due_complete", Bool, "false"),
        may("reminder_minutes", REMINDER).else_warn("reminder_invalid"),
        may("estimate_minutes", Int(0, 1_000_000)), may("recurrence", Any),
        may("location_name", Line(0, 200)), may("location_lat", Float(90.0)), may("location_lng", Float(180.0)),
        must("created_by", Owner), must("created_at", Time), must("updated_at", Time),
        may("archived_at", Time), VERSION,
    ]),
    ("card_assignees", &[
        must("card_id", Ref("cards")), must("user_id", Any),
        may("assigned_by", Person(None)), must("assigned_at", Time),
    ]),
    ("card_labels", &[must("card_id", Ref("cards")), must("label_id", Ref("labels"))]),
    ("card_field_values", &[
        must("card_id", Ref("cards")), must("field_id", Ref("custom_fields")),
        must("board_id", Ref("boards")), must("value", Any), must("updated_at", Time),
    ]),
    ("card_dependencies", &[
        must("card_id", Ref("cards")), must("blocker_id", Ref("cards")),
        may("created_by", Person(None)), must("created_at", Time),
    ]),
    ("card_links", &[
        must("id", Id), must("kind", One(&["related", "duplicate"])),
        must("card_id", Ref("cards")), must("other_id", Ref("cards")),
        may("created_by", Person(None)), must("created_at", Time),
    ]),
    ("card_votes", &[must("card_id", Ref("cards")), must("user_id", Any), must("created_at", Time)]),
    ("card_watchers", &[must("card_id", Ref("cards")), must("user_id", Any), must("created_at", Time)]),
    ("list_watchers", &[must("list_id", Ref("lists")), must("user_id", Any), must("created_at", Time)]),
    ("time_entries", &[
        must("id", Id), must("card_id", Ref("cards")), may("user_id", Person(Some("user_name"))),
        must("minutes", Int(1, 100_000)), or("note", Line(0, 200), "\"\""),
        must("spent_on", Date), must("created_at", Time),
    ]),
    ("checklists", &[
        must("id", Id), must("card_id", Ref("cards")), must("title", Line(1, 200)),
        must("position", Position), may("created_by", Person(None)), must("created_at", Time),
    ]),
    ("checklist_items", &[
        must("id", Id), must("checklist_id", Ref("checklists")), must("card_id", Ref("cards")),
        must("text", Line(1, 500)), must("position", Position), or("done", Bool, "false"),
        may("done_by", Person(None)), may("done_at", Time), may("assignee_id", Any),
        may("due_at", Time).else_warn("date_invalid"), may("reminder_minutes", REMINDER).else_warn("reminder_invalid"),
        may("linked_card_id", Ref("cards")), may("created_by", Person(None)), must("created_at", Time),
    ]),
    ("attachments", &[
        must("id", Id), must("card_id", Ref("cards")), may("uploader_id", Person(Some("uploader_name"))),
        must("kind", One(&["file", "link"])), must("name", Line(1, 255)), may("url", Any),
        may("content_type", Any), may("size_bytes", Int(0, i64::MAX)), may("sha256", Any),
        must("created_at", Time),
    ]),
    ("comments", &[
        must("id", Id), must("card_id", Ref("cards")), may("author_id", Person(Some("author_name"))),
        may("parent_id", Ref("comments")), or("body", Words(10_000), "\"\""),
        must("created_at", Time), may("edited_at", Time), may("deleted_at", Time),
    ]),
    ("activities", &[
        must("id", Id), must("board_id", Ref("boards")), may("card_id", Ref("cards")), may("list_id", Ref("lists")),
        may("actor_id", Person(Some("actor_name"))), must("kind", Line(1, 40)), or("data", Any, "{}"),
        may("automation_id", Ref("automations")), must("created_at", Time),
    ]),
];

// -------------------------------------------------------------- second pass

/// An uploaded file that came along and is what the export says it is.
#[derive(Debug, Clone)]
pub struct Included {
    pub bytes: u64,
    pub sha256: String,
    /// The image type its first bytes prove.
    pub image: Option<&'static str>,
}

/// Why an uploaded file that is named in the data isn't usable.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotIncluded {
    Missing,
    /// Not what the export's own list says.
    Damaged,
    /// Larger than this installation accepts.
    TooLarge,
}

pub type FileCheck = Result<Included, NotIncluded>;

/// How a file is taken over.
pub struct Plan<'a> {
    pub index: &'a Index,
    /// The new workspace.
    pub workspace: Uuid,
    pub importer: Uuid,
    /// Which of the people in the file the importer is.
    pub me: Option<Uuid>,
    /// This installation's address: links to it are led to the new ids.
    pub origin: &'a str,
    /// The uploads of a ZIP file; `None` for the data alone.
    pub files: Option<&'a HashMap<Uuid, FileCheck>>,
}

/// Rows ready to be written: the table, and objects with the same columns.
pub type Emit<'a> = &'a mut dyn FnMut(&'static str, Vec<Value>) -> Result<(), Stop>;

struct Checked<'a> {
    plan: &'a Plan<'a>,
    emit: Emit<'a>,
    batch: Vec<Value>,
    table: &'static str,
    out: Summary,
    description: String,
    theme: Value,
    people: BTreeMap<Uuid, Person>,
    warnings: BTreeMap<(&'static str, Option<String>), u64>,
    unsupported: BTreeSet<String>,
    /// Pairs and places already taken in the current table.
    taken: HashSet<(u128, u128)>,
    positions: HashSet<(Uuid, String)>,
    catalog: Vec<extensions::Manifest>,
    list_board: HashMap<Uuid, Uuid>,
    label_board: HashMap<Uuid, Uuid>,
    fields: HashMap<Uuid, (Uuid, String, Vec<FieldOption>)>,
    titles: HashMap<Uuid, String>,
    checklist_card: HashMap<Uuid, Uuid>,
    comment_card: HashMap<Uuid, Uuid>,
    private: Vec<(Uuid, String)>,
}

/// What a checked document says about the workspace itself.
pub struct Checkup {
    pub summary: Summary,
    pub theme: Value,
    pub logo: Option<Vec<u8>>,
}

/// The second pass.
pub fn check(
    from: impl Read,
    plan: &Plan,
    each: &mut dyn FnMut(u64) -> bool,
    emit: Emit,
) -> Result<Checkup, Stop> {
    let mut c = Checked {
        plan,
        emit,
        batch: Vec::new(),
        table: "",
        out: Summary::default(),
        description: String::new(),
        theme: json!({}),
        people: plan.index.people.clone(),
        warnings: BTreeMap::new(),
        unsupported: BTreeSet::new(),
        taken: HashSet::new(),
        positions: HashSet::new(),
        catalog: extensions::catalog(),
        list_board: HashMap::new(),
        label_board: HashMap::new(),
        fields: HashMap::new(),
        titles: HashMap::new(),
        checklist_card: HashMap::new(),
        comment_card: HashMap::new(),
        private: Vec::new(),
    };
    let doc = read(from, &mut c, each)?;
    c.finish_table()?;
    let logo = c.logo(&doc.logo);
    if let Some(counts) = doc.counts.as_object() {
        let differs = |name: &str, n: &Value| {
            doc.read
                .get(name)
                .is_some_and(|read| n.as_u64() != Some(*read))
        };
        if counts.iter().any(|(name, n)| differs(name, n)) {
            c.warn("counts_differ", None);
        }
    }
    let mut out = c.out;
    out.head = doc.head;
    out.description = c.description;
    out.logo = logo.is_some();
    out.in_file = doc.read;
    out.people_total = c.people.len() as u64;
    // Those with open assignments first.
    out.people = c.people.into_values().collect();
    out.people.sort_by_key(|p| {
        (
            p.role.is_none(),
            u64::MAX - p.cards - p.items,
            p.name.clone(),
        )
    });
    out.people.truncate(MAX_LISTED);
    out.warnings = c
        .warnings
        .into_iter()
        .map(|((code, name), count)| Warning { code, name, count })
        .collect();
    out.unsupported = c.unsupported.into_iter().take(MAX_LISTED).collect();
    Ok(Checkup {
        summary: out,
        theme: c.theme,
        logo,
    })
}

impl Sink for Checked<'_> {
    fn row(&mut self, source: Source, n: u64, row: Map<String, Value>) -> Result<(), Stop> {
        let Source::Table(t) = source else {
            return Ok(());
        };
        let table = TABLES[t].name;
        if table != self.table {
            self.finish_table()?;
            self.table = table;
        }
        for k in row.keys() {
            if k != "workspace_id" && !TABLES[t].columns.contains(&k.as_str()) {
                let k: String = k.chars().take(60).collect();
                self.unsupported.insert(format!("{table}.{k}"));
            }
        }
        match table {
            "workspaces" => return self.workspace(source, n, &row),
            // Members are accounts, which an import never makes.
            "workspace_members" => return Ok(()),
            _ => {}
        }
        let Some((_, columns)) = RULES.iter().find(|(name, _)| *name == table) else {
            return Ok(());
        };
        let mut new = Map::new();
        for c in *columns {
            self.column(c, &row, &mut new)
                .map_err(|()| damaged(source, n, c.name))?;
        }
        if self
            .table_row(table, &row, &mut new)
            .map_err(|column| damaged(source, n, column))?
        {
            *self.out.created.entry(table).or_default() += 1;
            self.push(Value::Object(new))?;
        }
        Ok(())
    }

    fn unknown_table(&mut self, name: &str) {
        self.unsupported.insert(name.to_string());
    }
}

fn uuid_in(v: &Value) -> Option<Uuid> {
    v.as_str()
        .filter(|s| s.len() == 36)
        .and_then(|s| s.parse().ok())
}

fn text_of<'a>(row: &'a Map<String, Value>, column: &str) -> &'a str {
    row.get(column).and_then(Value::as_str).unwrap_or_default()
}

impl Checked<'_> {
    fn push(&mut self, row: Value) -> Result<(), Stop> {
        self.batch.push(row);
        if self.batch.len() >= BATCH {
            self.flush()?;
        }
        Ok(())
    }

    fn flush(&mut self) -> Result<(), Stop> {
        if self.batch.is_empty() {
            return Ok(());
        }
        (self.emit)(self.table, std::mem::take(&mut self.batch))
    }

    fn finish_table(&mut self) -> Result<(), Stop> {
        self.flush()?;
        // A private board stays private: the importer is the one who can open it.
        if self.table == "boards" && !self.private.is_empty() {
            self.table = "board_members";
            for (board, at) in std::mem::take(&mut self.private) {
                self.push(
                    json!({ "board_id": board, "user_id": self.plan.importer, "role": "admin",
                                  "added_by": self.plan.importer, "added_at": at }),
                )?;
            }
            self.flush()?;
        }
        self.taken.clear();
        self.positions.clear();
        Ok(())
    }

    fn warn(&mut self, code: &'static str, name: Option<&str>) {
        let name = name
            .filter(|_| self.warnings.len() < MAX_LISTED)
            .map(|n| n.chars().take(120).collect());
        *self.warnings.entry((code, name)).or_default() += 1;
    }

    /// The first time a pair is seen in this table.
    fn first(&mut self, a: Uuid, b: u128) -> bool {
        self.taken.insert((a.as_u128(), b))
    }

    /// One column by its rule. `Err` refuses the file.
    fn column(
        &mut self,
        c: &Column,
        row: &Map<String, Value>,
        new: &mut Map<String, Value>,
    ) -> Result<(), ()> {
        let raw = row.get(c.name).unwrap_or(&Value::Null);
        if let Kind::Owner = c.kind {
            new.insert(c.name.into(), json!(self.plan.importer));
            return Ok(());
        }
        if let Kind::Person(name_column) = c.kind {
            let person = match raw {
                Value::Null => None,
                v => Some(uuid_in(v).ok_or(())?),
            };
            let mine = person.is_some() && person == self.plan.me;
            new.insert(
                c.name.into(),
                if mine {
                    json!(self.plan.importer)
                } else {
                    Value::Null
                },
            );
            if let Some(column) = name_column {
                let name = person
                    .filter(|_| !mine)
                    .and_then(|p| self.people.get(&p))
                    .map(|p| p.name.clone())
                    // Or a name that was already without an account there.
                    .or_else(|| short(row.get(column)?).filter(|_| person.is_none()));
                new.insert(column.into(), json!(name));
            }
            return Ok(());
        }
        let missing = |c: &Column| match c.missing {
            Missing::Refuse => Err(()),
            Missing::Null => Ok(Value::Null),
            Missing::Use(d) => Ok(serde_json::from_str(d).unwrap_or(Value::Null)),
        };
        let value = if raw.is_null() {
            missing(c)?
        } else {
            match (self.value(c.kind, raw), c.lenient) {
                (Some(v), _) => v,
                (None, Some(code)) => {
                    self.warn(code, None);
                    missing(c).unwrap_or(Value::Null)
                }
                (None, None) => return Err(()),
            }
        };
        new.insert(c.name.into(), value);
        Ok(())
    }

    /// The value as it will be written; `None` when it isn't allowed.
    fn value(&mut self, kind: Kind, raw: &Value) -> Option<Value> {
        let ix = self.plan.index;
        Some(match kind {
            Id => json!(ix.ids.get(&uuid_in(raw)?)?.1),
            Ref(table) => match ix.new_id(table, uuid_in(raw)?) {
                Some(id) => json!(id),
                // History outlives what it is about.
                None if self.table == "activities" && table != "boards" => Value::Null,
                None => return None,
            },
            Line(min, max) => {
                let s: String = raw
                    .as_str()?
                    .chars()
                    .map(|c| if c.is_control() { ' ' } else { c })
                    .collect();
                let s = s.trim();
                if !(min..=max).contains(&s.chars().count()) {
                    return None;
                }
                json!(s)
            }
            Words(max) => {
                let s: String = raw
                    .as_str()?
                    .replace("\r\n", "\n")
                    .chars()
                    .filter(|c| !c.is_control() || *c == '\n' || *c == '\t')
                    .collect();
                if s.chars().count() > max {
                    return None;
                }
                json!(self.words(&s))
            }
            Int(min, max) => json!(raw.as_i64().filter(|n| (min..=max).contains(n))?),
            Float(max) => json!(raw.as_f64().filter(|n| n.abs() <= max)?),
            Bool => json!(raw.as_bool()?),
            Time => {
                let s = raw.as_str()?;
                OffsetDateTime::parse(s, &Rfc3339).ok()?;
                json!(s)
            }
            Date => {
                let s = raw.as_str()?;
                let day = time::macros::format_description!("[year]-[month]-[day]");
                time::Date::parse(s, &day).ok()?;
                json!(s)
            }
            Position => {
                let s = raw.as_str()?;
                let ok = s.len() <= 200
                    && !s.ends_with('0')
                    && !s.is_empty()
                    && s.bytes().all(|b| b.is_ascii_alphanumeric());
                json!(ok.then_some(s)?)
            }
            One(allowed) => json!(raw.as_str().filter(|s| allowed.contains(s))?),
            Any | Person(_) | Owner => raw.clone(),
        })
    }

    // ------------------------------------------------------- ids inside texts

    /// Where a picture of this workspace is now.
    fn picture(&self, old: Uuid) -> Image {
        let ix = self.plan.index;
        let place = || {
            let card = ix.attachments.get(&old)?;
            let board = ix.new_id("boards", *ix.cards.get(card)?)?;
            let included = self.plan.files?.get(&old).is_some_and(Result::is_ok);
            included.then_some(())?;
            Some(format!(
                "/api/workspaces/{}/boards/{board}/cards/{}/attachments/{}/file",
                self.plan.workspace,
                ix.new_id("cards", *card)?,
                ix.new_id("attachments", old)?
            ))
        };
        place().map_or(Image::Gone, Image::Here)
    }

    /// A Markdown text whose pictures, mentions and links are of this workspace.
    fn words(&self, text: &str) -> String {
        let text = map_images(text, |id| self.picture(id));
        self.links(&self.mentions(&text))
    }

    /// `@[Name](user:<id>)`: only the importer is still someone.
    fn mentions(&self, text: &str) -> String {
        let mut out = String::with_capacity(text.len());
        let mut rest = text;
        while let Some(start) = rest.find("@[") {
            let (before, from) = rest.split_at(start);
            out.push_str(before);
            let mention =
                from.find("](user:").and_then(|mid| {
                    let name = &from[2..mid];
                    let id = from.get(mid + 7..mid + 43)?.parse::<Uuid>().ok()?;
                    (from[mid + 43..].starts_with(')') && !name.contains(['[', ']', '\n']))
                        .then_some((name, id, mid + 44))
                });
            let Some((name, id, end)) = mention else {
                out.push_str("@[");
                rest = &from[2..];
                continue;
            };
            if Some(id) == self.plan.me {
                out.push_str(&format!("@[{name}](user:{})", self.plan.importer));
            } else {
                out.push_str(&format!("@{name}"));
            }
            rest = &from[end..];
        }
        out.push_str(rest);
        out
    }

    /// Links to this installation lead to the new boards and cards. Those to
    /// another one are left as they are.
    fn links(&self, text: &str) -> String {
        let origin = self.plan.origin.trim_end_matches('/');
        if !text.contains('/') {
            return text.to_string();
        }
        let ends = |c: char| c.is_whitespace() || "()<>\"[]".contains(c);
        let mut out = String::with_capacity(text.len());
        for piece in text.split_inclusive(ends) {
            let local = piece.starts_with('/')
                || (!origin.is_empty()
                    && piece
                        .strip_prefix(origin)
                        .is_some_and(|r| r.starts_with('/')));
            if !local {
                out.push_str(piece);
                continue;
            }
            let mut i = 0;
            while i < piece.len() {
                let id = piece
                    .get(i..i + 36)
                    .and_then(|s| s.parse::<Uuid>().ok())
                    .and_then(|old| self.plan.index.ids.get(&old));
                match id {
                    Some((t, new)) => {
                        let new = if TABLES[*t as usize].name == "workspaces" {
                            self.plan.workspace
                        } else {
                            *new
                        };
                        out.push_str(&new.to_string());
                        i += 36;
                    }
                    None => {
                        let next = piece[i..].chars().next().map_or(1, char::len_utf8);
                        out.push_str(&piece[i..i + next]);
                        i += next;
                    }
                }
            }
        }
        out
    }

    /// New ids for the ones that are whole values. Someone who isn't here
    /// becomes `null` with `forget`, and otherwise stays what it was.
    fn inside(&self, v: &Value, forget: bool) -> Value {
        match v {
            Value::Array(a) => a.iter().map(|x| self.inside(x, forget)).collect(),
            Value::Object(o) => o
                .iter()
                .map(|(k, x)| (k.clone(), self.inside(x, forget)))
                .collect(),
            Value::String(_) => match uuid_in(v) {
                Some(id) if Some(id) == self.plan.me => json!(self.plan.importer),
                Some(id) if self.people.contains_key(&id) && forget => Value::Null,
                Some(id) => self
                    .plan
                    .index
                    .ids
                    .get(&id)
                    .map_or_else(|| v.clone(), |(_, new)| json!(new)),
                None => v.clone(),
            },
            _ => v.clone(),
        }
    }

    // ------------------------------------------------------------ each table

    fn workspace(&mut self, source: Source, n: u64, row: &Map<String, Value>) -> Result<(), Stop> {
        let description = row.get("description").cloned().unwrap_or(json!(""));
        self.description = self
            .value(Words(1000), &description)
            .and_then(|v| v.as_str().map(str::to_owned))
            .ok_or_else(|| damaged(source, n, "description"))?;
        match row.get("theme") {
            None | Some(Value::Null) => {}
            Some(theme) => match check_theme(theme) {
                Ok(t) if theme.as_object().is_some_and(|t| t.is_empty()) => drop(t),
                Ok(t) => self.theme = t,
                Err(_) => self.warn("theme_unknown", None),
            },
        }
        Ok(())
    }

    fn logo(&mut self, logo: &Value) -> Option<Vec<u8>> {
        let text = logo.get("base64")?.as_str()?;
        let bytes = BASE64_STANDARD.decode(text).ok().filter(|b| {
            b.len() <= crate::branding::LOGO_MAX_BYTES && crate::branding::logo_type(b).is_some()
        });
        if bytes.is_none() {
            self.warn("logo_unusable", None);
        }
        bytes
    }

    /// What a table needs besides its columns. `Ok(false)` leaves the row out,
    /// `Err` names the column that refuses the file.
    fn table_row(
        &mut self,
        table: &str,
        old: &Map<String, Value>,
        new: &mut Map<String, Value>,
    ) -> Result<bool, &'static str> {
        let ix = self.plan.index;
        let id = |c: &str| id_of(old, c).unwrap_or_default();
        let board_of = |card: Uuid| ix.cards.get(&card).copied().unwrap_or_default();
        match table {
            "workspace_extensions" | "board_extensions" => {
                let ext = text_of(new, "extension_id").to_string();
                let Some(i) = self.catalog.iter().position(|m| m.id == ext) else {
                    self.warn("extension_unknown", Some(&ext));
                    return Ok(false);
                };
                if table == "board_extensions" {
                    let settings = &self.catalog[i];
                    match extensions::check_settings(settings, &new["settings"]) {
                        Ok(s) => new["settings"] = s,
                        Err(_) => {
                            new["settings"] = extensions::check_settings(settings, &json!({}))
                                .unwrap_or(json!({}));
                            self.warn("extension_settings", Some(&ext));
                        }
                    }
                }
                Ok(self.first(id("board_id"), i as u128))
            }
            "templates" => {
                let kind = text_of(new, "kind").to_string();
                match self.template(&kind, &new["payload"]) {
                    Some(payload) => {
                        new["payload"] = payload;
                        Ok(true)
                    }
                    None => {
                        let name = text_of(new, "name").to_string();
                        self.warn("template_unusable", Some(&name));
                        Ok(false)
                    }
                }
            }
            "boards" => {
                if new["archived_at"].is_string() {
                    self.out.archived.boards += 1;
                }
                if new["visibility"] == "private" {
                    let board = ix.new_id("boards", id("id")).unwrap_or_default();
                    self.private
                        .push((board, text_of(new, "created_at").to_string()));
                }
                Ok(true)
            }
            // Private boards are done; anywhere else a role is only a wish the
            // owner of the new workspace doesn't need.
            "board_members" => Ok(false),
            "lists" => {
                self.list_board.insert(id("id"), id("board_id"));
                if new["archived_at"].is_string() {
                    self.out.archived.lists += 1;
                }
                self.place(id("board_id"), new)
            }
            "labels" => {
                self.label_board.insert(id("id"), id("board_id"));
                Ok(true)
            }
            "custom_fields" => {
                let name = text_of(new, "name").to_string();
                if !self.positions.insert((id("board_id"), name.clone())) {
                    return Err("name");
                }
                let kind = text_of(new, "kind").to_string();
                let options: Option<Vec<FieldOption>> =
                    serde_json::from_value(new["options"].clone())
                        .ok()
                        .and_then(|o: Vec<FieldOption>| fields::field_options(&o).ok());
                let options = options.unwrap_or_else(|| {
                    self.warn("field_options", Some(&name));
                    Vec::new()
                });
                new["options"] = json!(options);
                new["default_value"] = fields::field_value(&kind, &options, &new["default_value"])
                    .ok()
                    .flatten()
                    .unwrap_or(Value::Null);
                self.fields
                    .insert(id("id"), (id("board_id"), kind, options));
                Ok(true)
            }
            "automations" => Ok(self.automation(new)),
            "cards" => {
                if self.list_board.get(&id("list_id")) != Some(&id("board_id")) {
                    return Err("list_id");
                }
                if new["archived_at"].is_string() {
                    self.out.archived.cards += 1;
                }
                if new["location_lat"].is_null() != new["location_lng"].is_null() {
                    new["location_lat"] = Value::Null;
                    new["location_lng"] = Value::Null;
                }
                new["recurrence"] = match crate::repeat::recurrence(&new["recurrence"]) {
                    Ok(r) => r.unwrap_or(Value::Null),
                    Err(_) => {
                        self.warn("recurrence_unknown", Some(text_of(new, "title")));
                        Value::Null
                    }
                };
                self.titles
                    .insert(id("id"), text_of(new, "title").to_string());
                self.place(id("list_id"), new)
            }
            "card_assignees" => {
                let person = uuid_in(&new["user_id"]).ok_or("user_id")?;
                if let Some(p) = self.people.get_mut(&person) {
                    p.cards += 1;
                }
                if Some(person) == self.plan.me {
                    new["user_id"] = json!(self.plan.importer);
                    return Ok(self.first(id("card_id"), 0));
                }
                self.left_unassigned(id("card_id"), person, None);
                Ok(false)
            }
            "card_votes" | "card_watchers" | "list_watchers" => {
                let person = uuid_in(&new["user_id"]).ok_or("user_id")?;
                new["user_id"] = json!(self.plan.importer);
                let at = if table == "list_watchers" {
                    id("list_id")
                } else {
                    id("card_id")
                };
                Ok(Some(person) == self.plan.me && self.first(at, 0))
            }
            "card_labels" => {
                if self.label_board.get(&id("label_id")) != Some(&board_of(id("card_id"))) {
                    self.warn("label_elsewhere", None);
                    return Ok(false);
                }
                Ok(self.first(id("card_id"), id("label_id").as_u128()))
            }
            "card_field_values" => {
                let known = self.fields.get(&id("field_id"));
                let value = known
                    .filter(|(board, ..)| *board == board_of(id("card_id")))
                    .and_then(|(_, kind, options)| {
                        fields::field_value(kind, options, &new["value"]).ok()
                    })
                    .flatten();
                let Some(value) = value else {
                    self.warn("field_value", None);
                    return Ok(false);
                };
                new["value"] = value;
                new["board_id"] = json!(ix.new_id("boards", board_of(id("card_id"))));
                Ok(self.first(id("card_id"), id("field_id").as_u128()))
            }
            "card_dependencies" => {
                let (card, blocker) = (id("card_id"), id("blocker_id"));
                if card == blocker || ix.circles.contains(&(card, blocker)) {
                    let title = self.titles.get(&card).cloned();
                    self.warn("blocked_by_itself", title.as_deref());
                    return Ok(false);
                }
                Ok(self.first(card, blocker.as_u128()))
            }
            "card_links" => {
                let (card, other) = (id("card_id"), id("other_id"));
                let (low, high) = (card.min(other), card.max(other));
                // A card is the duplicate of one other at most.
                let ok = card != other
                    && self.first(low, high.as_u128())
                    && (new["kind"] != "duplicate" || self.first(card, 0));
                if !ok {
                    self.warn("link_repeated", None);
                }
                Ok(ok)
            }
            "checklists" => {
                self.checklist_card.insert(id("id"), id("card_id"));
                Ok(true)
            }
            "checklist_items" => {
                if self.checklist_card.get(&id("checklist_id")) != Some(&id("card_id")) {
                    return Err("card_id");
                }
                if new["assignee_id"].is_null() {
                    return Ok(true);
                }
                let person = uuid_in(&new["assignee_id"]).ok_or("assignee_id")?;
                if let Some(p) = self.people.get_mut(&person) {
                    p.items += 1;
                }
                if Some(person) == self.plan.me {
                    new["assignee_id"] = json!(self.plan.importer);
                } else {
                    new["assignee_id"] = Value::Null;
                    self.left_unassigned(
                        id("card_id"),
                        person,
                        Some(text_of(new, "text").to_string()),
                    );
                }
                Ok(true)
            }
            "attachments" => self.attachment(id("id"), new),
            "comments" => {
                if new["parent_id"].is_string()
                    && self.comment_card.get(&id("parent_id")) != Some(&id("card_id"))
                {
                    return Err("parent_id");
                }
                self.comment_card.insert(id("id"), id("card_id"));
                Ok(true)
            }
            "activities" => {
                if !new["data"].is_object() {
                    return Err("data");
                }
                new["data"] = self.inside(&new["data"], true);
                Ok(true)
            }
            _ => Ok(true),
        }
    }

    /// Two in one place can't be told apart.
    fn place(&mut self, within: Uuid, new: &Map<String, Value>) -> Result<bool, &'static str> {
        let position = text_of(new, "position").to_string();
        if self.positions.insert((within, position)) {
            Ok(true)
        } else {
            Err("position")
        }
    }

    fn left_unassigned(&mut self, card: Uuid, person: Uuid, item: Option<String>) {
        self.out.unassigned_total += 1;
        if self.out.unassigned.len() >= MAX_LISTED {
            return;
        }
        let ix = self.plan.index;
        let place = ix
            .cards
            .get(&card)
            .and_then(|b| Some((ix.new_id("boards", *b)?, ix.new_id("cards", card)?)));
        if let Some((board_id, card_id)) = place {
            self.out.unassigned.push(Unassigned {
                board_id,
                card_id,
                card: self.titles.get(&card).cloned().unwrap_or_default(),
                item,
                person: self
                    .people
                    .get(&person)
                    .map(|p| p.name.clone())
                    .unwrap_or_default(),
            });
        }
    }

    fn template_card(&self, card: &mut TemplateCard) {
        card.description = self.words(&card.description);
        let me = self.plan.me;
        card.assignees.retain(|p| Some(*p) == me);
        card.assignees
            .iter_mut()
            .for_each(|p| *p = self.plan.importer);
        card.files = card
            .files
            .iter()
            .filter(|f| {
                self.plan
                    .files
                    .is_some_and(|x| matches!(x.get(f), Some(Ok(_))))
            })
            .filter_map(|f| self.plan.index.new_id("attachments", *f))
            .collect();
        // Only web links; anything else could do something when clicked.
        card.links.retain(|l| validation::link_url(&l.url).is_ok());
    }

    fn template(&self, kind: &str, payload: &Value) -> Option<Value> {
        let payload = check_payload(kind, payload).ok()?;
        if kind == "card" {
            let mut card: TemplateCard = serde_json::from_value(payload).ok()?;
            self.template_card(&mut card);
            return Some(json!(card));
        }
        let mut board: TemplateBoard = serde_json::from_value(payload).ok()?;
        for list in &mut board.lists {
            list.cards.iter_mut().for_each(|c| self.template_card(c));
        }
        Some(json!(board))
    }

    /// Automations arrive switched off, and only when the builder could have
    /// made them.
    fn automation(&mut self, new: &mut Map<String, Value>) -> bool {
        for c in ["trigger", "conditions", "actions"] {
            new[c] = self.inside(&new[c], false);
        }
        let input = json!({
            "name": new["name"], "kind": new["kind"], "trigger": new["trigger"],
            "conditions": new["conditions"], "actions": new["actions"], "schedule": new["schedule"],
        });
        let input = serde_json::from_value::<AutomationInput>(input)
            .ok()
            .filter(|i| check_input(i).is_ok());
        let Some(input) = input else {
            let name = text_of(new, "name").to_string();
            self.warn("automation_unusable", Some(&name));
            return false;
        };
        new.insert("events".into(), json!(input.trigger.events()));
        new["trigger"] = json!(input.trigger);
        new["conditions"] = json!(input.conditions);
        new["actions"] = json!(input.actions);
        new["schedule"] = json!(input.schedule);
        new.insert("enabled".into(), json!(false));
        new.insert("next_run_at".into(), Value::Null);
        true
    }

    fn attachment(
        &mut self,
        old: Uuid,
        new: &mut Map<String, Value>,
    ) -> Result<bool, &'static str> {
        let name = text_of(new, "name").to_string();
        new.insert("unavailable".into(), json!(false));
        if new["kind"] == "link" {
            let Ok(url) = validation::link_url(new["url"].as_str().unwrap_or_default()) else {
                self.warn("link_unsafe", Some(&name));
                return Ok(false);
            };
            new["url"] = json!(url);
            for c in ["content_type", "size_bytes", "sha256"] {
                new[c] = Value::Null;
            }
            return Ok(true);
        }
        new["url"] = Value::Null;
        self.out.files.listed += 1;
        let why = match self.plan.files.map(|f| f.get(&old)) {
            Some(Some(Ok(f))) => {
                self.out.files.included += 1;
                self.out.files.bytes += f.bytes;
                if new["sha256"].is_string() && new["sha256"] != json!(f.sha256) {
                    self.warn("file_changed", Some(&name));
                }
                new["content_type"] = json!(content_type(&new["content_type"], f.image));
                new["size_bytes"] = json!(f.bytes);
                new["sha256"] = json!(f.sha256);
                return Ok(true);
            }
            // The preview says once that no files come with the data alone.
            None => None,
            Some(None) | Some(Some(Err(NotIncluded::Missing))) => Some("file_missing"),
            Some(Some(Err(NotIncluded::Damaged))) => Some("file_damaged"),
            Some(Some(Err(NotIncluded::TooLarge))) => Some("file_too_large"),
        };
        if let Some(code) = why {
            self.warn(code, Some(&name));
        }
        // Its name stays on the card; there is nothing to open.
        new["unavailable"] = json!(true);
        new["content_type"] = Value::Null;
        new["sha256"] = Value::Null;
        Ok(true)
    }
}

/// A file only has an image type (and so a preview) when it is that image.
fn content_type(declared: &Value, image: Option<&'static str>) -> String {
    if let Some(image) = image {
        return image.to_string();
    }
    let declared = declared.as_str().unwrap_or_default();
    let plain = |s: &str| {
        !s.is_empty()
            && s.bytes()
                .all(|c| c.is_ascii_alphanumeric() || b".+-".contains(&c))
    };
    let ok = declared.len() <= 100
        && !declared.starts_with("image/")
        && declared
            .split_once('/')
            .is_some_and(|(a, b)| plain(a) && plain(b));
    if ok {
        declared
    } else {
        "application/octet-stream"
    }
    .to_string()
}

// ------------------------------------------------------------------ writing

#[derive(Debug, Clone, sqlx::FromRow, Serialize)]
pub struct ImportRecord {
    pub id: Uuid,
    pub workspace_id: Uuid,
    pub file_name: String,
    pub source: Json<Value>,
    pub result: Json<Value>,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
}

impl Db {
    /// Opens the one transaction of an import, with its new, empty workspace.
    /// Nobody sees it before [`WorkspaceTx::commit`].
    pub async fn begin_import(
        &self,
        user_id: Uuid,
        id: Uuid,
        name: &str,
    ) -> Result<WorkspaceTx, StoreError> {
        let mut tx = self.begin_user(user_id).await?;
        sqlx::query("select set_config('app.workspace_id', $1, true)")
            .bind(id.to_string())
            .execute(&mut *tx)
            .await?;
        // Reminders and deadlines from before now were for the original.
        sqlx::query(
            "insert into workspaces (id, name, created_by, imported_at, notices_from)
             values ($1, $2, $3, now(), now())",
        )
        .bind(id)
        .bind(name)
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner')",
        )
        .bind(id)
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
        Ok(WorkspaceTx {
            tx,
            workspace_id: id,
            user_id,
            role: WorkspaceRole::Owner,
            archived: false,
            notified: Vec::new(),
        })
    }

    /// The workspace someone already made from exactly this file, if it is
    /// still there.
    pub async fn earlier_import(
        &self,
        user_id: Uuid,
        sha256: &str,
    ) -> Result<Option<(Uuid, String, OffsetDateTime)>, StoreError> {
        let mut tx = self.begin_user(user_id).await?;
        let found = sqlx::query_as(
            "select i.workspace_id, w.name, i.created_at from workspace_imports i
             join workspaces w on w.id = i.workspace_id
             where i.user_id = tc_current_user() and i.sha256 = $1
             order by i.created_at desc limit 1",
        )
        .bind(sha256)
        .fetch_optional(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(found)
    }

    /// Tells the database how much there is now, after many new rows.
    pub async fn refresh_statistics(&self) -> Result<(), StoreError> {
        sqlx::query("select tc_refresh_statistics()")
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Whether an import into this workspace was finished. For cleaning up.
    pub async fn import_completed(&self, workspace: Uuid) -> Result<bool, StoreError> {
        Ok(sqlx::query_scalar("select tc_import_completed($1)")
            .bind(workspace)
            .fetch_one(&self.pool)
            .await?)
    }
}

impl WorkspaceTx {
    /// Writes checked rows of one table. The database refuses this for any
    /// workspace but the one this transaction made.
    pub async fn import_rows(&mut self, table: &str, rows: &[Value]) -> Result<(), StoreError> {
        sqlx::query("select tc_import_rows($1, $2)")
            .bind(table)
            .bind(Json(rows))
            .execute(&mut *self.tx)
            .await?;
        Ok(())
    }

    pub async fn finish_import(
        &mut self,
        id: Uuid,
        checked: &Checkup,
        file_name: &str,
        sha256: &str,
        source: &Value,
        result: &Value,
    ) -> Result<(), StoreError> {
        sqlx::query("update workspaces set description = $2, theme = $3 where id = $1")
            .bind(self.workspace_id)
            .bind(&checked.summary.description)
            .bind(Json(&checked.theme))
            .execute(&mut *self.tx)
            .await?;
        if let Some(logo) = &checked.logo {
            self.set_logo(logo).await?;
        }
        sqlx::query(
            "insert into workspace_imports (id, workspace_id, user_id, file_name, sha256, source, result)
             values ($1, $2, tc_current_user(), $3, $4, $5, $6)",
        )
        .bind(id)
        .bind(self.workspace_id)
        .bind(file_name)
        .bind(sha256)
        .bind(Json(source))
        .bind(Json(result))
        .execute(&mut *self.tx)
        .await?;
        Ok(())
    }

    /// Where this workspace came from, if it was imported.
    pub async fn import_record(&mut self) -> Result<Option<ImportRecord>, StoreError> {
        Ok(sqlx::query_as(
            "select id, workspace_id, file_name, source, result, created_at from workspace_imports
             where workspace_id = tc_current_workspace()",
        )
        .fetch_optional(&mut *self.tx)
        .await?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const WS: u128 = 1;
    fn u(n: u128) -> Uuid {
        Uuid::from_u128(n)
    }

    /// A small document; `edit` changes it first.
    fn document(edit: impl FnOnce(&mut Value)) -> String {
        let at = "2026-12-01T10:00:00+00:00";
        let row = |id: u128| json!({ "id": u(id), "created_by": u(100), "created_at": at, "updated_at": at });
        let with = |mut a: Value, b: Value| {
            for (k, v) in b.as_object().unwrap() {
                a[k] = v.clone();
            }
            a
        };
        let mut data = json!([
            ["people", [{ "id": u(100), "name": "Ada", "member": true, "email": "ada@example.com" },
                        { "id": u(101), "name": "Kim", "member": true, "email": "kim@example.com" }]],
            ["workspaces", [with(row(WS), json!({ "name": "Studio", "description": "Hi", "theme": {} }))]],
            ["workspace_members", [{ "user_id": u(100), "role": "owner" }, { "user_id": u(101), "role": "member" }]],
            ["boards", [with(row(10), json!({ "title": "Plan", "visibility": "private" }))]],
            ["lists", [with(row(20), json!({ "board_id": u(10), "title": "To do", "position": "V" }))]],
            ["cards", [
                with(row(30), json!({ "board_id": u(10), "list_id": u(20), "title": "One", "position": "V",
                    "description": format!("Ask @[Kim](user:{}) and @[Ada](user:{}), see /w/{}/b/{}?card={} or https://old.example/w/{}",
                        u(101), u(100), u(WS), u(10), u(31), u(WS)) })),
                with(row(31), json!({ "board_id": u(10), "list_id": u(20), "title": "Two", "position": "W" })),
            ]],
            ["card_assignees", [
                { "card_id": u(30), "user_id": u(100), "assigned_at": at },
                { "card_id": u(30), "user_id": u(101), "assigned_at": at }]],
            ["card_dependencies", [{ "card_id": u(30), "blocker_id": u(31), "created_at": at }]],
            ["comments", [{ "id": u(50), "card_id": u(30), "author_id": u(101), "body": "Fine", "created_at": at }]],
        ]);
        edit(&mut data);
        let tables: Vec<String> = data
            .as_array()
            .unwrap()
            .iter()
            .map(|t| format!("{}: {}", t[0], t[1]))
            .collect();
        format!(
            r#"{{"format": "kanban-craft-workspace", "format_version": 1, "exported_at": "2026-12-02T00:00:00Z",
                "app": {{"name": "Kanban Craft", "version": "0.5.0-alpha"}}, "workspace": {{"id": "{}", "name": "Studio"}},
                "logo": null, "data": {{{}}}, "counts": {{}}}}"#,
            u(WS),
            tables.join(",\n")
        )
    }

    type Written = Vec<(&'static str, Vec<Value>)>;

    fn import(text: &str) -> Result<(Summary, Written), Refusal> {
        let refusal = |s| match s {
            Stop::Refused(r) => r,
            other => panic!("{other:?}"),
        };
        let index = scan(text.as_bytes(), &mut |_| true).map_err(refusal)?;
        let plan = Plan {
            index: &index,
            workspace: u(900),
            importer: u(901),
            me: index.likely(u(5), "ADA@example.com"),
            origin: "http://localhost:8787",
            files: None,
        };
        let mut written = Vec::new();
        let done = check(text.as_bytes(), &plan, &mut |_| true, &mut |t, rows| {
            written.push((t, rows));
            Ok(())
        })
        .map_err(refusal)?;
        Ok((done.summary, written))
    }

    fn rows<'a>(w: &'a Written, table: &str) -> Vec<&'a Value> {
        w.iter()
            .filter(|(t, _)| *t == table)
            .flat_map(|(_, r)| r)
            .collect()
    }

    #[test]
    fn rows_get_new_ids_and_only_the_importer_stays_a_person() {
        let (s, w) = import(&document(|_| {})).unwrap();
        let (board, list) = (rows(&w, "boards")[0], rows(&w, "lists")[0]);
        let cards = rows(&w, "cards");
        assert_ne!(board["id"], json!(u(10)));
        assert_eq!(list["board_id"], board["id"]);
        assert_eq!(cards[0]["list_id"], list["id"]);
        assert_eq!(cards[0]["created_by"], json!(u(901)));
        assert_eq!(
            cards[0]["description"],
            format!(
                "Ask @Kim and @[Ada](user:{}), see /w/{}/b/{}?card={} or https://old.example/w/{}",
                u(901),
                u(900),
                board["id"].as_str().unwrap(),
                cards[1]["id"].as_str().unwrap(),
                u(WS)
            )
        );
        // The private board can be opened by the importer, and nobody else.
        assert_eq!(rows(&w, "board_members").len(), 1);
        assert_eq!(rows(&w, "board_members")[0]["user_id"], json!(u(901)));
        assert_eq!(rows(&w, "card_assignees").len(), 1);
        assert_eq!(s.unassigned_total, 1);
        assert_eq!(s.unassigned[0].person, "Kim");
        assert_eq!(s.unassigned[0].card, "One");
        let comment = rows(&w, "comments")[0];
        assert!(comment["author_id"].is_null());
        assert_eq!(comment["author_name"], "Kim");
        assert_eq!(s.created["cards"], 2);
        assert_eq!(s.head.app_version.as_deref(), Some("0.5.0-alpha"));
        assert!(s.warnings.is_empty(), "{:?}", s.warnings);
    }

    fn table<'a>(data: &'a mut Value, name: &str) -> &'a mut Value {
        let i = data
            .as_array()
            .unwrap()
            .iter()
            .position(|t| t[0] == name)
            .unwrap();
        &mut data[i][1]
    }

    #[test]
    fn damaged_files_are_refused_with_the_place() {
        let refused = |edit: fn(&mut Value)| import(&document(edit)).unwrap_err();
        let at = |table, row, column| Refusal {
            code: "import_damaged",
            table: Some(table),
            row: Some(row),
            column: Some(column),
        };
        // A parent that isn't there, a repeated id, a repeated place, a wrong
        // type, a text that is too long, a list of another board.
        assert_eq!(
            refused(|d| table(d, "lists")[0]["board_id"] = json!(u(77))),
            at("lists", 1, "board_id")
        );
        assert_eq!(
            refused(|d| table(d, "cards")[1]["id"] = json!(u(30))),
            at("cards", 2, "id")
        );
        assert_eq!(
            refused(|d| table(d, "cards")[1]["position"] = json!("V")),
            at("cards", 2, "position")
        );
        assert_eq!(
            refused(|d| table(d, "cards")[0]["title"] = json!(7)),
            at("cards", 1, "title")
        );
        assert_eq!(
            refused(|d| table(d, "boards")[0]["title"] = json!("x".repeat(121))),
            at("boards", 1, "title")
        );
        assert_eq!(
            refused(|d| table(d, "cards")[0]["created_at"] = json!("yesterday")),
            at("cards", 1, "created_at")
        );
        // Tables in another order.
        assert_eq!(
            refused(|d| d.as_array_mut().unwrap().swap(3, 4)).table,
            Some("boards")
        );
        // No workspace at all.
        assert_eq!(
            refused(|d| *table(d, "workspaces") = json!([])).code,
            "import_incomplete"
        );
    }

    #[test]
    fn other_files_are_told_apart() {
        let code = |text: &str| import(text).unwrap_err().code;
        assert_eq!(code("Title,List\nA,B"), "import_not_export");
        assert_eq!(code("[1, 2]"), "import_not_export");
        assert_eq!(code(r#"{"name": "a board"}"#), "import_not_export");
        assert_eq!(code(r#"{"format": "other", "x": 1}"#), "import_not_export");
        let good = document(|_| {});
        assert_eq!(code(&good[..good.len() / 2]), "import_incomplete");
        assert_eq!(code(&format!("{good} x")), "import_damaged");
        let version = |v: &str| good.replace("\"format_version\": 1", v);
        assert_eq!(
            code(&version("\"format_version\": 2")),
            "import_newer_format"
        );
        assert_eq!(
            code(&version("\"format_version\": 0")),
            "import_unknown_format"
        );
        // Nesting that would exhaust the stack.
        let deep = good.replace(
            "\"logo\": null",
            &format!("\"logo\": {}", "[".repeat(100_000)),
        );
        assert_eq!(code(&deep), "import_damaged");
        // A row that never ends.
        let long = document(|d| table(d, "cards")[0]["title"] = json!("x".repeat(9 << 20)));
        assert_eq!(code(&long), "import_damaged");
    }

    #[test]
    fn what_is_not_known_is_left_out_with_a_warning() {
        let (s, w) = import(&document(|d| {
            table(d, "boards")[0]["background"] = json!("tiger");
            table(d, "boards")[0]["mood"] = json!("happy");
            table(d, "cards")[0]["due_at"] = json!("2027-02-31T00:00:00Z");
            // Circles: nothing can wait for itself.
            let edge = table(d, "card_dependencies")[0].clone();
            let mut back = edge.clone();
            back["card_id"] = edge["blocker_id"].clone();
            back["blocker_id"] = edge["card_id"].clone();
            table(d, "card_dependencies")
                .as_array_mut()
                .unwrap()
                .push(back);
            d.as_array_mut()
                .unwrap()
                .push(json!(["stickers", [{ "id": 1 }]]));
        }))
        .unwrap();
        assert_eq!(rows(&w, "boards")[0]["background"], "nordic-blue");
        assert!(rows(&w, "cards")[0]["due_at"].is_null());
        assert!(rows(&w, "card_dependencies").is_empty());
        assert_eq!(s.unsupported, ["boards.mood", "stickers"]);
        let codes: Vec<_> = s.warnings.iter().map(|w| (w.code, w.count)).collect();
        assert_eq!(
            codes,
            [
                ("background_unknown", 1),
                ("blocked_by_itself", 1),
                ("blocked_by_itself", 1),
                ("date_invalid", 1)
            ]
        );
    }

    #[test]
    fn every_exported_table_and_column_has_a_rule() {
        for t in TABLES {
            if ["workspaces", "workspace_members"].contains(&t.name) {
                continue;
            }
            let (_, rules) = RULES
                .iter()
                .find(|(n, _)| *n == t.name)
                .unwrap_or_else(|| panic!("no rule for {}", t.name));
            for c in t.columns {
                // Worked out anew, or read on its own.
                let own = ["events", "enabled", "next_run_at"].contains(c)
                    || c.ends_with("_name") && *c != "location_name";
                assert!(
                    own || rules.iter().any(|r| r.name == *c),
                    "no rule for {}.{c}",
                    t.name
                );
            }
        }
    }
}
