-- Workspace exports (FR-PRV-01, ADR-0032): who took a copy of a workspace's
-- data, when and with what result. The files themselves live in the data folder
-- for an hour and are not recorded here beyond their name, size and checksum.
-- Forward-only; no existing row changes.

create table workspace_exports (
    id            uuid primary key,
    workspace_id  uuid not null references workspaces (id) on delete cascade,
    user_id       uuid references users (id) on delete set null,
    format        text not null check (format in ('json', 'zip')),
    status        text not null default 'running'
                  check (status in ('running', 'done', 'failed', 'cancelled')),
    -- Why it failed (a stable code).
    error         text check (char_length(error) <= 60),
    file_name     text not null check (char_length(file_name) between 1 and 200),
    size_bytes    bigint check (size_bytes >= 0),
    sha256        text check (char_length(sha256) = 64),
    -- Uploaded files that couldn't be read or had changed on disk.
    problems      integer not null default 0 check (problems >= 0),
    created_at    timestamptz not null default now(),
    finished_at   timestamptz,
    downloaded_at timestamptz
);
create index workspace_exports_workspace_idx on workspace_exports (workspace_id, created_at desc);

alter table workspace_exports enable row level security;
alter table workspace_exports force row level security;

-- Owners and admins only. An archived workspace can be exported too, so these
-- don't ask whether it is writable. Records are never removed by the app.
create policy workspace_exports_select on workspace_exports for select
    using (workspace_id = tc_current_workspace()
           and coalesce(tc_current_role() in ('owner', 'admin'), false));
create policy workspace_exports_insert on workspace_exports for insert
    with check (workspace_id = tc_current_workspace()
                and user_id = tc_current_user()
                and coalesce(tc_current_role() in ('owner', 'admin'), false));
create policy workspace_exports_update on workspace_exports for update
    using (workspace_id = tc_current_workspace() and user_id = tc_current_user())
    with check (workspace_id = tc_current_workspace() and user_id = tc_current_user());

grant select, insert, update on workspace_exports to tc_app;
