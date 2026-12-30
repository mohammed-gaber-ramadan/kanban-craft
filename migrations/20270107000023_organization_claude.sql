-- v0.6.0 Alpha, Part 2: Claude for the Project Agent, paid for by the
-- organization and set up by the administrator of the installation. ADR-0042.
-- Forward-only; nothing is configured or switched on by this.

-- Whether the signed-in person administers this installation.
create function tc_is_instance_admin() returns boolean
language sql stable security definer
set search_path = public, pg_temp set application_name = 'tc_system' as $$
    select exists (select 1 from users u
                   where u.id = tc_current_user() and u.is_instance_admin and u.deleted_at is null)
$$;
revoke all on function tc_is_instance_admin() from public;
grant execute on function tc_is_instance_admin() to tc_app;

-- One row for each provider the installation can pay for. The key itself isn't
-- in here: `credential` only names the sealed file in the data folder, so a
-- dump, a backup or a copy of this database has nothing to call a provider with.
create table ai_system_provider (
    provider              text primary key check (provider in ('claude_api')),
    enabled               boolean not null default false,
    -- Preselected in the Project Agent of the allowed workspaces.
    is_default            boolean not null default false,
    model                 text not null check (char_length(model) between 1 and 100),
    credential            uuid,
    -- The end of the key, to recognise it in the provider's list.
    key_hint              text check (char_length(key_hint) between 1 and 8),
    key_set_at            timestamptz,
    verified_at           timestamptz,
    -- Millionths of a US dollar in a calendar month (UTC), by our own estimate.
    monthly_budget        bigint not null check (monthly_budget between 0 and 1000000000),
    requests_per_day      integer not null check (requests_per_day between 1 and 10000),
    user_requests_per_day integer not null check (user_requests_per_day between 1 and 1000),
    concurrent            integer not null check (concurrent between 1 and 20),
    max_input_chars       integer not null check (max_input_chars between 20000 and 200000),
    max_output_tokens     integer not null check (max_output_tokens between 500 and 8000),
    -- Changed by every save, so that two pages can't overwrite each other.
    revision              integer not null default 1,
    updated_at            timestamptz not null default now(),
    check ((credential is null) = (key_set_at is null)),
    check (credential is not null or not enabled)
);
insert into ai_system_provider (provider, model, monthly_budget, requests_per_day,
                                user_requests_per_day, concurrent, max_input_chars, max_output_tokens)
values ('claude_api', 'claude-haiku-5-5', 5000000, 100, 25, 2, 60000, 3000);

alter table ai_system_provider enable row level security;
alter table ai_system_provider force row level security;
create policy read_settings on ai_system_provider for select to tc_app using (true);
-- Whatever the server's code does, only an administrator's request changes it.
create policy admin_changes on ai_system_provider for update to tc_app
    using (tc_is_instance_admin()) with check (tc_is_instance_admin());
create policy tc_system on ai_system_provider to tc_owner
    using (tc_system_is_running()) with check (tc_system_is_running());
grant select, update on ai_system_provider to tc_app;

create table ai_system_workspaces (
    provider     text not null references ai_system_provider (provider),
    workspace_id uuid not null references workspaces (id) on delete cascade,
    primary key (provider, workspace_id)
);
create index ai_system_workspaces_workspace_idx on ai_system_workspaces (workspace_id);
alter table ai_system_workspaces enable row level security;
alter table ai_system_workspaces force row level security;
create policy read_settings on ai_system_workspaces for select to tc_app using (true);
create policy admin_adds on ai_system_workspaces for insert to tc_app with check (tc_is_instance_admin());
create policy admin_removes on ai_system_workspaces for delete to tc_app using (tc_is_instance_admin());
create policy tc_system on ai_system_workspaces to tc_owner
    using (tc_system_is_running()) with check (tc_system_is_running());
grant select, insert, delete on ai_system_workspaces to tc_app;

-- What was used: numbers only, never a word of a question, a board or an answer.
-- A row is written before anything is sent, with the most the call can cost, and
-- corrected afterwards. If the server stops in between, the highest cost stays.
create table ai_usage (
    id            uuid primary key,
    provider      text not null,
    model         text not null,
    -- What the page called this question; never answered twice.
    request_id    uuid not null,
    user_id       uuid references users (id) on delete set null,
    -- Kept without its name when the workspace or board is gone: it was spent.
    workspace_id  uuid references workspaces (id) on delete set null,
    board_id      uuid references boards (id) on delete set null,
    kind          text not null check (kind in ('brief', 'attention', 'question', 'test')),
    outcome       text not null default 'running' check (outcome ~ '^[a-z_]{2,60}$'),
    input_tokens  bigint not null default 0 check (input_tokens >= 0),
    output_tokens bigint not null default 0 check (output_tokens >= 0),
    -- Millionths of a US dollar, by the prices this version knows.
    cost          bigint not null check (cost >= 0),
    -- False while it is the most it can have cost, not what was reported.
    exact         boolean not null default false,
    at            timestamptz not null default now(),
    ended_at      timestamptz,
    check ((outcome = 'running') = (ended_at is null)),
    unique (user_id, request_id)
);
create index ai_usage_at_idx on ai_usage (at);
create index ai_usage_user_idx on ai_usage (user_id, at);
create index ai_usage_workspace_idx on ai_usage (workspace_id);
create index ai_usage_board_idx on ai_usage (board_id);

alter table ai_usage enable row level security;
alter table ai_usage force row level security;
-- Somebody's own use, and nobody else's: not even that there was any.
create policy own_rows on ai_usage for select to tc_app using (user_id = tc_current_user());
create policy tc_system on ai_usage to tc_owner
    using (tc_system_is_running()) with check (tc_system_is_running());
grant select on ai_usage to tc_app;

-- Takes the place for one call, or says why there is none. The lock on the
-- settings makes requests that come at the same time take their turn here, so
-- none of them counts with numbers another one is about to change.
create function tc_reserve_ai_call(
    p_id uuid, p_request uuid, p_credential uuid, p_workspace uuid, p_board uuid,
    p_kind text, p_model text, p_cost bigint
) returns text
language plpgsql security definer
set search_path = public, pg_temp set application_name = 'tc_system' as $$
declare
    s     ai_system_provider;
    me    uuid := tc_current_user();
    day   timestamptz := date_trunc('day', now() at time zone 'UTC') at time zone 'UTC';
    month timestamptz := date_trunc('month', now() at time zone 'UTC') at time zone 'UTC';
begin
    select * into s from ai_system_provider where provider = 'claude_api' for update;
    if s.credential is null or s.credential is distinct from p_credential or s.model <> p_model then
        return 'org_ai_off';
    end if;
    if p_kind = 'test' then
        if not tc_is_instance_admin() then
            return 'org_ai_off';
        end if;
    elsif not s.enabled
       or not exists (select 1 from ai_system_workspaces w
                      where w.provider = s.provider and w.workspace_id = p_workspace)
       or not exists (select 1 from workspace_members m
                      where m.workspace_id = p_workspace and m.user_id = me) then
        return 'org_ai_off';
    end if;
    if exists (select 1 from ai_usage where user_id = me and request_id = p_request) then
        return 'already_sent';
    end if;
    -- A server that stopped in the middle doesn't hold a place for ever.
    if (select count(*) from ai_usage
        where outcome = 'running' and at > now() - interval '10 minutes') >= s.concurrent then
        return 'org_ai_busy';
    end if;
    if (select count(*) from ai_usage where user_id = me and at >= day) >= s.user_requests_per_day then
        return 'org_ai_user_limit';
    end if;
    if (select count(*) from ai_usage where at >= day) >= s.requests_per_day then
        return 'org_ai_day_limit';
    end if;
    if (select coalesce(sum(cost), 0) from ai_usage where at >= month) + p_cost > s.monthly_budget then
        return 'org_ai_budget';
    end if;
    insert into ai_usage (id, provider, model, request_id, user_id, workspace_id, board_id, kind, cost, at)
    values (p_id, s.provider, s.model, p_request, me, p_workspace, p_board, p_kind, p_cost, clock_timestamp());
    return 'ok';
end
$$;

-- What the call really used. Once, and only by whoever made it.
create function tc_settle_ai_call(
    p_id uuid, p_outcome text, p_input bigint, p_output bigint, p_cost bigint, p_exact boolean
) returns boolean
language plpgsql security definer
set search_path = public, pg_temp set application_name = 'tc_system' as $$
begin
    update ai_usage set outcome = p_outcome, input_tokens = p_input, output_tokens = p_output,
                        cost = p_cost, exact = p_exact, ended_at = clock_timestamp()
    where id = p_id and user_id = tc_current_user() and outcome = 'running';
    if not found then
        return false;
    end if;
    if p_outcome = 'done' then
        update ai_system_provider p set verified_at = now()
        from ai_usage u where u.id = p_id and p.provider = u.provider and p.key_set_at < u.at;
    end if;
    return true;
end
$$;

-- This month's use for the administrator, added up; never single questions.
create function tc_ai_usage_summary()
returns table (dimension text, key text, name text, requests bigint, input_tokens bigint,
               output_tokens bigint, cost bigint, unconfirmed bigint)
language plpgsql security definer
set search_path = public, pg_temp set application_name = 'tc_system' as $$
#variable_conflict use_column
declare
    month timestamptz := date_trunc('month', now() at time zone 'UTC') at time zone 'UTC';
    day   timestamptz := date_trunc('day', now() at time zone 'UTC') at time zone 'UTC';
begin
    if not tc_is_instance_admin() then
        return;
    end if;
    return query
    with u as (select * from ai_usage x where x.at >= month),
    parts as (
        select 'month' as d, null::text as k, null::text as n, u.* from u
        union all
        select 'today', null, null, u.* from u where u.at >= day
        union all
        select 'workspace', u.workspace_id::text,
               -- As in the security log: names only of workspaces they are in.
               (select w.name from workspaces w join workspace_members m on m.workspace_id = w.id
                where w.id = u.workspace_id and m.user_id = tc_current_user()), u.*
        from u where u.kind <> 'test'
        union all
        select 'user', u.user_id::text, (select p.display_name from users p where p.id = u.user_id), u.* from u
        union all
        select 'model', u.model, null, u.* from u
    )
    select p.d, p.k, p.n, count(*), sum(p.input_tokens)::bigint, sum(p.output_tokens)::bigint,
           sum(p.cost)::bigint, count(*) filter (where not p.exact)
    from parts p group by p.d, p.k, p.n order by p.d, sum(p.cost) desc, p.k;
end
$$;

-- The latest call that failed for a reason only the administrator can change,
-- unless a later one worked.
create function tc_ai_last_problem() returns table (code text, happened_at timestamptz)
language plpgsql security definer
set search_path = public, pg_temp set application_name = 'tc_system' as $$
begin
    if not tc_is_instance_admin() then
        return;
    end if;
    return query
    select x.outcome, x.at from (
        select u.outcome, u.at from ai_usage u
        where (u.outcome like 'org\_%' or u.outcome = 'done')
          and u.at > (select p.key_set_at from ai_system_provider p where p.provider = u.provider)
        order by u.at desc limit 1) x
    where x.outcome <> 'done';
end
$$;

-- Which workspaces there are to choose from. Names only of one's own; for the
-- others the number of members and the id, which their members can tell.
create function tc_ai_workspace_choices()
returns table (id uuid, name text, members bigint, allowed boolean)
language plpgsql security definer
set search_path = public, pg_temp set application_name = 'tc_system' as $$
#variable_conflict use_column
begin
    if not tc_is_instance_admin() then
        return;
    end if;
    return query
    select w.id,
           case when exists (select 1 from workspace_members m
                             where m.workspace_id = w.id and m.user_id = tc_current_user()) then w.name end,
           (select count(*) from workspace_members m where m.workspace_id = w.id),
           exists (select 1 from ai_system_workspaces a where a.workspace_id = w.id)
    from workspaces w order by 2 nulls last, w.created_at, w.id;
end
$$;

-- Numbers don't have to be kept for ever either.
create function tc_prune_ai_usage() returns bigint
language sql security definer
set search_path = public, pg_temp set application_name = 'tc_system' as $$
    with d as (delete from ai_usage where at < now() - interval '400 days' returning 1)
    select count(*) from d
$$;

-- After a backup was put back nobody's connection goes on, and the organization
-- isn't connected to a provider by a copy of its database either.
create or replace function tc_end_ai_connections() returns bigint
language plpgsql security definer
set search_path = public, pg_temp set application_name = 'tc_system' as $$
declare
    n bigint;
begin
    update ai_connections set state = 'ended', sealed = null, ended_at = now() where state = 'connected';
    get diagnostics n = row_count;
    update ai_system_provider
    set enabled = false, is_default = false, credential = null, key_hint = null, key_set_at = null,
        verified_at = null, revision = revision + 1, updated_at = now();
    return n;
end
$$;

revoke all on function tc_reserve_ai_call(uuid, uuid, uuid, uuid, uuid, text, text, bigint) from public;
revoke all on function tc_settle_ai_call(uuid, text, bigint, bigint, bigint, boolean) from public;
revoke all on function tc_ai_usage_summary() from public;
revoke all on function tc_ai_last_problem() from public;
revoke all on function tc_ai_workspace_choices() from public;
revoke all on function tc_prune_ai_usage() from public;
grant execute on function tc_reserve_ai_call(uuid, uuid, uuid, uuid, uuid, text, text, bigint) to tc_app;
grant execute on function tc_settle_ai_call(uuid, text, bigint, bigint, bigint, boolean) to tc_app;
grant execute on function tc_ai_usage_summary() to tc_app;
grant execute on function tc_ai_last_problem() to tc_app;
grant execute on function tc_ai_workspace_choices() to tc_app;
grant execute on function tc_prune_ai_usage() to tc_app;
