-- v0.6.0 Alpha, Part 1: a person's own ChatGPT plan for the Project Agent.
-- ADR-0041. Forward-only; nothing is connected or switched on by this.

-- Whether people here may use a plan of their own at all. (The installation's name
-- for OpenAI is in the data folder, with the key: it must not travel in a backup.)
alter table instance_state
    add column personal_ai boolean not null default true;

-- One registration of a person's account at an AI provider. It belongs to that
-- person alone: no query without them as `app.user_id` sees the row, whoever
-- owns the workspace or administers the installation.
create table ai_connections (
    id           uuid primary key,
    user_id      uuid not null references users (id) on delete cascade,
    provider     text not null check (provider in ('chatgpt_plan')),
    -- Issued by the provider for this person and one of their workspaces there.
    -- Kept after disconnecting, so that connecting again is the same client.
    client_id    text not null check (char_length(client_id) between 1 and 200),
    -- A keyed hash of who they are at the provider; the key isn't in here.
    subject_hash bytea not null check (octet_length(subject_hash) = 32),
    -- connected: usable. ended: the provider ended the sign-in.
    -- disconnected: by the person. no_plan: signed in, but not allowed to use the plan.
    state        text not null check (state in ('connected', 'ended', 'disconnected', 'no_plan')),
    -- Tokens and the account's name, encrypted with a key kept outside the
    -- database and bound to this row and person.
    sealed       bytea check (octet_length(sealed) between 28 and 65536),
    -- When the person accepted that requests can use credits they bought.
    credits_ok_at timestamptz,
    created_at   timestamptz not null default now(),
    connected_at timestamptz not null default now(),
    verified_at  timestamptz,
    ended_at     timestamptz,
    check ((state = 'connected') = (sealed is not null)),
    unique (user_id, provider, client_id)
);
-- One plan at a time for each person, and one person for each account there.
create unique index ai_connections_one_each_idx on ai_connections (user_id) where state = 'connected';
create unique index ai_connections_subject_idx on ai_connections (provider, subject_hash) where state = 'connected';

alter table ai_connections enable row level security;
alter table ai_connections force row level security;
create policy own_rows on ai_connections to tc_app
    using (user_id = tc_current_user()) with check (user_id = tc_current_user());
create policy tc_system on ai_connections to tc_owner
    using (tc_system_is_running()) with check (tc_system_is_running());
grant select, insert, update, delete on ai_connections to tc_app;

-- The row of a deleted account stays, without what identifies the person; their
-- connections don't.
create function tc_forget_ai_connections() returns trigger
language plpgsql set application_name = 'tc_system' as $$
begin
    delete from ai_connections where user_id = new.id;
    return null;
end
$$;
create trigger users_forget_ai_connections after update of deleted_at on users
    for each row when (old.deleted_at is null and new.deleted_at is not null)
    execute function tc_forget_ai_connections();

-- After a backup was put back: its tokens are older than the ones the provider
-- gave out since. Everybody connects anew.
create function tc_end_ai_connections() returns bigint
language plpgsql security definer
set search_path = public, pg_temp set application_name = 'tc_system' as $$
declare
    n bigint;
begin
    update ai_connections set state = 'ended', sealed = null, ended_at = now() where state = 'connected';
    get diagnostics n = row_count;
    return n;
end
$$;
revoke all on function tc_end_ai_connections() from public;
grant execute on function tc_end_ai_connections() to tc_app;
