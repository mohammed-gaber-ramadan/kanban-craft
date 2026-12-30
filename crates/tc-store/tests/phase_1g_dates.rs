//! Phase 1G dates (ADR-0028): the upgrade 10 → 12 changes no stored date and
//! invents no time, starts and ends are exact moments, and the server's own
//! calendar rules (repeating cards, templates, local times from AI clients)
//! keep wall-clock time across time zones and clock changes.

use serde_json::json;
use sqlx::postgres::PgPoolOptions;
use tc_store::collab::{CardDates, ItemChange};
use tc_store::testing::TestDb;
use tc_store::{Db, StoreError};
use time::macros::datetime;
use time::OffsetDateTime;
use uuid::Uuid;

struct Setup {
    t: TestDb,
    user: Uuid,
    ws: Uuid,
    board: Uuid,
    list: Uuid,
}

/// A person with a workspace, a board and a list, written with plain SQL so it
/// works on any schema version.
async fn setup(t: TestDb) -> Setup {
    let user = t.first_user("owner@example.com", "Owner").await;
    let ws =
        t.db.create_workspace(user, "Northwind", "")
            .await
            .unwrap()
            .id;
    let mut tx = t.db.begin_workspace(user, ws).await.unwrap();
    let board = tx.create_board("Roadmap", "", "graphite").await.unwrap().id;
    let list = tx.create_list(board, "Todo").await.unwrap().id;
    tx.commit().await.unwrap();
    Setup {
        t,
        user,
        ws,
        board,
        list,
    }
}

impl Setup {
    async fn card(&self, title: &str) -> Uuid {
        let mut tx = self.t.db.begin_workspace(self.user, self.ws).await.unwrap();
        let id = tx
            .create_card(self.board, self.list, title)
            .await
            .unwrap()
            .id;
        tx.commit().await.unwrap();
        id
    }

    async fn dates(&self, card: Uuid) -> CardDates {
        let mut tx = self.t.db.begin_workspace(self.user, self.ws).await.unwrap();
        tx.card_extras(self.board, card).await.unwrap().dates
    }

    async fn set(&self, card: Uuid, dates: CardDates) -> Result<(), StoreError> {
        let mut tx = self.t.db.begin_workspace(self.user, self.ws).await.unwrap();
        tx.set_card_dates(self.board, card, &dates).await?;
        tx.commit().await
    }
}

fn dates(start: Option<OffsetDateTime>, due: Option<OffsetDateTime>) -> CardDates {
    CardDates {
        start_at: start,
        start_has_time: None,
        due_at: due,
        due_complete: false,
        reminder_minutes: None,
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_upgrade_keeps_every_date_and_invents_no_time() {
    let mut s = setup(TestDb::at_migration(10).await).await;
    let card = s.card("Before the upgrade").await;
    // A start as v0.3.0 stored it: midnight in Cairo, zone not recorded.
    let start = datetime!(2027-03-09 22:00 UTC);
    let due = datetime!(2027-03-12 15:30 UTC);
    let mut tx = s.t.db.begin_workspace(s.user, s.ws).await.unwrap();
    sqlx::query("update cards set start_at = $2, due_at = $3, reminder_minutes = 60 where id = $1")
        .bind(card)
        .bind(start)
        .bind(due)
        .execute(&mut *tx.tx)
        .await
        .unwrap();
    let before: serde_json::Value =
        sqlx::query_scalar("select to_jsonb(c) from cards c where id = $1")
            .bind(card)
            .fetch_one(&mut *tx.tx)
            .await
            .unwrap();
    tx.commit().await.unwrap();

    s.t.migrate_all().await;
    s.t.db.pool.close().await;
    s.t.db = Db::from_pool(
        PgPoolOptions::new()
            .max_connections(2)
            .connect_with(s.t.app_options.clone())
            .await
            .unwrap(),
    );
    let mut tx = s.t.db.begin_workspace(s.user, s.ws).await.unwrap();
    let mut after: serde_json::Value =
        sqlx::query_scalar("select to_jsonb(c) from cards c where id = $1")
            .bind(card)
            .fetch_one(&mut *tx.tx)
            .await
            .unwrap();
    assert_eq!(
        after.as_object_mut().unwrap().remove("start_has_time"),
        Some(json!(false))
    );
    assert_eq!(after, before);
    tx.commit().await.unwrap();

    // Ticking the card off or moving its end doesn't turn the day into a time.
    let mut d = s.dates(card).await;
    d.due_complete = true;
    d.start_has_time = None;
    s.set(card, d).await.unwrap();
    let d = s.dates(card).await;
    assert_eq!(
        (d.start_at, d.start_has_time, d.due_at),
        (Some(start), Some(false), Some(due))
    );
    // Choosing a time does.
    let at = datetime!(2027-03-10 09:15 UTC);
    s.set(
        card,
        CardDates {
            start_at: Some(at),
            start_has_time: Some(true),
            ..d
        },
    )
    .await
    .unwrap();
    let d = s.dates(card).await;
    assert_eq!((d.start_at, d.start_has_time), (Some(at), Some(true)));
    s.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn starts_are_moments_that_never_pass_the_end() {
    let s = setup(TestDb::new().await).await;
    let card = s.card("Card").await;
    let start = datetime!(2027-06-01 14:00 UTC);
    s.set(card, dates(Some(start), None)).await.unwrap();
    assert_eq!(s.dates(card).await.start_has_time, Some(true));
    // One minute too late, the same minute, and the end alone.
    let e = s
        .set(
            card,
            dates(Some(start), Some(datetime!(2027-06-01 13:59 UTC))),
        )
        .await;
    assert!(matches!(e, Err(StoreError::Invalid("start_after_due"))));
    s.set(card, dates(Some(start), Some(start))).await.unwrap();
    s.set(card, dates(None, Some(start))).await.unwrap();
    let d = s.dates(card).await;
    assert_eq!((d.start_at, d.start_has_time), (None, Some(false)));
    s.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn repeating_cards_keep_their_local_time_when_clocks_change() {
    let s = setup(TestDb::new().await).await;
    // Weekly at 09:00–17:00 in each place; the next one is after its spring
    // clock change (no change in Dubai and Tokyo).
    for (tz, due, next) in [
        (
            "Europe/London",
            datetime!(2027-03-25 17:00 UTC),
            datetime!(2027-04-01 16:00 UTC),
        ),
        (
            "America/New_York",
            datetime!(2027-03-10 22:00 UTC),
            datetime!(2027-03-17 21:00 UTC),
        ),
        (
            "Africa/Cairo",
            datetime!(2027-04-28 15:00 UTC),
            datetime!(2027-05-05 14:00 UTC),
        ),
        (
            "Asia/Dubai",
            datetime!(2027-03-25 13:00 UTC),
            datetime!(2027-04-01 13:00 UTC),
        ),
        (
            "Asia/Tokyo",
            datetime!(2027-03-25 08:00 UTC),
            datetime!(2027-04-01 08:00 UTC),
        ),
    ] {
        let card = s.card(tz).await;
        let start = due - time::Duration::hours(8);
        s.set(card, dates(Some(start), Some(due))).await.unwrap();
        let mut tx = s.t.db.begin_workspace(s.user, s.ws).await.unwrap();
        let k = tx.add_checklist(s.board, card, "K").await.unwrap();
        tx.add_checklist_item(s.board, card, k, "Item")
            .await
            .unwrap();
        let item = tx.card_extras(s.board, card).await.unwrap().checklists[0].items[0].id;
        tx.update_checklist_item(
            s.board,
            card,
            item,
            ItemChange {
                due_at: Some(Some(due)),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        tx.set_recurrence(
            s.board,
            card,
            &json!({ "unit": "week", "every": 1, "timezone": tz }),
        )
        .await
        .unwrap();
        let mut done = dates(Some(start), Some(due));
        done.due_complete = true;
        tx.set_card_dates(s.board, card, &done).await.unwrap();
        let copy = tx.repeat_card(s.board, card).await.unwrap().unwrap();
        let x = tx.card_extras(s.board, copy).await.unwrap();
        assert_eq!(x.dates.due_at, Some(next), "{tz}");
        assert_eq!(
            x.dates.start_at,
            Some(next - time::Duration::hours(8)),
            "{tz}"
        );
        assert_eq!(x.dates.start_has_time, Some(true));
        assert_eq!(x.checklists[0].items[0].due_at, Some(next), "{tz}");
        tx.commit().await.unwrap();
    }
    let card = s.card("Nowhere").await;
    let mut tx = s.t.db.begin_workspace(s.user, s.ws).await.unwrap();
    let e = tx
        .set_recurrence(
            s.board,
            card,
            &json!({ "unit": "week", "every": 1, "timezone": "Mars/Base" }),
        )
        .await;
    assert!(matches!(e, Err(StoreError::Invalid("invalid_time_zone"))));
    drop(tx);
    s.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn repeating_cards_follow_the_days_of_their_rule_and_end() {
    let s = setup(TestDb::new().await).await;
    let mut card = s.card("Report").await;
    // Tuesday and Thursday every other week, three cards in all, across the
    // spring clock change of London. Start and due date stay a day apart.
    let due = datetime!(2027-03-23 17:00 UTC);
    s.set(card, dates(Some(due - time::Duration::days(1)), Some(due)))
        .await
        .unwrap();
    let rule = json!({ "unit": "week", "every": 2, "weekdays": [4, 2, 4], "count": 3, "timezone": "Europe/London" });
    let mut tx = s.t.db.begin_workspace(s.user, s.ws).await.unwrap();
    tx.set_recurrence(s.board, card, &rule).await.unwrap();
    for (next, left) in [
        (datetime!(2027-03-25 17:00 UTC), 2),
        (datetime!(2027-04-06 16:00 UTC), 1),
    ] {
        sqlx::query("update cards set due_complete = true where id = $1")
            .bind(card)
            .execute(&mut *tx.tx)
            .await
            .unwrap();
        let old = card;
        card = tx.repeat_card(s.board, old).await.unwrap().unwrap();
        let x = tx.card_extras(s.board, card).await.unwrap();
        assert_eq!(x.dates.due_at, Some(next));
        assert_eq!(x.dates.start_at, Some(next - time::Duration::days(1)));
        let more = tx.card_more(s.board, card).await.unwrap();
        let rule = more.recurrence.unwrap();
        assert_eq!(rule["count"], left);
        assert_eq!(rule["weekdays"], json!([2, 4]));
        // Only the newest card carries the rule.
        let more = tx.card_more(s.board, old).await.unwrap();
        assert!(more.recurrence.is_none());
    }
    // The third was the last one.
    sqlx::query("update cards set due_complete = true where id = $1")
        .bind(card)
        .execute(&mut *tx.tx)
        .await
        .unwrap();
    assert!(tx.repeat_card(s.board, card).await.unwrap().is_none());
    assert!(tx.repeat_card(s.board, card).await.unwrap().is_none());

    tx.commit().await.unwrap();

    // A card with only a start keeps only a start; the last Friday of a month.
    let only = s.card("Only a start").await;
    s.set(only, dates(Some(datetime!(2027-01-29 08:00 UTC)), None))
        .await
        .unwrap();
    let mut tx = s.t.db.begin_workspace(s.user, s.ws).await.unwrap();
    let rule = json!({ "unit": "month", "every": 1, "nth": -1, "weekday": 5, "until": "2027-02-26", "timezone": "UTC" });
    tx.set_recurrence(s.board, only, &rule).await.unwrap();
    sqlx::query("update cards set due_complete = true where id = $1")
        .bind(only)
        .execute(&mut *tx.tx)
        .await
        .unwrap();
    let next = tx.repeat_card(s.board, only).await.unwrap().unwrap();
    let x = tx.card_extras(s.board, next).await.unwrap();
    assert_eq!(x.dates.start_at, Some(datetime!(2027-02-26 08:00 UTC)));
    assert_eq!(x.dates.due_at, None);
    drop(tx);
    s.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn local_times_become_the_right_moment_everywhere() {
    let t = TestDb::new().await;
    for (local, tz, utc) in [
        // Winter and summer.
        (
            "2027-01-15T17:00",
            "Africa/Cairo",
            datetime!(2027-01-15 15:00 UTC),
        ),
        (
            "2027-07-15T17:00",
            "Africa/Cairo",
            datetime!(2027-07-15 14:00 UTC),
        ),
        (
            "2027-01-15T17:00",
            "Europe/London",
            datetime!(2027-01-15 17:00 UTC),
        ),
        (
            "2027-07-15T17:00",
            "Europe/London",
            datetime!(2027-07-15 16:00 UTC),
        ),
        (
            "2027-01-15T17:00",
            "America/New_York",
            datetime!(2027-01-15 22:00 UTC),
        ),
        (
            "2027-07-15T17:00",
            "America/New_York",
            datetime!(2027-07-15 21:00 UTC),
        ),
        (
            "2027-07-15T17:00",
            "Asia/Dubai",
            datetime!(2027-07-15 13:00 UTC),
        ),
        // The UTC day is another one on both sides of the world.
        (
            "2027-01-01T03:00",
            "Asia/Tokyo",
            datetime!(2026-12-31 18:00 UTC),
        ),
        (
            "2026-12-31T23:30",
            "America/New_York",
            datetime!(2027-01-01 04:30 UTC),
        ),
        // Twice in autumn: the later one, in standard time.
        (
            "2027-10-31T01:30",
            "Europe/London",
            datetime!(2027-10-31 01:30 UTC),
        ),
        (
            "2027-11-07T01:30",
            "America/New_York",
            datetime!(2027-11-07 06:30 UTC),
        ),
    ] {
        let got = t.db.local_moment(local, tz).await.unwrap();
        assert_eq!(got, utc, "{local} {tz}");
        let back = t.db.local_texts(&[got], tz).await.unwrap();
        assert_eq!(back[0].replace(' ', "T"), local, "{tz}");
    }
    for (local, tz, why) in [
        ("2027-03-28T01:30", "Europe/London", "time_skipped"),
        ("2027-03-14T02:30", "America/New_York", "time_skipped"),
        ("2027-01-01T10:00", "Nowhere", "invalid_time_zone"),
        ("2027-02-30T10:00", "Asia/Tokyo", "invalid_date"),
    ] {
        match t.db.local_moment(local, tz).await {
            Err(StoreError::Invalid(code)) => assert_eq!(code, why, "{local} {tz}"),
            other => panic!("{local} {tz}: {other:?}"),
        }
    }
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_card_moves_to_another_board_with_what_belongs_to_it() {
    let s = setup(TestDb::new().await).await;
    let card = s.card("Traveller").await;
    let start = datetime!(2027-06-01 14:00 UTC);
    s.set(card, dates(Some(start), None)).await.unwrap();
    let mut tx = s.t.db.begin_workspace(s.user, s.ws).await.unwrap();
    let to = tx.create_board("Second", "", "graphite").await.unwrap().id;
    let inbox = tx.create_list(to, "Inbox").await.unwrap().id;
    tx.create_card(to, inbox, "Already there").await.unwrap();
    let k = tx.add_checklist(s.board, card, "K").await.unwrap();
    tx.add_checklist_item(s.board, card, k, "Item")
        .await
        .unwrap();
    let e = tx.transfer_card(s.board, card, s.board, s.list).await;
    assert!(matches!(e, Err(StoreError::Invalid("same_board"))));
    tx.transfer_card(s.board, card, to, inbox).await.unwrap();
    assert!(tx.card_extras(s.board, card).await.is_err());
    let x = tx.card_extras(to, card).await.unwrap();
    assert_eq!(x.dates.start_at, Some(start));
    assert_eq!(x.checklists[0].items[0].text, "Item");
    let order: Vec<String> =
        sqlx::query_scalar("select title from cards where list_id = $1 order by position")
            .bind(inbox)
            .fetch_all(&mut *tx.tx)
            .await
            .unwrap();
    assert_eq!(order, ["Already there", "Traveller"]);
    tx.commit().await.unwrap();
    s.t.cleanup().await;
}
