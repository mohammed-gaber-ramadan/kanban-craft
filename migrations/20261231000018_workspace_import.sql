-- Loading an exported workspace as a new one (v0.6.0, ADR-0039).
--
-- An import is one transaction. The application checks and renumbers every row
-- first; tc_import_rows() writes them, and only into a workspace that the same
-- person created in the same transaction. So it can't add to, or look into,
-- anything that is already there.

-- Who wrote something, when that person has no account here. The id stays empty:
-- nobody is given someone else's words.
alter table comments add column author_name text check (char_length(author_name) <= 100);
alter table activities add column actor_name text check (char_length(actor_name) <= 100);
alter table attachments
    add column uploader_name text check (char_length(uploader_name) <= 100),
    -- An upload whose file was not in the import (data only, missing, damaged).
    add column unavailable boolean not null default false;
alter table time_entries add column user_name text check (char_length(user_name) <= 100);

-- Where a workspace came from, and what could not be taken over.
create table workspace_imports (
    id           uuid primary key,
    workspace_id uuid not null unique references workspaces (id) on delete cascade,
    user_id      uuid references users (id) on delete set null,
    file_name    text not null check (char_length(file_name) <= 255),
    sha256       text not null check (char_length(sha256) = 64),
    source       jsonb not null,
    result       jsonb not null,
    created_at   timestamptz not null default now()
);
create index workspace_imports_user_idx on workspace_imports (user_id, sha256);
alter table workspace_imports enable row level security;
alter table workspace_imports force row level security;
grant select, insert on workspace_imports to tc_app;
create policy workspace_imports_select on workspace_imports for select
    using (user_id = tc_current_user()
           or (workspace_id = tc_current_workspace()
               and coalesce(tc_current_role() in ('owner', 'admin'), false)));
create policy workspace_imports_insert on workspace_imports for insert
    with check (workspace_id = tc_current_workspace() and user_id = tc_current_user()
                and coalesce(tc_current_role() = 'owner', false));
create policy tc_system on workspace_imports to tc_owner
    using (tc_system_is_running()) with check (tc_system_is_running());

create function tc_importing() returns boolean language sql stable
as $$ select coalesce(current_setting('tc.importing', true), '') = 'on' $$;

-- Imported cards have the field values they had, and nothing more.
create or replace function tc_apply_field_defaults() returns trigger language plpgsql as $$
begin
    if tc_importing() then
        return new;
    end if;
    insert into card_field_values (card_id, field_id, board_id, workspace_id, value)
    select new.id, f.id, f.board_id, f.workspace_id, f.default_value
    from custom_fields f
    where f.board_id = new.board_id and f.default_value is not null
    on conflict do nothing;
    return new;
end
$$;

-- What happened long ago starts no rule and repeats no card.
create or replace function tc_enqueue_rules() returns trigger language plpgsql as $$
declare
    depth int := coalesce(nullif(current_setting('tc.automation_depth', true), '')::int, 0);
begin
    if tc_importing() then
        return new;
    end if;
    insert into jobs (workspace_id, kind, payload, dedupe_key)
    select a.workspace_id, 'automation',
           jsonb_build_object('automation_id', a.id, 'run_as', a.created_by, 'reason', 'event',
                              'activity_id', new.id, 'card_id', new.card_id, 'depth', depth),
           'evt:' || a.id || ':' || new.id
    from automations a
    where a.board_id = new.board_id and a.enabled and a.kind = 'rule' and new.kind = any(a.events)
      and a.id is distinct from new.automation_id
    on conflict (dedupe_key) do nothing;

    -- Repeating cards: completing one schedules its next occurrence.
    if new.kind = 'card_completed' and new.card_id is not null
       and exists (select 1 from cards c where c.id = new.card_id and c.recurrence is not null) then
        insert into jobs (workspace_id, kind, payload, dedupe_key)
        values (new.workspace_id, 'repeat',
                jsonb_build_object('card_id', new.card_id, 'board_id', new.board_id, 'run_as', new.actor_id, 'depth', depth),
                'repeat:' || new.id)
        on conflict (dedupe_key) do nothing;
    end if;
    return new;
end
$$;

-- The current workspace was created by this person in this very transaction, to
-- be filled by an import.
create function tc_import_open() returns boolean
language sql stable security definer
set search_path = public
set application_name = 'tc_system'
as $$
    select exists (
        select 1 from workspaces w
        where w.id = tc_current_workspace() and w.created_by = tc_current_user()
          and w.imported_at is not null and w.xmin = pg_current_xact_id()::xid)
$$;
revoke all on function tc_import_open() from public;
grant execute on function tc_import_open() to tc_app;

-- Writes rows of one table into the workspace being imported. Every row has the
-- same columns. The workspace is always the current one, whatever a row says.
create function tc_import_rows(p_table text, p_rows jsonb) returns bigint
language plpgsql security definer
set search_path = public
set application_name = 'tc_system'
as $$
declare
    cols text;
    n bigint;
begin
    if not tc_import_open() then
        raise exception 'import: this workspace is not being imported' using errcode = '42501';
    end if;
    if p_table <> all (array['workspace_extensions', 'templates', 'boards', 'board_members', 'board_extensions',
            'lists', 'labels', 'custom_fields', 'automations', 'cards', 'card_assignees', 'card_labels',
            'card_field_values', 'card_dependencies', 'card_links', 'card_votes', 'card_watchers',
            'list_watchers', 'time_entries', 'checklists', 'checklist_items', 'attachments', 'comments',
            'activities']) then
        raise exception 'import: unknown table' using errcode = '42501';
    end if;
    select string_agg(quote_ident(k), ', ' order by k) into cols
    from jsonb_object_keys(p_rows -> 0) k where k <> 'workspace_id';
    if cols is null then
        return 0;
    end if;
    perform set_config('tc.importing', 'on', true);
    execute format(
        'insert into %1$I (workspace_id, %2$s) select $1, %2$s from jsonb_populate_recordset(null::%1$I, $2)',
        p_table, cols) using tc_current_workspace(), p_rows;
    get diagnostics n = row_count;
    -- An automation from a file never runs before someone has looked at it.
    if p_table = 'automations' then
        update automations set enabled = false, next_run_at = null
        where workspace_id = tc_current_workspace() and (enabled or next_run_at is not null);
    -- A time zone this server doesn't know would stop the card from repeating.
    elsif p_table = 'cards' then
        update cards set recurrence = recurrence - 'timezone'
        where workspace_id = tc_current_workspace() and recurrence ? 'timezone'
          and not exists (select 1 from pg_timezone_names z where z.name = cards.recurrence ->> 'timezone');
    end if;
    return n;
end
$$;
revoke all on function tc_import_rows(text, jsonb) from public;
grant execute on function tc_import_rows(text, jsonb) to tc_app;

-- For cleaning up after a stop: whether an import into this workspace was completed.
create function tc_import_completed(p_workspace uuid) returns boolean
language sql stable security definer
set search_path = public
set application_name = 'tc_system'
as $$ select exists (select 1 from workspace_imports where workspace_id = p_workspace) $$;
revoke all on function tc_import_completed(uuid) from public;
grant execute on function tc_import_completed(uuid) to tc_app;
