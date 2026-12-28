-- Cards added from a CSV file (v0.6.0, ADR-0039). The person's browser reads the
-- file and chooses an id for the import; the row here makes sending it twice
-- harmless. The file itself is never stored.
create table card_imports (
    id           uuid primary key,
    workspace_id uuid not null references workspaces (id) on delete cascade,
    board_id     uuid not null references boards (id) on delete cascade,
    user_id      uuid references users (id) on delete set null,
    file_name    text not null check (char_length(file_name) <= 255),
    result       jsonb not null,
    created_at   timestamptz not null default now()
);
create index card_imports_board_idx on card_imports (board_id, created_at);
alter table card_imports enable row level security;
alter table card_imports force row level security;
grant select, insert on card_imports to tc_app;
create policy card_imports_select on card_imports for select
    using (workspace_id = tc_current_workspace() and user_id = tc_current_user());
create policy card_imports_insert on card_imports for insert
    with check (workspace_id = tc_current_workspace() and user_id = tc_current_user()
                and coalesce(tc_can_edit_board(board_id), false));
create policy tc_system on card_imports to tc_owner
    using (tc_system_is_running()) with check (tc_system_is_running());

-- After thousands of new rows the database still plans as if a board had a
-- handful, until its own housekeeping comes by a minute later. An import asks for
-- fresh statistics, so that the board opens quickly at once.
create function tc_refresh_statistics() returns void
language plpgsql security definer
set search_path = public
set application_name = 'tc_system'
as $$
begin
    -- Another import is doing it.
    if not pg_try_advisory_xact_lock(hashtext('tc_refresh_statistics')) then
        return;
    end if;
    analyze boards, lists, cards, labels, card_labels, card_assignees, card_watchers, custom_fields,
        card_field_values, card_dependencies, card_links, card_votes, time_entries, checklists,
        checklist_items, attachments, comments, activities;
end
$$;
revoke all on function tc_refresh_statistics() from public;
grant execute on function tc_refresh_statistics() to tc_app;
