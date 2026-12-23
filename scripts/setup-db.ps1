# One-time (idempotent) local database setup for Kanban Craft on Windows.
#
#  1. Creates .env from .env.example with fresh random passwords (if missing).
#  2. Initialises a private PostgreSQL cluster in .data\postgres (if missing),
#     listening on 127.0.0.1 only, port 54329 by default (never the default 5432,
#     so other local PostgreSQL installations are untouched).
#  3. Starts it and creates the roles tc_owner (schema owner, may create test
#     databases) and tc_app (restricted: NOSUPERUSER, NOBYPASSRLS) plus the
#     application database and the browser-test database named in .env
#     (kanban_craft and kanban_craft_e2e for new installations).
#
# Usage:  powershell -ExecutionPolicy Bypass -File scripts\setup-db.ps1

. "$PSScriptRoot\common.ps1"
$root = Get-TcRoot
$envFile = Join-Path $root '.env'

if (-not (Test-Path $envFile)) {
    Write-Host '==> Creating .env with new random secrets' -ForegroundColor Cyan
    $port = Get-TcPgPort
    $super = New-TcSecret
    $owner = New-TcSecret
    $app = New-TcSecret
    $content = (Get-Content (Join-Path $root '.env.example') -Raw)
    $content = $content.Replace('__PG_PORT__', "$port").Replace('__SUPERUSER_PASSWORD__', $super)
    $content = $content.Replace('__OWNER_PASSWORD__', $owner).Replace('__APP_PASSWORD__', $app)
    Set-Content -Path $envFile -Value $content -Encoding ascii -NoNewline
}
Import-TcEnv $envFile

$bin = Get-TcPgBin
$data = Get-TcPgData
if (-not (Test-Path (Join-Path $data 'PG_VERSION'))) {
    Write-Host "==> Initialising PostgreSQL cluster in $data" -ForegroundColor Cyan
    New-Item -ItemType Directory -Force (Split-Path $data) | Out-Null
    $pwFile = Join-Path ([System.IO.Path]::GetTempPath()) ("tc-pg-" + [guid]::NewGuid().ToString('N') + '.txt')
    Set-Content -Path $pwFile -Value $env:TC_PG_SUPERUSER_PASSWORD -Encoding ascii -NoNewline
    try {
        & (Join-Path $bin 'initdb.exe') -D $data -U postgres --pwfile=$pwFile -E UTF8 --no-locale --auth=scram-sha-256 | Out-Host
        if ($LASTEXITCODE -ne 0) { throw 'initdb failed' }
    } finally {
        Remove-Item $pwFile -Force -ErrorAction SilentlyContinue
    }
    $conf = Join-Path $data 'postgresql.conf'
    Add-Content -Path $conf -Encoding ascii -Value @"

# --- Kanban Craft local development settings ---
listen_addresses = '127.0.0.1'
port = $(Get-TcPgPort)
max_connections = 100
shared_buffers = 128MB
log_min_duration_statement = 250
"@
}

Start-TcPg

$ownerPw = $env:TC_PG_OWNER_PASSWORD
$appPw = $env:TC_PG_APP_PASSWORD
if (-not $ownerPw -or -not $appPw) { throw '.env must define TC_PG_OWNER_PASSWORD and TC_PG_APP_PASSWORD' }

Write-Host '==> Creating roles and databases (idempotent)' -ForegroundColor Cyan
# A release package has no browser tests, so it gets no test database.
$appDb = Get-TcDatabaseName
$e2eDb = if ((Test-TcRelease) -or (-not $env:TC_E2E_DATABASE_URL)) { '' } else {
    $e2eName = Get-TcDatabaseName 'TC_E2E_DATABASE_URL' 'kanban_craft_e2e'
    "select 'create database $e2eName owner tc_owner' where not exists (select 1 from pg_database where datname = '$e2eName') \gexec"
}
Invoke-TcPsql 'postgres' @"
do `$`$
begin
  if not exists (select 1 from pg_roles where rolname = 'tc_owner') then
    create role tc_owner login createdb nosuperuser nocreaterole noreplication nobypassrls password '$ownerPw';
  else
    alter role tc_owner login createdb nosuperuser nocreaterole noreplication nobypassrls password '$ownerPw';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'tc_app') then
    create role tc_app login nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '$appPw';
  else
    alter role tc_app login nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '$appPw';
  end if;
end
`$`$;
select 'create database $appDb owner tc_owner' where not exists (select 1 from pg_database where datname = '$appDb') \gexec
$e2eDb
"@

Write-Host ''
Write-Host 'Database ready.' -ForegroundColor Green
Write-Host "  Cluster : $data (127.0.0.1:$(Get-TcPgPort))"
Write-Host '  Next    : powershell -ExecutionPolicy Bypass -File scripts\start.ps1'
