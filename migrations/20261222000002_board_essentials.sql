-- Trello Craft — Phase 1B: board and card essentials.
--
-- Forward-only and additive: new columns have defaults, no existing row is
-- rewritten or removed. Adds descriptions, board backgrounds, favourites,
-- workspace editing/archiving, archived-workspace read-only enforcement in the
-- database and permanent deletion of archived boards only.

-- ---------------------------------------------------------------------------
-- New columns
-- ---------------------------------------------------------------------------
alter table workspaces
    add column description text not null default '' check (char_length(description) <= 1000);

alter table boards
    add column description text not null default '' check (char_length(description) <= 2000),
    add column background text not null default 'indigo'
        check (background in ('indigo', 'moss', 'amber', 'plum', 'teal', 'rose', 'slate', 'sky'));

alter table cards
    add column description text not null default '' check (char_length(description) <= 20000);

create index lists_board_idx on lists (board_id) where archived_at is null;
create index cards_list_archived_idx on cards (list_id) where archived_at is not null;

-- ---------------------------------------------------------------------------
-- Favourite boards (per user, tenant-scoped)
-- ---------------------------------------------------------------------------
create table board_favorites (
    user_id      uuid not null references users (id) on delete cascade,
    board_id     uuid not null,
    workspace_id uuid not null,
    created_at   timestamptz not null default now(),
    primary key (user_id, board_id),
    constraint board_favorites_board_fk foreign key (workspace_id, board_id)
        references boards (workspace_id, id) on delete cascade
);
create index board_favorites_board_idx on board_favorites (board_id);

alter table board_favorites enable row level security;
alter table board_favorites force row level security;

create policy board_favorites_select on board_favorites for select
    using (workspace_id = tc_current_workspace() and user_id = tc_current_user());
create policy board_favorites_insert on board_favorites for insert
    with check (workspace_id = tc_current_workspace() and user_id = tc_current_user());
create policy board_favorites_delete on board_favorites for delete
    using (workspace_id = tc_current_workspace() and user_id = tc_current_user());

-- ---------------------------------------------------------------------------
-- Archived workspaces are read-only, enforced by the database as well.
-- Runs with the caller's tenant context; the workspaces SELECT policy already
-- lets a workspace context see its own row.
-- ---------------------------------------------------------------------------
create function tc_workspace_writable() returns boolean
language sql stable
as $$
    select exists (
        select 1 from workspaces
        where id = tc_current_workspace() and archived_at is null
    )
$$;

-- Replace the Phase 1A write policies with versions that also require a
-- writable (non-archived) workspace.
drop policy boards_insert on boards;
drop policy boards_update on boards;
create policy boards_insert on boards for insert
    with check (workspace_id = tc_current_workspace() and created_by = tc_current_user() and tc_workspace_writable());
create policy boards_update on boards for update
    using (workspace_id = tc_current_workspace())
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable());
-- Permanent deletion: archived boards only (lists, cards and favourites cascade).
create policy boards_delete on boards for delete
    using (workspace_id = tc_current_workspace() and archived_at is not null and tc_workspace_writable());

drop policy lists_insert on lists;
drop policy lists_update on lists;
create policy lists_insert on lists for insert
    with check (workspace_id = tc_current_workspace() and created_by = tc_current_user() and tc_workspace_writable());
create policy lists_update on lists for update
    using (workspace_id = tc_current_workspace())
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable());

drop policy cards_insert on cards;
drop policy cards_update on cards;
create policy cards_insert on cards for insert
    with check (workspace_id = tc_current_workspace() and created_by = tc_current_user() and tc_workspace_writable());
create policy cards_update on cards for update
    using (workspace_id = tc_current_workspace())
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable());

-- Workspaces: editable (name, description, archive, restore) inside their own context.
create policy workspaces_update on workspaces for update
    using (id = tc_current_workspace())
    with check (id = tc_current_workspace());

-- ---------------------------------------------------------------------------
-- Least-privilege grants for the application role
-- ---------------------------------------------------------------------------
grant execute on function tc_workspace_writable() to tc_app;
grant update on workspaces to tc_app;
grant delete on boards to tc_app;
grant select, insert, delete on board_favorites to tc_app;
