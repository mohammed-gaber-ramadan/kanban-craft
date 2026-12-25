-- Phase 1G: personal access tokens for AI clients (MCP), and a record of
-- requests a client may repeat safely (ADR-0029).
--
-- Both tables belong to accounts, not workspaces, like `sessions`: the server
-- resolves a token before it knows who is asking. The application only ever
-- reads them by token hash or by the signed-in user's id. Forward-only; no
-- existing table or row changes.

create table access_tokens (
    id            uuid primary key,
    user_id       uuid not null references users (id) on delete cascade,
    name          text not null check (char_length(name) between 1 and 80),
    -- SHA-256 of the secret: the secret itself is shown once and never stored.
    token_hash    bytea not null unique check (octet_length(token_hash) = 32),
    -- The first characters, so people can tell their tokens apart.
    token_prefix  text not null check (char_length(token_prefix) between 4 and 24),
    -- Reading is always allowed; these are the extra rights.
    scopes        text[] not null default '{}'
                  check (scopes <@ array['write', 'boards', 'automation', 'delete']::text[]),
    -- Only these workspaces; null = every workspace of the person.
    workspace_ids uuid[] check (workspace_ids is null or cardinality(workspace_ids) between 1 and 50),
    created_at    timestamptz not null default now(),
    expires_at    timestamptz,
    last_used_at  timestamptz,
    last_client   text check (char_length(last_client) <= 120),
    revoked_at    timestamptz,
    check (expires_at is null or expires_at > created_at)
);
create index access_tokens_user_idx on access_tokens (user_id, created_at desc);

-- One row per repeatable request (item = -1) and per finished item of a bulk
-- request, so sending the same request again never creates things twice.
create table agent_requests (
    user_id      uuid not null references users (id) on delete cascade,
    key          text not null check (char_length(key) between 1 and 200),
    item         int not null default -1,
    tool         text not null,
    request_hash bytea not null,
    status       text not null check (status in ('running', 'done')),
    result       jsonb,
    created_at   timestamptz not null default now(),
    primary key (user_id, key, item)
);
create index agent_requests_age_idx on agent_requests (created_at);

-- Deadlines of open checklist items (My work, deadline lists).
create index checklist_items_due_idx on checklist_items (workspace_id, due_at)
    where due_at is not null and not done;

grant select, insert, update, delete on access_tokens to tc_app;
grant select, insert, update, delete on agent_requests to tc_app;
