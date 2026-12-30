//! Repeating cards (the Repeating tasks extension): the rule a card carries,
//! which day comes next, and the new card made when one is finished.
//!
//! A rule is `{unit, every, timezone?}` with, optionally, the days it means and
//! where it ends (v0.6.0):
//! - `weekdays` (weeks): the days of the week, 1 = Monday … 7 = Sunday;
//! - `month_day` (months, years): the day of the month; a shorter month has its last day;
//! - `nth` with `weekday` (months): the first to fourth, or last (-1), such day;
//! - `until`: the last day a new card may be for;
//! - `count`: how many cards there are from this one on, this one included.
//!
//! Days are counted the same way in the browser, which shows what comes next
//! (`web/src/lib/repeat.ts`); both are tested with the same examples.

use crate::copies::CopyParts;
use crate::{StoreError, WorkspaceTx};
use serde_json::{json, Value};
use sqlx::types::Json;
use time::{Date, Duration, Month, OffsetDateTime};
use uuid::Uuid;

const DAY: &[time::format_description::BorrowedFormatItem<'_>] =
    time::macros::format_description!("[year]-[month]-[day]");

/// Checks a rule and returns it as it is stored (`None` when it is null).
pub fn recurrence(raw: &Value) -> Result<Option<Value>, StoreError> {
    if raw.is_null() {
        return Ok(None);
    }
    let wrong = || StoreError::Invalid("invalid_recurrence");
    let given = |key: &str| raw.get(key).filter(|v| !v.is_null());
    let number = |key: &str, from: i64, to: i64| -> Result<Option<i64>, StoreError> {
        match given(key) {
            None => Ok(None),
            Some(v) => v
                .as_i64()
                .filter(|n| (from..=to).contains(n))
                .map(Some)
                .ok_or_else(wrong),
        }
    };
    let unit = raw.get("unit").and_then(Value::as_str).unwrap_or("");
    let every = number("every", 1, 365)?.unwrap_or(1);
    if !["day", "week", "month", "year"].contains(&unit) {
        return Err(wrong());
    }
    let mut rule = json!({ "unit": unit, "every": every });

    if let Some(days) = given("weekdays") {
        let mut days: Vec<i64> = days
            .as_array()
            .ok_or_else(wrong)?
            .iter()
            .map(|d| d.as_i64().filter(|d| (1..=7).contains(d)).ok_or_else(wrong))
            .collect::<Result<_, _>>()?;
        days.sort_unstable();
        days.dedup();
        if unit != "week" || days.is_empty() {
            return Err(wrong());
        }
        rule["weekdays"] = json!(days);
    }
    let month_day = number("month_day", 1, 31)?;
    let nth = number("nth", -1, 4)?;
    let weekday = number("weekday", 1, 7)?;
    if let Some(day) = month_day {
        if !["month", "year"].contains(&unit) || nth.is_some() || weekday.is_some() {
            return Err(wrong());
        }
        rule["month_day"] = json!(day);
    }
    match (nth, weekday) {
        (None, None) => {}
        (Some(n), Some(d)) if unit == "month" && n != 0 => {
            rule["nth"] = json!(n);
            rule["weekday"] = json!(d);
        }
        _ => return Err(wrong()),
    }

    let count = number("count", 1, 999)?;
    if let Some(until) = given("until") {
        let until = until
            .as_str()
            .and_then(|s| Date::parse(s, DAY).ok())
            .filter(|_| count.is_none())
            .ok_or_else(wrong)?;
        rule["until"] = json!(until.format(DAY).map_err(|_| wrong())?);
    }
    if let Some(n) = count {
        rule["count"] = json!(n);
    }

    // Where the rule was made: "every week at 09:00" stays 09:00 there when the
    // clocks change. Rules without it repeat by exact days of 24 hours.
    if let Some(tz) = given("timezone") {
        let tz = tz
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 64)
            .ok_or(StoreError::Invalid("invalid_time_zone"))?;
        rule["timezone"] = json!(tz);
    }
    Ok(Some(rule))
}

/// The day of the month `months` after `from`'s, kept inside a short month.
fn month_later(from: Date, months: i64, day: u8) -> Option<Date> {
    let total = from.year() as i64 * 12 + (u8::from(from.month()) as i64 - 1) + months;
    let year = i32::try_from(total.div_euclid(12)).ok()?;
    let month = Month::try_from((total.rem_euclid(12) + 1) as u8).ok()?;
    Date::from_calendar_date(year, month, day.min(month.length(year))).ok()
}

/// The first to fourth (or, with -1, the last) such weekday of a month.
fn nth_weekday(first: Date, nth: i64, weekday: u8) -> Option<Date> {
    let lead = (weekday as i64 - first.weekday().number_from_monday() as i64).rem_euclid(7);
    let earliest = first.checked_add(Duration::days(lead))?;
    if nth > 0 {
        return earliest.checked_add(Duration::weeks(nth - 1));
    }
    let length = first.month().length(first.year()) as i64;
    earliest.checked_add(Duration::weeks((length - 1 - lead) / 7))
}

/// The day after `from` that a stored rule falls on next.
pub fn next_day(rule: &Value, from: Date) -> Option<Date> {
    let number = |key: &str| rule.get(key).and_then(Value::as_i64);
    let every = number("every").unwrap_or(1).clamp(1, 365);
    let unit = rule.get("unit").and_then(Value::as_str).unwrap_or("week");
    match unit {
        "day" => from.checked_add(Duration::days(every)),
        "month" | "year" => {
            let step = if unit == "year" { every * 12 } else { every };
            // This month's own day first, when it is still to come.
            let on = |months: i64| match (number("nth"), number("weekday"), number("month_day")) {
                (Some(nth), Some(day), _) => {
                    nth_weekday(month_later(from, months, 1)?, nth, day as u8)
                }
                (_, _, Some(day)) => month_later(from, months, day as u8),
                _ => month_later(from, months, from.day()),
            };
            on(0).filter(|d| *d > from).or_else(|| on(step))
        }
        _ => {
            let days: Vec<i64> = rule
                .get("weekdays")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_i64).collect())
                .unwrap_or_default();
            let today = from.weekday().number_from_monday() as i64;
            let ahead = match (days.iter().find(|d| **d > today), days.first()) {
                (Some(later), _) => later - today,
                (None, Some(first)) => every * 7 + first - today,
                (None, None) => every * 7,
            };
            from.checked_add(Duration::days(ahead))
        }
    }
}

/// The rule of the card after this one. `None`: there is no further card.
fn passed_on(rule: &Value, next: Date) -> Option<Value> {
    let until = rule
        .get("until")
        .and_then(Value::as_str)
        .and_then(|s| Date::parse(s, DAY).ok());
    if until.is_some_and(|last| next > last) {
        return None;
    }
    let mut rule = rule.clone();
    if let Some(left) = rule.get("count").and_then(Value::as_i64) {
        if left <= 1 {
            return None;
        }
        rule["count"] = json!(left - 1);
    }
    Some(rule)
}

impl WorkspaceTx {
    pub async fn set_recurrence(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
        raw: &Value,
    ) -> Result<(), StoreError> {
        self.editable_card(board_id, card_id).await?;
        let rule = recurrence(raw)?;
        if let Some(tz) = rule.as_ref().and_then(|r| r["timezone"].as_str()) {
            self.require_time_zone(tz).await?;
        }
        sqlx::query("update cards set recurrence = $2, version = version + 1, updated_at = now() where id = $1")
            .bind(card_id)
            .bind(rule.clone().map(Json))
            .execute(&mut *self.tx)
            .await?;
        self.log(
            board_id,
            Some(card_id),
            None,
            "recurrence_changed",
            json!({ "rule": rule }),
        )
        .await
    }

    /// The next occurrence of a completed repeating card: a copy in the same
    /// list with its dates moved on, which carries the rule forward. Returns
    /// the new card, or `None` when the card no longer repeats.
    pub async fn repeat_card(
        &mut self,
        board_id: Uuid,
        card_id: Uuid,
    ) -> Result<Option<Uuid>, StoreError> {
        #[allow(clippy::type_complexity)]
        let row: Option<(
            Uuid,
            String,
            Option<Json<Value>>,
            Option<OffsetDateTime>,
            Option<OffsetDateTime>,
            bool,
        )> = sqlx::query_as(
            "select list_id, title, recurrence, start_at, due_at, due_complete from cards
                 where id = $1 and board_id = $2 and archived_at is null",
        )
        .bind(card_id)
        .bind(board_id)
        .fetch_optional(&mut *self.tx)
        .await?;
        let Some((list, title, Some(Json(rule)), start, due, done)) = row else {
            return Ok(None);
        };
        if !done {
            return Ok(None);
        }
        let tz = rule.get("timezone").and_then(Value::as_str);
        // Counted from the day the card is due; without a due date from its
        // start, and without any date from today.
        let from = due.or(start).unwrap_or_else(OffsetDateTime::now_utc);
        let day: Date = sqlx::query_scalar("select ($1::timestamptz at time zone $2)::date")
            .bind(from)
            .bind(tz.unwrap_or("UTC"))
            .fetch_one(&mut *self.tx)
            .await?;
        // The finished card stops repeating: only the newest one carries the rule.
        sqlx::query("update cards set recurrence = null where id = $1")
            .bind(card_id)
            .execute(&mut *self.tx)
            .await?;
        let Some((next, rule_on)) =
            next_day(&rule, day).and_then(|d| Some((d, passed_on(&rule, d)?)))
        else {
            return Ok(None);
        };
        let days = (next - day).whole_days();
        let copy = self.duplicate_card(board_id, card_id, list, &title).await?;
        self.copy_card_parts(card_id, copy.id, &CopyParts::automatic())
            .await?;
        // Every date moves on: by as many days as the card, or, for a rule that
        // names no day, each by one period of its own.
        let own_period = !["weekdays", "month_day", "nth"]
            .iter()
            .any(|k| rule.get(k).is_some());
        let step = |t: OffsetDateTime| {
            if own_period {
                (
                    t,
                    rule["unit"].as_str().unwrap_or("week"),
                    rule["every"].as_i64().unwrap_or(1),
                )
            } else {
                (t, "day", days)
            }
        };
        let items: Vec<(Uuid, OffsetDateTime)> = sqlx::query_as(
            "select id, due_at from checklist_items where card_id = $1 and due_at is not null",
        )
        .bind(copy.id)
        .fetch_all(&mut *self.tx)
        .await?;
        for (item, due) in items {
            sqlx::query("update checklist_items set due_at = $2 where id = $1")
                .bind(item)
                .bind(self.moved_on(step(due), tz).await?)
                .execute(&mut *self.tx)
                .await?;
        }
        let new_start = match start {
            Some(t) => Some(self.moved_on(step(t), tz).await?),
            None => None,
        };
        let new_due = match due {
            Some(t) => Some(self.moved_on(step(t), tz).await?),
            None if new_start.is_none() => Some(self.moved_on(step(from), tz).await?),
            None => None,
        };
        sqlx::query(
            "update cards set start_at = $2, due_at = $3, due_complete = false, recurrence = $4,
                    start_has_time = (select start_has_time from cards where id = $5),
                    reminder_minutes = (select reminder_minutes from cards where id = $5)
             where id = $1",
        )
        .bind(copy.id)
        .bind(new_start)
        .bind(new_due)
        .bind(Json(rule_on))
        .bind(card_id)
        .execute(&mut *self.tx)
        .await?;
        self.log(
            board_id,
            Some(copy.id),
            Some(list),
            "card_repeated",
            json!({ "from": title }),
        )
        .await?;
        Ok(Some(copy.id))
    }

    /// `t` moved on by `every` units: at the same local time in `tz` when the
    /// rule has a zone (so changing clocks don't shift it), else by exact time.
    async fn moved_on(
        &mut self,
        (t, unit, every): (OffsetDateTime, &str, i64),
        tz: Option<&str>,
    ) -> Result<OffsetDateTime, StoreError> {
        Ok(sqlx::query_scalar(
            "select ((($1::timestamptz at time zone $2) + make_interval(
                        years => case when $3 = 'year' then $4::int else 0 end,
                        months => case when $3 = 'month' then $4::int else 0 end,
                        weeks => case when $3 = 'week' then $4::int else 0 end,
                        days => case when $3 = 'day' then $4::int else 0 end)) at time zone $2)",
        )
        .bind(t)
        .bind(tz.unwrap_or("UTC"))
        .bind(unit)
        .bind(every as i32)
        .fetch_one(&mut *self.tx)
        .await?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_next_days_are_the_ones_the_browser_shows() {
        let cases: Value =
            serde_json::from_str(include_str!("../../../web/src/lib/repeat-cases.json")).unwrap();
        for case in cases["next"].as_array().unwrap() {
            let rule = recurrence(&case["rule"]).unwrap().unwrap();
            let mut day = Date::parse(case["from"].as_str().unwrap(), DAY).unwrap();
            for want in case["next"].as_array().unwrap() {
                day = next_day(&rule, day).unwrap();
                assert_eq!(day.format(DAY).unwrap(), want.as_str().unwrap(), "{case}");
            }
        }
        for rule in cases["refused"].as_array().unwrap() {
            assert!(recurrence(rule).is_err(), "{rule}");
        }
    }

    #[test]
    fn a_rule_ends_by_day_or_by_number() {
        let day = |s: &str| Date::parse(s, DAY).unwrap();
        let until = json!({"unit": "week", "every": 1, "until": "2027-02-10"});
        assert_eq!(passed_on(&until, day("2027-02-10")), Some(until.clone()));
        assert_eq!(passed_on(&until, day("2027-02-11")), None);
        let twice = json!({"unit": "week", "every": 1, "count": 2});
        let last = passed_on(&twice, day("2027-02-10")).unwrap();
        assert_eq!(last["count"], 1);
        assert_eq!(passed_on(&last, day("2027-02-17")), None);
    }
}
