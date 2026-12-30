//! Creating, changing, moving and archiving cards, one or many.
//!
//! Every call first works out what each card needs (lists, labels, people,
//! times) and stops before changing anything if something doesn't fit. Then
//! each card is done on its own: one that fails doesn't undo the others.

use super::find::{Board, CardAt};
use super::*;
use tc_core::validation;

pub const PRIORITIES: [&str; 5] = ["none", "low", "medium", "high", "urgent"];

/// Checklist items and links one call may create altogether.
const MAX_PARTS: usize = 500;

pub fn priority_name(v: &Value) -> &'static str {
    PRIORITIES
        .get(v.as_u64().unwrap_or(0) as usize)
        .copied()
        .unwrap_or("none")
}

pub fn priority_number(args: &Value) -> Option<i16> {
    let raw = s(args, "priority")?;
    PRIORITIES.iter().position(|p| *p == raw).map(|i| i as i16)
}

/// A card as lists and results show it (from the board's own data).
pub fn brief(ctx: &Ctx, board: &Board, c: &Value) -> Value {
    let id = id_of(&c["id"]);
    let names = |key: &str, rows: &str, name: &str| -> Vec<Value> {
        array(c, key)
            .iter()
            .filter_map(|x| {
                board
                    .rows(rows)
                    .iter()
                    .find(|r| &r["id"] == x)
                    .map(|r| r[name].clone())
            })
            .collect()
    };
    let due = when(&c["due_at"]);
    let complete = c["due_complete"] == true;
    let priority = priority_name(&c["priority"]);
    tidy(json!({
        "id": id,
        "title": c["title"],
        "url": ctx.card_url(board.ws, board.id, id),
        "board_id": board.id,
        "list_id": c["list_id"],
        "list": board.list_title(&c["list_id"]),
        "priority": if priority == "none" { Value::Null } else { json!(priority) },
        "labels": names("labels", "labels", "name"),
        "members": names("assignees", "people", "display_name"),
        "start": c["start_at"],
        "start_is_whole_day": if c["start_at"].is_string() && c["start_has_time"] != true { json!(true) } else { Value::Null },
        "due": c["due_at"],
        "overdue": if !complete && due.is_some_and(|d| d < OffsetDateTime::now_utc()) { json!(true) } else { Value::Null },
        "completed": complete,
        "checklist_items": match c["checklist_total"].as_u64() {
            Some(total) => json!(format!("{}/{total} done", c["checklist_done"].as_u64().unwrap_or(0))),
            None => Value::Null,
        },
        "version": c["version"],
    }))
}

/// Adds what the cards look like now to the results that worked.
async fn fill(ctx: &Ctx, results: &mut [Value], cards: &[Option<CardAt>]) {
    for (r, at) in results.iter_mut().zip(cards) {
        let Some(at) = at else { continue };
        if matches!(r["status"].as_str(), Some("failed" | "unknown")) {
            continue;
        }
        r["id"] = json!(at.id);
        r["url"] = json!(ctx.card_url(at.ws, at.board, at.id));
        if let Ok(board) = ctx.load_board(at.ws, at.board).await {
            if let Some(c) = board.card(at.id) {
                if let (Some(to), Value::Object(now)) = (r.as_object_mut(), brief(ctx, &board, c)) {
                    to.extend(now);
                }
            }
        }
    }
}

/// One card as it is now, with what happened to it.
pub async fn answer(ctx: &Ctx, at: CardAt, status: &str, problems: Vec<Value>) -> Value {
    let mut one = [json!({ "status": status })];
    fill(ctx, &mut one, &[Some(at)]).await;
    let [v] = one;
    with_problems(v, problems)
}

/// Collects what is wrong with several items, so the client can fix all at once.
fn all_or_problems<T>(planned: Vec<R<T>>) -> R<Vec<T>> {
    let problems: Vec<Value> = planned
        .iter()
        .enumerate()
        .filter_map(|(i, p)| p.as_ref().err().map(|e| (i, e)))
        .map(|(i, e)| e.clone().with("index", json!(i)).as_value())
        .collect();
    if problems.is_empty() {
        planned.into_iter().collect()
    } else {
        Err(ToolError::new(
            "invalid_items",
            format!(
                "Nothing was changed: {} of {} items can't be done as asked. Fix them and send the whole request again.",
                problems.len(),
                planned.len()
            ),
        )
        .with("problems", json!(problems)))
    }
}

// ---------------------------------------------------------------- new cards

pub struct ItemPlan {
    pub text: String,
    assignee: Option<Uuid>,
    due: Option<OffsetDateTime>,
    done: bool,
}

struct CardPlan {
    title: String,
    description: Option<String>,
    list: Uuid,
    labels: Vec<Uuid>,
    /// Labels the board doesn't have yet, to be created first.
    new_labels: Vec<String>,
    members: Vec<Uuid>,
    priority: Option<i16>,
    start: Option<OffsetDateTime>,
    due: Option<OffsetDateTime>,
    reminder: Value,
    checklists: Vec<(String, Vec<ItemPlan>)>,
    links: Vec<Value>,
}

impl CardPlan {
    fn parts(&self) -> usize {
        self.links.len() + self.checklists.iter().map(|(_, i)| i.len()).sum::<usize>()
    }
}

pub async fn plan_items(
    ctx: &Ctx,
    board: &Board,
    items: &[Value],
    tz: Option<&str>,
) -> R<Vec<ItemPlan>> {
    let mut out = Vec::with_capacity(items.len());
    for (i, item) in items.iter().enumerate() {
        let one = async {
            Ok(ItemPlan {
                text: validation::checklist_item(s(item, "text").unwrap_or(""))?,
                assignee: match s(item, "assignee") {
                    Some(raw) => Some(id_of(&board.person(raw, ctx.me())?["id"])),
                    None => None,
                },
                due: ctx.time(item, "due", tz).await?,
                done: yes(item, "done"),
            })
        };
        out.push(one.await.map_err(|e: ToolError| e.with("item", json!(i)))?);
    }
    Ok(out)
}

async fn plan_card(
    ctx: &Ctx,
    board: &Board,
    card: &Value,
    default_list: Option<Uuid>,
    tz: Option<&str>,
    create_labels: bool,
) -> R<CardPlan> {
    let title = validation::card_title(s(card, "title").unwrap_or(""))?;
    let description = match card["description"].as_str().filter(|d| !d.is_empty()) {
        Some(d) => Some(validation::card_description(d)?),
        None => None,
    };
    let list = match (s(card, "list"), default_list) {
        (Some(raw), _) => id_of(&board.list(raw)?["id"]),
        (None, Some(id)) => id,
        (None, None) => id_of(&board.first_list()?["id"]),
    };
    let mut labels = Vec::new();
    let mut new_labels: Vec<String> = Vec::new();
    for raw in strings(card, "labels") {
        match board.label(raw) {
            Ok(l) => labels.push(id_of(&l["id"])),
            Err(e) if e.code == "not_found" && create_labels => {
                let name = validation::label_name(raw)?;
                if !new_labels.iter().any(|n| same(n, &name)) {
                    new_labels.push(name);
                }
            }
            Err(e) if e.code == "not_found" => {
                return Err(ToolError::new(
                    "not_found",
                    format!("The board has no label {raw:?}. Use one of its labels, or send create_missing_labels: true."),
                )
                .with(
                    "available",
                    json!(board.rows("labels").iter().map(|l| &l["name"]).collect::<Vec<_>>()),
                ))
            }
            Err(e) => return Err(e),
        }
    }
    let members = strings(card, "members")
        .into_iter()
        .map(|raw| board.person(raw, ctx.me()).map(|p| id_of(&p["id"])))
        .collect::<R<Vec<_>>>()?;
    let start = ctx.time(card, "start", tz).await?;
    let due = ctx.time(card, "due", tz).await?;
    if start.zip(due).is_some_and(|(s, d)| s > d) {
        return Err(explain("start_after_due", None, 422));
    }
    if !card["reminder_minutes"].is_null() && due.is_none() {
        return Err(ToolError::new("due_needed", "A reminder needs a due date."));
    }
    let mut checklists = Vec::new();
    for (i, c) in array(card, "checklists").iter().enumerate() {
        let items = plan_items(ctx, board, array(c, "items"), tz)
            .await
            .map_err(|e| e.with("checklist", json!(i)))?;
        checklists.push((
            validation::checklist_title(s(c, "title").unwrap_or(""))?,
            items,
        ));
    }
    let mut links = Vec::new();
    for l in array(card, "links") {
        links.push(json!({
            "url": validation::link_url(s(l, "url").unwrap_or(""))?,
            "name": s(l, "name").unwrap_or(""),
        }));
    }
    Ok(CardPlan {
        title,
        description,
        list,
        labels,
        new_labels,
        members,
        priority: priority_number(card),
        start,
        due,
        reminder: card["reminder_minutes"].clone(),
        checklists,
        links,
    })
}

/// A colour the board uses least, so new labels are easy to tell apart.
pub fn next_color(board: &Board, already: usize) -> &'static str {
    let used = |c: &str| {
        board
            .rows("labels")
            .iter()
            .filter(|l| l["color"] == c)
            .count()
    };
    let mut full: Vec<&&str> = validation::LABEL_COLORS
        .iter()
        .filter(|c| !c.ends_with("-light"))
        .collect();
    full.sort_by_key(|c| used(c));
    full[already % full.len()]
}

/// Creates the labels the plans need and the board doesn't have.
async fn make_labels(ctx: &Ctx, board: &Board, plans: &[CardPlan]) -> R<Vec<(String, Uuid)>> {
    let mut made: Vec<(String, Uuid)> = Vec::new();
    for name in plans.iter().flat_map(|p| &p.new_labels) {
        if made.iter().any(|(n, _)| same(n, name)) {
            continue;
        }
        let color = next_color(board, made.len());
        let v = ctx
            .call(
                Method::POST,
                &format!("{}/labels", board.path()),
                json!({ "name": name, "color": color }),
            )
            .await?;
        made.push((name.clone(), id_of(&v["label"]["id"])));
    }
    Ok(made)
}

/// Adds one item to a checklist; the item exists even when a detail failed.
pub async fn make_item(
    ctx: &Ctx,
    at: &CardAt,
    checklist: Uuid,
    item: &ItemPlan,
) -> R<(Uuid, Vec<Value>)> {
    let v = ctx
        .call(
            Method::POST,
            &format!("{}/checklists/{checklist}/items", at.path()),
            json!({ "text": item.text }),
        )
        .await?;
    let id = id_of(&v["id"]);
    let mut change = Map::new();
    if let Some(who) = item.assignee {
        change.insert("assignee_id".into(), json!(who));
    }
    if let Some(due) = item.due {
        change.insert("due_at".into(), json!(rfc3339(due)));
    }
    if item.done {
        change.insert("done".into(), json!(true));
    }
    let mut steps = Steps::default();
    if !change.is_empty() {
        let path = format!("{}/checklist-items/{id}", at.path());
        steps.add(
            "item_details",
            ctx.call(Method::PATCH, &path, Value::Object(change)).await,
        );
    }
    Ok((id, steps.finish(true)?))
}

/// Adds a checklist with its items; returns its id and what failed after that.
pub async fn make_checklist(
    ctx: &Ctx,
    at: &CardAt,
    title: &str,
    items: &[ItemPlan],
) -> R<(Uuid, Vec<Value>)> {
    let v = ctx
        .call(
            Method::POST,
            &format!("{}/checklists", at.path()),
            json!({ "title": title }),
        )
        .await?;
    let id = id_of(&v["id"]);
    let mut problems = Vec::new();
    for (i, item) in items.iter().enumerate() {
        match make_item(ctx, at, id, item).await {
            Ok((_, more)) => problems.extend(more),
            Err(e) => problems.push(
                e.with("step", json!("checklist_item"))
                    .with("item", json!(i))
                    .with("text", json!(item.text))
                    .as_value(),
            ),
        }
    }
    Ok((id, problems))
}

/// Creates the card, then everything on it. An error means there is no card.
async fn make_card(
    ctx: &Ctx,
    board: &Board,
    plan: &CardPlan,
    made: &[(String, Uuid)],
) -> R<(CardAt, Vec<Value>)> {
    let v = ctx
        .call(
            Method::POST,
            &format!("{}/lists/{}/cards", board.path(), plan.list),
            json!({ "title": plan.title }),
        )
        .await?;
    let at = CardAt {
        ws: board.ws,
        board: board.id,
        id: id_of(&v["card"]["id"]),
    };
    let path = at.path();
    let mut st = Steps::default();
    if let Some(d) = &plan.description {
        let body = json!({ "description": d, "expected_version": v["card"]["version"] });
        st.add("description", ctx.call(Method::PATCH, &path, body).await);
    }
    if let Some(p) = plan.priority.filter(|p| *p > 0) {
        let body = json!({ "priority": p });
        st.add(
            "priority",
            ctx.call(Method::PUT, &format!("{path}/priority"), body)
                .await,
        );
    }
    let new = made
        .iter()
        .filter(|(n, _)| plan.new_labels.iter().any(|x| same(x, n)))
        .map(|(_, id)| id);
    for label in plan.labels.iter().chain(new) {
        st.add(
            "label",
            ctx.call(Method::PUT, &format!("{path}/labels/{label}"), Value::Null)
                .await,
        );
    }
    for who in &plan.members {
        st.add(
            "member",
            ctx.call(Method::PUT, &format!("{path}/assignees/{who}"), Value::Null)
                .await,
        );
    }
    if plan.start.is_some() || plan.due.is_some() {
        let body = json!({
            "start_at": plan.start.map(rfc3339),
            "start_has_time": plan.start.is_some(),
            "due_at": plan.due.map(rfc3339),
            "reminder_minutes": plan.reminder,
        });
        st.add(
            "dates",
            ctx.call(Method::PUT, &format!("{path}/dates"), body).await,
        );
    }
    let mut problems = Vec::new();
    for (title, items) in &plan.checklists {
        if let Some((_, more)) = st.add("checklist", make_checklist(ctx, &at, title, items).await) {
            problems.extend(more);
        }
    }
    for l in &plan.links {
        st.add(
            "link",
            ctx.call(Method::POST, &format!("{path}/attachments"), l.clone())
                .await,
        );
    }
    let mut all = st.finish(true)?;
    all.extend(problems);
    Ok((at, all))
}

fn check_parts(plans: &[CardPlan]) -> R<()> {
    let n: usize = plans.iter().map(CardPlan::parts).sum();
    if n > MAX_PARTS {
        return Err(ToolError::new(
            "too_much",
            format!("That is {n} checklist items and links; one call takes at most {MAX_PARTS}. Split it into several calls."),
        ));
    }
    Ok(())
}

pub async fn create(ctx: &Ctx, args: &Value) -> R {
    let board = ctx.board(args).await?;
    let plan = plan_card(
        ctx,
        &board,
        args,
        None,
        s(args, "timezone"),
        yes(args, "create_missing_labels"),
    )
    .await?;
    let plans = [plan];
    check_parts(&plans)?;
    let labels = make_labels(ctx, &board, &plans).await?;
    let (at, problems) = make_card(ctx, &board, &plans[0], &labels).await?;
    Ok(answer(ctx, at, "created", problems).await)
}

pub async fn create_many(ctx: &Ctx, args: &Value) -> R {
    let board = ctx.board(args).await?;
    let tz = s(args, "timezone");
    let list = match s(args, "list") {
        Some(raw) => Some(id_of(&board.list(raw)?["id"])),
        None => None,
    };
    let mut planned = Vec::new();
    for c in array(args, "cards") {
        planned.push(plan_card(ctx, &board, c, list, tz, yes(args, "create_missing_labels")).await);
    }
    let plans = all_or_problems(planned)?;
    check_parts(&plans)?;
    let labels = make_labels(ctx, &board, &plans).await?;
    let mut known: Vec<(String, Uuid)> = board
        .rows("cards")
        .iter()
        .map(|c| {
            let title = c["title"].as_str().unwrap_or("").to_owned();
            (title, id_of(&c["id"]))
        })
        .collect();
    let skip = yes(args, "skip_existing_titles");
    let mut results = Vec::new();
    let mut cards = Vec::new();
    for (i, plan) in plans.iter().enumerate() {
        let twin = known
            .iter()
            .find(|(t, _)| same(t, &plan.title))
            .map(|(_, id)| *id)
            .filter(|_| skip && !ctx.done_before(i));
        let r = match twin {
            Some(id) => {
                json!({ "index": i, "status": "skipped_existing", "title": plan.title, "id": id })
            }
            None => {
                ctx.once(i, async {
                    let (at, problems) = make_card(ctx, &board, plan, &labels).await?;
                    Ok(with_problems(
                        json!({ "status": "created", "id": at.id, "title": plan.title }),
                        problems,
                    ))
                })
                .await
            }
        };
        let at = r["id"].is_string().then(|| CardAt {
            ws: board.ws,
            board: board.id,
            id: id_of(&r["id"]),
        });
        if let Some(at) = at {
            known.push((plan.title.clone(), at.id));
        }
        cards.push(at);
        results.push(r);
    }
    fill(ctx, &mut results, &cards).await;
    Ok(bulk_answer(
        results,
        json!({ "board": { "id": board.id, "title": board.title(), "url": ctx.board_url(board.ws, board.id) } }),
    ))
}

// ------------------------------------------------------------ existing cards

/// What will change on one card.
struct Change {
    at: CardAt,
    text: Map<String, Value>,
    version: Value,
    priority: Option<i16>,
    /// Method and path below the card: labels and people, on or off.
    toggles: Vec<(&'static str, Method, String)>,
    dates: Option<Value>,
}

async fn plan_change(
    ctx: &Ctx,
    args: &Value,
    raw: &str,
    change: &Value,
    tz: Option<&str>,
) -> R<Change> {
    let at = ctx.card(args, raw).await?;
    let board = ctx.load_board(at.ws, at.board).await?;
    let detail = ctx.detail(&at).await?;
    let card = &detail["card"];
    if card["archived"] == true {
        return Err(explain("card_archived", None, 409));
    }
    if let Some(v) = change["expected_version"].as_i64() {
        if card["version"].as_i64() != Some(v) {
            return Err(
                explain("version_conflict", None, 409).with("version", card["version"].clone())
            );
        }
    }
    let mut text = Map::new();
    if let Some(t) = s(change, "title") {
        text.insert("title".into(), json!(validation::card_title(t)?));
    }
    let more = change["append_description"].as_str();
    let description = match (change["description"].as_str(), more) {
        (Some(_), Some(_)) => {
            return Err(ToolError::new(
                "invalid_arguments",
                "Use either description or append_description, not both.",
            ))
        }
        (Some(d), None) => Some(d.to_owned()),
        (None, Some(m)) => Some(
            match card["description"].as_str().unwrap_or("").trim_end() {
                "" => m.to_owned(),
                old => format!("{old}\n\n{m}"),
            },
        ),
        (None, None) => None,
    };
    if let Some(d) = description {
        text.insert(
            "description".into(),
            json!(validation::card_description(&d)?),
        );
    }
    let mut toggles = Vec::new();
    for (key, method) in [
        ("add_labels", Method::PUT),
        ("remove_labels", Method::DELETE),
    ] {
        for l in strings(change, key) {
            let id = id_of(&board.label(l)?["id"]);
            toggles.push(("label", method.clone(), format!("labels/{id}")));
        }
    }
    for (key, method) in [
        ("add_members", Method::PUT),
        ("remove_members", Method::DELETE),
    ] {
        for m in strings(change, key) {
            let id = id_of(&board.person(m, ctx.me())?["id"]);
            toggles.push(("member", method.clone(), format!("assignees/{id}")));
        }
    }
    let priority = priority_number(change);
    let dates = plan_dates(ctx, change, &detail["extras"]["dates"], tz).await?;
    if text.is_empty() && toggles.is_empty() && priority.is_none() && dates.is_none() {
        return Err(ToolError::new(
            "nothing_to_change",
            "Say what should change on the card.",
        ));
    }
    Ok(Change {
        at,
        text,
        version: card["version"].clone(),
        priority,
        toggles,
        dates,
    })
}

/// The card's dates after the change (they are saved together), if any change.
async fn plan_dates(ctx: &Ctx, change: &Value, now: &Value, tz: Option<&str>) -> R<Option<Value>> {
    let start = ctx.time(change, "start", tz).await?;
    let due = ctx.time(change, "due", tz).await?;
    let (no_start, no_due) = (yes(change, "clear_start"), yes(change, "clear_due"));
    if (start.is_some() && no_start) || (due.is_some() && no_due) {
        return Err(ToolError::new(
            "invalid_arguments",
            "A date can be set or cleared, not both.",
        ));
    }
    let completed = change["completed"].as_bool();
    let reminder = &change["reminder_minutes"];
    if start.is_none()
        && due.is_none()
        && !no_start
        && !no_due
        && completed.is_none()
        && reminder.is_null()
    {
        return Ok(None);
    }
    let kept = |new: Option<OffsetDateTime>, clear: bool, key: &str| {
        if clear {
            None
        } else {
            new.or_else(|| when(&now[key]))
        }
    };
    let new_start = kept(start, no_start, "start_at");
    let new_due = kept(due, no_due, "due_at");
    if (start.is_some() || due.is_some()) && new_start.zip(new_due).is_some_and(|(s, d)| s > d) {
        return Err(explain("start_after_due", None, 422)
            .with("start", json!(new_start.map(rfc3339)))
            .with("due", json!(new_due.map(rfc3339))));
    }
    if !reminder.is_null() && new_due.is_none() {
        return Err(ToolError::new("due_needed", "A reminder needs a due date."));
    }
    // Exact stored values are sent back untouched where nothing changes.
    let value = |new: Option<OffsetDateTime>, clear: bool, key: &str| match (new, clear) {
        (Some(t), _) => json!(rfc3339(t)),
        (None, true) => Value::Null,
        (None, false) => now[key].clone(),
    };
    Ok(Some(json!({
        "start_at": value(start, no_start, "start_at"),
        "start_has_time": if start.is_some() { json!(true) } else { now["start_has_time"].clone() },
        "due_at": value(due, no_due, "due_at"),
        "due_complete": completed.unwrap_or(now["due_complete"] == true),
        "reminder_minutes": if reminder.is_null() { now["reminder_minutes"].clone() } else { reminder.clone() },
    })))
}

async fn apply(ctx: &Ctx, c: &Change) -> R<Vec<Value>> {
    let path = c.at.path();
    let mut st = Steps::default();
    if !c.text.is_empty() {
        let mut body = Value::Object(c.text.clone());
        body["expected_version"] = c.version.clone();
        st.add("text", ctx.call(Method::PATCH, &path, body).await);
    }
    if let Some(p) = c.priority {
        let body = json!({ "priority": p });
        st.add(
            "priority",
            ctx.call(Method::PUT, &format!("{path}/priority"), body)
                .await,
        );
    }
    for (step, method, rest) in &c.toggles {
        st.add(
            step,
            ctx.call(method.clone(), &format!("{path}/{rest}"), Value::Null)
                .await,
        );
    }
    if let Some(d) = &c.dates {
        st.add(
            "dates",
            ctx.call(Method::PUT, &format!("{path}/dates"), d.clone())
                .await,
        );
    }
    st.finish(false)
}

pub async fn update(ctx: &Ctx, args: &Value) -> R {
    let raw = s(args, "card").unwrap_or("");
    let change = plan_change(ctx, args, raw, args, s(args, "timezone")).await?;
    let problems = apply(ctx, &change).await?;
    Ok(answer(ctx, change.at, "updated", problems).await)
}

/// Refuses a card named twice: the second change would work on stale data.
fn each_once(cards: &[CardAt]) -> R<()> {
    for (i, c) in cards.iter().enumerate() {
        if cards[..i].contains(c) {
            return Err(ToolError::new(
                "card_twice",
                "The same card is listed twice. List each card once.",
            )
            .with("index", json!(i)));
        }
    }
    Ok(())
}

pub async fn update_many(ctx: &Ctx, args: &Value) -> R {
    let tz = s(args, "timezone");
    let mut planned = Vec::new();
    for c in array(args, "cards") {
        // What a card says itself wins over what is said for all.
        let mut change = args["all"].as_object().cloned().unwrap_or_default();
        change.extend(c.as_object().cloned().unwrap_or_default());
        let raw = s(c, "card").unwrap_or("");
        planned.push(plan_change(ctx, args, raw, &Value::Object(change), tz).await);
    }
    let changes = all_or_problems(planned)?;
    each_once(&changes.iter().map(|c| c.at).collect::<Vec<_>>())?;
    let mut results = Vec::new();
    for (i, c) in changes.iter().enumerate() {
        let r = ctx.once(i, async {
            Ok(with_problems(
                json!({ "status": "updated" }),
                apply(ctx, c).await?,
            ))
        });
        let mut r = r.await;
        r["id"] = json!(c.at.id);
        results.push(r);
    }
    let cards: Vec<_> = changes.iter().map(|c| Some(c.at)).collect();
    fill(ctx, &mut results, &cards).await;
    Ok(bulk_answer(results, json!({})))
}

/// The cards a list of ids, addresses or titles means.
async fn all_cards(ctx: &Ctx, args: &Value) -> R<Vec<CardAt>> {
    let mut found = Vec::new();
    for raw in strings(args, "cards") {
        found.push(ctx.card(args, raw).await);
    }
    let cards = all_or_problems(found)?;
    each_once(&cards)?;
    Ok(cards)
}

// -------------------------------------------------------------------- moving

/// Where cards go in the target list.
enum Place {
    Top,
    Bottom,
    /// Between these neighbours (one of them may be missing).
    Between(Option<Uuid>, Option<Uuid>),
}

async fn move_one(ctx: &Ctx, at: &CardAt, target: &Board, list: Uuid, place: &Place) -> R<CardAt> {
    let mut now = *at;
    if at.board != target.id {
        ctx.call(
            Method::POST,
            &format!("{}/transfer", at.path()),
            json!({ "to_board_id": target.id, "to_list_id": list }),
        )
        .await?;
        now.board = target.id;
        if matches!(place, Place::Bottom) {
            return Ok(now);
        }
    }
    let body = match place {
        Place::Top => json!({ "to_list_id": list, "position": "top" }),
        Place::Bottom => json!({ "to_list_id": list }),
        Place::Between(prev, next) => {
            json!({ "to_list_id": list, "prev_card_id": prev, "next_card_id": next })
        }
    };
    let moved = ctx
        .call(Method::POST, &format!("{}/move", now.path()), body)
        .await;
    match moved {
        Ok(_) => Ok(now),
        // It is on the other board already, only not at the wanted place.
        Err(_) if at.board != target.id => Ok(now),
        Err(e) => Err(e),
    }
}

pub async fn move_many(ctx: &Ctx, args: &Value) -> R {
    let cards = all_cards(ctx, args).await?;
    let first = cards[0];
    let target = if s(args, "to_board").is_some() {
        ctx.board_at(args, "to_board").await?
    } else {
        if cards.iter().any(|c| c.board != first.board) {
            return Err(ToolError::new(
                "board_needed",
                "The cards are on different boards: say which board they go to with `to_board`.",
            ));
        }
        ctx.load_board(first.ws, first.board).await?
    };
    if let Some(c) = cards.iter().find(|c| c.ws != target.ws) {
        return Err(ToolError::new(
            "other_workspace",
            "Cards can only move to a board of the same workspace.",
        )
        .with("card", json!(c.id)));
    }
    for (i, c) in cards.iter().enumerate() {
        if ctx.detail(c).await?["card"]["archived"] == true {
            return Err(explain("card_archived", None, 409).with("index", json!(i)));
        }
    }
    let list = target.list(s(args, "to_list").unwrap_or(""))?.clone();
    let list_id = id_of(&list["id"]);
    let position = s(args, "position").unwrap_or("bottom");
    let place = match position {
        "top" => Place::Top,
        "before" | "after" => {
            let raw = s(args, "other_card").ok_or_else(|| {
                ToolError::new(
                    "invalid_arguments",
                    format!("Say which card to put it {position} with `other_card`."),
                )
            })?;
            if cards.len() != 1 {
                return Err(ToolError::new(
                    "invalid_arguments",
                    "before and after move a single card.",
                ));
            }
            let row: Vec<Value> = target
                .cards_in(&list["id"])
                .into_iter()
                .filter(|c| id_of(&c["id"]) != first.id)
                .cloned()
                .collect();
            let wanted = match find::link(raw).and_then(|l| l.card) {
                Some(id) => id.to_string(),
                None => raw.to_owned(),
            };
            let other = find::pick(&row, &wanted, "title", "card in this list")?;
            let i = row.iter().position(|c| c["id"] == other["id"]).unwrap_or(0);
            let at = |i: usize| row.get(i).map(|c| id_of(&c["id"]));
            if position == "before" {
                Place::Between(i.checked_sub(1).and_then(at), at(i))
            } else {
                Place::Between(at(i), at(i + 1))
            }
        }
        _ => Place::Bottom,
    };
    // Putting cards on top one by one turns their order around, so the last
    // one goes first.
    let mut order: Vec<usize> = (0..cards.len()).collect();
    if matches!(place, Place::Top) {
        order.reverse();
    }
    let mut results = vec![Value::Null; cards.len()];
    let mut now: Vec<Option<CardAt>> = cards.iter().copied().map(Some).collect();
    for i in order {
        results[i] = match move_one(ctx, &cards[i], &target, list_id, &place).await {
            Ok(at) => {
                now[i] = Some(at);
                json!({ "index": i, "status": "moved" })
            }
            Err(e) => {
                json!({ "index": i, "status": "failed", "id": cards[i].id, "error": e.as_value() })
            }
        };
    }
    fill(ctx, &mut results, &now).await;
    Ok(bulk_answer(
        results,
        json!({ "to": { "board_id": target.id, "board": target.title(), "list_id": list_id, "list": list["title"] } }),
    ))
}

// ------------------------------------------------- copy, archive and restore

pub async fn duplicate(ctx: &Ctx, args: &Value) -> R {
    let at = ctx.the_card(args).await?;
    let detail = ctx.detail(&at).await?;
    let list = match s(args, "to_list") {
        Some(raw) => {
            let board = ctx.load_board(at.ws, at.board).await?;
            board.list(raw)?["id"].clone()
        }
        None => detail["card"]["list_id"].clone(),
    };
    let title = s(args, "title").unwrap_or_else(|| detail["card"]["title"].as_str().unwrap_or(""));
    let v = ctx
        .call(
            Method::POST,
            &format!("{}/duplicate", at.path()),
            json!({ "to_list_id": list, "title": title, "parts": super::copies::parts(&super::copies::CARD_PARTS, args)? }),
        )
        .await?;
    let copy = CardAt {
        id: id_of(&v["card"]["id"]),
        ..at
    };
    let mut out = answer(ctx, copy, "created", Vec::new()).await;
    out["copied_from"] = json!(at.id);
    super::copies::say_skipped(&mut out, &v["left_behind"]);
    Ok(out)
}

pub async fn archive_many(ctx: &Ctx, args: &Value) -> R {
    let cards = all_cards(ctx, args).await?;
    let mut results = Vec::new();
    for (i, at) in cards.iter().enumerate() {
        let title = ctx
            .detail(at)
            .await
            .map_or(Value::Null, |d| d["card"]["title"].clone());
        let done = ctx
            .call(Method::POST, &format!("{}/archive", at.path()), Value::Null)
            .await;
        let mut r = match done {
            Ok(_) => json!({ "status": "archived" }),
            Err(e) if e.code == "already_archived" => json!({ "status": "already_archived" }),
            Err(e) => json!({ "status": "failed", "error": e.as_value() }),
        };
        r["index"] = json!(i);
        r["id"] = json!(at.id);
        r["title"] = title;
        results.push(r);
    }
    Ok(bulk_answer(results, json!({})))
}

pub async fn restore(ctx: &Ctx, args: &Value) -> R {
    let at = ctx.the_card(args).await?;
    let list = match s(args, "to_list") {
        Some(raw) => {
            let board = ctx.load_board(at.ws, at.board).await?;
            board.list(raw)?["id"].clone()
        }
        None => Value::Null,
    };
    ctx.call(
        Method::POST,
        &format!("{}/restore", at.path()),
        json!({ "to_list_id": list }),
    )
    .await?;
    Ok(answer(ctx, at, "restored", Vec::new()).await)
}
