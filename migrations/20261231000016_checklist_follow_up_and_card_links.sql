-- Smarter Kanban, part 1 (v0.6.0): checklist notices and reminders, checklist
-- items that became cards, links between cards, and "you can continue" notices
-- (ADR-0037).
--
-- Forward-only. Nothing changes for what is already there: no item gets a
-- reminder, no card gets a link, and nobody is told about work that was already
-- overdue before this version.

-- ------------------------------------------------------------- preferences

-- One switch for everything about checklist items; on for everybody.
alter table users add column checklist_notices boolean not null default true;

-- Overdue notices start here: for a workspace that exists now, with this
-- version; for a new one, when it is made. An imported workspace also records
-- when it came in, so its old deadlines and reminders stay silent.
alter table workspaces
    add column notices_from timestamptz not null default now(),
    add column imported_at timestamptz;

-- --------------------------------------------------------- checklist items

alter table checklist_items
    -- Minutes before the deadline (null: none), as cards have.
    add column reminder_minutes integer check (reminder_minutes between 0 and 20160),
    -- The card this item became. The item stays as a reference and its tick
    -- follows the card. When the card is deleted for good it is an ordinary
    -- item again.
    add column linked_card_id uuid references cards (id) on delete set null;

create index checklist_items_linked_idx on checklist_items (linked_card_id) where linked_card_id is not null;
create index checklist_items_open_due_idx on checklist_items (due_at) where due_at is not null and not done;

-- As in migration 10, except that the system's own functions (below) may keep
-- a linked item's tick up to date on a board the caller can't edit.
create or replace function tc_checklist_item_guard() returns trigger
language plpgsql
as $$
begin
    if current_user = 'tc_owner' and tc_system_is_running() then
        return new;
    end if;
    if tg_op = 'UPDATE' then
        if new.assignee_id is null and old.assignee_id is not null
           and to_jsonb(new) - 'assignee_id' = to_jsonb(old) - 'assignee_id' then
            return new;
        end if;
        if not tc_can_edit_card(old.card_id) then
            raise exception 'checklist item: not allowed' using errcode = '42501';
        end if;
    end if;
    if new.assignee_id is not null
       and (tg_op = 'INSERT' or new.assignee_id is distinct from old.assignee_id)
       and not coalesce(tc_user_can_view_board(new.assignee_id, tc_card_board(new.card_id)), false) then
        raise exception 'checklist item: this person cannot see the board' using errcode = '42501';
    end if;
    return new;
end
$$;

-- An item that became a card is done when its card is done.
create function tc_follow_linked_card() returns trigger
language plpgsql security definer set search_path = public set application_name = 'tc_system' as $$
begin
    update checklist_items set
        done = new.due_complete,
        done_by = case when new.due_complete then tc_current_user() end,
        done_at = case when new.due_complete then now() end
    where linked_card_id = new.id and done is distinct from new.due_complete;
    return null;
end
$$;

create trigger cards_follow_linked after update of due_complete on cards
    for each row when (old.due_complete is distinct from new.due_complete)
    execute function tc_follow_linked_card();

-- ----------------------------------------------------------- notifications

-- One reminder and one overdue notice per item, person and deadline.
create unique index notifications_item_once
    on notifications (user_id, (data ->> 'item_id'), kind, (data ->> 'due_at'))
    where kind in ('item_due_soon', 'item_overdue');

-- What the scheduler sends about checklist items: reminders whose moment has
-- come and deadlines that just passed. Returns the people who got something.
--
-- * Only what is open: not done, not a reference to a card, nothing archived.
-- * Only people who can see the board and kept checklist notices on.
-- * A reminder goes to the item's assignee; without one, to the card's members;
--   without those, to nobody. An overdue notice goes to the assignee only.
-- * After a long pause only the last day counts, and a reminder isn't sent once
--   its deadline is an hour old (the overdue notice says it better).
-- * With a reminder at the deadline itself, the overdue notice waits an hour.
create function tc_checklist_notices(p_now timestamptz, p_limit int) returns setof uuid
language sql security definer set search_path = public set application_name = 'tc_system' as $$
    with open_items as (
        select i.id, i.workspace_id, i.card_id, i.text, i.due_at, i.assignee_id, i.reminder_minutes,
               c.board_id, c.title as card, b.title as board, w.notices_from, w.imported_at,
               to_char(i.due_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as due_text
        from checklist_items i
        join cards c on c.id = i.card_id and c.archived_at is null
        join lists l on l.id = c.list_id and l.archived_at is null
        join boards b on b.id = c.board_id and b.archived_at is null
        join workspaces w on w.id = i.workspace_id and w.archived_at is null
        where not i.done and i.linked_card_id is null
          and i.due_at > p_now - interval '1 day' and i.due_at < p_now + interval '15 days'
    ), due as (
        select o.*, 'item_due_soon' as kind from open_items o
        where o.reminder_minutes is not null
          and o.due_at - make_interval(mins => o.reminder_minutes) <= p_now
          and o.due_at > p_now - interval '1 hour'
          and (o.imported_at is null or o.due_at - make_interval(mins => o.reminder_minutes) >= o.imported_at)
        union all
        select o.*, 'item_overdue' from open_items o
        where o.assignee_id is not null and o.due_at > o.notices_from
          and o.due_at + case when o.reminder_minutes = 0 then interval '1 hour' else interval '0' end <= p_now
    ), who as (
        select d.*, d.assignee_id as user_id from due d where d.assignee_id is not null
        union all
        select d.*, a.user_id from due d join card_assignees a on a.card_id = d.card_id
        where d.assignee_id is null and d.kind = 'item_due_soon'
    ), sent as (
        insert into notifications (id, workspace_id, user_id, actor_id, kind, board_id, card_id, data)
        select gen_random_uuid(), x.workspace_id, x.user_id, null, x.kind, x.board_id, x.card_id,
               jsonb_build_object('card', x.card, 'board', x.board, 'item', x.text, 'item_id', x.id, 'due_at', x.due_text)
        from who x join users u on u.id = x.user_id and u.checklist_notices
        where tc_user_can_view_board(x.user_id, x.board_id)
          and not exists (
              select 1 from notifications n
              where n.user_id = x.user_id and n.kind = x.kind and n.kind in ('item_due_soon', 'item_overdue')
                and n.data ->> 'item_id' = x.id::text and n.data ->> 'due_at' = x.due_text)
        order by x.due_at, x.id
        limit greatest(1, least(p_limit, 1000))
        on conflict do nothing
        returning user_id
    )
    select distinct user_id from sent
$$;
revoke all on function tc_checklist_notices(timestamptz, int) from public;
grant execute on function tc_checklist_notices(timestamptz, int) to tc_app;

-- The scheduler also looks after rules that wait for an item to become overdue.
create or replace function tc_automations_due(p_now timestamptz)
returns table (id uuid, workspace_id uuid, created_by uuid, kind text)
language sql stable security definer set search_path = public
as $$
    select a.id, a.workspace_id, a.created_by,
           case when a.kind = 'rule' then 'item_overdue' else a.kind end
    from automations a
    where a.enabled and (
        (a.kind = 'scheduled' and a.next_run_at is not null and a.next_run_at <= p_now)
        or a.kind = 'due_date'
        or (a.kind = 'rule' and a.trigger ->> 'type' = 'item_overdue'))
    order by a.next_run_at nulls last, a.id
    limit 500
$$;

-- -------------------------------------------------------------- card links

-- Links people make between cards of one workspace. `related` has no
-- direction. For `duplicate`, card_id is the duplicate and other_id the
-- original. What blocks what stays in card_dependencies.
create table card_links (
    id           uuid primary key,
    workspace_id uuid not null references workspaces (id) on delete cascade,
    kind         text not null check (kind in ('related', 'duplicate')),
    card_id      uuid not null references cards (id) on delete cascade,
    other_id     uuid not null references cards (id) on delete cascade,
    created_by   uuid references users (id),
    created_at   timestamptz not null default now(),
    check (card_id <> other_id)
);
-- Two cards are linked once, whatever the kind and whichever side it started on.
create unique index card_links_pair_idx on card_links (least(card_id, other_id), greatest(card_id, other_id));
-- A card is a duplicate of one original.
create unique index card_links_original_idx on card_links (card_id) where kind = 'duplicate';
create index card_links_card_idx on card_links (card_id);
create index card_links_other_idx on card_links (other_id);

alter table card_links enable row level security;
alter table card_links force row level security;
create policy tc_system on card_links to tc_owner
    using (tc_system_is_running()) with check (tc_system_is_running());
-- A link shows only to people who can see both cards.
create policy card_links_select on card_links for select
    using (workspace_id = tc_current_workspace()
           and exists (select 1 from cards c where c.id = card_links.card_id)
           and exists (select 1 from cards c where c.id = card_links.other_id));
create policy card_links_insert on card_links for insert
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable()
                and created_by = tc_current_user()
                and (tc_can_edit_card(card_id) or (kind = 'related' and tc_can_edit_card(other_id)))
                and exists (select 1 from cards c where c.id = card_links.card_id and c.workspace_id = card_links.workspace_id)
                and exists (select 1 from cards c where c.id = card_links.other_id and c.workspace_id = card_links.workspace_id));
create policy card_links_delete on card_links for delete
    using (workspace_id = tc_current_workspace() and tc_workspace_writable()
           and (tc_can_edit_card(card_id) or tc_can_edit_card(other_id)));
grant select, insert, delete on card_links to tc_app;

-- Whether following "duplicate of" from p_original leads back to p_card. Asked
-- of the whole workspace, also where the caller can't look: the answer is only
-- yes or no.
create function tc_duplicate_loop(p_card uuid, p_original uuid) returns boolean
language sql stable security definer set search_path = public set application_name = 'tc_system' as $$
    with recursive up(id) as (
        select p_original
        union
        select l.other_id from card_links l join up on l.card_id = up.id where l.kind = 'duplicate')
    select exists (select 1 from up where id = p_card)
$$;
revoke all on function tc_duplicate_loop(uuid, uuid) from public;
grant execute on function tc_duplicate_loop(uuid, uuid) to tc_app;

-- The same for "blocked by": cards can have moved to boards the caller can't see.
create function tc_dependency_loop(p_card uuid, p_blocker uuid) returns boolean
language sql stable security definer set search_path = public set application_name = 'tc_system' as $$
    with recursive up(id) as (
        select p_blocker
        union
        select d.blocker_id from card_dependencies d join up on d.card_id = up.id)
    select exists (select 1 from up where id = p_card)
$$;
revoke all on function tc_dependency_loop(uuid, uuid) from public;
grant execute on function tc_dependency_loop(uuid, uuid) to tc_app;

-- ------------------------------------------------------ "you can continue"

-- A card was completed or reopened by the caller: tells the members of the
-- cards it blocks. Each person has at most one unread notice per waiting card,
-- which always says how things stand now, so finishing several blockers at once
-- doesn't pile up. Reopening a blocker takes its unread notices back.
--
-- Only where the Dependencies extension is on. Members who can't see the
-- blocking card aren't told its name.
create function tc_blocker_notices(p_card uuid) returns setof uuid
language plpgsql security definer set search_path = public set application_name = 'tc_system' as $$
declare
    me uuid := tc_current_user();
    b record;
    d record;
begin
    select c.id, c.title, c.board_id, c.workspace_id, c.due_complete, c.archived_at into b
    from cards c where c.id = p_card and c.workspace_id = tc_current_workspace();
    if b.id is null or not tc_user_can_view_board(me, b.board_id) then
        return;
    end if;
    if not b.due_complete then
        delete from notifications n
        where n.kind = 'blocker_done' and n.read_at is null and n.data ->> 'blocker_id' = p_card::text
          and n.card_id in (select x.card_id from card_dependencies x where x.blocker_id = p_card);
        return;
    end if;
    if b.archived_at is not null then
        return;
    end if;
    for d in
        select c.id, c.title, c.board_id,
               (select count(*) from card_dependencies o join cards k on k.id = o.blocker_id
                where o.card_id = c.id and not k.due_complete and k.archived_at is null) as remaining
        from card_dependencies x
        join cards c on c.id = x.card_id and c.archived_at is null and not c.due_complete
        join lists l on l.id = c.list_id and l.archived_at is null
        join boards bo on bo.id = c.board_id and bo.archived_at is null
        join board_extensions e on e.board_id = c.board_id and e.extension_id = 'dependencies' and e.enabled
        where x.blocker_id = p_card
          and not exists (select 1 from workspace_extensions w
                          where w.workspace_id = c.workspace_id and w.extension_id = 'dependencies' and not w.allowed)
        order by c.id
        limit 100
    loop
        delete from notifications n
        where n.kind = 'blocker_done' and n.read_at is null and n.card_id = d.id;
        return query
        insert into notifications (id, workspace_id, user_id, actor_id, kind, board_id, card_id, data)
        select gen_random_uuid(), b.workspace_id, a.user_id, me, 'blocker_done', d.board_id, d.id,
               jsonb_build_object('card', d.title, 'blocker_id', p_card, 'remaining', d.remaining)
               || case when tc_user_can_view_board(a.user_id, b.board_id)
                       then jsonb_build_object('blocker', b.title) else '{}'::jsonb end
        from card_assignees a
        where a.card_id = d.id and a.user_id <> me and tc_user_can_view_board(a.user_id, d.board_id)
        returning user_id;
    end loop;
end
$$;
revoke all on function tc_blocker_notices(uuid) from public;
grant execute on function tc_blocker_notices(uuid) to tc_app;
