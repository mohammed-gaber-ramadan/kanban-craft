//! Many boards at a glance (ADR-0046): numbers, the cards that matter most and
//! what happened lately, for the boards somebody chose in one workspace.
//!
//! Everything is read in the person's own context, so row-level security holds
//! for every number here. The counting is done by the database in one statement
//! for all the boards; only the cards that are shown are read one by one, and
//! there is a limit to each list.
//!
//! The words mean what they mean everywhere else: a card is done when it is
//! marked complete (not because of the list it is in), overdue when it is open
//! and its due time has passed, and blocked while a card it waits for is open.
//! Archived cards, lists and boards don't count.

use crate::{Db, StoreError, WorkspaceTx};
use serde::{Deserialize, Serialize};
use sqlx::types::Json;
use sqlx::FromRow;
use std::collections::BTreeSet;
use std::sync::{Mutex, PoisonError};
use uuid::Uuid;

/// After this many days without a change, open work is called quiet.
pub const QUIET_DAYS: i32 = 14;
/// How far back finished work goes.
pub const DONE_DAYS: i32 = 14;
const MAX_ITEMS: i64 = 100;
const MAX_DONE: i64 = 150;
const MAX_CHANGES: i64 = 80;
const MAX_EDGES: i64 = 1000;

/// What to look at on those boards.
#[derive(Debug, Clone, Default)]
pub struct Want<'a> {
    pub boards: &'a [Uuid],
    /// A time zone that is known to exist (`Db::known_time_zone`).
    pub zone: &'a str,
    /// Only cards assigned to the person.
    pub mine: bool,
    /// `overdue`, `today`, `week`, `month` or `none`.
    pub due: Option<&'a str>,
    pub priority: Option<i16>,
    pub blocked: bool,
    /// Patterns for words of a question; cards with them in the title go first.
    pub words: &'a [String],
    /// Boards the question names.
    pub named: &'a [Uuid],
    /// The most cards to return.
    pub cards: i64,
}

/// The numbers of one board. Without `mine_`, they count everybody's cards.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct Numbers {
    pub board_id: Uuid,
    pub open: i64,
    pub done: i64,
    pub overdue: i64,
    pub overdue_important: i64,
    pub due_today: i64,
    pub due_week: i64,
    pub no_due: i64,
    pub blocked: i64,
    pub blocked_soon: i64,
    pub unassigned: i64,
    pub unassigned_important: i64,
    pub important: i64,
    pub conflicts: i64,
    pub quiet: i64,
    pub over_estimate: i64,
    pub estimated: i64,
    pub without_estimate: i64,
    pub logged: i64,
    pub mine_open: i64,
    pub mine_overdue: i64,
    pub mine_today: i64,
    pub mine_week: i64,
    pub mine_blocked: i64,
    pub mine_no_due: i64,
    pub mine_estimated: i64,
    pub mine_remaining: i64,
    pub mine_without_estimate: i64,
    pub mine_logged: i64,
}

/// A card as it is listed, with the clock of the person's time zone.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct Card {
    pub id: Uuid,
    pub board_id: Uuid,
    pub list: String,
    pub title: String,
    pub priority: i16,
    pub done: bool,
    pub start: Option<String>,
    pub due: Option<String>,
    /// Calendar days until it is due; negative when that day has passed.
    pub due_in: Option<i32>,
    pub overdue: bool,
    pub mine: bool,
    /// How many people are on it.
    pub people: i64,
    /// Open cards it waits for, wherever the person can see them.
    pub blockers: i64,
    /// Due before something it waits for.
    pub conflict: bool,
    pub estimate: Option<i64>,
    pub logged: i64,
    /// Days since it was last changed.
    pub quiet: i32,
    pub named: bool,
    pub hit: bool,
    /// 0 matters most.
    pub tier: i32,
    /// Its place on its own board.
    pub rank: i64,
}

/// Somebody with open work. Numbers of cards, not a judgement of anybody.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct Load {
    pub user_id: Uuid,
    pub name: String,
    pub open: i64,
    pub overdue: i64,
    pub due_week: i64,
    pub blocked: i64,
    pub estimated: i64,
    pub without_estimate: i64,
    pub logged: i64,
    /// Cards that others are on as well.
    pub shared: i64,
    pub items: i64,
}

/// An open card that others wait for.
#[derive(Debug, Clone, Deserialize)]
pub struct Holding {
    pub id: Uuid,
    pub board_id: Uuid,
    pub list: String,
    pub title: String,
    pub overdue: bool,
    pub due: Option<String>,
    pub due_in: Option<i32>,
    pub mine: bool,
    pub waiting: i64,
}

#[derive(Debug, Default, Deserialize)]
struct Main {
    boards: Option<Vec<Numbers>>,
    cards: Option<Vec<Card>>,
    over: Option<Vec<Card>>,
    people: Option<Vec<Load>>,
    holding: Option<Vec<Holding>>,
}

/// People, labels and checklists of a card that is shown.
#[derive(Debug, Clone, FromRow)]
pub struct Detail {
    pub id: Uuid,
    pub people: Json<Vec<(Uuid, String)>>,
    pub labels: Vec<String>,
    pub items: i64,
    pub items_done: i64,
}

/// `card` waits for `blocker`; both are open.
#[derive(Debug, Clone, FromRow)]
pub struct Edge {
    pub card: Uuid,
    pub card_title: String,
    pub card_board: Uuid,
    pub card_list: String,
    pub card_overdue: bool,
    pub card_due: Option<String>,
    pub blocker: Uuid,
    pub blocker_title: String,
    pub blocker_board: Uuid,
    pub blocker_list: String,
    pub blocker_overdue: bool,
    pub blocker_due: Option<String>,
}

/// An open checklist item of the person.
#[derive(Debug, Clone, Deserialize)]
pub struct Item {
    pub id: Uuid,
    pub text: String,
    pub card_id: Uuid,
    pub card_title: String,
    pub board_id: Uuid,
    pub list: String,
    pub due: Option<String>,
    pub due_in: Option<i32>,
    pub overdue: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct ItemNumbers {
    pub board_id: Uuid,
    pub open: i64,
    pub overdue: i64,
    pub due_today: i64,
    pub due_week: i64,
    pub no_due: i64,
}

/// A card that was completed in the last days and still is.
#[derive(Debug, Clone, Deserialize)]
pub struct Finished {
    pub id: Uuid,
    pub board_id: Uuid,
    pub list: String,
    pub title: String,
    pub at: String,
    pub days_ago: i32,
    pub this_week: bool,
    pub by_name: Option<String>,
    /// Assigned to the person, or completed by them.
    pub mine: bool,
}

/// A checklist item the person ticked in the last days.
#[derive(Debug, Clone, FromRow)]
pub struct FinishedItem {
    pub id: Uuid,
    pub text: String,
    pub card_id: Uuid,
    pub card_title: String,
    pub board_id: Uuid,
    pub list: String,
    pub at: String,
    pub days_ago: i32,
    pub this_week: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct FinishedNumbers {
    pub board_id: Uuid,
    pub today: i64,
    pub yesterday: i64,
    pub this_week: i64,
    pub last_week: i64,
    pub mine_today: i64,
    pub mine_yesterday: i64,
    pub mine_this_week: i64,
}

/// What somebody did since the beginning of yesterday.
#[derive(Debug, Clone, Deserialize)]
pub struct Change {
    pub kind: String,
    pub who: Option<String>,
    pub me: bool,
    pub card_id: Option<Uuid>,
    pub card_title: Option<String>,
    pub card_done: bool,
    pub board_id: Uuid,
    pub list: Option<String>,
    pub at: String,
    pub days_ago: i32,
    pub times: i64,
}

/// What one workspace has to say about the chosen boards.
#[derive(Debug, Default)]
pub struct Overview {
    pub boards: Vec<Numbers>,
    /// Days since anything happened on a board, and when nothing is known: none.
    pub last: Vec<(Uuid, Option<i32>)>,
    pub cards: Vec<Card>,
    /// Cards with more time logged than estimated.
    pub over: Vec<Card>,
    pub details: Vec<Detail>,
    pub edges: Vec<Edge>,
    pub holding: Vec<Holding>,
    pub people: Vec<Load>,
    pub items: Vec<Item>,
    pub item_numbers: Vec<ItemNumbers>,
    pub finished: Vec<Finished>,
    pub finished_items: Vec<FinishedItem>,
    pub finished_numbers: Vec<FinishedNumbers>,
    pub changes: Vec<Change>,
    /// Changes by board, all of them.
    pub changed: Vec<(Uuid, i64)>,
}

/// The time in the person's time zone.
#[derive(Debug, Clone, FromRow, Serialize)]
pub struct Clock {
    pub now: String,
    pub weekday: String,
    pub today: String,
    pub yesterday: String,
    /// Monday of this week.
    pub week_start: String,
    pub week_ago: String,
    pub week_ahead: String,
}

const CLOCK: &str = "'YYYY-MM-DD HH24:MI'";

/// What a feed of two days is about; edits of single words aren't.
const CHANGES: [&str; 15] = [
    "card_created",
    "card_copied",
    "card_moved",
    "card_moved_concurrently",
    "card_completed",
    "card_reopened",
    "card_archived",
    "card_restored",
    "dates_changed",
    "member_assigned",
    "member_unassigned",
    "priority_changed",
    "comment_added",
    "attachment_added",
    "checklist_item_completed",
];

/// Every card of the chosen boards with what the numbers need, and of those the
/// ones that fit the choice. `$1` workspace, `$2` boards, `$3` time zone, `$4`
/// mine, `$5` due, `$6` priority, `$7` blocked.
const FIT: &str = "
    bc as materialized (
        select c.id, c.board_id, l.title as list, c.title, c.priority, c.start_at, c.due_at, c.due_complete as done,
               c.estimate_minutes::bigint as estimate, c.updated_at,
               coalesce(not c.due_complete and c.due_at < now(), false) as overdue,
               (c.due_at at time zone $3)::date - (now() at time zone $3)::date as due_in
        from cards c join lists l on l.id = c.list_id
        where c.workspace_id = $1 and c.board_id = any($2) and c.archived_at is null and l.archived_at is null),
    asg as materialized (
        select a.card_id, count(*) as people, bool_or(a.user_id = tc_current_user()) as mine
        from card_assignees a join bc on bc.id = a.card_id group by a.card_id),
    blk as materialized (
        select d.card_id, count(*) as n, max(b.due_at) as due_at
        from card_dependencies d join bc on bc.id = d.card_id join cards b on b.id = d.blocker_id
        where not bc.done and not b.due_complete and b.archived_at is null group by d.card_id),
    tim as materialized (
        select t.card_id, sum(t.minutes)::bigint as n
        from time_entries t join bc on bc.id = t.card_id group by t.card_id),
    fit as materialized (
        select bc.*, not bc.overdue and not bc.done and bc.due_in = 0 as today,
               not bc.overdue and not bc.done and bc.due_in between 1 and 7 as week,
               coalesce(asg.people, 0) as people, coalesce(asg.mine, false) as mine,
               coalesce(blk.n, 0) as blockers, coalesce(tim.n, 0)::bigint as logged,
               coalesce(not bc.done and bc.due_at < blk.due_at, false) as conflict,
               floor(extract(epoch from now() - bc.updated_at) / 86400)::int as quiet
        from bc left join asg on asg.card_id = bc.id left join blk on blk.card_id = bc.id
                left join tim on tim.card_id = bc.id
        where (not $4 or coalesce(asg.mine, false)) and ($6::smallint is null or bc.priority = $6)
          and (bc.done or ((not $7 or coalesce(blk.n, 0) > 0) and coalesce(case $5::text
                when 'overdue' then bc.overdue
                when 'today' then not bc.overdue and bc.due_in = 0
                when 'week' then not bc.overdue and bc.due_in between 0 and 7
                when 'month' then not bc.overdue and bc.due_in between 0 and 30
                when 'none' then bc.due_at is null
                else true end, false))))";

fn main_query() -> String {
    let card = format!(
        "x.id, x.board_id, x.list, x.title, x.priority, x.done,
         to_char(x.start_at at time zone $3, {CLOCK}) as start, to_char(x.due_at at time zone $3, {CLOCK}) as due,
         x.due_in, x.overdue, x.mine, x.people, x.blockers, x.conflict, x.estimate, x.logged, x.quiet"
    );
    format!(
        "with {FIT},
    weighed as (
        select fit.*, fit.board_id = any($9) as named, coalesce(fit.title ilike any($8), false) as hit,
               case when overdue and (priority >= 3 or mine) then 0
                    when overdue or today then 1
                    when blockers > 0 or week or priority >= 3 then 2
                    when mine or conflict or (estimate > 0 and logged > estimate) then 3
                    else 4 end as tier
        from fit where not done),
    ranked as (
        select weighed.*, row_number() over (partition by board_id
                   order by hit desc, tier, priority desc, due_at nulls last, updated_at desc, id) as rank
        from weighed),
    boards as (
        select board_id,
               count(*) filter (where not done) as open, count(*) filter (where done) as done,
               count(*) filter (where overdue) as overdue,
               count(*) filter (where overdue and priority >= 3) as overdue_important,
               count(*) filter (where today) as due_today, count(*) filter (where week) as due_week,
               count(*) filter (where not done and due_at is null) as no_due,
               count(*) filter (where blockers > 0) as blocked,
               count(*) filter (where blockers > 0 and (overdue or today or week)) as blocked_soon,
               count(*) filter (where not done and people = 0) as unassigned,
               count(*) filter (where not done and people = 0 and priority >= 3) as unassigned_important,
               count(*) filter (where not done and priority >= 3) as important,
               count(*) filter (where conflict) as conflicts,
               count(*) filter (where not done and quiet >= {QUIET_DAYS}) as quiet,
               count(*) filter (where estimate > 0 and logged > estimate) as over_estimate,
               coalesce(sum(estimate) filter (where not done), 0)::bigint as estimated,
               count(*) filter (where not done and coalesce(estimate, 0) = 0) as without_estimate,
               coalesce(sum(logged), 0)::bigint as logged,
               count(*) filter (where mine and not done) as mine_open,
               count(*) filter (where mine and overdue) as mine_overdue,
               count(*) filter (where mine and today) as mine_today,
               count(*) filter (where mine and week) as mine_week,
               count(*) filter (where mine and blockers > 0) as mine_blocked,
               count(*) filter (where mine and not done and due_at is null) as mine_no_due,
               coalesce(sum(estimate) filter (where mine and not done), 0)::bigint as mine_estimated,
               coalesce(sum(greatest(estimate - logged, 0)) filter (where mine and not done), 0)::bigint as mine_remaining,
               count(*) filter (where mine and not done and coalesce(estimate, 0) = 0) as mine_without_estimate,
               coalesce(sum(logged) filter (where mine and not done), 0)::bigint as mine_logged
        from fit group by board_id),
    people as (
        select a.user_id, coalesce(u.display_name, '') as name, count(*) as open,
               count(*) filter (where f.overdue) as overdue, count(*) filter (where f.today or f.week) as due_week,
               count(*) filter (where f.blockers > 0) as blocked,
               coalesce(sum(f.estimate), 0)::bigint as estimated,
               count(*) filter (where coalesce(f.estimate, 0) = 0) as without_estimate,
               sum(f.logged)::bigint as logged, count(*) filter (where f.people > 1) as shared, 0 as items
        from fit f join card_assignees a on a.card_id = f.id left join users u on u.id = a.user_id
        where not f.done group by a.user_id, u.display_name),
    holding as (
        select b.id, b.board_id, b.list, b.title, b.overdue, to_char(b.due_at at time zone $3, {CLOCK}) as due, b.due_in,
               exists (select 1 from card_assignees a where a.card_id = b.id and a.user_id = tc_current_user()) as mine,
               count(*) as waiting
        from card_dependencies d join bc b on b.id = d.blocker_id join cards w on w.id = d.card_id
        where not b.done and not w.due_complete and w.archived_at is null
        group by b.id, b.board_id, b.list, b.title, b.overdue, b.due_at, b.due_in)
    select json_build_object(
        'boards', (select json_agg(b) from boards b),
        'cards', (select json_agg(y) from (
            select {card}, x.named, x.hit, x.tier, x.rank from ranked x
            order by x.named desc, x.hit desc, x.rank <= 3 desc, x.tier, x.priority desc, x.due_at nulls last,
                     x.updated_at desc, x.id limit $10) y),
        'over', (select json_agg(y) from (
            select {card}, false as named, false as hit, 3 as tier, 0 as rank from fit x
            where x.estimate > 0 and x.logged > x.estimate
            order by x.done, x.logged - x.estimate desc, x.id limit 25) y),
        'people', (select json_agg(y) from (
            select * from people p order by p.open desc, p.name, p.user_id limit 200) y),
        'holding', (select json_agg(y) from (
            select * from holding h where h.waiting >= 2 or h.mine
            order by h.waiting desc, h.title, h.id limit 30) y))"
    )
}

impl Db {
    /// Whether PostgreSQL knows this time zone. Looked up once for a request:
    /// the list is read from files, which is slow.
    /// Looking one up reads every time zone file of the database server, which
    /// takes a third of a second on Windows; the ones found are remembered.
    pub async fn known_time_zone(&self, zone: &str) -> Result<(), StoreError> {
        static FOUND: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
        let found = || FOUND.lock().unwrap_or_else(PoisonError::into_inner);
        if found().contains(zone) {
            return Ok(());
        }
        let known: bool =
            sqlx::query_scalar("select exists (select 1 from pg_timezone_names where name = $1)")
                .bind(zone)
                .fetch_one(&self.pool)
                .await?;
        if !known {
            return Err(StoreError::Invalid("invalid_time_zone"));
        }
        found().insert(zone.to_owned());
        Ok(())
    }

    pub async fn clock(&self, zone: &str) -> Result<Clock, StoreError> {
        Ok(sqlx::query_as(&format!(
            "select to_char(t, {CLOCK}) as now, to_char(t, 'FMDay') as weekday, t::date::text as today,
                    (t::date - 1)::text as yesterday, date_trunc('week', t)::date::text as week_start,
                    (t::date - 6)::text as week_ago, (t::date + 7)::text as week_ahead
             from (select now() at time zone $1 as t) x"
        ))
        .bind(zone)
        .fetch_one(&self.pool)
        .await?)
    }
}

impl WorkspaceTx {
    /// The chosen boards of this workspace. The caller has checked that the
    /// person may see them; what they may not see isn't counted either way.
    pub async fn overview(&mut self, w: &Want<'_>) -> Result<Overview, StoreError> {
        if w.boards.is_empty() {
            return Ok(Overview::default());
        }
        let Json(main): Json<Main> = sqlx::query_scalar(&main_query())
            .bind(self.workspace_id)
            .bind(w.boards)
            .bind(w.zone)
            .bind(w.mine)
            .bind(w.due)
            .bind(w.priority)
            .bind(w.blocked)
            .bind(w.words)
            .bind(w.named)
            .bind(w.cards)
            .fetch_one(&mut *self.tx)
            .await?;
        let mut out = Overview {
            boards: main.boards.unwrap_or_default(),
            cards: main.cards.unwrap_or_default(),
            over: main.over.unwrap_or_default(),
            people: main.people.unwrap_or_default(),
            holding: main.holding.unwrap_or_default(),
            ..Overview::default()
        };
        out.last = sqlx::query_as(
            "select b.id, (select floor(extract(epoch from now() - max(a.created_at)) / 86400)::int
                           from activities a where a.board_id = b.id)
             from boards b where b.id = any($1)",
        )
        .bind(w.boards)
        .fetch_all(&mut *self.tx)
        .await?;
        let shown: Vec<Uuid> = out.cards.iter().map(|c| c.id).collect();
        out.details = self.overview_details(&shown).await?;
        out.edges = self.overview_edges(&shown, w.zone).await?;
        self.overview_items(w, &mut out).await?;
        self.overview_finished(w, &mut out).await?;
        self.overview_changes(w, &mut out).await?;
        Ok(out)
    }

    async fn overview_details(&mut self, cards: &[Uuid]) -> Result<Vec<Detail>, StoreError> {
        Ok(sqlx::query_as(
            "with asg as (
                 select a.card_id, json_agg(json_build_array(a.user_id, coalesce(u.display_name, ''))
                                            order by a.assigned_at, a.user_id) as people
                 from card_assignees a left join users u on u.id = a.user_id
                 where a.card_id = any($1) group by a.card_id),
             lab as (
                 select cl.card_id, array_agg(l.name order by l.created_at, l.id) as names
                 from card_labels cl join labels l on l.id = cl.label_id
                 where cl.card_id = any($1) and l.name <> '' group by cl.card_id),
             chk as (
                 select i.card_id, count(*) as n, count(*) filter (where i.done) as done
                 from checklist_items i where i.card_id = any($1) group by i.card_id)
             select c.id, coalesce(asg.people, '[]'::json) as people, coalesce(lab.names, '{}') as labels,
                    coalesce(chk.n, 0) as items, coalesce(chk.done, 0) as items_done
             from unnest($1) c(id) left join asg on asg.card_id = c.id left join lab on lab.card_id = c.id
             left join chk on chk.card_id = c.id",
        )
        .bind(cards)
        .fetch_all(&mut *self.tx)
        .await?)
    }

    /// What the shown cards wait for, and what waits for them.
    async fn overview_edges(
        &mut self,
        cards: &[Uuid],
        zone: &str,
    ) -> Result<Vec<Edge>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "select c.id as card, c.title as card_title, c.board_id as card_board, cl.title as card_list,
                    coalesce(c.due_at < now(), false) as card_overdue,
                    to_char(c.due_at at time zone $2, {CLOCK}) as card_due,
                    b.id as blocker, b.title as blocker_title, b.board_id as blocker_board, bl.title as blocker_list,
                    coalesce(b.due_at < now(), false) as blocker_overdue,
                    to_char(b.due_at at time zone $2, {CLOCK}) as blocker_due
             from card_dependencies d
             join cards c on c.id = d.card_id join lists cl on cl.id = c.list_id
             join cards b on b.id = d.blocker_id join lists bl on bl.id = b.list_id
             where (d.card_id = any($1) or d.blocker_id = any($1))
               and not c.due_complete and c.archived_at is null and not b.due_complete and b.archived_at is null
             order by d.created_at, c.id, b.id limit {MAX_EDGES}"
        ))
        .bind(cards)
        .bind(zone)
        .fetch_all(&mut *self.tx)
        .await?)
    }

    /// The person's own checklist items, and how many everybody has. The same
    /// ones as on "My work".
    async fn overview_items(&mut self, w: &Want<'_>, out: &mut Overview) -> Result<(), StoreError> {
        #[derive(Deserialize)]
        struct Items {
            items: Option<Vec<Item>>,
            numbers: Option<Vec<ItemNumbers>>,
            people: Option<Vec<(Uuid, String, i64)>>,
        }
        const DUE: &str = "(x.due_at at time zone $3)::date - (now() at time zone $3)::date";
        let Json(found): Json<Items> = sqlx::query_scalar(&format!(
            "with x as materialized (
                 select i.id, i.text, i.position, i.due_at, i.assignee_id, c.id as card_id,
                        c.title as card_title, c.board_id, l.title as list
                 from checklist_items i join cards c on c.id = i.card_id join lists l on l.id = c.list_id
                 where i.workspace_id = $1 and c.board_id = any($2) and not i.done and i.assignee_id is not null
                   and c.archived_at is null and l.archived_at is null
                   and (not $5 or i.assignee_id = tc_current_user())),
             mine as (select x.*, {DUE} as due_in, coalesce(x.due_at < now(), false) as overdue
                      from x where x.assignee_id = tc_current_user()),
             fits as materialized (
                 select * from mine where coalesce(case $4::text
                     when 'overdue' then overdue
                     when 'today' then not overdue and due_in = 0
                     when 'week' then not overdue and due_in between 0 and 7
                     when 'month' then not overdue and due_in between 0 and 30
                     when 'none' then due_at is null
                     else true end, false)),
             numbers as (
                 select board_id, count(*) as open, count(*) filter (where overdue) as overdue,
                        count(*) filter (where not overdue and due_in = 0) as due_today,
                        count(*) filter (where not overdue and due_in between 1 and 7) as due_week,
                        count(*) filter (where due_at is null) as no_due
                 from fits group by board_id),
             people as (
                 select x.assignee_id as id, coalesce(max(u.display_name), '') as name, count(*) as n
                 from x left join users u on u.id = x.assignee_id where not $5 group by x.assignee_id limit 500)
             select json_build_object(
                 'items', (select json_agg(y) from (
                     select id, text, card_id, card_title, board_id, list,
                            to_char(due_at at time zone $3, {CLOCK}) as due, due_in, overdue
                     from fits order by due_at nulls last, card_title, position, id limit {MAX_ITEMS}) y),
                 'numbers', (select json_agg(n) from numbers n),
                 'people', (select json_agg(json_build_array(p.id, p.name, p.n)) from people p))"
        ))
        .bind(self.workspace_id)
        .bind(w.boards)
        .bind(w.zone)
        .bind(w.due)
        .bind(w.mine)
        .fetch_one(&mut *self.tx)
        .await?;
        out.items = found.items.unwrap_or_default();
        out.item_numbers = found.numbers.unwrap_or_default();
        for (user_id, name, n) in found.people.unwrap_or_default() {
            match out.people.iter_mut().find(|p| p.user_id == user_id) {
                Some(p) => p.items = n,
                None => out.people.push(Load {
                    user_id,
                    name,
                    items: n,
                    ..Load::default()
                }),
            }
        }
        Ok(())
    }

    /// When a card was completed is in its history; the latest time counts, and
    /// only while it still is complete.
    async fn overview_finished(
        &mut self,
        w: &Want<'_>,
        out: &mut Overview,
    ) -> Result<(), StoreError> {
        #[derive(Deserialize)]
        struct Done {
            cards: Option<Vec<Finished>>,
            numbers: Option<Vec<FinishedNumbers>>,
        }
        let Json(found): Json<Done> = sqlx::query_scalar(&format!(
            "with last as materialized (
                 select distinct on (a.card_id) a.card_id, a.created_at, a.actor_id, a.actor_name
                 from activities a
                 where a.workspace_id = $1 and a.board_id = any($2) and a.kind = 'card_completed'
                   and a.created_at > now() - interval '{} days'
                 order by a.card_id, a.created_at desc),
             every as (
                 select c.id, c.board_id, l.title as list, c.title, x.created_at, x.actor_id, x.actor_name,
                        (now() at time zone $3)::date - (x.created_at at time zone $3)::date as days_ago,
                        date_trunc('week', x.created_at at time zone $3) = date_trunc('week', now() at time zone $3)
                            as this_week,
                        exists (select 1 from card_assignees a where a.card_id = c.id and a.user_id = tc_current_user())
                            or x.actor_id is not distinct from tc_current_user() as mine
                 from last x join cards c on c.id = x.card_id join lists l on l.id = c.list_id
                 where c.due_complete and c.board_id = any($2) and c.archived_at is null and l.archived_at is null
                   and ($5::smallint is null or c.priority = $5)),
             done as materialized (select * from every where mine or not $4),
             numbers as (
                 select board_id, count(*) filter (where days_ago = 0) as today,
                        count(*) filter (where days_ago = 1) as yesterday,
                        count(*) filter (where this_week) as this_week,
                        count(*) filter (where days_ago < 7) as last_week,
                        count(*) filter (where mine and days_ago = 0) as mine_today,
                        count(*) filter (where mine and days_ago = 1) as mine_yesterday,
                        count(*) filter (where mine and this_week) as mine_this_week
                 from done group by board_id)
             select json_build_object(
                 'cards', (select json_agg(y) from (
                     select d.id, d.board_id, d.list, d.title, to_char(d.created_at at time zone $3, {CLOCK}) as at,
                            d.days_ago, d.this_week, coalesce(u.display_name, d.actor_name) as by_name, d.mine
                     from done d left join users u on u.id = d.actor_id where d.days_ago <= {DONE_DAYS}
                     order by d.created_at desc, d.id limit {MAX_DONE}) y),
                 'numbers', (select json_agg(n) from numbers n))",
            DONE_DAYS + 1
        ))
        .bind(self.workspace_id)
        .bind(w.boards)
        .bind(w.zone)
        .bind(w.mine)
        .bind(w.priority)
        .fetch_one(&mut *self.tx)
        .await?;
        out.finished = found.cards.unwrap_or_default();
        out.finished_numbers = found.numbers.unwrap_or_default();
        out.finished_items = sqlx::query_as(&format!(
            "select i.id, i.text, c.id as card_id, c.title as card_title, c.board_id, l.title as list,
                    to_char(i.done_at at time zone $3, {CLOCK}) as at,
                    (now() at time zone $3)::date - (i.done_at at time zone $3)::date as days_ago,
                    date_trunc('week', i.done_at at time zone $3) = date_trunc('week', now() at time zone $3)
                        as this_week
             from checklist_items i join cards c on c.id = i.card_id join lists l on l.id = c.list_id
             where i.workspace_id = $1 and c.board_id = any($2) and i.done and i.done_by = tc_current_user()
               and i.linked_card_id is null and i.done_at > now() - interval '{DONE_DAYS} days'
               and c.archived_at is null and l.archived_at is null
             order by i.done_at desc, i.id limit {MAX_ITEMS}"
        ))
        .bind(self.workspace_id)
        .bind(w.boards)
        .bind(w.zone)
        .fetch_all(&mut *self.tx)
        .await?;
        Ok(())
    }

    /// What happened since the beginning of yesterday, the same kind of change
    /// of one person to one card once.
    async fn overview_changes(
        &mut self,
        w: &Want<'_>,
        out: &mut Overview,
    ) -> Result<(), StoreError> {
        #[derive(Deserialize)]
        struct Changes {
            changes: Option<Vec<Change>>,
            boards: Option<Vec<(Uuid, i64)>>,
        }
        let Json(found): Json<Changes> = sqlx::query_scalar(&format!(
            "with a as materialized (
                 select a.kind, a.actor_id, a.actor_name, a.card_id, a.board_id, a.created_at
                 from activities a
                 where a.workspace_id = $1 and a.board_id = any($2) and a.kind = any($5)
                   and a.created_at >= date_trunc('day', now() at time zone $3 - interval '1 day') at time zone $3
                   and (not $4 or exists (select 1 from card_assignees m
                                          where m.card_id = a.card_id and m.user_id = tc_current_user()))),
             alike as (
                 select a.kind, a.actor_id, max(a.actor_name) as actor_name, a.card_id, a.board_id,
                        max(a.created_at) as at, count(*) as times
                 from a group by a.kind, a.actor_id, a.card_id, a.board_id
                 order by max(a.created_at) desc, a.card_id limit {MAX_CHANGES})
             select json_build_object(
                 'changes', (select json_agg(y) from (
                     select x.kind, coalesce(u.display_name, x.actor_name) as who,
                            x.actor_id is not distinct from tc_current_user() as me, x.card_id,
                            c.title as card_title, coalesce(c.due_complete, false) as card_done, x.board_id,
                            l.title as list, to_char(x.at at time zone $3, {CLOCK}) as at,
                            (now() at time zone $3)::date - (x.at at time zone $3)::date as days_ago, x.times
                     from alike x left join cards c on c.id = x.card_id left join lists l on l.id = c.list_id
                          left join users u on u.id = x.actor_id
                     order by x.at desc, x.card_id) y),
                 'boards', (select json_agg(json_build_array(b.board_id, b.n))
                            from (select board_id, count(*) as n from a group by board_id) b))"
        ))
        .bind(self.workspace_id)
        .bind(w.boards)
        .bind(w.zone)
        .bind(w.mine)
        .bind(CHANGES.as_slice())
        .fetch_one(&mut *self.tx)
        .await?;
        out.changes = found.changes.unwrap_or_default();
        out.changed = found.boards.unwrap_or_default();
        Ok(())
    }
}
