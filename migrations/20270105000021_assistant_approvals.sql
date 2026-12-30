-- v0.6.0 Alpha, Part 1: a person's own approval for what their AI client wants
-- to do, and which client changed something in the history.

-- The name of the access token or connected app a change came through. Set for
-- the length of one transaction by the server; empty for changes on the website.
alter table activities
    add column via text default nullif(current_setting('tc.via', true), '')
        check (char_length(via) between 1 and 80);

-- One consequential request of an AI client, waiting for its person. Only what
-- the page needs to show is kept, never the arguments themselves: the hash says
-- whether a later request is the very same one.
create table agent_approvals (
    id           uuid primary key,
    user_id      uuid not null references users (id) on delete cascade,
    token_id     uuid not null references access_tokens (id) on delete cascade,
    client       text not null check (char_length(client) between 1 and 80),
    tool         text not null check (tool ~ '^[a-z_]{3,40}$'),
    request_hash bytea not null check (octet_length(request_hash) = 32),
    -- What it is about, as it was when the person was asked.
    state_hash   bytea not null check (octet_length(state_hash) = 32),
    workspace_id uuid references workspaces (id) on delete cascade,
    summary      jsonb not null check (jsonb_typeof(summary) = 'object'),
    status       text not null default 'pending'
        check (status in ('pending', 'approved', 'declined', 'running', 'used', 'stale')),
    result       jsonb,
    created_at   timestamptz not null default now(),
    expires_at   timestamptz not null check (expires_at > created_at),
    decided_at   timestamptz,
    used_at      timestamptz,
    check ((status in ('pending', 'stale')) or decided_at is not null)
);
create index agent_approvals_user_idx on agent_approvals (user_id, created_at desc);
create index agent_approvals_token_idx on agent_approvals (token_id);
create index agent_approvals_workspace_idx on agent_approvals (workspace_id);

grant select, insert, update, delete on agent_approvals to tc_app;
