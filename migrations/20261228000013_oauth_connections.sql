-- ChatGPT and other clients that sign in with OAuth 2.1 (ADR-0031).
--
-- A connection made this way is an ordinary row of `access_tokens` (same
-- rights, workspaces, expiry, revocation and list) whose secrets live in
-- `oauth_secrets`: short-lived access secrets and a refresh secret that changes
-- on every use. Like `sessions`, these tables belong to accounts: the server
-- reads them by a secret's hash, a client id or the signed-in user's id.
-- Forward-only; no existing row changes.

create table oauth_clients (
    id            uuid primary key,
    -- What the program calls itself; not verified, so never shown alone.
    name          text not null check (char_length(name) between 1 and 80),
    redirect_uris text[] not null check (cardinality(redirect_uris) between 1 and 10),
    created_at    timestamptz not null default now(),
    last_used_at  timestamptz not null default now()
);

alter table access_tokens
    add column oauth_client_id uuid references oauth_clients (id) on delete cascade;
create index access_tokens_oauth_idx on access_tokens (oauth_client_id) where oauth_client_id is not null;

-- One approval, good for one exchange within ten minutes.
create table oauth_codes (
    code_hash        bytea primary key check (octet_length(code_hash) = 32),
    client_id        uuid not null references oauth_clients (id) on delete cascade,
    user_id          uuid not null references users (id) on delete cascade,
    redirect_uri     text not null,
    -- base64url(SHA-256(verifier)), PKCE S256.
    code_challenge   text not null check (char_length(code_challenge) = 43),
    name             text not null check (char_length(name) between 1 and 80),
    scopes           text[] not null default '{}'
                     check (scopes <@ array['write', 'boards', 'automation', 'delete']::text[]),
    workspace_ids    uuid[] check (workspace_ids is null or cardinality(workspace_ids) between 1 and 50),
    token_expires_at timestamptz,
    expires_at       timestamptz not null,
    -- Set by the exchange; a second try revokes this connection.
    token_id         uuid references access_tokens (id) on delete cascade
);

create table oauth_secrets (
    secret_hash bytea primary key check (octet_length(secret_hash) = 32),
    token_id    uuid not null references access_tokens (id) on delete cascade,
    kind        text not null check (kind in ('access', 'refresh')),
    expires_at  timestamptz not null,
    -- A refresh secret that was already exchanged for a new one.
    replaced_at timestamptz
);
create index oauth_secrets_token_idx on oauth_secrets (token_id);

grant select, insert, update, delete on oauth_clients to tc_app;
grant select, insert, update, delete on oauth_codes to tc_app;
grant select, insert, update, delete on oauth_secrets to tc_app;
