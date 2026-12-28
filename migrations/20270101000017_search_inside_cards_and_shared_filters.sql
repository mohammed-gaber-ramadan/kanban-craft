-- Smarter Kanban, part 2 (v0.6.0, ADR-0038): search also finds comments,
-- attachment names and checklist items, and a saved filter can be shared with
-- the people of its board.
--
-- Forward-only. Saved filters that exist stay private to their owner.

-- ------------------------------------------------------------------ search

-- A comment as people read it: pictures left out, mentions and links by their
-- text, no Markdown marks. Used for the search index and for excerpts, so an
-- excerpt never shows an identifier or an address.
create function tc_comment_text(p_body text) returns text
language sql immutable parallel safe as $$
    select regexp_replace(
        regexp_replace(
            regexp_replace(
                regexp_replace(p_body, '!\[[^\]]*\]\([^)]*\)', ' ', 'g'),
                '@\[([^\]]*)\]\([^)]*\)', '@\1', 'g'),
            '\[([^\]]*)\]\([^)]*\)', '\1', 'g'),
        '[*_`#>~]+', '', 'g')
$$;

-- Kept with the comment, so searching never has to read every body. A deleted
-- comment has no body, and so nothing to find. File names and addresses count
-- as separate words, as they do in what people type.
--
-- There is no GIN index on purpose: under row-level security PostgreSQL may
-- only use one for operators marked leakproof, and text search isn't.
alter table comments add column search tsvector generated always as (
    case when deleted_at is null
         then to_tsvector('simple', translate(tc_comment_text(body), '._-/@', '     ')) end
) stored;

create index comments_workspace_idx on comments (workspace_id);
create index checklist_items_workspace_idx on checklist_items (workspace_id);
create index attachments_workspace_idx on attachments (workspace_id);

-- What the caller can find inside the open cards of the current workspace:
-- comments and replies (p_query, words by their beginning), attachment names
-- and checklist items (p_patterns, every word anywhere).
--
-- The boards the caller can see are worked out once and everything else is
-- limited to them: same answer as row-level security gives row by row, in a
-- fraction of the time. Nothing outside those boards is read into the result,
-- not even as a number.
--
-- At most three rows per card and kind, with how many more there are.
create function tc_search_inside(p_query text, p_patterns text[], p_options text, p_limit int)
returns table (
    kind text, id uuid, text text, more bigint,
    card_id uuid, card_title text, card_done boolean, list_title text, board_id uuid, board_title text,
    person text, created_at timestamptz, content_type text, is_link boolean,
    checklist_title text, done boolean, due_at timestamptz)
language sql stable security definer set search_path = public set application_name = 'tc_system' as $$
    with q as (
        select case when p_query = '' then null else to_tsquery('simple', p_query) end as tsq
    ), open_cards as materialized (
        select c.id, c.title, c.due_complete, l.title as list_title, b.id as board_id, b.title as board_title
        from boards b
        join lists l on l.board_id = b.id and l.archived_at is null
        join cards c on c.list_id = l.id and c.archived_at is null
        where b.workspace_id = tc_current_workspace() and b.archived_at is null
          and tc_user_can_view_board(tc_current_user(), b.id)
    ), hits as (
        select 'comment' as kind, m.id, m.card_id, ts_rank(m.search, q.tsq) as rank, m.created_at
        from comments m, q
        where m.workspace_id = tc_current_workspace() and m.deleted_at is null and m.search @@ q.tsq
        union all
        select 'file', a.id, a.card_id, 0, a.created_at
        from attachments a
        where a.workspace_id = tc_current_workspace() and cardinality(p_patterns) > 0 and a.name ilike all (p_patterns)
        union all
        -- What is still to do comes first.
        select 'item', i.id, i.card_id, case when i.done then 0 else 1 end, i.created_at
        from checklist_items i
        where i.workspace_id = tc_current_workspace() and cardinality(p_patterns) > 0 and i.text ilike all (p_patterns)
    ), per_card as (
        select h.*, o.title, o.due_complete, o.list_title, o.board_id, o.board_title,
               row_number() over (partition by h.kind, h.card_id order by h.rank desc, h.created_at desc, h.id) as n,
               count(*) over (partition by h.kind, h.card_id) as total,
               max(h.rank) over (partition by h.kind, h.card_id) as best,
               max(h.created_at) over (partition by h.kind, h.card_id) as newest
        from hits h join open_cards o on o.id = h.card_id
    ), shown as (
        select p.*, row_number() over (partition by p.kind order by p.best desc, p.newest desc, p.card_id, p.n) as k
        from per_card p where p.n <= 3
    )
    select s.kind, s.id,
           coalesce(case when s.kind = 'comment' then ts_headline('simple', tc_comment_text(m.body), q.tsq, p_options) end, a.name, i.text),
           case when s.n = least(s.total, 3) then s.total - s.n else 0 end,
           s.card_id, s.title, s.due_complete, s.list_title, s.board_id, s.board_title,
           case s.kind when 'comment' then w.display_name when 'item' then z.display_name end,
           s.created_at, a.content_type, coalesce(a.kind = 'link', false),
           k.title, coalesce(i.done, false), i.due_at
    from shown s cross join q
    left join comments m on s.kind = 'comment' and m.id = s.id
    left join users w on w.id = m.author_id
    left join attachments a on s.kind = 'file' and a.id = s.id
    left join checklist_items i on s.kind = 'item' and i.id = s.id
    left join checklists k on k.id = i.checklist_id
    left join users z on z.id = i.assignee_id
    where s.k <= greatest(1, least(p_limit, 50))
    order by s.kind, s.k
$$;
revoke all on function tc_search_inside(text, text[], text, int) from public;
grant execute on function tc_search_inside(text, text[], text, int) to tc_app;

-- ---------------------------------------------------------- shared filters

-- A shared filter is only a way to look at a board: it shows to people who can
-- see that board, and gives each of them the cards they may see anyway.
alter table saved_filters add column shared boolean not null default false;

drop policy saved_filters_select on saved_filters;
create policy saved_filters_select on saved_filters for select
    using (workspace_id = tc_current_workspace() and (user_id = tc_current_user() or shared)
           and exists (select 1 from boards b where b.id = saved_filters.board_id));

-- Sharing is for people who work on the board; keeping one to yourself is for everyone.
drop policy saved_filters_insert on saved_filters;
create policy saved_filters_insert on saved_filters for insert
    with check (workspace_id = tc_current_workspace() and user_id = tc_current_user() and tc_workspace_writable()
                and (not shared or tc_can_edit_board(board_id))
                and exists (select 1 from boards b where b.id = saved_filters.board_id));

-- Its owner, and for a shared one whoever manages the board.
drop policy saved_filters_update on saved_filters;
create policy saved_filters_update on saved_filters for update
    using (workspace_id = tc_current_workspace()
           and (user_id = tc_current_user() or (shared and tc_can_manage_board(board_id))))
    with check (workspace_id = tc_current_workspace() and tc_workspace_writable()
                and case when user_id = tc_current_user() then not shared or tc_can_edit_board(board_id)
                         else shared and tc_can_manage_board(board_id) end);

drop policy saved_filters_delete on saved_filters;
create policy saved_filters_delete on saved_filters for delete
    using (workspace_id = tc_current_workspace() and tc_workspace_writable()
           and (user_id = tc_current_user() or (shared and tc_can_manage_board(board_id))));

-- Whoever manages the board can take a shared filter off it; its owner keeps
-- it, private again. (An ordinary update can't: the changed row is one the
-- manager is no longer allowed to see.)
create function tc_stop_sharing_filter(p_board uuid, p_filter uuid) returns boolean
language sql security definer set search_path = public set application_name = 'tc_system' as $$
    with done as (
        update saved_filters f set shared = false, updated_at = now()
        where f.id = p_filter and f.board_id = p_board and f.workspace_id = tc_current_workspace() and f.shared
          and tc_workspace_writable() and tc_user_can_view_board(tc_current_user(), f.board_id)
          and (f.user_id = tc_current_user() or tc_can_manage_board(f.board_id))
        returning 1)
    select exists (select 1 from done)
$$;
revoke all on function tc_stop_sharing_filter(uuid, uuid) from public;
grant execute on function tc_stop_sharing_filter(uuid, uuid) to tc_app;
