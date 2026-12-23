-- Trello Craft — Phase 1C: team management, permissions and private boards (I3).
--
-- Forward-only and additive. No existing row is rewritten or removed:
--   * boards get `visibility` (default 'workspace', so every existing board keeps
--     its current audience);
--   * every existing board's creator becomes its board admin (if still a member
--     of the workspace), which is exactly what "creator manages the board" meant
--     in Phase 1B;
--   * new tables: workspace_invitations and board_members.
--
-- Authorisation is enforced three times: the pure rules in tc-core, the HTTP
-- handlers, and the row-level security policies below (defence in depth). The
-- policies use small helper functions so that a policy never queries its own
-- table directly (which PostgreSQL would reject as recursive).

-- ---------------------------------------------------------------------------
-- Context helpers
-- ---------------------------------------------------------------------------

-- The caller's role in the current workspace context (null outside one).
create function tc_current_role() returns text
language sql stable
as $$
    select m.role from workspace_members m
    where m.workspace_id = tc_current_workspace() and m.user_id = tc_current_user()
$$;

-- SHA-256 of the invitation token the caller holds, set per transaction as hex in
-- app.invite_token_hash. Only someone who holds the token can compute it.
create function tc_current_invite() returns bytea
language sql stable
as $$
    select case
        when coalesce(current_setting('app.invite_token_hash', true), '') ~ '^[0-9a-f]{64}$'
        then decode(current_setting('app.invite_token_hash', true), 'hex')
    end
$$;

-- ---------------------------------------------------------------------------
-- Board visibility and board membership
-- ---------------------------------------------------------------------------
alter table boards
    add column visibility text not null default 'workspace'
        check (visibility in ('workspace', 'private'));

create table board_members (
    board_id     uuid not null,
    workspace_id uuid not null,
    user_id      uuid not null,
    role         text not null check (role in ('admin', 'editor', 'viewer')),
    added_by     uuid references users (id),
    added_at     timestamptz not null default now(),
    primary key (board_id, user_id),
    constraint board_members_board_fk foreign key (workspace_id, board_id)
        references boards (workspace_id, id) on delete cascade,
    -- Leaving (or being removed from) a workspace removes every board membership in it.
    constraint board_members_member_fk foreign key (workspace_id, user_id)
        references workspace_members (workspace_id, user_id) on delete cascade
);
create index board_members_user_idx on board_members (workspace_id, user_id);

-- Backfill: the creator of every existing board becomes its board admin. The
-- migration runs without a tenant context, so forced row-level security would
-- hide every row: the schema owner lifts it for this one statement (inside the
-- migration's transaction) and restores it immediately.
alter table boards no force row level security;
alter table workspace_members no force row level security;
insert into board_members (board_id, workspace_id, user_id, role, added_by, added_at)
select b.id, b.workspace_id, b.created_by, 'admin', b.created_by, b.created_at
from boards b
join workspace_members m on m.workspace_id = b.workspace_id and m.user_id = b.created_by
on conflict do nothing;
alter table boards force row level security;
alter table workspace_members force row level security;

-- The caller's explicit role on a board (null when none).
create function tc_board_role(p_board uuid) returns text
language sql stable
as $$
    select bm.role from board_members bm
    where bm.board_id = p_board and bm.user_id = tc_current_user()
$$;

-- Whether the board has any explicit member yet (creation bootstrap).
create function tc_board_has_members(p_board uuid) returns boolean
language sql stable
as $$
    select exists (select 1 from board_members bm where bm.board_id = p_board)
$$;

-- Board settings, membership, archive and deletion: workspace owners/admins
-- (recovery access) and board admins who are not workspace viewers.
create function tc_can_manage_board(p_board uuid) returns boolean
language sql stable
as $$
    select coalesce(tc_current_role() in ('owner', 'admin'), false)
        or (coalesce(tc_current_role() = 'member', false) and tc_board_role(p_board) = 'admin')
$$;

-- Lists and cards: owners/admins; members with an editing board role, or with no
-- board role on a workspace-visible board. Workspace viewers never write.
create function tc_can_edit_board(p_board uuid) returns boolean
language sql stable
as $$
    select case
        when tc_current_role() in ('owner', 'admin') then true
        when tc_current_role() is distinct from 'member' then false
        else coalesce(
            (select tc_board_role(p_board) in ('admin', 'editor') where tc_board_role(p_board) is not null),
            (select b.visibility = 'workspace' from boards b where b.id = p_board),
            false)
    end
$$;

alter table board_members enable row level security;
alter table board_members force row level security;

create policy board_members_select on board_members for select
    using (workspace_id = tc_current_workspace());
create policy board_members_insert on board_members for insert
    with check (
        workspace_id = tc_current_workspace() and tc_workspace_writable()
        and (
            tc_can_manage_board(board_id)
            -- Creation bootstrap: the creator of a board with no members yet
            -- becomes its first admin.
            or (
                user_id = tc_current_user() and role = 'admin'
                and coalesce(tc_current_role() in ('owner', 'admin', 'member'), false)
                and not tc_board_has_members(board_id)
                and exists (
                    select 1 from boards b
                    where b.id = board_members.board_id and b.created_by = tc_current_user()
                )
            )
        )
    );
create policy board_members_update on board_members for update
    using (workspace_id = tc_current_workspace() and tc_can_manage_board(board_id))
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_manage_board(board_id));
create policy board_members_delete on board_members for delete
    using (
        workspace_id = tc_current_workspace() and tc_workspace_writable()
        and (tc_can_manage_board(board_id) or user_id = tc_current_user())
    );

-- Boards: private boards are visible only to their members and to workspace
-- owners/admins. Writes need the matching board rights.
drop policy boards_select on boards;
drop policy boards_insert on boards;
drop policy boards_update on boards;
drop policy boards_delete on boards;
create policy boards_select on boards for select
    using (
        workspace_id = tc_current_workspace()
        and (
            visibility = 'workspace'
            or coalesce(tc_current_role() in ('owner', 'admin'), false)
            or tc_board_role(id) is not null
        )
    );
create policy boards_insert on boards for insert
    with check (
        workspace_id = tc_current_workspace() and created_by = tc_current_user() and tc_workspace_writable()
        and coalesce(tc_current_role() in ('owner', 'admin', 'member'), false)
    );
create policy boards_update on boards for update
    using (workspace_id = tc_current_workspace() and tc_can_manage_board(id))
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_manage_board(id));
create policy boards_delete on boards for delete
    using (
        workspace_id = tc_current_workspace() and archived_at is not null
        and tc_workspace_writable() and tc_can_manage_board(id)
    );

-- Lists and cards follow the visibility of their board and its edit rights.
drop policy lists_select on lists;
drop policy lists_insert on lists;
drop policy lists_update on lists;
create policy lists_select on lists for select
    using (workspace_id = tc_current_workspace() and exists (select 1 from boards b where b.id = lists.board_id));
create policy lists_insert on lists for insert
    with check (
        workspace_id = tc_current_workspace() and created_by = tc_current_user()
        and tc_workspace_writable() and tc_can_edit_board(board_id)
    );
create policy lists_update on lists for update
    using (workspace_id = tc_current_workspace() and tc_can_edit_board(board_id))
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_edit_board(board_id));

drop policy cards_select on cards;
drop policy cards_insert on cards;
drop policy cards_update on cards;
create policy cards_select on cards for select
    using (workspace_id = tc_current_workspace() and exists (select 1 from boards b where b.id = cards.board_id));
create policy cards_insert on cards for insert
    with check (
        workspace_id = tc_current_workspace() and created_by = tc_current_user()
        and tc_workspace_writable() and tc_can_edit_board(board_id)
    );
create policy cards_update on cards for update
    using (workspace_id = tc_current_workspace() and tc_can_edit_board(board_id))
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_edit_board(board_id));

-- ---------------------------------------------------------------------------
-- Workspace membership management
-- ---------------------------------------------------------------------------

-- Role changes and removals: owners manage everyone; admins manage everyone
-- except owners. Only owners can create owners (ownership transfer). Archived
-- workspaces are read-only. Anyone may leave (delete their own row).
create policy workspace_members_update on workspace_members for update
    using (
        workspace_id = tc_current_workspace()
        and coalesce(tc_current_role() in ('owner', 'admin'), false)
        and (role <> 'owner' or tc_current_role() = 'owner')
    )
    with check (
        workspace_id = tc_current_workspace() and tc_workspace_writable()
        and (role <> 'owner' or tc_current_role() = 'owner')
    );
create policy workspace_members_delete on workspace_members for delete
    using (
        workspace_id = tc_current_workspace() and tc_workspace_writable()
        and (
            user_id = tc_current_user()
            or (
                coalesce(tc_current_role() in ('owner', 'admin'), false)
                and (role <> 'owner' or tc_current_role() = 'owner')
            )
        )
    );

-- Every workspace always keeps at least one owner (checked after each change,
-- so an ownership transfer promotes the new owner before demoting the old one).
create function tc_keep_an_owner() returns trigger
language plpgsql
as $$
begin
    if old.role = 'owner' and (tg_op = 'DELETE' or new.role <> 'owner') then
        if not exists (
            select 1 from workspace_members m where m.workspace_id = old.workspace_id and m.role = 'owner'
        ) and exists (select 1 from workspaces w where w.id = old.workspace_id) then
            raise exception 'a workspace must keep at least one owner' using errcode = 'TC001';
        end if;
    end if;
    return null;
end
$$;
create trigger workspace_members_keep_owner
    after update or delete on workspace_members
    for each row execute function tc_keep_an_owner();

-- ---------------------------------------------------------------------------
-- Invitations: single-use, expiring, revocable shareable links (no email
-- service needed). Only the SHA-256 of the token is stored; the link is shown
-- once, when the invitation is created.
-- ---------------------------------------------------------------------------
create table workspace_invitations (
    id           uuid primary key,
    workspace_id uuid not null references workspaces (id) on delete cascade,
    -- Optional: when set, only an account with this email can accept.
    email        citext check (email is null or char_length(email) between 3 and 254),
    role         text not null check (role in ('admin', 'member', 'viewer')),
    token_hash   bytea not null unique check (octet_length(token_hash) = 32),
    invited_by   uuid not null references users (id),
    created_at   timestamptz not null default now(),
    expires_at   timestamptz not null,
    accepted_at  timestamptz,
    accepted_by  uuid references users (id),
    revoked_at   timestamptz,
    revoked_by   uuid references users (id),
    check (expires_at > created_at),
    check ((accepted_at is null) = (accepted_by is null)),
    check (accepted_at is null or revoked_at is null)
);
create index workspace_invitations_workspace_idx on workspace_invitations (workspace_id, created_at desc);

-- Only the acceptance or revocation of an invitation may change; its role,
-- workspace, email, token and expiry are fixed once issued.
create function tc_invitation_immutable() returns trigger
language plpgsql
as $$
begin
    if new.id <> old.id or new.workspace_id <> old.workspace_id
        or new.email is distinct from old.email or new.role <> old.role
        or new.token_hash <> old.token_hash or new.invited_by <> old.invited_by
        or new.created_at <> old.created_at or new.expires_at <> old.expires_at
        or (old.accepted_at is not null and new.accepted_at is distinct from old.accepted_at)
        or (old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at) then
        raise exception 'invitation fields are immutable' using errcode = 'TC002';
    end if;
    return new;
end
$$;
create trigger workspace_invitations_immutable
    before update on workspace_invitations
    for each row execute function tc_invitation_immutable();

alter table workspace_invitations enable row level security;
alter table workspace_invitations force row level security;

-- Managers see their workspace's invitations; an invitee sees only the one
-- matching the token they hold.
create policy workspace_invitations_select on workspace_invitations for select
    using (
        (workspace_id = tc_current_workspace() and coalesce(tc_current_role() in ('owner', 'admin'), false))
        or token_hash = tc_current_invite()
    );
create policy workspace_invitations_insert on workspace_invitations for insert
    with check (
        workspace_id = tc_current_workspace() and invited_by = tc_current_user()
        and tc_workspace_writable() and coalesce(tc_current_role() in ('owner', 'admin'), false)
        and accepted_at is null and revoked_at is null
    );
create policy workspace_invitations_update on workspace_invitations for update
    using (
        (workspace_id = tc_current_workspace() and coalesce(tc_current_role() in ('owner', 'admin'), false))
        or token_hash = tc_current_invite()
    )
    with check (
        (workspace_id = tc_current_workspace() and coalesce(tc_current_role() in ('owner', 'admin'), false)
            and accepted_at is null and revoked_by = tc_current_user())
        or (token_hash = tc_current_invite() and accepted_by = tc_current_user() and revoked_at is null)
    );

-- An invitee can see the name of the workspace they were invited to.
create policy workspaces_select_invited on workspaces for select
    using (exists (
        select 1 from workspace_invitations i
        where i.workspace_id = workspaces.id and i.token_hash = tc_current_invite()
    ));

-- Joining through a valid invitation: exactly the invited role, only while the
-- invitation is pending and unexpired, only for the invited email (if any) and
-- only into an active (not archived) workspace.
create policy workspace_members_insert_invited on workspace_members for insert
    with check (
        user_id = tc_current_user() and role <> 'owner'
        and exists (
            select 1 from workspace_invitations i
            join workspaces w on w.id = i.workspace_id
            where i.workspace_id = workspace_members.workspace_id
              and i.token_hash = tc_current_invite()
              and i.role = workspace_members.role
              and i.accepted_at is null and i.revoked_at is null and i.expires_at > now()
              and w.archived_at is null
              and (i.email is null or i.email = (select u.email from users u where u.id = tc_current_user()))
        )
    );

-- ---------------------------------------------------------------------------
-- Least-privilege grants for the application role
-- ---------------------------------------------------------------------------
grant execute on function
    tc_current_role(), tc_current_invite(), tc_board_role(uuid), tc_board_has_members(uuid),
    tc_can_manage_board(uuid), tc_can_edit_board(uuid)
    to tc_app;
grant update, delete on workspace_members to tc_app;
grant select, insert, update, delete on board_members to tc_app;
grant select, insert, update on workspace_invitations to tc_app;
