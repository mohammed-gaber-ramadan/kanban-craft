-- Alpha remediation: people who leave a private board on their own (or lose
-- access to private boards by a role change) are unassigned from its cards.
--
-- Leaving runs with the leaver's own rights, which may be read-only (a board
-- viewer). Two narrow additions make that possible, while they can still see
-- the board:
--   * anyone may remove their OWN assignment (never someone else's);
--   * anyone may record the matching "member_unassigned" activity about
--     themselves on a board they can see.
-- Forward-only; no data is changed by this migration.

drop policy card_assignees_delete on card_assignees;
create policy card_assignees_delete on card_assignees for delete
    using (
        workspace_id = tc_current_workspace() and tc_workspace_writable()
        and (tc_can_edit_card(card_id) or user_id = tc_current_user())
    );

drop policy activities_insert on activities;
create policy activities_insert on activities for insert
    with check (
        workspace_id = tc_current_workspace() and actor_id = tc_current_user() and tc_workspace_writable()
        and (
            tc_can_edit_board(board_id)
            or (
                kind = 'member_unassigned'
                and data->>'user_id' = tc_current_user()::text
                and exists (select 1 from boards b where b.id = activities.board_id)
            )
        )
    );
