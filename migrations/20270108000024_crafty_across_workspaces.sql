-- v0.7.0 Alpha: questions about several boards and workspaces at once (ADR-0046).
-- Forward-only; no data is changed.

-- One question is one call and is paid for once, out of the one budget of the
-- installation. One that read from more than one workspace belongs to none of
-- them, and that is something else than a workspace that was deleted.
alter table ai_usage add column several_workspaces boolean not null default false;

-- Takes the place for one call, as before, but for every workspace it reads
-- from: each of them has to be allowed, and the person has to be in each.
-- There is still only one way to a place, with one set of limits.
drop function tc_reserve_ai_call(uuid, uuid, uuid, uuid, uuid, text, text, bigint);
create function tc_reserve_ai_call(
    p_id uuid, p_request uuid, p_credential uuid, p_workspaces uuid[], p_board uuid,
    p_kind text, p_model text, p_cost bigint
) returns text
language plpgsql security definer
set search_path = public, pg_temp set application_name = 'tc_system' as $$
declare
    s      ai_system_provider;
    me     uuid := tc_current_user();
    spaces uuid[] := array(select distinct w from unnest(p_workspaces) w where w is not null);
    day    timestamptz := date_trunc('day', now() at time zone 'UTC') at time zone 'UTC';
    month  timestamptz := date_trunc('month', now() at time zone 'UTC') at time zone 'UTC';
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
       or cardinality(spaces) = 0
       or (select count(*) from ai_system_workspaces w
           where w.provider = s.provider and w.workspace_id = any(spaces)) <> cardinality(spaces)
       or (select count(*) from workspace_members m
           where m.workspace_id = any(spaces) and m.user_id = me) <> cardinality(spaces) then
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
    insert into ai_usage (id, provider, model, request_id, user_id, workspace_id, several_workspaces,
                          board_id, kind, cost, at)
    values (p_id, s.provider, s.model, p_request, me,
            case when cardinality(spaces) = 1 then spaces[1] end, cardinality(spaces) > 1,
            p_board, p_kind, p_cost, clock_timestamp());
    return 'ok';
end
$$;
revoke all on function tc_reserve_ai_call(uuid, uuid, uuid, uuid[], uuid, text, text, bigint) from public;
grant execute on function tc_reserve_ai_call(uuid, uuid, uuid, uuid[], uuid, text, text, bigint) to tc_app;

-- This month's use for the administrator, as before; questions about several
-- workspaces are added up under 'several'.
create or replace function tc_ai_usage_summary()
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
        select 'workspace', case when u.several_workspaces then 'several' else u.workspace_id::text end,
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
