# Writes a plain-text snapshot of the core records (ids, names, ordering, counts)
# of a Kanban Craft database, for before/after comparisons around upgrades.
# Read-only. Output may contain personal data: it is written under .data\ (not
# versioned).
#
#   powershell -ExecutionPolicy Bypass -File scripts\snapshot-db.ps1 -Out .data\snapshot-before.txt

param([string]$Database = '', [Parameter(Mandatory = $true)][string]$Out)
. "$PSScriptRoot\common.ps1"
Import-TcEnv
if (-not $Database) { $Database = Get-TcDatabaseName }
$wasRunning = Test-TcPgRunning
Start-TcPg
$sql = @"
select 'users', count(*)::text, string_agg(id::text || ' ' || email::text || ' admin=' || is_instance_admin, '; ' order by id) from users
union all select 'sessions', count(*)::text, '' from sessions
union all select 'instance', '', initialized_at is not null || ' open=' || open_registration from instance_state
union all select 'workspaces', count(*)::text, string_agg(id::text || ' ' || name, '; ' order by id) from workspaces
union all select 'members', count(*)::text, string_agg(workspace_id::text || ' ' || user_id::text || ' ' || role, '; ' order by workspace_id, user_id) from workspace_members
union all select 'boards', count(*)::text, string_agg(id::text || ' ' || title || ' archived=' || (archived_at is not null), '; ' order by id) from boards
union all select 'lists', count(*)::text, string_agg(id::text || ' ' || board_id::text || ' ' || title || ' @' || position || ' archived=' || (archived_at is not null), '; ' order by board_id, position) from lists
union all select 'cards', count(*)::text, string_agg(id::text || ' ' || list_id::text || ' ' || title || ' @' || position || ' archived=' || (archived_at is not null), '; ' order by list_id, position) from cards;
"@
$env:PGPASSWORD = $env:TC_PG_SUPERUSER_PASSWORD
try {
    $rows = & (Join-Path (Get-TcPgBin) 'psql.exe') -X -A -t -F ' | ' -h 127.0.0.1 -p (Get-TcPgPort) -U postgres -d $Database -c $sql
    if ($LASTEXITCODE -ne 0) { throw 'snapshot query failed' }
    New-Item -ItemType Directory -Force (Split-Path $Out) | Out-Null
    $rows | Set-Content -Path $Out -Encoding utf8
    Write-Host "Snapshot written to $Out"
} finally {
    Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
    if (-not $wasRunning) { Stop-TcPg }
}
