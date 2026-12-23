-- Trello Craft — Phase 1A initial schema.
--
-- Runs as the schema owner role (tc_owner). The application connects as the
-- restricted role tc_app (NOSUPERUSER, NOBYPASSRLS, not an owner of any table),
-- created by scripts/setup-db.ps1 (see docs/guides/local-development.md).
--
-- Tenant isolation (ADR-0006): every tenant table carries workspace_id, has
-- ENABLE + FORCE ROW LEVEL SECURITY and explicit per-operation policies. A missing
-- tenant context matches no rows; a malformed one raises an error. Operations with
-- no policy (for example DELETE in Phase 1A) are denied.

create extension if not exists citext;

-- ---------------------------------------------------------------------------
-- Tenant context helpers. Values are set per transaction with
-- set_config(name, value, true), so pooled connections never carry them over.
-- ---------------------------------------------------------------------------
create function tc_current_user() returns uuid
language sql stable
as $$ select nullif(current_setting('app.user_id', true), '')::uuid $$;

create function tc_current_workspace() returns uuid
language sql stable
as $$ select nullif(current_setting('app.workspace_id', true), '')::uuid $$;

-- ---------------------------------------------------------------------------
-- Instance (single row): first-run initialisation and registration policy (D1).
-- ---------------------------------------------------------------------------
create table instance_state (
    id                boolean primary key default true check (id),
    initialized_at    timestamptz,
    admin_user_id     uuid,
    open_registration boolean not null default false
);
insert into instance_state (id) values (true);

-- ---------------------------------------------------------------------------
-- Identity (not tenant-scoped)
-- ---------------------------------------------------------------------------
create table users (
    id                uuid primary key,
    email             citext not null unique check (char_length(email) between 3 and 254),
    display_name      text not null check (char_length(display_name) between 1 and 80),
    password_hash     text not null,
    is_instance_admin boolean not null default false,
    locale            text not null default 'en' check (char_length(locale) between 2 and 16),
    created_at        timestamptz not null default now(),
    updated_at        timestamptz not null default now()
);

create table sessions (
    id                  uuid primary key,
    user_id             uuid not null references users (id) on delete cascade,
    token_hash          bytea not null unique check (octet_length(token_hash) = 32),
    created_at          timestamptz not null default now(),
    last_seen_at        timestamptz not null default now(),
    idle_expires_at     timestamptz not null,
    absolute_expires_at timestamptz not null,
    user_agent          text check (char_length(user_agent) <= 512),
    ip                  text check (char_length(ip) <= 64)
);
create index sessions_user_id_idx on sessions (user_id);
create index sessions_absolute_expires_idx on sessions (absolute_expires_at);

-- ---------------------------------------------------------------------------
-- Workspaces (tenant boundary)
-- ---------------------------------------------------------------------------
create table workspaces (
    id          uuid primary key,
    name        text not null check (char_length(name) between 1 and 100),
    created_by  uuid not null references users (id),
    created_at  timestamptz not null default now(),
    updated_at  timestamptz not null default now(),
    archived_at timestamptz,
    version     integer not null default 1
);

create table workspace_members (
    workspace_id uuid not null references workspaces (id) on delete cascade,
    user_id      uuid not null references users (id) on delete cascade,
    role         text not null check (role in ('owner', 'admin', 'member', 'viewer')),
    joined_at    timestamptz not null default now(),
    primary key (workspace_id, user_id)
);
create index workspace_members_user_idx on workspace_members (user_id);

-- ---------------------------------------------------------------------------
-- Boards, lists, cards. Composite foreign keys make cross-workspace and
-- cross-board relationships impossible at the database level.
-- ---------------------------------------------------------------------------
create table boards (
    id           uuid primary key,
    workspace_id uuid not null references workspaces (id) on delete cascade,
    title        text not null check (char_length(title) between 1 and 120),
    created_by   uuid not null references users (id),
    created_at   timestamptz not null default now(),
    updated_at   timestamptz not null default now(),
    archived_at  timestamptz,
    event_seq    bigint not null default 0,
    version      integer not null default 1,
    constraint boards_workspace_id_unique unique (workspace_id, id)
);
create index boards_workspace_idx on boards (workspace_id) where archived_at is null;

create table lists (
    id           uuid primary key,
    workspace_id uuid not null,
    board_id     uuid not null,
    title        text not null check (char_length(title) between 1 and 120),
    position     text collate "C" not null check (position ~ '^[0-9A-Za-z]*[1-9A-Za-z]$'),
    created_by   uuid not null references users (id),
    created_at   timestamptz not null default now(),
    updated_at   timestamptz not null default now(),
    archived_at  timestamptz,
    version      integer not null default 1,
    constraint lists_board_fk foreign key (workspace_id, board_id)
        references boards (workspace_id, id) on delete cascade,
    constraint lists_board_id_unique unique (board_id, id),
    constraint lists_board_position_unique unique (board_id, position) deferrable initially immediate
);

create table cards (
    id           uuid primary key,
    workspace_id uuid not null,
    board_id     uuid not null,
    list_id      uuid not null,
    title        text not null check (char_length(title) between 1 and 512),
    position     text collate "C" not null check (position ~ '^[0-9A-Za-z]*[1-9A-Za-z]$'),
    created_by   uuid not null references users (id),
    created_at   timestamptz not null default now(),
    updated_at   timestamptz not null default now(),
    archived_at  timestamptz,
    version      integer not null default 1,
    constraint cards_board_fk foreign key (workspace_id, board_id)
        references boards (workspace_id, id) on delete cascade,
    constraint cards_list_fk foreign key (board_id, list_id)
        references lists (board_id, id) on delete cascade,
    constraint cards_list_position_unique unique (list_id, position) deferrable initially immediate
);
create index cards_board_idx on cards (board_id) where archived_at is null;

-- ---------------------------------------------------------------------------
-- Row-Level Security
-- ---------------------------------------------------------------------------
alter table workspaces enable row level security;
alter table workspaces force row level security;
alter table workspace_members enable row level security;
alter table workspace_members force row level security;
alter table boards enable row level security;
alter table boards force row level security;
alter table lists enable row level security;
alter table lists force row level security;
alter table cards enable row level security;
alter table cards force row level security;

-- workspaces: visible in the current workspace context, or to its members in
-- user context (workspace switcher). Created only by the current user, inside a
-- creation context whose workspace id is the new row's id.
create policy workspaces_select on workspaces for select
    using (
        id = tc_current_workspace()
        or exists (
            select 1 from workspace_members m
            where m.workspace_id = workspaces.id and m.user_id = tc_current_user()
        )
    );
create policy workspaces_insert on workspaces for insert
    with check (id = tc_current_workspace() and created_by = tc_current_user());

-- workspace_members: a user sees their own memberships; inside a workspace
-- context, its member list. Phase 1A only inserts the creator as owner.
create policy workspace_members_select on workspace_members for select
    using (user_id = tc_current_user() or workspace_id = tc_current_workspace());
create policy workspace_members_insert_owner on workspace_members for insert
    with check (
        workspace_id = tc_current_workspace()
        and user_id = tc_current_user()
        and role = 'owner'
        and exists (
            select 1 from workspaces w
            where w.id = workspace_members.workspace_id and w.created_by = tc_current_user()
        )
    );

create policy boards_select on boards for select
    using (workspace_id = tc_current_workspace());
create policy boards_insert on boards for insert
    with check (workspace_id = tc_current_workspace() and created_by = tc_current_user());
create policy boards_update on boards for update
    using (workspace_id = tc_current_workspace())
    with check (workspace_id = tc_current_workspace());

create policy lists_select on lists for select
    using (workspace_id = tc_current_workspace());
create policy lists_insert on lists for insert
    with check (workspace_id = tc_current_workspace() and created_by = tc_current_user());
create policy lists_update on lists for update
    using (workspace_id = tc_current_workspace())
    with check (workspace_id = tc_current_workspace());

create policy cards_select on cards for select
    using (workspace_id = tc_current_workspace());
create policy cards_insert on cards for insert
    with check (workspace_id = tc_current_workspace() and created_by = tc_current_user());
create policy cards_update on cards for update
    using (workspace_id = tc_current_workspace())
    with check (workspace_id = tc_current_workspace());

-- ---------------------------------------------------------------------------
-- Privileges for the restricted application role (least privilege; no DELETE on
-- tenant tables in Phase 1A).
-- ---------------------------------------------------------------------------
do $$
begin
    if not exists (select 1 from pg_roles where rolname = 'tc_app') then
        raise exception 'role tc_app must exist before migrating (run scripts/setup-db.ps1)';
    end if;
end
$$;

revoke all on all tables in schema public from public;
grant usage on schema public to tc_app;
grant select on _sqlx_migrations to tc_app; -- readiness check only
grant execute on function tc_current_user(), tc_current_workspace() to tc_app;
grant select, update on instance_state to tc_app;
grant select, insert, update on users to tc_app;
grant select, insert, update, delete on sessions to tc_app;
grant select, insert on workspaces to tc_app;
grant select, insert on workspace_members to tc_app;
grant select, insert, update on boards to tc_app;
grant select, insert, update on lists to tc_app;
grant select, insert, update on cards to tc_app;
