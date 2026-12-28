-- Searching inside cards looked every match up in a list of all open cards of
-- the workspace. A word that is in thousands of comments took over a second.
-- Now only the cards that matched are looked up. What is found, and for whom,
-- stays the same.
create or replace function tc_search_inside(p_query text, p_patterns text[], p_options text, p_limit int)
returns table (
    kind text, id uuid, text text, more bigint,
    card_id uuid, card_title text, card_done boolean, list_title text, board_id uuid, board_title text,
    person text, created_at timestamptz, content_type text, is_link boolean,
    checklist_title text, done boolean, due_at timestamptz)
language sql stable security definer set search_path = public set application_name = 'tc_system' as $$
    with q as (
        select case when p_query = '' then null else to_tsquery('simple', p_query) end as tsq
    ), open_boards as materialized (
        select b.id, b.title
        from boards b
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
        select h.*, c.title, c.due_complete, l.title as list_title, o.id as board_id, o.title as board_title,
               row_number() over (partition by h.kind, h.card_id order by h.rank desc, h.created_at desc, h.id) as n,
               count(*) over (partition by h.kind, h.card_id) as total,
               max(h.rank) over (partition by h.kind, h.card_id) as best,
               max(h.created_at) over (partition by h.kind, h.card_id) as newest
        from hits h
        join cards c on c.id = h.card_id and c.archived_at is null
        join lists l on l.id = c.list_id and l.archived_at is null
        join open_boards o on o.id = l.board_id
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
