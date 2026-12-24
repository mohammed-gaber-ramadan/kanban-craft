-- Kanban Craft, Phase 1E (v0.2.0 Alpha): productivity and insights.
--   * card priorities (existing cards: 0 = no priority)
--   * full-text search of card titles and descriptions (PostgreSQL built-in)
--   * personal saved board filters (one may be the board's preferred filter)
--   * recently visited boards (for the personal dashboard)
-- Forward-only. Adds columns with defaults and new tables; changes no data.

-- ---------------------------------------------------------------------------
-- Priorities: 0 none, 1 low, 2 medium, 3 high, 4 urgent.
-- ---------------------------------------------------------------------------
alter table cards add column priority smallint not null default 0
    constraint cards_priority_check check (priority between 0 and 4);

-- ---------------------------------------------------------------------------
-- Search: a stored, generated text-search vector (titles weigh more than
-- descriptions). The 'simple' configuration keeps every word in any language
-- (no English-only stemming), so RTL and mixed-language content also match.
-- ---------------------------------------------------------------------------
alter table cards add column search tsvector generated always as (
    setweight(to_tsvector('simple', coalesce(title, '')), 'A')
    || setweight(to_tsvector('simple', coalesce(description, '')), 'B')
) stored;
create index cards_search_idx on cards using gin (search);
create index cards_workspace_due_idx on cards (workspace_id, due_at) where archived_at is null;

-- ---------------------------------------------------------------------------
-- Saved filters: personal, per board.
-- ---------------------------------------------------------------------------
create table saved_filters (
    id           uuid primary key,
    workspace_id uuid not null,
    board_id     uuid not null,
    user_id      uuid not null references users (id) on delete cascade,
    name         text not null check (char_length(name) between 1 and 60),
    query        text not null check (char_length(query) <= 2000),
    is_default   boolean not null default false,
    created_at   timestamptz not null default now(),
    updated_at   timestamptz not null default now(),
    constraint saved_filters_board_fk foreign key (workspace_id, board_id)
        references boards (workspace_id, id) on delete cascade on update cascade,
    constraint saved_filters_name_unique unique (board_id, user_id, name)
);
create unique index saved_filters_default_idx on saved_filters (board_id, user_id) where is_default;

alter table saved_filters enable row level security;
alter table saved_filters force row level security;
create policy saved_filters_select on saved_filters for select
    using (workspace_id = tc_current_workspace() and user_id = tc_current_user()
           and exists (select 1 from boards b where b.id = saved_filters.board_id));
create policy saved_filters_insert on saved_filters for insert
    with check (workspace_id = tc_current_workspace() and user_id = tc_current_user() and tc_workspace_writable()
                and exists (select 1 from boards b where b.id = saved_filters.board_id));
create policy saved_filters_update on saved_filters for update
    using (workspace_id = tc_current_workspace() and user_id = tc_current_user())
    with check (workspace_id = tc_current_workspace() and user_id = tc_current_user() and tc_workspace_writable());
create policy saved_filters_delete on saved_filters for delete
    using (workspace_id = tc_current_workspace() and user_id = tc_current_user() and tc_workspace_writable());
grant select, insert, update, delete on saved_filters to tc_app;

-- ---------------------------------------------------------------------------
-- Board visits: the caller's recently opened boards (one row per board).
-- ---------------------------------------------------------------------------
create table board_visits (
    workspace_id uuid not null,
    board_id     uuid not null,
    user_id      uuid not null references users (id) on delete cascade,
    visited_at   timestamptz not null default now(),
    primary key (user_id, board_id),
    constraint board_visits_board_fk foreign key (workspace_id, board_id)
        references boards (workspace_id, id) on delete cascade on update cascade
);
create index board_visits_recent_idx on board_visits (user_id, visited_at desc);

alter table board_visits enable row level security;
alter table board_visits force row level security;
create policy board_visits_select on board_visits for select
    using (workspace_id = tc_current_workspace() and user_id = tc_current_user()
           and exists (select 1 from boards b where b.id = board_visits.board_id));
create policy board_visits_insert on board_visits for insert
    with check (workspace_id = tc_current_workspace() and user_id = tc_current_user()
                and exists (select 1 from boards b where b.id = board_visits.board_id));
create policy board_visits_update on board_visits for update
    using (workspace_id = tc_current_workspace() and user_id = tc_current_user())
    with check (workspace_id = tc_current_workspace() and user_id = tc_current_user());
grant select, insert, update on board_visits to tc_app;
