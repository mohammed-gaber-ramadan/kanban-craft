# Rehearses upgrading a database to this version, and going back.
#
#  A. The published v0.3.0 program fills a new, throwaway database. This version
#     then upgrades it, and every value that existed before must be unchanged.
#     The old program must refuse the upgraded database, and must work again on
#     the backup taken before the upgrade (that is the way back).
#  B. With -CopyOf <database>: the same upgrade on a copy of that database. The
#     original is only read (pg_dump); the copy is dropped afterwards. Only
#     table names and row counts are printed, never contents.
#
# Databases are named tc_rehearsal_*; files stay in test-results\rehearsal.
#
#   powershell -ExecutionPolicy Bypass -File scripts\rehearse-upgrade.ps1 [-CopyOf <database>]

param([string]$CopyOf = '')
. "$PSScriptRoot\common.ps1"
$ErrorActionPreference = 'Stop'
$root = Get-TcRoot
Set-Location $root
Import-TcEnv
Start-TcPg

$new = Join-Path $env:CARGO_TARGET_DIR 'release\kanban-craft.exe'
$oldRoot = Join-Path $root 'release\KanbanCraft-0.3.0-alpha-windows-x64'
$old = Join-Path $oldRoot 'bin\kanban-craft.exe'
foreach ($p in $new, $old) { if (-not (Test-Path $p)) { throw "Missing: $p" } }
$work = Join-Path $root ('test-results\rehearsal\' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Force $work | Out-Null
$bin = Get-TcPgBin
$pgPort = Get-TcPgPort
$port = 8797
$base = "http://127.0.0.1:$port"
$appUrl = $env:TC_DATABASE_URL
$ownerUrl = $env:TC_DATABASE_OWNER_URL
$env:TC_BIND = "127.0.0.1:$port"
$env:TC_ALLOWED_ORIGINS = $base
# Never the real attachments folder, also not for a copy of real data.
$env:TC_DATA_DIR = Join-Path $work 'data'
$made = New-Object System.Collections.Generic.List[string]

function New-Database([string]$Name) {
    if ($Name -notlike 'tc_rehearsal_*') { throw "Refusing to create $Name" }
    Invoke-TcPsql 'postgres' "drop database if exists $Name with (force); create database $Name owner tc_owner;" | Out-Null
    $made.Add($Name)
}
function Invoke-Pg([string]$Tool, [string[]]$Arguments) {
    $env:PGPASSWORD = $env:TC_PG_SUPERUSER_PASSWORD
    try {
        $out = & (Join-Path $bin "$Tool.exe") -h 127.0.0.1 -p $pgPort -U postgres @Arguments
        if ($LASTEXITCODE -ne 0) { throw "$Tool failed" }
        return $out
    } finally { Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue }
}
function Read-Sql([string]$Database, [string]$Sql) { return Invoke-Pg 'psql' @('-X', '-A', '-t', '-q', '-d', $Database, '-c', $Sql) }
function Start-Server([string]$Exe, [string]$Database, [switch]$MayFail) {
    $env:TC_DATABASE_URL = $appUrl -replace '/[^/]+$', "/$Database"
    $env:TC_DATABASE_OWNER_URL = $ownerUrl -replace '/[^/]+$', "/$Database"
    $log = Join-Path $work ("server-{0:HHmmssfff}.log" -f (Get-Date))
    $folder = if ($Exe -eq $old) { $oldRoot } else { $root }
    $p = Start-Process -FilePath $Exe -PassThru -WindowStyle Hidden -WorkingDirectory $folder -RedirectStandardOutput $log -RedirectStandardError "$log.err"
    for ($i = 0; $i -lt 150; $i++) {
        if ($p.HasExited) {
            if ($MayFail) { return $null }
            throw "The server stopped at once; see $log"
        }
        try { if ((Invoke-WebRequest -UseBasicParsing "$base/readyz" -TimeoutSec 2).StatusCode -eq 200) { return $p } } catch { }
        Start-Sleep -Milliseconds 200
    }
    Stop-Process -Id $p.Id -Force
    throw "The server did not become ready; see $log"
}
function Stop-Server($p) { if ($p -and -not $p.HasExited) { Stop-Process -Id $p.Id -Force; $p.WaitForExit() } }
function Invoke-Api([string]$Method, [string]$Path, $Body, $Session) {
    $a = @{ UseBasicParsing = $true; Method = $Method; Uri = "$base/api/$Path"; WebSession = $Session; Headers = @{ 'X-TC-Request' = '1' } }
    if ($null -ne $Body) { $a.Body = [Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $Body -Compress -Depth 8)); $a.ContentType = 'application/json; charset=utf-8' }
    $r = Invoke-WebRequest @a
    if ($r.Content) { return $r.Content | ConvertFrom-Json }
}
# The columns every table has now, and a fingerprint of all values in them.
function Get-Columns([string]$Database) {
    $sql = "select table_name || '|' || string_agg(quote_ident(column_name), ', ' order by ordinal_position) from information_schema.columns where table_schema = 'public' and table_name <> '_sqlx_migrations' and is_generated = 'NEVER' and exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = table_name and c.relkind = 'r') group by table_name order by table_name"
    $map = [ordered]@{}
    foreach ($line in Read-Sql $Database $sql) { $t, $c = $line -split '\|', 2; $map[$t] = $c }
    return $map
}
function Get-Fingerprints([string]$Database, $Columns) {
    $map = [ordered]@{}
    foreach ($t in $Columns.Keys) {
        $map[$t] = (Read-Sql $Database "set timezone = 'UTC'; select count(*) || ' rows ' || coalesce(md5(string_agg(h, '' order by h)), '-') from (select md5(x::text) as h from (select $($Columns[$t]) from public.""$t"") x) y")
    }
    return $map
}
function Compare-Fingerprints($Before, $After, [string]$What) {
    $rows = 0
    foreach ($t in $Before.Keys) {
        if ($Before[$t] -ne $After[$t]) { throw "$What`: $t differs ($($Before[$t]) / $($After[$t]))" }
        $rows += [int]($Before[$t] -split ' ')[0]
    }
    Write-Host "PASS  $What`: $($Before.Count) tables, $rows rows, every earlier value identical" -ForegroundColor Green
}
function Get-Migrations([string]$Database) { return [int](Read-Sql $Database 'select count(*) from _sqlx_migrations where success') }

$server = $null
try {
    Write-Host '== A. A new database from the published v0.3.0' -ForegroundColor Cyan
    New-Database 'tc_rehearsal_a'
    $server = Start-Server $old 'tc_rehearsal_a'
    $s = New-Object Microsoft.PowerShell.Commands.WebRequestSession
    $creds = @{ email = 'rehearsal@example.test'; display_name = 'Rehearsal'; password = 'upgrade rehearsal passphrase' }
    Invoke-Api POST 'auth/register' $creds $s | Out-Null
    $ws = (Invoke-Api POST 'workspaces' @{ name = 'Rehearsal' } $s).workspace.id
    $board = (Invoke-Api POST "workspaces/$ws/boards" @{ title = 'Dates' } $s).board.id
    $list = (Invoke-Api POST "workspaces/$ws/boards/$board/lists" @{ title = 'To do' } $s).list.id
    # Days as people in three zones stored them: their own midnight.
    $starts = '2026-03-01T22:00:00Z', '2026-07-10T04:00:00Z', '2026-12-31T15:00:00Z', $null
    $cards = foreach ($start in $starts) {
        $c = (Invoke-Api POST "workspaces/$ws/boards/$board/lists/$list/cards" @{ title = "Starts $start" } $s).card.id
        Invoke-Api PUT "workspaces/$ws/boards/$board/cards/$c/dates" @{ start_at = $start; due_at = '2027-02-01T15:30:00Z'; due_complete = $false; reminder_minutes = 60 } $s | Out-Null
        $cl = (Invoke-Api POST "workspaces/$ws/boards/$board/cards/$c/checklists" @{ title = 'Steps' } $s)
        $c
    }
    Stop-Server $server
    $from = Get-Migrations 'tc_rehearsal_a'
    $columns = Get-Columns 'tc_rehearsal_a'
    $before = Get-Fingerprints 'tc_rehearsal_a' $columns
    $backup = Join-Path $work 'before-upgrade.dump'
    Invoke-Pg 'pg_dump' @('-d', 'tc_rehearsal_a', '-Fc', '-f', $backup) | Out-Null

    $sw = [Diagnostics.Stopwatch]::StartNew()
    $server = Start-Server $new 'tc_rehearsal_a'
    $sw.Stop()
    Compare-Fingerprints $before (Get-Fingerprints 'tc_rehearsal_a' $columns) "Upgrade $from -> $(Get-Migrations 'tc_rehearsal_a') migrations (ready in $($sw.ElapsedMilliseconds) ms)"
    $timed = Read-Sql 'tc_rehearsal_a' 'select count(*) from cards where start_has_time'
    if ($timed -ne '0') { throw "$timed cards were given a start time nobody chose" }
    Write-Host 'PASS  No existing start was given a time' -ForegroundColor Green
    $s = New-Object Microsoft.PowerShell.Commands.WebRequestSession
    Invoke-Api POST 'auth/sign-in' @{ email = $creds.email; password = $creds.password } $s | Out-Null
    $seen = (Invoke-Api GET "workspaces/$ws/boards/$board" $null $s).board.cards
    if (@($seen).Count -ne 4) { throw 'The upgraded server does not show the four cards' }
    Invoke-Api PUT "workspaces/$ws/boards/$board/cards/$($cards[0])/dates" @{ start_at = '2026-03-02T07:15:00Z'; start_has_time = $true; due_at = '2027-02-01T15:30:00Z'; due_complete = $false; reminder_minutes = 60 } $s | Out-Null
    if ((Read-Sql 'tc_rehearsal_a' 'select count(*) from cards where start_has_time') -ne '1') { throw 'A start time was not saved after the upgrade' }
    Write-Host 'PASS  Signing in, reading and saving a start time work after the upgrade' -ForegroundColor Green
    Stop-Server $server; $server = $null

    $server = Start-Server $old 'tc_rehearsal_a' -MayFail
    if ($server) { throw 'The old program accepted the upgraded database' }
    Write-Host 'PASS  The old program refuses the upgraded database instead of damaging it' -ForegroundColor Green

    New-Database 'tc_rehearsal_b'
    Invoke-Pg 'pg_restore' @('-d', 'tc_rehearsal_b', '--no-owner', '--role=tc_owner', $backup) | Out-Null
    $server = Start-Server $old 'tc_rehearsal_b'
    Compare-Fingerprints $before (Get-Fingerprints 'tc_rehearsal_b' $columns) 'Going back: backup restored, old program running'
    $s = New-Object Microsoft.PowerShell.Commands.WebRequestSession
    Invoke-Api POST 'auth/sign-in' @{ email = $creds.email; password = $creds.password } $s | Out-Null
    if (@((Invoke-Api GET "workspaces/$ws/boards/$board" $null $s).board.cards).Count -ne 4) { throw 'The old program does not show the four cards' }
    Write-Host 'PASS  Signing in and reading work with the old program again' -ForegroundColor Green
    Stop-Server $server; $server = $null

    if ($CopyOf) {
        Write-Host "== B. A copy of $CopyOf" -ForegroundColor Cyan
        $copy = Join-Path $work 'copy.dump'
        Invoke-Pg 'pg_dump' @('-d', $CopyOf, '-Fc', '-f', $copy) | Out-Null
        New-Database 'tc_rehearsal_copy'
        Invoke-Pg 'pg_restore' @('-d', 'tc_rehearsal_copy', '--no-owner', '--role=tc_owner', $copy) | Out-Null
        [IO.File]::Delete($copy) # may hold personal data
        $from = Get-Migrations 'tc_rehearsal_copy'
        # Work the server does by itself at start (scheduled automations) isn't the upgrade's.
        $env:TC_AUTOMATION_WORKER = 'false'
        $columns = Get-Columns 'tc_rehearsal_copy'
        $before = Get-Fingerprints 'tc_rehearsal_copy' $columns
        $server = Start-Server $new 'tc_rehearsal_copy'
        Compare-Fingerprints $before (Get-Fingerprints 'tc_rehearsal_copy' $columns) "Copy upgraded $from -> $(Get-Migrations 'tc_rehearsal_copy') migrations"
        $timed = Read-Sql 'tc_rehearsal_copy' 'select count(*) from cards where start_has_time'
        $days = Read-Sql 'tc_rehearsal_copy' 'select count(*) from cards where start_at is not null'
        if ($timed -ne '0' -and $from -lt 11) { throw "$timed cards were given a start time nobody chose" }
        Write-Host "PASS  $days existing start dates stay days without a time" -ForegroundColor Green
        Stop-Server $server; $server = $null
    }
    Write-Host 'Rehearsal passed.' -ForegroundColor Green
} finally {
    Stop-Server $server
    foreach ($db in $made) { Invoke-TcPsql 'postgres' "drop database if exists $db with (force);" | Out-Null }
}
