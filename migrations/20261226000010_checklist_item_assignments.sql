-- Card Details V2: a checklist item can have one responsible person and its own
-- due date and time (ADR-0027).
--
-- Both are optional and start empty: existing items keep their text, order and
-- progress, and nothing is guessed. The due moment is a timestamptz (an instant),
-- like card due dates. Forward-only.

alter table checklist_items
    add column assignee_id uuid,
    add column due_at timestamptz,
    -- Someone who leaves the workspace is unassigned; the item stays.
    add constraint checklist_items_assignee_fk foreign key (workspace_id, assignee_id)
        references workspace_members (workspace_id, user_id) on delete set null (assignee_id);

create index checklist_items_assignee_idx on checklist_items (workspace_id, assignee_id)
    where assignee_id is not null;

-- Anyone may be released from an item (a board viewer who leaves a private
-- board releases their own items with their own rights); every other change
-- still needs edit rights, and only people who can see the board can be
-- assigned. A trigger rather than the policy checks the person, so ticking an
-- item never fails because of who was assigned earlier.
create function tc_checklist_item_guard() returns trigger
language plpgsql
as $$
begin
    if tg_op = 'UPDATE' then
        if new.assignee_id is null and old.assignee_id is not null
           and to_jsonb(new) - 'assignee_id' = to_jsonb(old) - 'assignee_id' then
            return new;
        end if;
        if not tc_can_edit_card(old.card_id) then
            raise exception 'checklist item: not allowed' using errcode = '42501';
        end if;
    end if;
    if new.assignee_id is not null
       and (tg_op = 'INSERT' or new.assignee_id is distinct from old.assignee_id)
       and not coalesce(tc_user_can_view_board(new.assignee_id, tc_card_board(new.card_id)), false) then
        raise exception 'checklist item: this person cannot see the board' using errcode = '42501';
    end if;
    return new;
end
$$;

create trigger checklist_items_guard
    before insert or update on checklist_items
    for each row execute function tc_checklist_item_guard();

-- What the trigger limits to "remove my own assignment".
create policy checklist_items_release_own on checklist_items for update
    using (
        workspace_id = tc_current_workspace() and tc_workspace_writable()
        and assignee_id = tc_current_user()
    )
    with check (
        workspace_id = tc_current_workspace() and tc_workspace_writable()
        and assignee_id is null
    );

-- The matching history entry, as migration 6 allows for card assignments.
drop policy activities_insert on activities;
create policy activities_insert on activities for insert
    with check (
        workspace_id = tc_current_workspace() and actor_id = tc_current_user() and tc_workspace_writable()
        and (
            tc_can_edit_board(board_id)
            or (
                kind in ('member_unassigned', 'checklist_item_unassigned')
                and data->>'user_id' = tc_current_user()::text
                and exists (select 1 from boards b where b.id = activities.board_id)
            )
        )
    );
