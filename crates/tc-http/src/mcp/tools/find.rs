//! From what a client writes (an id, a web address, an exact name) to the thing
//! it means. Names that fit several things come back as candidates; near misses
//! are offered as suggestions. Nothing is ever guessed.

use super::*;

/// The ids of a web address of the app: `…/#/w/{ws}/b/{board}/c/{card}`.
#[derive(Debug, Default, PartialEq, Clone, Copy)]
pub struct Link {
    pub ws: Option<Uuid>,
    pub board: Option<Uuid>,
    pub card: Option<Uuid>,
}

pub fn link(raw: &str) -> Option<Link> {
    let (_, path) = raw.split_once("#/")?;
    let path = path.split(['?', '&']).next().unwrap_or("");
    let mut out = Link::default();
    let mut parts = path.split('/');
    while let (Some(kind), Some(id)) = (parts.next(), parts.next()) {
        let id = Some(id.parse().ok()?);
        match kind {
            "w" => out.ws = id,
            "b" => out.board = id,
            "c" => out.card = id,
            _ => return None,
        }
    }
    out.ws.map(|_| out)
}

/// A board with everything `GET /boards/{board}` says about it.
#[derive(Clone)]
pub struct Board {
    pub ws: Uuid,
    pub id: Uuid,
    data: Arc<Value>,
}

/// A card and where it is.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CardAt {
    pub ws: Uuid,
    pub board: Uuid,
    pub id: Uuid,
}

impl CardAt {
    pub fn path(&self) -> String {
        format!(
            "/workspaces/{}/boards/{}/cards/{}",
            self.ws, self.board, self.id
        )
    }
}

/// Picks the one row that `raw` means: by id, else by exact name (any case).
pub fn pick<'a>(rows: &'a [Value], raw: &str, name: &str, what: &str) -> R<&'a Value> {
    let by_id = |r: &&Value| {
        r["id"]
            .as_str()
            .is_some_and(|id| id.eq_ignore_ascii_case(raw))
    };
    if let Some(row) = rows.iter().find(by_id) {
        return Ok(row);
    }
    let named = |r: &&Value| r[name].as_str().is_some_and(|n| same(n, raw));
    let hits: Vec<&Value> = rows.iter().filter(named).collect();
    let short = |r: &Value| json!({ "id": r["id"], "name": r[name] });
    match hits.as_slice() {
        [one] => Ok(one),
        [] => {
            let part = raw.to_lowercase();
            let near: Vec<Value> = rows
                .iter()
                .filter(|r| {
                    r[name]
                        .as_str()
                        .is_some_and(|n| n.to_lowercase().contains(&part))
                })
                .take(10)
                .map(short)
                .collect();
            let e = ToolError::new("not_found", format!("There is no {what} called {raw:?}."));
            Err(if !near.is_empty() {
                e.with("suggestions", json!(near))
            } else {
                let all: Vec<Value> = rows.iter().take(30).map(short).collect();
                e.with("available", json!(all))
            })
        }
        many => Err(ambiguous(
            what,
            raw,
            many.iter().map(|r| short(r)).collect(),
        )),
    }
}

pub fn ambiguous(what: &str, raw: &str, mut candidates: Vec<Value>) -> ToolError {
    candidates.truncate(20);
    ToolError::new(
        "ambiguous",
        format!("Several {what}s are called {raw:?}. Choose one of the candidates by its id; ask the person if it isn't clear."),
    )
    .with("candidates", json!(candidates))
}

impl Board {
    pub fn rows(&self, key: &str) -> &[Value] {
        self.data["board"][key]
            .as_array()
            .map_or(&[], Vec::as_slice)
    }

    pub fn field(&self, key: &str) -> &Value {
        &self.data["board"][key]
    }

    pub fn title(&self) -> &str {
        self.field("title").as_str().unwrap_or("")
    }

    pub fn path(&self) -> String {
        format!("/workspaces/{}/boards/{}", self.ws, self.id)
    }

    pub fn list(&self, raw: &str) -> R<&Value> {
        pick(self.rows("lists"), raw, "title", "list")
    }

    pub fn list_title(&self, id: &Value) -> &str {
        self.rows("lists")
            .iter()
            .find(|l| &l["id"] == id)
            .and_then(|l| l["title"].as_str())
            .unwrap_or("")
    }

    pub fn first_list(&self) -> R<&Value> {
        self.rows("lists")
            .first()
            .ok_or_else(|| explain("no_active_list", None, 409))
    }

    /// The board's cards of one list, in order.
    pub fn cards_in(&self, list: &Value) -> Vec<&Value> {
        self.rows("cards")
            .iter()
            .filter(|c| &c["list_id"] == list)
            .collect()
    }

    pub fn card(&self, id: Uuid) -> Option<&Value> {
        self.rows("cards").iter().find(|c| id_of(&c["id"]) == id)
    }

    pub fn label(&self, raw: &str) -> R<&Value> {
        pick(self.rows("labels"), raw, "name", "label")
    }

    /// Someone who can see the board.
    pub fn person(&self, raw: &str, me: Uuid) -> R<&Value> {
        person(self.rows("people"), raw, me).map_err(|e| {
            if e.code != "not_found" {
                return e;
            }
            let people: Vec<Value> = self
                .rows("people")
                .iter()
                .take(30)
                .map(|p| json!({ "id": p["id"], "name": p["display_name"], "email": p["email"] }))
                .collect();
            ToolError::new(
                "not_eligible",
                format!("Nobody called {raw:?} can see this board, so they can't be assigned."),
            )
            .with("available", json!(people))
        })
    }
}

/// A person by id, email address, exact name or "me".
pub fn person<'a>(rows: &'a [Value], raw: &str, me: Uuid) -> R<&'a Value> {
    let raw = if raw.eq_ignore_ascii_case("me") {
        me.to_string()
    } else {
        raw.to_owned()
    };
    if raw.contains('@') {
        let by_email = |p: &&Value| p["email"].as_str().is_some_and(|e| same(e, &raw));
        if let Some(p) = rows.iter().find(by_email) {
            return Ok(p);
        }
    }
    pick(rows, &raw, "display_name", "person")
}

impl Ctx {
    /// The workspaces this token can use.
    pub async fn all_workspaces(&self) -> R<Vec<Value>> {
        let v = self.get("/workspaces").await?;
        Ok(v["workspaces"].as_array().cloned().unwrap_or_default())
    }

    /// The workspace an argument names; without one, the only one there is.
    pub async fn workspace(&self, args: &Value) -> R {
        let all = self.all_workspaces().await?;
        if let Some(raw) = s(args, "workspace") {
            return workspace_in(&all, raw).cloned();
        }
        let active: Vec<&Value> = all.iter().filter(|w| w["archived"] != true).collect();
        match active.as_slice() {
            [one] => Ok((*one).clone()),
            [] => Err(ToolError::new(
                "no_workspace",
                "This token can't use any active workspace.",
            )),
            many => {
                let all: Vec<Value> = many
                    .iter()
                    .map(|w| json!({ "id": w["id"], "name": w["name"] }))
                    .collect();
                Err(ToolError::new(
                    "workspace_needed",
                    "There are several workspaces: say which one with `workspace`.",
                )
                .with("candidates", json!(all)))
            }
        }
    }

    /// The workspaces to look into: the named one, or all.
    pub async fn spaces(&self, args: &Value) -> R<Vec<Value>> {
        let all = self.all_workspaces().await?;
        match s(args, "workspace") {
            Some(raw) => Ok(vec![workspace_in(&all, raw)?.clone()]),
            None => Ok(all),
        }
    }

    /// Board summaries of one workspace.
    pub async fn boards_of(&self, ws: Uuid, archived: bool) -> R<Vec<Value>> {
        let v = self
            .get(&format!("/workspaces/{ws}/boards?archived={archived}"))
            .await?;
        Ok(v["boards"].as_array().cloned().unwrap_or_default())
    }

    /// Which board an argument means, among the active or archived ones.
    pub async fn board_ids(&self, args: &Value, raw: &str, archived: bool) -> R<(Uuid, Uuid)> {
        if let Some(l) = link(raw) {
            return l.ws.zip(l.board).ok_or_else(|| {
                ToolError::new(
                    "not_found",
                    format!("{raw:?} is the address of something else, not of a board."),
                )
            });
        }
        let part = raw.to_lowercase();
        let mut hits = Vec::new();
        let mut near = Vec::new();
        for w in self.spaces(args).await? {
            let ws = id_of(&w["id"]);
            for b in self.boards_of(ws, archived).await? {
                let id = id_of(&b["id"]);
                if raw.parse() == Ok(id) {
                    return Ok((ws, id));
                }
                let row = json!({ "id": id, "name": b["title"], "workspace": w["name"] });
                let title = b["title"].as_str().unwrap_or("");
                if same(title, raw) {
                    hits.push((ws, id, row));
                } else if title.to_lowercase().contains(&part) {
                    near.push(row);
                }
            }
        }
        match hits.as_slice() {
            [(ws, board, _)] => Ok((*ws, *board)),
            [] => {
                let kind = if archived { "archived board" } else { "board" };
                let e = ToolError::new(
                    "not_found",
                    format!("There is no {kind} {raw:?} that this token can see. list_boards shows them all."),
                );
                near.truncate(10);
                Err(if near.is_empty() {
                    e
                } else {
                    e.with("suggestions", json!(near))
                })
            }
            _ => Err(ambiguous(
                "board",
                raw,
                hits.into_iter().map(|(_, _, row)| row).collect(),
            )),
        }
    }

    pub async fn load_board(&self, ws: Uuid, id: Uuid) -> R<Board> {
        let data = self.get(&format!("/workspaces/{ws}/boards/{id}")).await?;
        Ok(Board { ws, id, data })
    }

    /// The active board `args[key]` names.
    pub async fn board_at(&self, args: &Value, key: &str) -> R<Board> {
        let raw = s(args, key).ok_or_else(|| {
            ToolError::new("board_needed", format!("Say which board with `{key}`."))
        })?;
        let (ws, id) = self.board_ids(args, raw, false).await?;
        self.load_board(ws, id).await.map_err(|e| {
            if e.code == "not_found" {
                ToolError::new(
                    "not_found",
                    format!(
                        "The board {raw:?} doesn't exist, is archived, or this token can't see it."
                    ),
                )
            } else {
                e
            }
        })
    }

    pub async fn board(&self, args: &Value) -> R<Board> {
        self.board_at(args, "board").await
    }

    /// The card `raw` means: by id or web address anywhere, by exact title on
    /// the board the arguments name.
    pub async fn card(&self, args: &Value, raw: &str) -> R<CardAt> {
        let linked = link(raw);
        let id = match linked {
            Some(l) => Some(l.card.ok_or_else(|| {
                ToolError::new(
                    "not_found",
                    format!("{raw:?} is the address of something else, not of a card."),
                )
            })?),
            None => raw.parse::<Uuid>().ok(),
        };
        match id {
            Some(id) => {
                let spaces = match linked.and_then(|l| l.ws) {
                    Some(ws) => vec![ws],
                    None => self
                        .spaces(args)
                        .await?
                        .iter()
                        .map(|w| id_of(&w["id"]))
                        .collect(),
                };
                self.locate(&spaces, id).await?.ok_or_else(|| {
                    ToolError::new(
                        "not_found",
                        format!("The card {raw:?} doesn't exist, or this token can't see it."),
                    )
                })
            }
            None => self.card_by_title(args, raw).await,
        }
    }

    async fn locate(&self, spaces: &[Uuid], id: Uuid) -> R<Option<CardAt>> {
        for &ws in spaces {
            match self
                .get(&format!("/workspaces/{ws}/cards/{id}/locate"))
                .await
            {
                Ok(v) => {
                    return Ok(Some(CardAt {
                        ws,
                        board: id_of(&v["board_id"]),
                        id,
                    }))
                }
                Err(e) if e.code == "not_found" => {}
                Err(e) => return Err(e),
            }
        }
        Ok(None)
    }

    async fn card_by_title(&self, args: &Value, raw: &str) -> R<CardAt> {
        if s(args, "board").is_none() {
            return Err(ToolError::new(
                "board_needed",
                format!("{raw:?} is a title: say on which board with `board`, or use the card's id from search_cards."),
            ));
        }
        let board = self.board(args).await?;
        let hits: Vec<&Value> = board
            .rows("cards")
            .iter()
            .filter(|c| c["title"].as_str().is_some_and(|t| same(t, raw)))
            .collect();
        match hits.as_slice() {
            [one] => Ok(CardAt {
                ws: board.ws,
                board: board.id,
                id: id_of(&one["id"]),
            }),
            [] => Err(ToolError::new(
                "not_found",
                format!("There is no card called {raw:?} on {:?}. search_cards finds cards by part of their title.", board.title()),
            )),
            many => {
                let rows = many.iter().map(|c| {
                    json!({ "id": c["id"], "name": c["title"], "list": board.list_title(&c["list_id"]) })
                });
                Err(ambiguous("card", raw, rows.collect()))
            }
        }
    }

    pub async fn the_card(&self, args: &Value) -> R<CardAt> {
        self.card(args, s(args, "card").unwrap_or("")).await
    }

    /// Everything `GET /cards/{card}` says.
    pub async fn detail(&self, at: &CardAt) -> R<Arc<Value>> {
        self.get(&at.path()).await
    }

    /// A person of any of these workspaces.
    pub async fn person_in(&self, spaces: &[Value], raw: &str) -> R<Uuid> {
        if raw.eq_ignore_ascii_case("me") {
            return Ok(self.me());
        }
        let mut people: Vec<Value> = Vec::new();
        for w in spaces {
            let path = format!("/workspaces/{}/members", id_of(&w["id"]));
            let v = match self.get(&path).await {
                Ok(v) => v,
                // Not every role sees the member list.
                Err(e) if e.code == "forbidden" => continue,
                Err(e) => return Err(e),
            };
            for m in array(&v, "members") {
                if !people.iter().any(|p| p["id"] == m["user_id"]) {
                    people.push(json!({ "id": m["user_id"], "display_name": m["display_name"], "email": m["email"] }));
                }
            }
        }
        person(&people, raw, self.me()).map(|p| id_of(&p["id"]))
    }
}

fn workspace_in<'a>(all: &'a [Value], raw: &str) -> R<&'a Value> {
    match link(raw).and_then(|l| l.ws) {
        Some(id) => pick(all, &id.to_string(), "name", "workspace"),
        None => pick(all, raw, "name", "workspace"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn web_addresses_name_their_parts() {
        let (w, b, c) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
        let full = format!("http://localhost:8787/#/w/{w}/b/{b}/c/{c}?view=table");
        assert_eq!(
            link(&full),
            Some(Link {
                ws: Some(w),
                board: Some(b),
                card: Some(c)
            })
        );
        assert_eq!(link(&format!("https://x/#/w/{w}")).unwrap().board, None);
        for no in [
            "Sprint #/3",
            "https://x/#/my-work",
            "https://x/#/w/nope",
            "Backlog",
        ] {
            assert_eq!(link(no), None, "{no}");
        }
    }

    #[test]
    fn names_are_never_guessed() {
        let rows = [
            json!({ "id": Uuid::now_v7(), "title": "Doing" }),
            json!({ "id": Uuid::now_v7(), "title": "Done" }),
            json!({ "id": Uuid::now_v7(), "title": "done" }),
        ];
        assert_eq!(pick(&rows, " doing", "title", "list").unwrap(), &rows[0]);
        let e = pick(&rows, "DONE", "title", "list")
            .unwrap_err()
            .into_json();
        assert_eq!(e["error"]["code"], "ambiguous");
        assert_eq!(e["error"]["candidates"].as_array().unwrap().len(), 2);
        let id = rows[2]["id"].as_str().unwrap();
        assert_eq!(pick(&rows, id, "title", "list").unwrap(), &rows[2]);
        let e = pick(&rows, "do", "title", "list").unwrap_err().into_json();
        assert_eq!(e["error"]["code"], "not_found");
        assert_eq!(e["error"]["suggestions"].as_array().unwrap().len(), 3);
    }
}
