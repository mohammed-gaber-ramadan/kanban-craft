-- Kanban Craft v0.3.0 Alpha: custom fields, templates, more board views,
-- extensions, workspace themes and the automation engine.
-- Forward-only. Adds columns (empty or with defaults), tables, functions and
-- triggers; changes no existing data.

-- ---------------------------------------------------------------------------
-- Cards and lists: location (map view), estimate (time tracking), repetition
-- (repeating tasks) and work-in-progress limits. All empty for existing rows.
-- ---------------------------------------------------------------------------
alter table cards
    add column location_name text check (char_length(location_name) <= 200),
    add column location_lat double precision check (location_lat between -90 and 90),
    add column location_lng double precision check (location_lng between -180 and 180),
    add column estimate_minutes integer check (estimate_minutes between 0 and 1000000),
    add column recurrence jsonb,
    add constraint cards_location_pair check ((location_lat is null) = (location_lng is null));
alter table lists
    add column wip_limit integer check (wip_limit between 1 and 999);

-- ---------------------------------------------------------------------------
-- Custom fields: board-level definitions and per-card values.
-- ---------------------------------------------------------------------------
create table custom_fields (
    id            uuid primary key,
    workspace_id  uuid not null,
    board_id      uuid not null,
    name          text not null check (char_length(name) between 1 and 60),
    kind          text not null check (kind in ('text', 'long_text', 'number', 'date', 'checkbox', 'dropdown', 'link')),
    -- Dropdown options: [{"id": "...", "label": "...", "color": "..."}].
    options       jsonb not null default '[]',
    default_value jsonb,
    show_on_card  boolean not null default true,
    position      text not null,
    created_by    uuid references users (id),
    created_at    timestamptz not null default now(),
    updated_at    timestamptz not null default now(),
    constraint custom_fields_board_fk foreign key (workspace_id, board_id)
        references boards (workspace_id, id) on delete cascade on update cascade,
    constraint custom_fields_board_id_unique unique (board_id, id),
    constraint custom_fields_name_unique unique (board_id, name)
);

create table card_field_values (
    card_id      uuid not null references cards (id) on delete cascade,
    field_id     uuid not null,
    board_id     uuid not null,
    workspace_id uuid not null,
    value        jsonb not null,
    updated_at   timestamptz not null default now(),
    primary key (card_id, field_id),
    constraint card_field_values_field_fk foreign key (board_id, field_id)
        references custom_fields (board_id, id) on delete cascade on update cascade
);
create index card_field_values_field_idx on card_field_values (field_id);

-- New cards start with the board's default field values.
create function tc_apply_field_defaults() returns trigger
language plpgsql
as $$
begin
    insert into card_field_values (card_id, field_id, board_id, workspace_id, value)
    select new.id, f.id, f.board_id, f.workspace_id, f.default_value
    from custom_fields f
    where f.board_id = new.board_id and f.default_value is not null
    on conflict do nothing;
    return new;
end
$$;
create trigger cards_field_defaults after insert on cards
    for each row execute function tc_apply_field_defaults();

-- Fields belong to a board: a card (or list) moved to another board leaves the
-- old board's values behind.
create function tc_drop_foreign_field_values() returns trigger
language plpgsql
as $$
begin
    delete from card_field_values where card_id = new.id and board_id <> new.board_id;
    return new;
end
$$;
create trigger cards_field_board_change after update of board_id on cards
    for each row when (old.board_id is distinct from new.board_id)
    execute function tc_drop_foreign_field_values();

-- Searchable text of a card's custom field values (text, long text, links and
-- the label of the chosen dropdown option).
create function tc_card_field_text(p_card uuid) returns text
language sql stable
as $$
    select coalesce(string_agg(
        case when f.kind = 'dropdown'
             then (select o->>'label' from jsonb_array_elements(f.options) o where o->>'id' = v.value #>> '{}' limit 1)
             else v.value #>> '{}' end, ' '), '')
    from card_field_values v join custom_fields f on f.id = v.field_id
    where v.card_id = p_card and f.kind in ('text', 'long_text', 'link', 'dropdown', 'number')
$$;

-- ---------------------------------------------------------------------------
-- Templates: card and board templates, personal or shared with the workspace.
-- (Starter templates ship with the program and are not stored.)
-- ---------------------------------------------------------------------------
create table templates (
    id           uuid primary key,
    workspace_id uuid not null references workspaces (id) on delete cascade,
    owner_id     uuid not null references users (id) on delete cascade,
    kind         text not null check (kind in ('card', 'board')),
    scope        text not null check (scope in ('personal', 'workspace')),
    category     text not null default 'general' check (char_length(category) between 1 and 40),
    name         text not null check (char_length(name) between 1 and 100),
    description  text not null default '' check (char_length(description) <= 1000),
    payload      jsonb not null,
    created_at   timestamptz not null default now(),
    updated_at   timestamptz not null default now()
);
create index templates_workspace_idx on templates (workspace_id, kind);

-- ---------------------------------------------------------------------------
-- Extensions: built-in, versioned features turned on per board; owners and
-- admins may block one for the whole workspace.
-- ---------------------------------------------------------------------------
create table board_extensions (
    workspace_id uuid not null,
    board_id     uuid not null,
    extension_id text not null check (extension_id ~ '^[a-z][a-z0-9-]{1,40}$'),
    enabled      boolean not null default true,
    settings     jsonb not null default '{}',
    updated_by   uuid references users (id),
    updated_at   timestamptz not null default now(),
    primary key (board_id, extension_id),
    constraint board_extensions_board_fk foreign key (workspace_id, board_id)
        references boards (workspace_id, id) on delete cascade on update cascade
);

create table workspace_extensions (
    workspace_id uuid not null references workspaces (id) on delete cascade,
    extension_id text not null check (extension_id ~ '^[a-z][a-z0-9-]{1,40}$'),
    allowed      boolean not null default true,
    updated_by   uuid references users (id),
    updated_at   timestamptz not null default now(),
    primary key (workspace_id, extension_id)
);

create table card_votes (
    card_id      uuid not null references cards (id) on delete cascade,
    user_id      uuid not null references users (id) on delete cascade,
    workspace_id uuid not null,
    created_at   timestamptz not null default now(),
    primary key (card_id, user_id)
);

create table time_entries (
    id           uuid primary key,
    card_id      uuid not null references cards (id) on delete cascade,
    workspace_id uuid not null,
    user_id      uuid references users (id) on delete set null,
    minutes      integer not null check (minutes between 1 and 100000),
    note         text not null default '' check (char_length(note) <= 200),
    spent_on     date not null default current_date,
    created_at   timestamptz not null default now()
);
create index time_entries_card_idx on time_entries (card_id);

create table card_dependencies (
    card_id      uuid not null references cards (id) on delete cascade,
    blocker_id   uuid not null references cards (id) on delete cascade,
    workspace_id uuid not null,
    created_by   uuid references users (id),
    created_at   timestamptz not null default now(),
    primary key (card_id, blocker_id),
    check (card_id <> blocker_id)
);
create index card_dependencies_blocker_idx on card_dependencies (blocker_id);

-- ---------------------------------------------------------------------------
-- Workspace themes (owners and admins; checked by the application) and logos.
-- ---------------------------------------------------------------------------
alter table workspaces add column theme jsonb not null default '{}';

create table workspace_logos (
    workspace_id uuid primary key references workspaces (id) on delete cascade,
    content_type text not null check (content_type in ('image/png', 'image/jpeg', 'image/webp', 'image/gif')),
    data         bytea not null check (octet_length(data) <= 262144),
    updated_at   timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Automation: rules, schedules, due-date automations and buttons; their run
-- history; and a durable job queue worked by the server's scheduler.
-- ---------------------------------------------------------------------------
create table automations (
    id           uuid primary key,
    workspace_id uuid not null,
    board_id     uuid not null,
    name         text not null check (char_length(name) between 1 and 100),
    kind         text not null check (kind in ('rule', 'scheduled', 'due_date', 'card_button', 'board_button')),
    enabled      boolean not null default true,
    trigger      jsonb not null default '{}',
    conditions   jsonb not null default '{"op": "and", "items": []}',
    actions      jsonb not null default '[]',
    -- Activity kinds a rule listens to (derived from its trigger when saved).
    events       text[] not null default '{}',
    schedule     jsonb,
    next_run_at  timestamptz,
    last_run_at  timestamptz,
    created_by   uuid not null references users (id),
    updated_by   uuid references users (id),
    created_at   timestamptz not null default now(),
    updated_at   timestamptz not null default now(),
    version      integer not null default 1,
    constraint automations_board_fk foreign key (workspace_id, board_id)
        references boards (workspace_id, id) on delete cascade on update cascade
);
create index automations_board_idx on automations (board_id) where enabled;
create index automations_next_run_idx on automations (next_run_at) where enabled and kind = 'scheduled';

create table automation_runs (
    id            uuid primary key,
    workspace_id  uuid not null,
    board_id      uuid not null,
    automation_id uuid not null references automations (id) on delete cascade,
    status        text not null check (status in ('success', 'failed', 'skipped', 'missed', 'test')),
    reason        text not null,
    card_id       uuid,
    run_by        uuid references users (id) on delete set null,
    message       text not null default '',
    details       jsonb not null default '{}',
    started_at    timestamptz not null default now(),
    finished_at   timestamptz not null default now()
);
create index automation_runs_board_idx on automation_runs (board_id, started_at desc);
create index automation_runs_automation_idx on automation_runs (automation_id, started_at desc);

create table jobs (
    id           uuid primary key default gen_random_uuid(),
    workspace_id uuid not null,
    kind         text not null check (kind in ('automation', 'repeat')),
    payload      jsonb not null,
    dedupe_key   text not null unique,
    status       text not null default 'pending' check (status in ('pending', 'running', 'done', 'failed')),
    run_at       timestamptz not null default now(),
    attempts     integer not null default 0,
    max_attempts integer not null default 3,
    locked_at    timestamptz,
    locked_by    text,
    last_error   text,
    created_at   timestamptz not null default now(),
    finished_at  timestamptz
);
create index jobs_pending_idx on jobs (run_at) where status = 'pending';

-- Which automation (and how deep in a chain of automations) wrote an activity.
-- Set per transaction by the automation engine; empty for people's own changes.
alter table activities
    add column automation_id uuid default nullif(current_setting('tc.automation_id', true), '')::uuid;

-- ---------------------------------------------------------------------------
-- Next run of a schedule, in its own time zone (daylight saving included).
-- {"freq": "daily" | "weekdays" | "weekly" | "monthly", "time": "HH:MM",
--  "weekdays": [1..7], "day": 1..31, "tz": "Europe/Berlin"}
-- ---------------------------------------------------------------------------
create function tc_next_run(p_schedule jsonb, p_after timestamptz) returns timestamptz
language plpgsql stable
as $$
declare
    tz       text := coalesce(nullif(p_schedule->>'tz', ''), 'UTC');
    freq     text := coalesce(p_schedule->>'freq', 'daily');
    at_time  time := coalesce(nullif(p_schedule->>'time', '')::time, '09:00');
    dows     int[] := coalesce(array(select jsonb_array_elements_text(coalesce(p_schedule->'weekdays', '[]'))::int), '{}');
    dom      int := coalesce((p_schedule->>'day')::int, 1);
    first    date := (p_after at time zone tz)::date;
    d        date;
    last_dom int;
    cand     timestamptz;
begin
    for i in 0..400 loop
        d := first + i;
        last_dom := extract(day from (date_trunc('month', d) + interval '1 month - 1 day'))::int;
        if freq = 'daily'
           or (freq = 'weekdays' and extract(isodow from d)::int between 1 and 5)
           or (freq = 'weekly' and extract(isodow from d)::int = any(dows))
           or (freq = 'monthly' and extract(day from d)::int = least(dom, last_dom))
        then
            cand := (d + at_time) at time zone tz;
            if cand > p_after then
                return cand;
            end if;
        end if;
    end loop;
    return null;
end
$$;

-- Every change recorded on a board wakes up the rules listening to it (one job
-- per rule, never twice for the same change). Chains of automations are
-- counted; the engine stops a chain that goes too deep.
create function tc_enqueue_rules() returns trigger
language plpgsql
as $$
declare
    depth int := coalesce(nullif(current_setting('tc.automation_depth', true), '')::int, 0);
begin
    insert into jobs (workspace_id, kind, payload, dedupe_key)
    select a.workspace_id, 'automation',
           jsonb_build_object('automation_id', a.id, 'run_as', a.created_by, 'reason', 'event',
                              'activity_id', new.id, 'card_id', new.card_id, 'depth', depth),
           'evt:' || a.id || ':' || new.id
    from automations a
    where a.board_id = new.board_id and a.enabled and a.kind = 'rule' and new.kind = any(a.events)
      and a.id is distinct from new.automation_id
    on conflict (dedupe_key) do nothing;

    -- Repeating cards: completing one schedules its next occurrence.
    if new.kind = 'card_completed' and new.card_id is not null
       and exists (select 1 from cards c where c.id = new.card_id and c.recurrence is not null) then
        insert into jobs (workspace_id, kind, payload, dedupe_key)
        values (new.workspace_id, 'repeat',
                jsonb_build_object('card_id', new.card_id, 'board_id', new.board_id, 'run_as', new.actor_id, 'depth', depth),
                'repeat:' || new.id)
        on conflict (dedupe_key) do nothing;
    end if;
    return new;
end
$$;
create trigger activities_enqueue_rules after insert on activities
    for each row execute function tc_enqueue_rules();

-- Scheduler functions. They run with the schema owner's rights so the server's
-- single scheduler can see work across workspaces; each one is fixed SQL that
-- returns only ids, and the work itself always runs inside the workspace and
-- user context of the automation (row-level security applies there).
create function tc_automations_due(p_now timestamptz)
returns table (id uuid, workspace_id uuid, created_by uuid, kind text)
language sql stable security definer set search_path = public
as $$
    select a.id, a.workspace_id, a.created_by, a.kind from automations a
    where a.enabled and (
        (a.kind = 'scheduled' and a.next_run_at is not null and a.next_run_at <= p_now)
        or a.kind = 'due_date')
    order by a.next_run_at nulls last, a.id
    limit 500
$$;

create function tc_claim_jobs(p_worker text, p_limit int)
returns table (id uuid, workspace_id uuid, kind text, payload jsonb, attempts int, max_attempts int)
language plpgsql security definer set search_path = public
as $$
begin
    -- Jobs left running by a stopped server are picked up again.
    update jobs set status = 'pending', locked_at = null, locked_by = null
    where status = 'running' and locked_at < now() - interval '10 minutes';
    return query
    update jobs j set status = 'running', locked_at = now(), locked_by = p_worker, attempts = j.attempts + 1
    where j.id in (
        select x.id from jobs x
        where x.status = 'pending' and x.run_at <= now()
        order by x.run_at, x.id
        for update skip locked
        limit greatest(1, least(p_limit, 100))
    )
    returning j.id, j.workspace_id, j.kind, j.payload, j.attempts, j.max_attempts;
end
$$;

create function tc_finish_job(p_id uuid, p_status text, p_error text, p_retry_at timestamptz)
returns void
language sql security definer set search_path = public
as $$
    update jobs set
        status = case when p_status = 'retry' then 'pending' else p_status end,
        run_at = coalesce(p_retry_at, run_at),
        last_error = left(p_error, 500),
        locked_at = null, locked_by = null,
        finished_at = case when p_status in ('done', 'failed') then now() end
    where id = p_id and status = 'running'
$$;

-- An automation whose author lost access is switched off and the reason
-- recorded (the author can no longer write in that workspace).
create function tc_automation_disable(p_id uuid, p_reason text, p_message text)
returns void
language sql security definer set search_path = public
as $$
    update automations set enabled = false, updated_at = now() where id = p_id;
    insert into automation_runs (id, workspace_id, board_id, automation_id, status, reason, message)
    select gen_random_uuid(), a.workspace_id, a.board_id, a.id, 'failed', p_reason, left(p_message, 500)
    from automations a where a.id = p_id;
$$;

-- Old finished jobs are removed after a week (housekeeping).
create function tc_prune_jobs() returns bigint
language sql security definer set search_path = public
as $$
    with d as (delete from jobs where status in ('done', 'failed') and finished_at < now() - interval '7 days' returning 1)
    select count(*) from d
$$;

revoke all on function tc_automations_due(timestamptz) from public;
revoke all on function tc_claim_jobs(text, int) from public;
revoke all on function tc_finish_job(uuid, text, text, timestamptz) from public;
revoke all on function tc_automation_disable(uuid, text, text) from public;
revoke all on function tc_prune_jobs() from public;
grant execute on function tc_automations_due(timestamptz) to tc_app;
grant execute on function tc_claim_jobs(text, int) to tc_app;
grant execute on function tc_finish_job(uuid, text, text, timestamptz) to tc_app;
grant execute on function tc_automation_disable(uuid, text, text) to tc_app;
grant execute on function tc_prune_jobs() to tc_app;

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------
alter table custom_fields enable row level security;
alter table custom_fields force row level security;
create policy custom_fields_select on custom_fields for select
    using (workspace_id = tc_current_workspace() and exists (select 1 from boards b where b.id = custom_fields.board_id));
create policy custom_fields_insert on custom_fields for insert
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_edit_board(board_id));
create policy custom_fields_update on custom_fields for update
    using (workspace_id = tc_current_workspace() and tc_can_edit_board(board_id))
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_edit_board(board_id));
create policy custom_fields_delete on custom_fields for delete
    using (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_edit_board(board_id));
grant select, insert, update, delete on custom_fields to tc_app;

alter table card_field_values enable row level security;
alter table card_field_values force row level security;
create policy card_field_values_select on card_field_values for select
    using (workspace_id = tc_current_workspace() and exists (select 1 from cards c where c.id = card_field_values.card_id));
create policy card_field_values_insert on card_field_values for insert
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_edit_card(card_id));
create policy card_field_values_update on card_field_values for update
    using (workspace_id = tc_current_workspace() and tc_can_edit_card(card_id))
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_edit_card(card_id));
create policy card_field_values_delete on card_field_values for delete
    using (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_edit_card(card_id));
grant select, insert, update, delete on card_field_values to tc_app;

-- Personal templates are visible only to their owner; workspace templates to
-- every member. Owners change their own; owners and admins also change shared ones.
alter table templates enable row level security;
alter table templates force row level security;
create policy templates_select on templates for select
    using (workspace_id = tc_current_workspace() and (scope = 'workspace' or owner_id = tc_current_user()));
create policy templates_insert on templates for insert
    with check (workspace_id = tc_current_workspace() and owner_id = tc_current_user() and tc_workspace_writable()
                and tc_current_role() in ('owner', 'admin', 'member'));
create policy templates_update on templates for update
    using (workspace_id = tc_current_workspace()
           and (owner_id = tc_current_user() or (scope = 'workspace' and tc_current_role() in ('owner', 'admin'))))
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable()
                and (owner_id = tc_current_user() or (scope = 'workspace' and tc_current_role() in ('owner', 'admin'))));
create policy templates_delete on templates for delete
    using (workspace_id = tc_current_workspace() and tc_workspace_writable()
           and (owner_id = tc_current_user() or (scope = 'workspace' and tc_current_role() in ('owner', 'admin'))));
grant select, insert, update, delete on templates to tc_app;

alter table board_extensions enable row level security;
alter table board_extensions force row level security;
create policy board_extensions_select on board_extensions for select
    using (workspace_id = tc_current_workspace() and exists (select 1 from boards b where b.id = board_extensions.board_id));
create policy board_extensions_insert on board_extensions for insert
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_manage_board(board_id));
create policy board_extensions_update on board_extensions for update
    using (workspace_id = tc_current_workspace() and tc_can_manage_board(board_id))
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_manage_board(board_id));
grant select, insert, update on board_extensions to tc_app;

alter table workspace_extensions enable row level security;
alter table workspace_extensions force row level security;
create policy workspace_extensions_select on workspace_extensions for select
    using (workspace_id = tc_current_workspace());
create policy workspace_extensions_insert on workspace_extensions for insert
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_current_role() in ('owner', 'admin'));
create policy workspace_extensions_update on workspace_extensions for update
    using (workspace_id = tc_current_workspace() and tc_current_role() in ('owner', 'admin'))
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_current_role() in ('owner', 'admin'));
grant select, insert, update on workspace_extensions to tc_app;

-- Votes: anyone who can see the card sees the votes; people vote as themselves
-- on cards they may edit.
alter table card_votes enable row level security;
alter table card_votes force row level security;
create policy card_votes_select on card_votes for select
    using (workspace_id = tc_current_workspace() and exists (select 1 from cards c where c.id = card_votes.card_id));
create policy card_votes_insert on card_votes for insert
    with check (workspace_id = tc_current_workspace() and user_id = tc_current_user() and tc_workspace_writable()
                and tc_can_edit_card(card_id));
create policy card_votes_delete on card_votes for delete
    using (workspace_id = tc_current_workspace() and user_id = tc_current_user());
grant select, insert, delete on card_votes to tc_app;

alter table time_entries enable row level security;
alter table time_entries force row level security;
create policy time_entries_select on time_entries for select
    using (workspace_id = tc_current_workspace() and exists (select 1 from cards c where c.id = time_entries.card_id));
create policy time_entries_insert on time_entries for insert
    with check (workspace_id = tc_current_workspace() and user_id = tc_current_user() and tc_workspace_writable()
                and tc_can_edit_card(card_id));
create policy time_entries_delete on time_entries for delete
    using (workspace_id = tc_current_workspace() and tc_workspace_writable()
           and (user_id = tc_current_user() or coalesce(tc_can_manage_board(tc_card_board(card_id)), false)));
grant select, insert, delete on time_entries to tc_app;

alter table card_dependencies enable row level security;
alter table card_dependencies force row level security;
create policy card_dependencies_select on card_dependencies for select
    using (workspace_id = tc_current_workspace()
           and exists (select 1 from cards c where c.id = card_dependencies.card_id)
           and exists (select 1 from cards c where c.id = card_dependencies.blocker_id));
create policy card_dependencies_insert on card_dependencies for insert
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_edit_card(card_id)
                and exists (select 1 from cards c where c.id = card_dependencies.blocker_id));
create policy card_dependencies_delete on card_dependencies for delete
    using (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_edit_card(card_id));
grant select, insert, delete on card_dependencies to tc_app;

alter table workspace_logos enable row level security;
alter table workspace_logos force row level security;
create policy workspace_logos_select on workspace_logos for select
    using (workspace_id = tc_current_workspace()
           or exists (select 1 from workspace_members m where m.workspace_id = workspace_logos.workspace_id and m.user_id = tc_current_user()));
create policy workspace_logos_insert on workspace_logos for insert
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_current_role() in ('owner', 'admin'));
create policy workspace_logos_update on workspace_logos for update
    using (workspace_id = tc_current_workspace() and tc_current_role() in ('owner', 'admin'))
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_current_role() in ('owner', 'admin'));
create policy workspace_logos_delete on workspace_logos for delete
    using (workspace_id = tc_current_workspace() and tc_current_role() in ('owner', 'admin'));
grant select, insert, update, delete on workspace_logos to tc_app;

-- Automations: everyone who can see the board sees its automations and their
-- history; people who may edit the board manage them. Row-level security is
-- enabled but not forced on the three automation tables, so only the fixed
-- scheduler functions above (owned by the schema owner) see across workspaces;
-- the application role is always limited by these policies.
alter table automations enable row level security;
create policy automations_select on automations for select
    using (workspace_id = tc_current_workspace() and exists (select 1 from boards b where b.id = automations.board_id));
create policy automations_insert on automations for insert
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_edit_board(board_id)
                and created_by = tc_current_user());
create policy automations_update on automations for update
    using (workspace_id = tc_current_workspace() and tc_can_edit_board(board_id))
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_edit_board(board_id));
create policy automations_delete on automations for delete
    using (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_edit_board(board_id));
grant select, insert, update, delete on automations to tc_app;

alter table automation_runs enable row level security;
create policy automation_runs_select on automation_runs for select
    using (workspace_id = tc_current_workspace() and exists (select 1 from boards b where b.id = automation_runs.board_id));
create policy automation_runs_insert on automation_runs for insert
    with check (workspace_id = tc_current_workspace() and tc_can_edit_board(board_id));
grant select, insert on automation_runs to tc_app;

-- Jobs are written inside a workspace context (by the triggers above and the
-- scheduler) and read only through the scheduler functions.
alter table jobs enable row level security;
-- (Reading is needed by INSERT ... ON CONFLICT; it is limited to the workspace.)
create policy jobs_select on jobs for select
    using (workspace_id = tc_current_workspace());
create policy jobs_insert on jobs for insert
    with check (workspace_id = tc_current_workspace());
grant select, insert on jobs to tc_app;
