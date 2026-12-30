//! Custom fields and their values, and what the extensions add to a card and
//! a list: estimate, time spent, repeating, votes, location and limits.

use super::cards::answer;
use super::find::{pick, Board};
use super::write::list_answer;
use super::*;
use tc_core::validation::LABEL_COLORS;

/// A value written as text, the way this field's kind wants it. An option is
/// named by its label; empty text means "no value".
pub fn value_for(field: &Value, raw: &str) -> R<Value> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Ok(Value::Null);
    }
    Ok(match field["kind"].as_str().unwrap_or("") {
        "dropdown" => pick(array(field, "options"), raw, "label", "option")?["id"].clone(),
        "checkbox" => match raw {
            "true" => json!(true),
            "false" => json!(false),
            _ => {
                return Err(ToolError::new(
                    "invalid_value",
                    format!(
                        "The field {} is a tick box: use \"true\" or \"false\".",
                        field["name"]
                    ),
                ))
            }
        },
        _ => json!(raw),
    })
}

fn the_field<'a>(board: &'a Board, raw: &str) -> R<&'a Value> {
    pick(board.rows("fields"), raw, "name", "custom field")
}

fn row(ctx: &Ctx, board: &Board, f: &Value, status: &str) -> Value {
    let options: Vec<&Value> = array(f, "options").iter().map(|o| &o["label"]).collect();
    tidy(json!({
        "status": status,
        "id": f["id"],
        "name": f["name"],
        "kind": f["kind"],
        "options": options,
        "normally": if f["default_value"].is_null() { Value::Null } else { super::describe::field_value(f, &f["default_value"]) },
        "shown_on_cards": f["show_on_card"],
        "board_id": board.id,
        "board": board.title(),
        "url": ctx.board_url(board.ws, board.id),
    }))
}

/// Options as the API wants them, after the ones there are.
fn options(there: &[Value], new: &[Value]) -> R<Vec<Value>> {
    let mut all = there.to_vec();
    for o in new {
        let label = s(o, "name").unwrap_or("");
        if all
            .iter()
            .any(|x| same(x["label"].as_str().unwrap_or(""), label))
        {
            return Err(ToolError::new(
                "name_taken",
                format!("There are two options called {label:?}. Each needs its own name."),
            ));
        }
        let color = s(o, "color").unwrap_or(LABEL_COLORS[all.len() % LABEL_COLORS.len()]);
        all.push(
            json!({ "id": Uuid::new_v4().simple().to_string(), "label": label, "color": color }),
        );
    }
    Ok(all)
}

pub async fn create(ctx: &Ctx, args: &Value) -> R {
    let board = ctx.board(args).await?;
    let kind = s(args, "kind").unwrap_or("text");
    let new = array(args, "options");
    if (kind == "dropdown") == new.is_empty() {
        return Err(ToolError::new(
            "options_needed",
            "`options` belong to the kind dropdown, which needs at least one.",
        ));
    }
    let options = options(&[], new)?;
    let normally = match s(args, "normally") {
        Some(raw) => value_for(
            &json!({ "name": args["name"], "kind": kind, "options": options }),
            raw,
        )?,
        None => Value::Null,
    };
    let v = ctx
        .call(
            Method::POST,
            &format!("{}/fields", board.path()),
            json!({
                "name": s(args, "name"), "kind": kind, "options": options,
                "default_value": normally,
                "show_on_card": yes(args, "show_on_cards"),
            }),
        )
        .await?;
    Ok(row(ctx, &board, &v["field"], "created"))
}

pub async fn update(ctx: &Ctx, args: &Value) -> R {
    let board = ctx.board(args).await?;
    let now = the_field(&board, s(args, "field").unwrap_or(""))?.clone();
    let mut change = json!({});
    if let Some(name) = s(args, "name") {
        change["name"] = json!(name);
    }
    if let Some(on) = args["show_on_cards"].as_bool() {
        change["show_on_card"] = json!(on);
    }
    let (renamed, added) = (array(args, "rename_options"), array(args, "add_options"));
    let mut field = now.clone();
    if !renamed.is_empty() || !added.is_empty() {
        if now["kind"] != "dropdown" {
            return Err(ToolError::new(
                "not_a_dropdown",
                format!(
                    "The field {} isn't a dropdown, so it has no options.",
                    now["name"]
                ),
            ));
        }
        let mut there = array(&now, "options").to_vec();
        for r in renamed {
            let id = pick(
                array(&now, "options"),
                s(r, "option").unwrap_or(""),
                "label",
                "option",
            )?["id"]
                .clone();
            if let Some(o) = there.iter_mut().find(|o| o["id"] == id) {
                o["label"] = json!(s(r, "name"));
            }
        }
        change["options"] = json!(options(&there, added)?);
        field["options"] = change["options"].clone();
    }
    if let Some(raw) = s(args, "normally") {
        change["default_value"] = value_for(&field, raw)?;
    }
    if change == json!({}) {
        return Err(ToolError::new(
            "nothing_to_change",
            "Say what to change: name, add_options, rename_options, normally or show_on_cards.",
        ));
    }
    let v = ctx
        .call(
            Method::PATCH,
            &format!("{}/fields/{}", board.path(), id_of(&now["id"])),
            change,
        )
        .await?;
    Ok(row(ctx, &board, &v["field"], "updated"))
}

pub async fn delete(ctx: &Ctx, args: &Value) -> R {
    let board = ctx.board(args).await?;
    let f = the_field(&board, s(args, "field").unwrap_or(""))?;
    ctx.call(
        Method::DELETE,
        &format!("{}/fields/{}?confirm=true", board.path(), id_of(&f["id"])),
        Value::Null,
    )
    .await?;
    Ok(row(ctx, &board, f, "deleted"))
}

/// Fills in or empties fields of one card.
pub async fn set(ctx: &Ctx, args: &Value) -> R {
    let at = ctx.the_card(args).await?;
    let board = ctx.load_board(at.ws, at.board).await?;
    let mut planned = Vec::new();
    for v in array(args, "values") {
        let f = the_field(&board, s(v, "field").unwrap_or(""))?;
        let value = value_for(f, s(v, "value").unwrap_or(""))?;
        planned.push((id_of(&f["id"]), f["name"].clone(), value));
    }
    let mut steps = Steps::default();
    for (id, name, value) in planned {
        let done = ctx
            .call(
                Method::PUT,
                &format!("{}/fields/{id}", at.path()),
                json!({ "value": value }),
            )
            .await;
        steps.add(name.as_str().unwrap_or("field"), done);
    }
    let problems = steps.finish(false)?;
    Ok(answer(ctx, at, "updated", problems).await)
}

/// The rule of `repeat` as the app stores it.
fn repeat_rule(r: &Value, zone: Option<String>) -> Result<Value, ToolError> {
    let days = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
    let on: Vec<usize> = days
        .iter()
        .enumerate()
        .filter(|(_, d)| {
            r["on_days"]
                .as_array()
                .is_some_and(|a| a.iter().any(|x| x == **d))
        })
        .map(|(i, _)| i + 1)
        .collect();
    let mut rule = json!({
        "unit": r["unit"],
        "every": r["every"].as_i64().unwrap_or(1),
        "month_day": r["day_of_month"],
        "until": r["until"],
        "count": r["times"],
        "timezone": zone,
    });
    let monthly = r["unit"] == "month";
    match (s(r, "which"), on.as_slice()) {
        (Some(which), [day]) if monthly => {
            let nth = ["first", "second", "third", "fourth"]
                .iter()
                .position(|w| *w == which);
            rule["nth"] = json!(nth.map_or(-1, |i| i as i64 + 1));
            rule["weekday"] = json!(day);
        }
        (None, []) => {}
        (None, _) if r["unit"] == "week" => rule["weekdays"] = json!(on),
        _ => {
            return Err(ToolError::new(
                "invalid_recurrence",
                "on_days goes with unit week, or with unit month together with which and exactly one day.",
            ))
        }
    }
    Ok(rule)
}

pub async fn extras(ctx: &Ctx, args: &Value) -> R {
    let at = ctx.the_card(args).await?;
    let mut todo: Vec<(&str, Method, &str, Value)> = Vec::new();
    match args["estimate_minutes"].as_i64() {
        Some(0) => todo.push((
            "estimate",
            Method::PUT,
            "estimate",
            json!({ "minutes": null }),
        )),
        Some(n) => todo.push(("estimate", Method::PUT, "estimate", json!({ "minutes": n }))),
        None => {}
    }
    if args["repeat"].is_object() {
        let r = &args["repeat"];
        let zone = s(r, "timezone")
            .map(str::to_owned)
            .or_else(|| ctx.identity.user.time_zone.clone());
        let rule = repeat_rule(r, zone)?;
        todo.push(("repeat", Method::PUT, "recurrence", json!({ "rule": rule })));
    } else if yes(args, "stop_repeating") {
        todo.push(("repeat", Method::PUT, "recurrence", json!({ "rule": null })));
    }
    match args["vote"].as_bool() {
        Some(true) => todo.push(("vote", Method::PUT, "vote", Value::Null)),
        Some(false) => todo.push(("vote", Method::DELETE, "vote", Value::Null)),
        None => {}
    }
    if args["location"].is_object() {
        let l = &args["location"];
        todo.push((
            "location",
            Method::PUT,
            "location",
            json!({ "name": s(l, "name").unwrap_or(""), "lat": l["latitude"], "lng": l["longitude"] }),
        ));
    } else if yes(args, "clear_location") {
        todo.push(("location", Method::DELETE, "location", Value::Null));
    }
    if todo.is_empty() {
        return Err(ToolError::new(
            "nothing_to_change",
            "Say what to set: estimate_minutes, repeat, stop_repeating, vote, location or clear_location.",
        ));
    }
    let mut steps = Steps::default();
    for (step, method, to, body) in todo {
        let done = ctx.call(method, &format!("{}/{to}", at.path()), body).await;
        steps.add(step, done);
    }
    let problems = steps.finish(false)?;
    Ok(answer(ctx, at, "updated", problems).await)
}

pub async fn log_time(ctx: &Ctx, args: &Value) -> R {
    let at = ctx.the_card(args).await?;
    let path = at.path();
    ctx.call(
        Method::POST,
        &format!("{path}/time"),
        json!({
            "minutes": args["minutes"],
            "note": s(args, "note").unwrap_or(""),
            "spent_on": s(args, "date"),
        }),
    )
    .await?;
    let mut out = answer(ctx, at, "logged", Vec::new()).await;
    if let Ok(more) = ctx.get(&format!("{path}/more")).await {
        out["spent_minutes"] = more["spent_minutes"].clone();
        out["estimate_minutes"] = more["estimate_minutes"].clone();
    }
    Ok(tidy(out))
}

pub async fn list_limit(ctx: &Ctx, args: &Value) -> R {
    let board = ctx.board(args).await?;
    let list = board.list(s(args, "list").unwrap_or(""))?;
    // 0 takes the limit away.
    let limit = args["limit"].as_i64().filter(|n| *n > 0);
    ctx.call(
        Method::PUT,
        &format!("{}/lists/{}/wip", board.path(), id_of(&list["id"])),
        json!({ "limit": limit }),
    )
    .await?;
    let mut out = list_answer(ctx, &board, list, "updated");
    out["limit"] = json!(limit);
    out["cards"] = json!(board.cards_in(&list["id"]).len());
    Ok(out)
}
