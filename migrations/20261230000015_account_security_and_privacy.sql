-- Account security and privacy (v0.5.0, I9): FR-AUTH-02/05/06/07, FR-PRV-02/03/04.
-- ADR-0034 (accounts), ADR-0035 (retention).
--
-- Forward-only. No existing row changes its meaning: nobody gets preferences they
-- didn't choose, no retention is switched on, and nothing is deleted.

-- ------------------------------------------------------------------- profile

alter table users
    -- Null everywhere: the look, initials, formats and zone of before.
    add column avatar_color text check (avatar_color ~ '^[a-z]{2,16}$'),
    add column avatar_initials text check (char_length(avatar_initials) between 1 and 3),
    -- How dates and numbers are written (`en-GB`); not the language of the app.
    add column format_locale text check (format_locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
    add column time_zone text check (char_length(time_zone) between 1 and 64),
    -- Both in one, for wherever a person is shown: `teal/AB`, `teal/`, `/AB`.
    add column avatar text generated always as
        (nullif(coalesce(avatar_color, '') || '/' || coalesce(avatar_initials, ''), '/')) stored,
    add column password_changed_at timestamptz,
    -- Set when the person deleted their account. The row stays, without
    -- anything that identifies them, so shared work keeps an author.
    add column deleted_at timestamptz;

-- --------------------------------------------------------- password recovery

create table password_resets (
    id            uuid primary key,
    user_id       uuid not null references users (id) on delete cascade,
    -- SHA-256 of the link's token; the token itself is never stored.
    token_hash    bytea not null unique check (octet_length(token_hash) = 32),
    -- Who made the link: a request on the sign-in page, or the server's
    -- administrator with the command line.
    via           text not null check (via in ('email', 'administrator')),
    created_at    timestamptz not null default now(),
    expires_at    timestamptz not null check (expires_at > created_at),
    used_at       timestamptz,
    -- A newer link, a password change or a deleted account made it useless.
    superseded_at timestamptz,
    check (used_at is null or superseded_at is null)
);
create index password_resets_user_idx on password_resets (user_id, created_at desc);
-- At most one link per person works at any time.
create unique index password_resets_one_open_idx on password_resets (user_id)
    where used_at is null and superseded_at is null;

grant select, insert, update, delete on password_resets to tc_app;

-- --------------------------------------------------------- the system's hands

-- A few jobs have to touch more than the person they are for may touch: tidying
-- up by retention, and leaving every workspace at once when an account goes.
-- They are SECURITY DEFINER functions owned by tc_owner, and FORCE ROW LEVEL
-- SECURITY holds for tc_owner too. This policy opens the tables to tc_owner
-- only while such a function runs: each sets `application_name` for itself (a
-- function can't carry a setting of our own making without a superuser). The
-- application's role, tc_app, can never use it.
create function tc_system_is_running() returns boolean
language sql stable as $$
    select coalesce(current_setting('application_name', true), '') = 'tc_system'
$$;

do $$
declare
    t record;
begin
    for t in
        select c.relname from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r' and c.relforcerowsecurity
    loop
        execute format('create policy tc_system on %I to tc_owner using (tc_system_is_running()) with check (tc_system_is_running())', t.relname);
    end loop;
end
$$;

-- The last owner of a workspace: two owners leaving at the same moment each saw
-- the other one stay. Taking the workspace's row first makes them take turns.
create or replace function tc_keep_an_owner() returns trigger
language plpgsql as $$
begin
    if old.role = 'owner' and (tg_op = 'DELETE' or new.role <> 'owner') then
        perform 1 from workspaces w where w.id = old.workspace_id for update;
        if found and not exists (
            select 1 from workspace_members m where m.workspace_id = old.workspace_id and m.role = 'owner'
        ) then
            raise exception 'a workspace must keep at least one owner' using errcode = 'TC001';
        end if;
    end if;
    return null;
end
$$;

-- An invitation's fields never change, except that the address on it goes when
-- the person it was for deletes their account.
create or replace function tc_invitation_immutable() returns trigger
language plpgsql as $$
begin
    if new.id <> old.id or new.workspace_id <> old.workspace_id
        or (new.email is distinct from old.email
            and not (new.email is null and current_user = 'tc_owner' and tc_system_is_running()))
        or new.role <> old.role
        or new.token_hash <> old.token_hash or new.invited_by <> old.invited_by
        or new.created_at <> old.created_at or new.expires_at <> old.expires_at
        or (old.accepted_at is not null and new.accepted_at is distinct from old.accepted_at)
        or (old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at) then
        raise exception 'invitation fields are immutable' using errcode = 'TC002';
    end if;
    return new;
end
$$;

-- -------------------------------------------------------------- security log

-- What happened to accounts, apart from what happened on boards. Written by the
-- server, never changed, and removed only by age.
create table security_events (
    id           uuid primary key,
    at           timestamptz not null default now(),
    kind         text not null check (kind ~ '^[a-z_]{3,40}$'),
    outcome      text not null default 'success' check (outcome in ('success', 'failure')),
    -- The account it is about; null for a sign-in with an unknown address.
    user_id      uuid references users (id) on delete set null,
    -- Who did it; null for the server itself and its command line.
    actor_id     uuid references users (id) on delete set null,
    -- Not a reference: the entry outlives the workspace.
    workspace_id uuid,
    -- Browser and system in words ("Firefox on Windows"); no address.
    device       text check (char_length(device) between 1 and 80),
    -- Small facts (roles, a token's name); never a password, token or link.
    data         jsonb not null default '{}' check (jsonb_typeof(data) = 'object')
);
create index security_events_at_idx on security_events (at desc, id desc);
create index security_events_user_idx on security_events (user_id, at desc, id desc);
create index security_events_actor_idx on security_events (actor_id, at desc, id desc)
    where actor_id is distinct from user_id;

alter table security_events enable row level security;
alter table security_events force row level security;
-- People see what is about them or was done by them; the installation's
-- administrators see everything. Nobody may change or remove an entry.
create policy security_events_select on security_events for select
    using (user_id = tc_current_user() or actor_id = tc_current_user()
           or exists (select 1 from users u where u.id = tc_current_user() and u.is_instance_admin));
create policy security_events_insert on security_events for insert with check (true);
create policy tc_system on security_events to tc_owner
    using (tc_system_is_running()) with check (tc_system_is_running());
grant select, insert on security_events to tc_app;

-- How long the security log is kept; separate from every workspace's retention.
alter table instance_state
    add column security_log_days integer not null default 180 check (security_log_days between 30 and 3650);

create function tc_prune_security_events() returns bigint
language sql security definer set search_path = public set application_name = 'tc_system' as $$
    with d as (
        delete from security_events
        where at < now() - make_interval(days => (select security_log_days from instance_state where id))
        returning 1)
    select count(*) from d
$$;

-- ---------------------------------------------------------- files to clean up

-- Uploaded files are on disk beside the database. Whatever removes an
-- attachment's row (a person, a deleted board, retention), its file is written
-- down here in the same transaction and removed from the disk afterwards.
create table removed_files (
    attachment_id uuid primary key,
    workspace_id  uuid not null,
    removed_at    timestamptz not null default now()
);
-- No policy and no grant: only the functions below reach it.
alter table removed_files enable row level security;

create function tc_note_removed_file() returns trigger
language plpgsql security definer set search_path = public as $$
begin
    insert into removed_files (attachment_id, workspace_id) values (old.id, old.workspace_id)
    on conflict (attachment_id) do nothing;
    return null;
end
$$;
create trigger attachments_note_removed_file after delete on attachments
    for each row when (old.kind = 'file') execute function tc_note_removed_file();

create function tc_removed_files(p_limit integer) returns table (attachment_id uuid, workspace_id uuid)
language sql stable security definer set search_path = public set application_name = 'tc_system' as $$
    select r.attachment_id, r.workspace_id from removed_files r
    where not exists (select 1 from attachments a where a.id = r.attachment_id)
    order by r.removed_at, r.attachment_id
    limit greatest(1, least(p_limit, 1000))
$$;

create function tc_forget_removed_files(p_ids uuid[]) returns void
language sql security definer set search_path = public as $$
    delete from removed_files where attachment_id = any(p_ids)
$$;

-- Every uploaded file there should be, for checking a data folder or a backup.
create function tc_attachment_files() returns table (attachment_id uuid, workspace_id uuid, size_bytes bigint, sha256 text)
language sql stable security definer set search_path = public set application_name = 'tc_system' as $$
    select a.id, a.workspace_id, a.size_bytes, a.sha256 from attachments a where a.kind = 'file'
$$;

-- ----------------------------------------------------------------- retention

-- Without a row, and with null, everything is kept.
create table workspace_retention (
    workspace_id    uuid primary key references workspaces (id) on delete cascade,
    archived_days   integer check (archived_days between 7 and 3650),
    activity_days   integer check (activity_days between 30 and 3650),
    updated_by      uuid references users (id) on delete set null,
    updated_at      timestamptz not null default now(),
    -- The first run is a day after switching on: time to change one's mind.
    next_run_at     timestamptz,
    last_success_at timestamptz,
    check ((archived_days is null and activity_days is null) = (next_run_at is null))
);
create index workspace_retention_due_idx on workspace_retention (next_run_at) where next_run_at is not null;

create table retention_runs (
    id           uuid primary key,
    workspace_id uuid not null references workspaces (id) on delete cascade,
    started_at   timestamptz not null default now(),
    finished_at  timestamptz,
    status       text not null default 'running' check (status in ('running', 'done', 'failed')),
    boards       integer not null default 0,
    lists        integer not null default 0,
    cards        integer not null default 0,
    files        integer not null default 0,
    activities   integer not null default 0,
    -- A stable code, never details.
    error        text check (char_length(error) <= 60)
);
create index retention_runs_workspace_idx on retention_runs (workspace_id, started_at desc);

alter table workspace_retention enable row level security;
alter table retention_runs enable row level security;
create policy workspace_retention_select on workspace_retention for select
    using (workspace_id = tc_current_workspace() and coalesce(tc_current_role() in ('owner', 'admin'), false));
create policy workspace_retention_insert on workspace_retention for insert
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable()
                and updated_by = tc_current_user()
                and coalesce(tc_current_role() in ('owner', 'admin'), false));
create policy workspace_retention_update on workspace_retention for update
    using (workspace_id = tc_current_workspace() and coalesce(tc_current_role() in ('owner', 'admin'), false))
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable()
                and updated_by = tc_current_user()
                and coalesce(tc_current_role() in ('owner', 'admin'), false));
create policy retention_runs_select on retention_runs for select
    using (workspace_id = tc_current_workspace() and coalesce(tc_current_role() in ('owner', 'admin'), false));
grant select, insert, update on workspace_retention to tc_app;
grant select on retention_runs to tc_app;

create index boards_archived_idx on boards (workspace_id, archived_at) where archived_at is not null;
create index lists_archived_idx on lists (workspace_id, archived_at) where archived_at is not null;
create index cards_archived_idx on cards (workspace_id, archived_at) where archived_at is not null;
create index activities_workspace_age_idx on activities (workspace_id, created_at);

alter table jobs drop constraint jobs_kind_check;
alter table jobs add constraint jobs_kind_check check (kind in ('automation', 'repeat', 'retention'));

-- What retention would remove. The preview people see and the deletion itself
-- both ask these three, so they can't disagree.
--
-- Only the moment something was archived counts. A board or list waits until
-- everything archived on it is old enough too.
create function tc_retention_boards(p_workspace uuid, p_before timestamptz) returns setof uuid
language sql stable as $$
    select b.id from boards b
    where b.workspace_id = p_workspace and b.archived_at < p_before
      and not exists (select 1 from lists l where l.board_id = b.id and l.archived_at >= p_before)
      and not exists (select 1 from cards c where c.board_id = b.id and c.archived_at >= p_before)
$$;

create function tc_retention_lists(p_workspace uuid, p_before timestamptz) returns setof uuid
language sql stable as $$
    select l.id from lists l
    where l.workspace_id = p_workspace and l.archived_at < p_before
      and not exists (select 1 from cards c where c.list_id = l.id and c.archived_at >= p_before)
$$;

create function tc_retention_cards(p_workspace uuid, p_before timestamptz) returns setof uuid
language sql stable as $$
    select c.id from cards c where c.workspace_id = p_workspace and c.archived_at < p_before
$$;

create function tc_retention_preview(p_workspace uuid, p_archived_days integer, p_activity_days integer)
returns table (boards bigint, lists bigint, cards bigint, active_cards bigint, files bigint, file_bytes bigint, activities bigint)
language sql stable as $$
    with b as materialized (
        select x.id from tc_retention_boards(p_workspace, now() - make_interval(days => p_archived_days)) x(id)),
    l as materialized (
        select x.id from tc_retention_lists(p_workspace, now() - make_interval(days => p_archived_days)) x(id)
        union
        select l.id from lists l where l.board_id in (select b.id from b)),
    c as materialized (
        select x.id from tc_retention_cards(p_workspace, now() - make_interval(days => p_archived_days)) x(id)
        union
        select c.id from cards c where c.board_id in (select b.id from b)
        union
        select c.id from cards c where c.list_id in (select l.id from l))
    select (select count(*) from b),
           (select count(*) from l),
           (select count(*) from c),
           (select count(*) from cards k join c on c.id = k.id where k.archived_at is null),
           (select count(*) from attachments a join c on c.id = a.card_id where a.kind = 'file'),
           (select coalesce(sum(a.size_bytes), 0)::bigint from attachments a join c on c.id = a.card_id where a.kind = 'file'),
           (select count(*) from activities a
            where a.workspace_id = p_workspace and a.created_at < now() - make_interval(days => p_activity_days))
$$;

-- Queues the workspaces whose turn it is, each once, and sets their next turn.
create function tc_retention_due() returns bigint
language sql security definer set search_path = public set application_name = 'tc_system' as $$
    with due as (
        select r.workspace_id, r.next_run_at from workspace_retention r
        where r.next_run_at <= now()
        for update skip locked),
    queued as (
        insert into jobs (workspace_id, kind, payload, dedupe_key)
        select d.workspace_id, 'retention', '{}', 'retention:' || d.workspace_id || ':' || extract(epoch from d.next_run_at)
        from due d
        on conflict (dedupe_key) do nothing),
    moved as (
        update workspace_retention r set next_run_at = now() + interval '1 day'
        from due d where r.workspace_id = d.workspace_id returning 1)
    select count(*) from moved
$$;

-- Starts a run, or continues one a stopped server left behind.
create function tc_retention_begin(p_workspace uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
    run uuid;
begin
    select id into run from retention_runs
    where workspace_id = p_workspace and status = 'running'
    order by started_at desc limit 1;
    if run is null then
        run := gen_random_uuid();
        insert into retention_runs (id, workspace_id) values (run, p_workspace);
    end if;
    return run;
end
$$;

-- One small piece of work, in its own transaction, so boards are never held up:
-- a board, or a few lists, or up to p_limit cards, or up to 5 × p_limit
-- activity entries. Returns how many rows it removed; 0 = nothing left.
--
-- The settings are read again every time, so switching retention off, or
-- restoring something, counts at once. An archived workspace is left alone.
create function tc_retention_step(p_run uuid, p_limit integer) returns bigint
language plpgsql security definer set search_path = public set application_name = 'tc_system' as $$
declare
    ws uuid;
    policy workspace_retention;
    before timestamptz;
    ids uuid[];
    held uuid[];
    n_boards int := 0;
    n_lists int := 0;
    n_cards int := 0;
    n_files int := 0;
    n_acts int := 0;
begin
    select r.workspace_id into ws from retention_runs r where r.id = p_run and r.status = 'running';
    select * into policy from workspace_retention r where r.workspace_id = ws for share;
    if ws is null or policy.workspace_id is null
       or not exists (select 1 from workspaces w where w.id = ws and w.archived_at is null) then
        return 0;
    end if;

    if policy.archived_days is not null then
        before := now() - make_interval(days => policy.archived_days);
        -- Whoever is restoring one of these right now has it locked: it is
        -- skipped. Once we hold it, we ask again whether it still qualifies.
        select array_agg(b.id) into held from (
            select b.id from boards b where b.id in (select tc_retention_boards(ws, before))
            order by b.archived_at, b.id limit 1 for update skip locked) b;
        select array_agg(x) into ids from tc_retention_boards(ws, before) x where x = any(held);
        if ids is not null then
            select count(*) into n_files from attachments a join cards c on c.id = a.card_id
                where c.board_id = any(ids) and a.kind = 'file';
            select count(*) into n_cards from cards c where c.board_id = any(ids);
            select count(*) into n_lists from lists l where l.board_id = any(ids);
            delete from boards b where b.id = any(ids) and b.archived_at < before;
            get diagnostics n_boards = row_count;
        else
            select array_agg(l.id) into held from (
                select l.id from lists l where l.id in (select tc_retention_lists(ws, before))
                order by l.archived_at, l.id limit 5 for update skip locked) l;
            select array_agg(x) into ids from tc_retention_lists(ws, before) x where x = any(held);
            if ids is not null then
                select count(*) into n_files from attachments a join cards c on c.id = a.card_id
                    where c.list_id = any(ids) and a.kind = 'file';
                select count(*) into n_cards from cards c where c.list_id = any(ids);
                delete from lists l where l.id = any(ids) and l.archived_at < before;
                get diagnostics n_lists = row_count;
            else
                select array_agg(c.id) into ids from (
                    select c.id from cards c where c.workspace_id = ws and c.archived_at < before
                    order by c.archived_at, c.id limit greatest(1, p_limit) for update skip locked) c;
                if ids is not null then
                    select count(*) into n_files from attachments a where a.card_id = any(ids) and a.kind = 'file';
                    delete from cards c where c.id = any(ids) and c.archived_at < before;
                    get diagnostics n_cards = row_count;
                end if;
            end if;
        end if;
    end if;

    if n_boards + n_lists + n_cards = 0 and policy.activity_days is not null then
        before := now() - make_interval(days => policy.activity_days);
        delete from activities a where a.id in (
            select x.id from activities x where x.workspace_id = ws and x.created_at < before
            order by x.created_at limit greatest(1, p_limit) * 5);
        get diagnostics n_acts = row_count;
    end if;

    update retention_runs set boards = boards + n_boards, lists = lists + n_lists, cards = cards + n_cards,
        files = files + n_files, activities = activities + n_acts
    where id = p_run;
    return n_boards + n_lists + n_cards + n_acts;
end
$$;

-- p_more: there was too much for one run; the next one starts at once.
create function tc_retention_end(p_run uuid, p_error text, p_more boolean) returns void
language plpgsql security definer set search_path = public as $$
declare
    ws uuid;
begin
    update retention_runs set status = case when p_error is null then 'done' else 'failed' end,
        error = left(p_error, 60), finished_at = now()
    where id = p_run and status = 'running'
    returning workspace_id into ws;
    update workspace_retention set
        last_success_at = case when p_error is null then now() else last_success_at end,
        next_run_at = case when p_more and next_run_at is not null then now() else next_run_at end
    where workspace_id = ws;
    -- A year of history is plenty.
    delete from retention_runs where workspace_id = ws and started_at < now() - interval '1 year';
end
$$;

-- For the administrator's command line: every workspace that deletes something,
-- with what the next run would remove.
create function tc_retention_overview() returns table (
    workspace_id uuid, workspace_name text, archived boolean, archived_days integer, activity_days integer,
    next_run_at timestamptz, last_success_at timestamptz,
    boards bigint, lists bigint, cards bigint, files bigint, activities bigint)
language sql stable security definer set search_path = public set application_name = 'tc_system' as $$
    select w.id, w.name, w.archived_at is not null, r.archived_days, r.activity_days, r.next_run_at, r.last_success_at,
           p.boards, p.lists, p.cards, p.files, p.activities
    from workspace_retention r
    join workspaces w on w.id = r.workspace_id
    cross join lateral tc_retention_preview(w.id, r.archived_days, r.activity_days) p
    where r.next_run_at is not null
    order by w.name, w.id
$$;

-- --------------------------------------------------------- deleting an account

-- Removes a person from the installation in one transaction, or not at all.
--
-- p_drop: workspaces nobody else is in, which the person agreed to delete with
-- the account. Any other workspace that would be left without an owner stops
-- everything (TC001), and so does being the last administrator (TC003).
-- Returns the workspaces they were a member of.
--
-- What they wrote and did in shared workspaces stays, by "Former member". Text
-- people typed is never rewritten.
create function tc_delete_account(p_user uuid, p_drop uuid[]) returns uuid[]
language plpgsql security definer set search_path = public set application_name = 'tc_system' as $$
declare
    mine uuid[];
    admin boolean;
    automation uuid;
begin
    -- One at a time with other administrators leaving.
    perform 1 from instance_state where id for update;
    select u.is_instance_admin into admin from users u
    where u.id = p_user and u.deleted_at is null for update;
    if not found then
        raise exception 'no such account' using errcode = 'P0002';
    end if;
    if admin and not exists (
        select 1 from users u where u.is_instance_admin and u.deleted_at is null and u.id <> p_user) then
        raise exception 'the installation needs an administrator' using errcode = 'TC003';
    end if;

    -- Workspaces first and in order, as tc_keep_an_owner does.
    select array_agg(w.id) into mine from (
        select w.id from workspaces w
        where w.id in (select m.workspace_id from workspace_members m where m.user_id = p_user)
        order by w.id for update) w;
    mine := coalesce(mine, '{}');
    if exists (
        select 1 from workspace_members m
        where m.user_id = p_user and m.role = 'owner'
          and not exists (select 1 from workspace_members o
                          where o.workspace_id = m.workspace_id and o.role = 'owner' and o.user_id <> p_user)
          and (not m.workspace_id = any(coalesce(p_drop, '{}'))
               or exists (select 1 from workspace_members o
                          where o.workspace_id = m.workspace_id and o.user_id <> p_user))) then
        raise exception 'a workspace must keep at least one owner' using errcode = 'TC001';
    end if;

    delete from jobs j where j.workspace_id = any(mine) and j.workspace_id = any(coalesce(p_drop, '{}'))
        and exists (select 1 from workspace_members m where m.workspace_id = j.workspace_id and m.user_id = p_user and m.role = 'owner')
        and not exists (select 1 from workspace_members m where m.workspace_id = j.workspace_id and m.user_id <> p_user);
    delete from workspaces w where w.id = any(mine) and w.id = any(coalesce(p_drop, '{}'))
        and exists (select 1 from workspace_members m where m.workspace_id = w.id and m.user_id = p_user and m.role = 'owner')
        and not exists (select 1 from workspace_members m where m.workspace_id = w.id and m.user_id <> p_user);

    -- Ways in.
    delete from sessions where user_id = p_user;
    delete from access_tokens where user_id = p_user;
    delete from oauth_codes where user_id = p_user;
    delete from agent_requests where user_id = p_user;
    delete from password_resets where user_id = p_user;

    -- Automations run with the rights of the person who made them.
    for automation in select a.id from automations a where a.created_by = p_user and a.enabled loop
        perform tc_automation_disable(automation, 'account', 'Turned off: the person it ran as deleted their account.');
    end loop;

    -- Things only they could see.
    delete from saved_filters where user_id = p_user;
    delete from board_favorites where user_id = p_user;
    delete from board_visits where user_id = p_user;
    delete from templates where owner_id = p_user and scope = 'personal';
    update workspace_invitations set revoked_at = now(), revoked_by = p_user
        where invited_by = p_user and accepted_at is null and revoked_at is null;
    update workspace_invitations set email = null where accepted_by = p_user and email is not null;

    -- Memberships take board access, assignments, watching and notifications along.
    delete from workspace_members where user_id = p_user;

    -- The activity history repeats a name in some entries ("assigned Ann").
    update activities set data = jsonb_set(data, '{name}', '"Former member"')
        where data ->> 'user_id' = p_user::text and data ? 'name';

    -- The log keeps what happened, not on which device.
    update security_events set device = null where user_id = p_user or actor_id = p_user;

    update instance_state s set admin_user_id = (
        select u.id from users u where u.is_instance_admin and u.deleted_at is null and u.id <> p_user
        order by u.created_at, u.id limit 1)
    where s.id and s.admin_user_id = p_user;

    update users set
        email = 'deleted-' || p_user || '@account.invalid',
        display_name = 'Former member',
        -- Not a hash: no password can ever match it.
        password_hash = '!',
        is_instance_admin = false,
        locale = 'en',
        avatar_color = null, avatar_initials = null, format_locale = null, time_zone = null,
        password_changed_at = null, deleted_at = now(), updated_at = now()
    where id = p_user;
    return mine;
end
$$;

do $$
declare
    f text;
begin
    foreach f in array array[
        'tc_prune_security_events()', 'tc_removed_files(integer)', 'tc_forget_removed_files(uuid[])', 'tc_attachment_files()',
        'tc_retention_due()', 'tc_retention_begin(uuid)', 'tc_retention_step(uuid, integer)',
        'tc_retention_end(uuid, text, boolean)', 'tc_retention_overview()', 'tc_delete_account(uuid, uuid[])']
    loop
        execute format('revoke all on function %s from public', f);
        execute format('grant execute on function %s to tc_app', f);
    end loop;
end
$$;
revoke all on function tc_note_removed_file() from public;
