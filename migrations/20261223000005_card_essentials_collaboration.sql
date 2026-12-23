-- Trello Craft — Phase 1D: card essentials and real-time collaboration (I4–I6
-- subset approved for the Alpha milestone).
--
-- Forward-only and additive. Existing rows keep their values; no history is
-- invented for existing cards (activity starts with this version). New tables:
-- card assignees, labels, checklists, attachments, comments, watchers,
-- activities and notifications. Child rows of a card carry only workspace_id and
-- card_id: their visibility follows the card (and so the board) in row-level
-- security, and a card moved to another board takes them along.

-- ---------------------------------------------------------------------------
-- Card fields and list fields
-- ---------------------------------------------------------------------------
alter table cards
    add column start_at timestamptz,
    add column due_at timestamptz,
    add column due_complete boolean not null default false,
    -- Minutes before the due date to remind assignees and watchers (null: none).
    add column reminder_minutes integer check (reminder_minutes between 0 and 20160);

alter table lists
    add column pinned boolean not null default false;

-- Lists can move to another board of the same workspace: their cards follow.
alter table cards drop constraint cards_list_fk;
alter table cards add constraint cards_list_fk foreign key (board_id, list_id)
    references lists (board_id, id) on delete cascade on update cascade;

-- ---------------------------------------------------------------------------
-- Helpers (opaque to the planner, so policies never recurse)
-- ---------------------------------------------------------------------------

-- The board of a card the caller can see (null otherwise).
create function tc_card_board(p_card uuid) returns uuid
language sql stable
as $$ select c.board_id from cards c where c.id = p_card $$;

create function tc_can_edit_card(p_card uuid) returns boolean
language sql stable
as $$ select coalesce(tc_can_edit_board(tc_card_board(p_card)), false) $$;

-- Whether another member of the current workspace can see a board (assignments,
-- mentions and notifications only ever target such people).
create function tc_user_can_view_board(p_user uuid, p_board uuid) returns boolean
language sql stable
as $$
    select exists (
        select 1 from boards b
        join workspace_members m on m.workspace_id = b.workspace_id and m.user_id = p_user
        where b.id = p_board
          and (b.visibility = 'workspace'
               or m.role in ('owner', 'admin')
               or exists (select 1 from board_members bm where bm.board_id = b.id and bm.user_id = p_user))
    )
$$;

-- ---------------------------------------------------------------------------
-- Assignments
-- ---------------------------------------------------------------------------
create table card_assignees (
    card_id      uuid not null references cards (id) on delete cascade,
    user_id      uuid not null,
    workspace_id uuid not null,
    assigned_by  uuid references users (id),
    assigned_at  timestamptz not null default now(),
    primary key (card_id, user_id),
    constraint card_assignees_member_fk foreign key (workspace_id, user_id)
        references workspace_members (workspace_id, user_id) on delete cascade
);
create index card_assignees_user_idx on card_assignees (workspace_id, user_id);

-- ---------------------------------------------------------------------------
-- Labels (board-level, reusable)
-- ---------------------------------------------------------------------------
create table labels (
    id           uuid primary key,
    workspace_id uuid not null,
    board_id     uuid not null,
    name         text not null default '' check (char_length(name) <= 60),
    color        text not null check (color in (
        'green-light', 'green', 'yellow-light', 'yellow', 'orange-light', 'orange',
        'red-light', 'red', 'purple-light', 'purple', 'blue-light', 'blue',
        'sky-light', 'sky', 'lime-light', 'lime', 'pink-light', 'pink',
        'gray-light', 'gray')),
    created_by   uuid references users (id),
    created_at   timestamptz not null default now(),
    constraint labels_board_fk foreign key (workspace_id, board_id)
        references boards (workspace_id, id) on delete cascade
);
create index labels_board_idx on labels (board_id);

create table card_labels (
    card_id      uuid not null references cards (id) on delete cascade,
    label_id     uuid not null references labels (id) on delete cascade,
    workspace_id uuid not null,
    primary key (card_id, label_id)
);
create index card_labels_label_idx on card_labels (label_id);

-- ---------------------------------------------------------------------------
-- Checklists
-- ---------------------------------------------------------------------------
create table checklists (
    id           uuid primary key,
    workspace_id uuid not null,
    card_id      uuid not null references cards (id) on delete cascade,
    title        text not null check (char_length(title) between 1 and 200),
    position     text collate "C" not null,
    created_by   uuid references users (id),
    created_at   timestamptz not null default now()
);
create index checklists_card_idx on checklists (card_id);

create table checklist_items (
    id           uuid primary key,
    workspace_id uuid not null,
    checklist_id uuid not null references checklists (id) on delete cascade,
    card_id      uuid not null references cards (id) on delete cascade,
    text         text not null check (char_length(text) between 1 and 500),
    position     text collate "C" not null,
    done         boolean not null default false,
    done_by      uuid references users (id),
    done_at      timestamptz,
    created_by   uuid references users (id),
    created_at   timestamptz not null default now()
);
create index checklist_items_checklist_idx on checklist_items (checklist_id);
create index checklist_items_card_idx on checklist_items (card_id);

-- ---------------------------------------------------------------------------
-- Attachments (files on local disk, or links)
-- ---------------------------------------------------------------------------
create table attachments (
    id           uuid primary key,
    workspace_id uuid not null,
    card_id      uuid not null references cards (id) on delete cascade,
    uploader_id  uuid references users (id),
    kind         text not null check (kind in ('file', 'link')),
    name         text not null check (char_length(name) between 1 and 255),
    url          text check (url is null or char_length(url) <= 2048),
    content_type text check (content_type is null or char_length(content_type) <= 255),
    size_bytes   bigint check (size_bytes is null or size_bytes >= 0),
    sha256       text check (sha256 is null or char_length(sha256) = 64),
    created_at   timestamptz not null default now(),
    check ((kind = 'link') = (url is not null))
);
create index attachments_card_idx on attachments (card_id);

-- ---------------------------------------------------------------------------
-- Comments (one level of replies; soft delete keeps the thread readable)
-- ---------------------------------------------------------------------------
create table comments (
    id           uuid primary key,
    workspace_id uuid not null,
    card_id      uuid not null references cards (id) on delete cascade,
    author_id    uuid references users (id),
    parent_id    uuid references comments (id) on delete cascade,
    body         text not null check (char_length(body) <= 10000),
    created_at   timestamptz not null default now(),
    edited_at    timestamptz,
    deleted_at   timestamptz
);
create index comments_card_idx on comments (card_id, created_at);

-- ---------------------------------------------------------------------------
-- Watching cards and lists
-- ---------------------------------------------------------------------------
create table card_watchers (
    card_id      uuid not null references cards (id) on delete cascade,
    user_id      uuid not null,
    workspace_id uuid not null,
    created_at   timestamptz not null default now(),
    primary key (card_id, user_id),
    constraint card_watchers_member_fk foreign key (workspace_id, user_id)
        references workspace_members (workspace_id, user_id) on delete cascade
);

create table list_watchers (
    list_id      uuid not null references lists (id) on delete cascade,
    user_id      uuid not null,
    workspace_id uuid not null,
    created_at   timestamptz not null default now(),
    primary key (list_id, user_id),
    constraint list_watchers_member_fk foreign key (workspace_id, user_id)
        references workspace_members (workspace_id, user_id) on delete cascade
);

-- ---------------------------------------------------------------------------
-- Activity history (append-only; names are copied at the time of the event so
-- history stays readable after renames)
-- ---------------------------------------------------------------------------
create table activities (
    id           uuid primary key,
    workspace_id uuid not null,
    board_id     uuid not null,
    card_id      uuid references cards (id) on delete cascade,
    list_id      uuid,
    actor_id     uuid references users (id),
    kind         text not null check (char_length(kind) between 1 and 40),
    data         jsonb not null default '{}',
    created_at   timestamptz not null default now(),
    constraint activities_board_fk foreign key (workspace_id, board_id)
        references boards (workspace_id, id) on delete cascade on update cascade
);
create index activities_card_idx on activities (card_id, created_at desc);
create index activities_board_idx on activities (board_id, created_at desc);

-- ---------------------------------------------------------------------------
-- In-app notifications
-- ---------------------------------------------------------------------------
create table notifications (
    id           uuid primary key,
    workspace_id uuid not null,
    user_id      uuid not null,
    actor_id     uuid references users (id),
    kind         text not null check (char_length(kind) between 1 and 40),
    board_id     uuid,
    card_id      uuid references cards (id) on delete cascade,
    data         jsonb not null default '{}',
    created_at   timestamptz not null default now(),
    read_at      timestamptz,
    constraint notifications_member_fk foreign key (workspace_id, user_id)
        references workspace_members (workspace_id, user_id) on delete cascade
);
create index notifications_user_idx on notifications (user_id, created_at desc);
create index notifications_unread_idx on notifications (user_id) where read_at is null;
-- One due-date reminder per card, person and due date.
create unique index notifications_reminder_unique
    on notifications (card_id, user_id, (data ->> 'due_at')) where kind = 'due_soon';

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------
alter table card_assignees enable row level security;
alter table card_assignees force row level security;
alter table labels enable row level security;
alter table labels force row level security;
alter table card_labels enable row level security;
alter table card_labels force row level security;
alter table checklists enable row level security;
alter table checklists force row level security;
alter table checklist_items enable row level security;
alter table checklist_items force row level security;
alter table attachments enable row level security;
alter table attachments force row level security;
alter table comments enable row level security;
alter table comments force row level security;
alter table card_watchers enable row level security;
alter table card_watchers force row level security;
alter table list_watchers enable row level security;
alter table list_watchers force row level security;
alter table activities enable row level security;
alter table activities force row level security;
alter table notifications enable row level security;
alter table notifications force row level security;

-- Card children: visible with their card, written by those who can edit it.
create policy card_assignees_select on card_assignees for select
    using (workspace_id = tc_current_workspace() and exists (select 1 from cards c where c.id = card_assignees.card_id));
create policy card_assignees_insert on card_assignees for insert
    with check (
        workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_edit_card(card_id)
        and tc_user_can_view_board(user_id, tc_card_board(card_id))
    );
create policy card_assignees_delete on card_assignees for delete
    using (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_edit_card(card_id));

create policy labels_select on labels for select
    using (workspace_id = tc_current_workspace() and exists (select 1 from boards b where b.id = labels.board_id));
create policy labels_insert on labels for insert
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_edit_board(board_id));
create policy labels_update on labels for update
    using (workspace_id = tc_current_workspace() and tc_can_edit_board(board_id))
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_edit_board(board_id));
create policy labels_delete on labels for delete
    using (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_edit_board(board_id));

create policy card_labels_select on card_labels for select
    using (workspace_id = tc_current_workspace() and exists (select 1 from cards c where c.id = card_labels.card_id));
create policy card_labels_insert on card_labels for insert
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_edit_card(card_id));
create policy card_labels_delete on card_labels for delete
    using (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_edit_card(card_id));

create policy checklists_select on checklists for select
    using (workspace_id = tc_current_workspace() and exists (select 1 from cards c where c.id = checklists.card_id));
create policy checklists_insert on checklists for insert
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_edit_card(card_id));
create policy checklists_update on checklists for update
    using (workspace_id = tc_current_workspace() and tc_can_edit_card(card_id))
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_edit_card(card_id));
create policy checklists_delete on checklists for delete
    using (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_edit_card(card_id));

create policy checklist_items_select on checklist_items for select
    using (workspace_id = tc_current_workspace() and exists (select 1 from cards c where c.id = checklist_items.card_id));
create policy checklist_items_insert on checklist_items for insert
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_edit_card(card_id));
create policy checklist_items_update on checklist_items for update
    using (workspace_id = tc_current_workspace() and tc_can_edit_card(card_id))
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_edit_card(card_id));
create policy checklist_items_delete on checklist_items for delete
    using (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_edit_card(card_id));

create policy attachments_select on attachments for select
    using (workspace_id = tc_current_workspace() and exists (select 1 from cards c where c.id = attachments.card_id));
create policy attachments_insert on attachments for insert
    with check (
        workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_edit_card(card_id)
        and uploader_id = tc_current_user()
    );
create policy attachments_delete on attachments for delete
    using (workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_edit_card(card_id));

-- Comments: anyone who can edit the card writes; authors edit their own;
-- authors and board managers delete (soft delete is an update).
create policy comments_select on comments for select
    using (workspace_id = tc_current_workspace() and exists (select 1 from cards c where c.id = comments.card_id));
create policy comments_insert on comments for insert
    with check (
        workspace_id = tc_current_workspace() and tc_workspace_writable() and tc_can_edit_card(card_id)
        and author_id = tc_current_user()
    );
create policy comments_update on comments for update
    using (
        workspace_id = tc_current_workspace()
        and (author_id = tc_current_user() or coalesce(tc_can_manage_board(tc_card_board(card_id)), false))
    )
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable());

-- Watching is personal; everyone with access sees who watches (for notifications).
create policy card_watchers_select on card_watchers for select
    using (workspace_id = tc_current_workspace() and exists (select 1 from cards c where c.id = card_watchers.card_id));
create policy card_watchers_insert on card_watchers for insert
    with check (
        workspace_id = tc_current_workspace() and user_id = tc_current_user()
        and exists (select 1 from cards c where c.id = card_watchers.card_id)
    );
create policy card_watchers_delete on card_watchers for delete
    using (workspace_id = tc_current_workspace() and user_id = tc_current_user());

create policy list_watchers_select on list_watchers for select
    using (workspace_id = tc_current_workspace() and exists (select 1 from lists l where l.id = list_watchers.list_id));
create policy list_watchers_insert on list_watchers for insert
    with check (
        workspace_id = tc_current_workspace() and user_id = tc_current_user()
        and exists (select 1 from lists l where l.id = list_watchers.list_id)
    );
create policy list_watchers_delete on list_watchers for delete
    using (workspace_id = tc_current_workspace() and user_id = tc_current_user());

-- Activities: append-only, written by the acting user. Only board_id may change
-- (a card or list moved to another board takes its history along).
create policy activities_select on activities for select
    using (workspace_id = tc_current_workspace() and exists (select 1 from boards b where b.id = activities.board_id));
create policy activities_insert on activities for insert
    with check (
        workspace_id = tc_current_workspace() and actor_id = tc_current_user() and tc_workspace_writable()
        and tc_can_edit_board(board_id)
    );
create policy activities_update on activities for update
    using (workspace_id = tc_current_workspace() and tc_can_edit_board(board_id))
    with check (workspace_id = tc_current_workspace() and tc_can_edit_board(board_id));

-- Notifications: each person sees and marks their own, in any context. They are
-- created inside a workspace context, only for members of that workspace.
create policy notifications_select on notifications for select
    using (user_id = tc_current_user());
create policy notifications_insert on notifications for insert
    with check (
        workspace_id = tc_current_workspace()
        and exists (
            select 1 from workspace_members m
            where m.workspace_id = notifications.workspace_id and m.user_id = notifications.user_id
        )
    );
create policy notifications_update on notifications for update
    using (user_id = tc_current_user())
    with check (user_id = tc_current_user());

-- ---------------------------------------------------------------------------
-- Least-privilege grants
-- ---------------------------------------------------------------------------
grant execute on function
    tc_card_board(uuid), tc_can_edit_card(uuid), tc_user_can_view_board(uuid, uuid)
    to tc_app;
grant select, insert, delete on card_assignees to tc_app;
grant select, insert, update, delete on labels to tc_app;
grant select, insert, delete on card_labels to tc_app;
grant select, insert, update, delete on checklists to tc_app;
grant select, insert, update, delete on checklist_items to tc_app;
grant select, insert, delete on attachments to tc_app;
grant select, insert, update on comments to tc_app;
grant select, insert, delete on card_watchers to tc_app;
grant select, insert, delete on list_watchers to tc_app;
grant select, insert on activities to tc_app;
grant update (board_id) on activities to tc_app;
grant select, insert on notifications to tc_app;
grant update (read_at) on notifications to tc_app;
