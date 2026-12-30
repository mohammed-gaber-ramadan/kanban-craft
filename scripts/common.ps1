# Shared helpers for the Kanban Craft Windows scripts.
# Dot-source it:  . "$PSScriptRoot\common.ps1"
# Works with Windows PowerShell 5.1 and PowerShell 7.

$ErrorActionPreference = 'Stop'
# Started from PowerShell 7 or an app that brings its own, Windows PowerShell finds
# modules made for the other one first and then lacks commands such as Get-FileHash.
if ($PSVersionTable.PSVersion.Major -le 5) { $env:PSModulePath = (Join-Path $PSHOME 'Modules') + ';' + $env:PSModulePath }
$script:Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path

function Get-TcRoot { return $script:Root }

# Project-local Rust toolchain (scripts\install-rust.ps1): rustup and Cargo live in
# .tools\, so Kanban Craft depends on no other project's folders. These variables
# are set for this process only — nothing global is changed. If the local
# toolchain is missing, whatever rustup/cargo is installed is used, with Cargo's
# download cache still kept inside this project.
if (-not $env:TC_KEEP_CARGO_HOME) {
    $env:CARGO_HOME = Join-Path $script:Root '.tools\cargo-home'
    $localRustup = Join-Path $script:Root '.tools\rustup'
    if (Test-Path (Join-Path $env:CARGO_HOME 'bin\cargo.exe')) {
        $env:RUSTUP_HOME = $localRustup
        $env:PATH = (Join-Path $env:CARGO_HOME 'bin') + ';' + $env:PATH
    }
}
# TC_TARGET_DIR builds somewhere else (e.g. quality gates while a running
# instance holds target\release\kanban-craft.exe); the launchers never set it.
$env:CARGO_TARGET_DIR = if ($env:TC_TARGET_DIR) { $env:TC_TARGET_DIR } else { Join-Path $script:Root 'target' }

function Import-TcEnv([string]$Path = (Join-Path $script:Root '.env')) {
    if (-not (Test-Path $Path)) { return }
    foreach ($line in Get-Content $Path) {
        $t = $line.Trim()
        if ($t -eq '' -or $t.StartsWith('#')) { continue }
        $idx = $t.IndexOf('=')
        if ($idx -lt 1) { continue }
        $name = $t.Substring(0, $idx).Trim()
        $value = $t.Substring($idx + 1).Trim().Trim('"')
        Set-Item -Path "Env:$name" -Value $value
    }
}

# The database named by a connection URL setting (e.g. TC_DATABASE_URL). Existing
# installations keep the database they were created with (trello_craft before
# the rename to Kanban Craft); new ones get kanban_craft from .env.example.
function Get-TcDatabaseName([string]$Setting = 'TC_DATABASE_URL', [string]$Default = 'kanban_craft') {
    $url = (Get-Item "Env:$Setting" -ErrorAction SilentlyContinue).Value
    if (-not $url) { return $Default }
    $name = ($url -split '/')[-1].Split('?')[0]
    if ($name -notmatch '^[A-Za-z0-9_]+$') { throw "$Setting names an unexpected database: $name" }
    return $name
}

function Test-TcPgBinAvailable {
    try { $null = Get-TcPgBin; return $true } catch { return $false }
}

function Get-TcPgBin {
    if ($env:TC_PG_BIN -and (Test-Path (Join-Path $env:TC_PG_BIN 'pg_ctl.exe'))) { return $env:TC_PG_BIN }
    $local = Join-Path $script:Root '.tools\pgsql\bin'
    if (Test-Path (Join-Path $local 'pg_ctl.exe')) { return $local }
    $cmd = Get-Command pg_ctl.exe -ErrorAction SilentlyContinue
    if ($cmd) { return (Split-Path $cmd.Source) }
    throw 'PostgreSQL 16+ binaries not found. Run scripts\install-postgres.ps1 or set TC_PG_BIN.'
}

function Get-TcPgData {
    if ($env:TC_PG_DATA) { return $env:TC_PG_DATA }
    return (Join-Path $script:Root '.data\postgres')
}

function Get-TcPgPort {
    if ($env:TC_PG_PORT) { return [int]$env:TC_PG_PORT }
    return 54329
}

function New-TcSecret([int]$Bytes = 24) {
    $buf = New-Object byte[] $Bytes
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    $rng.GetBytes($buf)
    $rng.Dispose()
    # URL-safe, no characters that need escaping in connection strings.
    return ([Convert]::ToBase64String($buf)).Replace('+', 'A').Replace('/', 'B').Replace('=', '')
}

function Test-TcPgRunning {
    $bin = Get-TcPgBin
    & (Join-Path $bin 'pg_ctl.exe') status -D (Get-TcPgData) *> $null
    return ($LASTEXITCODE -eq 0)
}

function Start-TcPg {
    if (Test-TcPgRunning) { Write-Host 'PostgreSQL is already running.'; return }
    $bin = Get-TcPgBin
    $data = Get-TcPgData
    $port = Get-TcPgPort
    $log = Join-Path (Split-Path $data) 'postgres.log'
    Write-Host "Starting PostgreSQL on 127.0.0.1:$port ..."
    # No -Wait and no output redirection, on purpose:
    #  - In Windows PowerShell 5.1, Start-Process -Wait also waits for every child
    #    process, and the database server that pg_ctl launches never exits. This
    #    made start.ps1 hang whenever PostgreSQL was not already running.
    #  - Redirected output files would be inherited and kept locked by the server.
    # pg_ctl -w itself waits until the server accepts connections; its messages go
    # to the -l log file.
    $p = Start-Process -FilePath (Join-Path $bin 'pg_ctl.exe') -PassThru -WindowStyle Hidden `
        -ArgumentList @('start', '-D', "`"$data`"", '-l', "`"$log`"", '-w', '-t', '60', '-o', "`"-p $port`"")
    $null = $p.Handle # Windows PowerShell 5.1 needs the handle cached to read ExitCode later.
    if (-not $p.WaitForExit(90000)) { throw "PostgreSQL did not start within 90 seconds; see $log" }
    if ($p.ExitCode -ne 0 -or -not (Test-TcPgRunning)) {
        throw "PostgreSQL failed to start (pg_ctl exit code $($p.ExitCode)); see $log"
    }
    Write-Host "PostgreSQL started on 127.0.0.1:$port."
}

function Stop-TcPg {
    if (-not (Test-TcPgRunning)) { Write-Host 'PostgreSQL is not running.'; return }
    # "fast" mode rolls back open transactions and shuts down cleanly (no saved data
    # is lost). -D targets only this project's own cluster.
    & (Join-Path (Get-TcPgBin) 'pg_ctl.exe') stop -D (Get-TcPgData) -m fast -w -t 60 | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL did not stop cleanly; see .data\postgres.log' }
}

function Invoke-TcPsql([string]$Database, [string]$Sql) {
    $bin = Get-TcPgBin
    $env:PGPASSWORD = $env:TC_PG_SUPERUSER_PASSWORD
    try {
        $Sql | & (Join-Path $bin 'psql.exe') -X -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -p (Get-TcPgPort) -U postgres -d $Database -f - | Out-Host
        if ($LASTEXITCODE -ne 0) { throw "psql failed on database $Database" }
    } finally {
        Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
    }
}

function Invoke-TcChecked([string]$What, [scriptblock]$Block) {
    Write-Host "==> $What" -ForegroundColor Cyan
    & $Block
    if ($LASTEXITCODE -ne 0) { throw "$What failed (exit $LASTEXITCODE)" }
}

# ---------------------------------------------------------------------------
# Application server helpers (used by start.ps1, launch.ps1 and shutdown.ps1)
# ---------------------------------------------------------------------------

# A ready-made release package (scripts\package-release.ps1) carries release.json
# and a prebuilt server in bin\; it never builds anything.
function Test-TcRelease { return (Test-Path (Join-Path $script:Root 'release.json')) }

function Get-TcServerDir {
    if (Test-TcRelease) { return (Join-Path $script:Root 'bin') }
    return (Join-Path $script:Root 'target\release')
}

function Get-TcServerExe { return (Join-Path (Get-TcServerDir) 'kanban-craft.exe') }

function Get-TcPort {
    if ($env:TC_BIND) { return [int](($env:TC_BIND -split ':')[-1]) }
    return 8787
}

# Newest modification time (UTC) among files under the given project paths.
function Get-TcLatestWrite([string[]]$Paths, [string]$Filter = '*') {
    $max = [datetime]::MinValue
    foreach ($rel in $Paths) {
        $full = Join-Path $script:Root $rel
        if (-not (Test-Path $full)) { continue }
        $item = Get-Item $full
        if ($item.PSIsContainer) {
            $f = Get-ChildItem $full -Recurse -File -Filter $Filter -ErrorAction SilentlyContinue |
                Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
            if ($f -and $f.LastWriteTimeUtc -gt $max) { $max = $f.LastWriteTimeUtc }
        } elseif ($item.LastWriteTimeUtc -gt $max) { $max = $item.LastWriteTimeUtc }
    }
    return $max
}

function Test-TcServerBuildNeeded {
    if (Test-TcRelease) { return $false }
    $exe = Get-TcServerExe
    if (-not (Test-Path $exe)) { return $true }
    return ((Get-TcLatestWrite @('crates', 'migrations', 'Cargo.toml', 'Cargo.lock')) -gt (Get-Item $exe).LastWriteTimeUtc)
}

function Test-TcWebBuildNeeded {
    if (Test-TcRelease) { return $false }
    $index = Join-Path $script:Root 'dist\index.html'
    if (-not (Test-Path $index)) { return $true }
    $sources = Get-TcLatestWrite @('web\src', 'web\public', 'web\index.html', 'web\vite.config.ts', 'web\tsconfig.app.json', 'package-lock.json')
    return ($sources -gt (Get-Item $index).LastWriteTimeUtc)
}

function Test-TcDocsBuildNeeded {
    $index = Join-Path $script:Root 'dist\docs\index.html'
    if (-not (Test-Path $index)) { return $true }
    $docs = Get-TcLatestWrite @('docs') '*.md'
    $builder = Get-TcLatestWrite @('scripts\build-docs.mjs')
    $newest = if ($docs -gt $builder) { $docs } else { $builder }
    return ($newest -gt (Get-Item $index).LastWriteTimeUtc)
}

# The Claude Desktop extension (scripts\build-extension.ps1), offered for
# download on the Developer integrations page.
function Get-TcExtensionFile { return (Join-Path $script:Root 'target\extension\kanban-craft.mcpb') }

function Test-TcExtensionBuildNeeded {
    if (Test-TcRelease) { return $false }
    $file = Get-TcExtensionFile
    if (-not (Test-Path $file)) { return $true }
    $sources = Get-TcLatestWrite @('crates\tc-bridge', 'packaging\claude-desktop', 'scripts\build-extension.ps1')
    return ($sources -gt (Get-Item $file).LastWriteTimeUtc)
}

# The web build empties dist, so the extension is put back after it.
function Copy-TcExtension {
    $file = Get-TcExtensionFile
    if (-not (Test-Path $file) -or -not (Test-Path (Join-Path $script:Root 'dist'))) { return }
    $to = Join-Path $script:Root 'dist\downloads'
    New-Item -ItemType Directory -Force $to | Out-Null
    Copy-Item $file $to -Force
}

# Builds only what is missing or out of date (everything with -Force).
function Invoke-TcBuild([switch]$Force) {
    if (Test-TcRelease) {
        if (-not (Test-Path (Get-TcServerExe))) { throw 'This package is incomplete: bin\kanban-craft.exe is missing.' }
        Write-Host 'Ready-made release: nothing to build.'
        return
    }
    Push-Location $script:Root
    try {
        if (-not (Test-Path (Join-Path $script:Root 'node_modules'))) {
            Invoke-TcChecked 'Installing web dependencies (npm ci)' { npm ci }
        }
        if ($Force -or (Test-TcWebBuildNeeded)) {
            Invoke-TcChecked 'Building the web app and documents' { npm run build }
        } elseif (Test-TcDocsBuildNeeded) {
            Invoke-TcChecked 'Building the documents' { npm run build:docs }
        } else {
            Write-Host 'Web app is up to date.'
        }
        if ($Force -or (Test-TcServerBuildNeeded)) {
            Invoke-TcChecked 'Building the server (release; the first build takes a few minutes)' { cargo build --release -p tc-app }
        } else {
            Write-Host 'Server is up to date.'
        }
        # Kanban Craft works without it, so a failure here must not stop it from starting.
        if ($Force -or (Test-TcExtensionBuildNeeded)) {
            try { & (Join-Path $PSScriptRoot 'build-extension.ps1') }
            catch { Write-Warning "The Claude Desktop extension wasn't built: $_" }
        } else {
            Copy-TcExtension
        }
    } finally {
        Pop-Location
    }
}

# Kanban Craft server processes started from this project's own build folder only.
# Copies built before the rename run as trello-craft.exe; they are recognised
# too, so Stop (and Start's "already running" check) still find them.
function Get-TcServerProcesses {
    $folder = if (Test-TcRelease) { 'bin\' } else { 'target\' }
    $prefix = Join-Path $script:Root $folder
    $found = @(Get-Process -Name 'kanban-craft', 'trello-craft' -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -and $_.Path.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) })
    # The leading comma keeps a one-item result an array (so .Count is always set).
    return , $found
}

function Test-TcServerReady([int]$Port = (Get-TcPort)) {
    try {
        $r = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$Port/readyz" -TimeoutSec 2
        return ($r.StatusCode -eq 200 -and $r.Content -match '"ready"')
    } catch { return $false }
}

# A TCP listener, with its process details when Windows makes them available.
function Get-TcPortOwner([int]$Port) {
    try {
        $c = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($c) {
            $process = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue
            if ($process) { return $process }
            return [pscustomobject]@{ ProcessName = $null; Id = $c.OwningProcess }
        }
    } catch {
        # CIM can be unavailable to the account that runs Kanban Craft.
        $client = New-Object System.Net.Sockets.TcpClient
        try {
            $client.Connect([System.Net.IPAddress]::Loopback, $Port)
            return [pscustomobject]@{ ProcessName = $null; Id = $null }
        } catch {
            return $null
        } finally {
            $client.Dispose()
        }
    }
    return $null
}

# Asks this project's server to shut down gracefully by sending Ctrl+C to its own
# console (the same as pressing Ctrl+C in its window). Only if it does not exit in
# time is it force-stopped; database writes are transactional, so saved data is
# never affected.
function Stop-TcServer([int]$TimeoutSec = 15) {
    $procs = Get-TcServerProcesses
    if ($procs.Count -eq 0) { Write-Host 'Kanban Craft is not running.'; return }
    $helper = Join-Path $PSScriptRoot 'send-ctrl-c.ps1'
    foreach ($p in $procs) {
        Write-Host "Stopping Kanban Craft (process $($p.Id)) ..."
        $h = Start-Process powershell -PassThru -WindowStyle Hidden `
            -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$helper`"", $p.Id)
        $null = $h.WaitForExit(10000)
    }
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    while ((Get-TcServerProcesses).Count -gt 0 -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 300 }
    $left = Get-TcServerProcesses
    if ($left.Count -gt 0) {
        Write-Warning 'Kanban Craft did not stop in time; forcing it to stop (saved data is not affected).'
        foreach ($p in $left) { Stop-Process -InputObject $p -Force -ErrorAction SilentlyContinue }
    } else {
        Write-Host 'Kanban Craft stopped gracefully.'
    }
}

# How many migrations this version has. A release package carries the count in
# release.json (its migrations are built into the program); a source checkout
# counts the migration files.
function Get-TcMigrationCount {
    if (Test-TcRelease) { return [int]((Get-Content (Join-Path $script:Root 'release.json') -Raw | ConvertFrom-Json).migrations) }
    return @(Get-ChildItem (Join-Path $script:Root 'migrations') -Filter '*.sql').Count
}

# Backs up the application database (verified) when the server is about to apply
# new migrations to existing data, so every upgrade can be undone. Does nothing
# for a fresh database or an up-to-date one. Returns the backup file, if any.
function Backup-TcBeforeUpgrade {
    $available = Get-TcMigrationCount
    $db = Get-TcDatabaseName
    $env:PGPASSWORD = $env:TC_PG_SUPERUSER_PASSWORD
    try {
        $psql = Join-Path (Get-TcPgBin) 'psql.exe'
        # Two steps: on a brand-new database the migrations table doesn't exist
        # yet, and PostgreSQL rejects a query naming it even inside a CASE.
        $exists = & $psql -X -A -t -q -h 127.0.0.1 -p (Get-TcPgPort) -U postgres -d $db `
            -c "select to_regclass('public._sqlx_migrations') is not null"
        if ($LASTEXITCODE -ne 0) { throw "could not read the migration state of $db" }
        $applied = 0
        if ("$exists".Trim() -eq 't') {
            $applied = & $psql -X -A -t -q -h 127.0.0.1 -p (Get-TcPgPort) -U postgres -d $db `
                -c 'select count(*) from _sqlx_migrations where success'
            if ($LASTEXITCODE -ne 0) { throw "could not read the migration state of $db" }
        }
    } finally {
        Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
    }
    $applied = [int]("$applied".Trim())
    if ($applied -gt 0 -and $applied -lt $available) {
        Write-Host "Database upgrade pending ($applied of $available migrations applied): taking a verified backup first."
        $file = & (Join-Path $PSScriptRoot 'backup-db.ps1') -Database $db -Label "before-migration-$($applied + 1)"
        return ($file | Select-Object -Last 1)
    }
    return $null
}

# ---------------------------------------------------------------------------
# Backups (used by backup-db.ps1, restore-db.ps1 and launch.ps1)
# ---------------------------------------------------------------------------

# The folder with uploaded files and other data of the application.
function Get-TcDataDir {
    $dir = if ($env:TC_DATA_DIR) { $env:TC_DATA_DIR } else { '.data/app' }
    if (-not [IO.Path]::IsPathRooted($dir)) { $dir = Join-Path $script:Root $dir }
    return [IO.Path]::GetFullPath($dir)
}

# Runs one PostgreSQL program as the administrator of the local cluster, who sees
# every row (row-level security hides them from everybody else).
function Invoke-TcPgTool([string]$Tool, [string[]]$Arguments) {
    $env:PGPASSWORD = $env:TC_PG_SUPERUSER_PASSWORD
    try {
        $out = & (Join-Path (Get-TcPgBin) "$Tool.exe") -h 127.0.0.1 -p (Get-TcPgPort) -U postgres @Arguments
        if ($LASTEXITCODE -ne 0) { throw "$Tool failed (exit $LASTEXITCODE)" }
        return $out
    } finally {
        Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
    }
}

# The answer of a query as text, one line per row.
function Read-TcSql([string]$Database, [string]$Sql) {
    return Invoke-TcPgTool 'psql' @('-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-d', $Database, '-c', $Sql)
}

# "table=rows" for every table of a database, as one line.
function Get-TcRowCounts([string]$Database) {
    $sql = "select string_agg(format('%s=%s', c.relname, (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from public.%I', c.relname), false, true, '')))[1]::text), ', ' order by c.relname) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r'"
    return "$(Read-TcSql $Database $sql)".Trim()
}

function Test-TcDatabase([string]$Database) {
    return ("$(Read-TcSql 'postgres' "select count(*) from pg_database where datname = '$Database'")".Trim() -eq '1')
}

# The note a restore keeps while it exchanges the old data for the new.
function Get-TcRestoreJournal { return (Join-Path $script:Root '.data\restore-journal.json') }

# Finishes or undoes an exchange that was interrupted (a crash, a power cut). The
# files are exchanged first and the databases last, in one transaction: so if the
# old database has its new name everything is done, and otherwise the files go back.
function Complete-TcRestore {
    $journal = Get-TcRestoreJournal
    if (-not (Test-Path $journal)) { return }
    $j = Get-Content $journal -Raw -Encoding UTF8 | ConvertFrom-Json
    if (Test-TcDatabase $j.old_database) {
        Write-Host 'A restore was interrupted after its last step: the restored data is in place.' -ForegroundColor Yellow
    } else {
        Write-Host 'A restore did not finish: going back to the data from before it.' -ForegroundColor Yellow
        if (Test-Path $j.old_files) {
            if (Test-Path $j.files) { Move-Item -LiteralPath $j.files -Destination $j.new_files }
            Move-Item -LiteralPath $j.old_files -Destination $j.files
        } elseif (-not $j.had_files -and (Test-Path $j.files)) {
            Move-Item -LiteralPath $j.files -Destination $j.new_files
        }
    }
    [IO.File]::Delete($journal)
}
