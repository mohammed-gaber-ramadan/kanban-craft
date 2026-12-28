# Loads a backup made with scripts\backup-db.ps1.
#
# Without -InPlace this is a rehearsal: the backup is loaded into a new database and
# a new folder beside yours, checked, and removed again. Your data is only read.
# Do that now and then: a backup is only worth something if it can be loaded.
#
#   powershell -ExecutionPolicy Bypass -File scripts\restore-db.ps1 -Backup <file.dump>
#   powershell -ExecutionPolicy Bypass -File scripts\restore-db.ps1 -Backup <file.dump> -InPlace
#
#   -CheckOnly          only look at the files (checksums, version); loads nothing
#   -InPlace            replace the data of this installation with the backup. Asks you
#                       to type the name of the database first
#   -ConfirmDatabase    that name, for a script without a person at the keyboard
#   -EndIntegrations    also end every access token and connected app
#   -Attachments <zip>  the uploaded files, when they aren't beside the backup
#   -AllowMissingFiles  go on although uploaded files are missing or damaged
#   -NoSafetyBackup     don't back up the present data first (when it can't be read)
#   -Keep               keep the rehearsal's database and folder, to look at them
#   -RemoveOld          remove what earlier restores kept. Asks you first
#
# How -InPlace works: everything is prepared and checked in a new database first,
# while Kanban Craft keeps running. Only then it is stopped, the present data is
# backed up, and old and new change places. If anything fails before that, nothing
# has changed. The data from before stays in <database>_before_restore_<time> until
# you remove it with -RemoveOld.
#
# Afterwards everybody has to sign in again and open recovery links don't work.
# Accounts deleted since the backup are deleted again.
#
# Exit codes: 0 done, 1 failed (your data is as it was), 2 not started or not confirmed.

param(
    [string]$Backup = '', [string]$Attachments = '', [switch]$CheckOnly, [switch]$InPlace,
    [string]$ConfirmDatabase = '', [switch]$EndIntegrations, [switch]$AllowMissingFiles,
    [switch]$NoSafetyBackup, [switch]$Keep, [switch]$RemoveOld
)
. "$PSScriptRoot\common.ps1"
$root = Get-TcRoot
Import-TcEnv
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$live = Get-TcDatabaseName
$backups = Join-Path $root '.data\backups'

function Exit-NotStarted([string]$Why) { throw "NOT STARTED: $Why" }

# The person types the name of the database, or a script passes it.
function Confirm-Operator([string]$Question) {
    Write-Host ''
    Write-Host $Question -ForegroundColor Yellow
    $typed = $ConfirmDatabase
    if (-not $typed) {
        if ([Console]::IsInputRedirected) { Exit-NotStarted "Not confirmed: nobody is at the keyboard. Pass -ConfirmDatabase $live to confirm. Nothing was changed." }
        try { $typed = Read-Host "Type the name of the database ($live) to go on, or press Enter to stop" }
        catch { Exit-NotStarted "Not confirmed: this window can't ask. Pass -ConfirmDatabase $live to confirm. Nothing was changed." }
    }
    if ($typed.Trim() -cne $live) { Exit-NotStarted 'Not confirmed. Nothing was changed.' }
}

# Checks the files of a backup without loading them. Throws when they can't be used.
function Read-Backup([string]$Path) {
    $found = $null
    foreach ($p in $Path, (Join-Path $backups $Path)) { if (Test-Path -LiteralPath $p -PathType Leaf) { $found = (Resolve-Path -LiteralPath $p).Path; break } }
    if (-not $found) { throw "There is no file $Path." }
    $found = $found -replace '\.(attachments\.zip|json)$', '.dump'
    if (-not (Test-Path -LiteralPath $found)) { throw "There is no file $found." }
    $folder = Split-Path $found
    $name = [IO.Path]::GetFileNameWithoutExtension($found)
    $noteFile = Join-Path $folder "$name.json"
    $note = $null
    if (Test-Path -LiteralPath $noteFile) {
        try { $note = Get-Content -LiteralPath $noteFile -Raw -Encoding UTF8 | ConvertFrom-Json } catch { throw "$name.json is damaged." }
        if ($note.what -ne 'Kanban Craft backup') { throw "$name.json does not describe a Kanban Craft backup." }
        if ([int]$note.format -gt 1) { throw 'This backup was made by a newer version of Kanban Craft. Load it with that version or a later one.' }
        if ((Get-FileHash -LiteralPath $found -Algorithm SHA256).Hash -ne $note.dump.sha256) { throw "$name.dump is damaged or was changed: its checksum differs from the one noted when it was made." }
    } else {
        Write-Warning "$name.json is missing (backups made before version 0.5.0 have none): the checksum can't be compared."
    }
    # Not 'throw' on what pg_restore prints: its own words follow in the window.
    $list = & (Join-Path (Get-TcPgBin) 'pg_restore.exe') --list $found
    if ($LASTEXITCODE -ne 0) { throw "$name.dump is not a readable database backup." }
    $list = $list -join "`n"
    if ($list -notmatch 'TABLE public _sqlx_migrations' -or $list -notmatch 'TABLE public workspaces') { throw "$name.dump is a database backup, but not of Kanban Craft." }

    $zip = ''
    if ($Attachments) {
        if (-not (Test-Path -LiteralPath $Attachments -PathType Leaf)) { throw "There is no file $Attachments." }
        $zip = (Resolve-Path -LiteralPath $Attachments).Path
    } else {
        $candidates = @("$name.attachments.zip")
        # The name before version 0.5.0.
        if ($name -match '-(\d{8}-\d{6}.*)$') { $candidates += "attachments-$($Matches[1]).zip" }
        foreach ($c in $candidates) { if (Test-Path -LiteralPath (Join-Path $folder $c)) { $zip = Join-Path $folder $c; break } }
    }
    $count = 0
    if ($zip) {
        if ($note -and $note.attachments -and (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $note.attachments.sha256) { throw "$(Split-Path $zip -Leaf) is damaged or was changed: its checksum differs from the one noted when the backup was made." }
        try { $archive = [IO.Compression.ZipFile]::OpenRead($zip) } catch { throw "$(Split-Path $zip -Leaf) is not a readable ZIP file." }
        try { $count = @($archive.Entries | Where-Object { $_.Name }).Count } finally { $archive.Dispose() }
    } elseif ($note -and $note.attachments) {
        $why = "The backup has $($note.attachments.count) uploaded file(s), but $($note.attachments.file) is not beside it."
        if (-not $AllowMissingFiles) { throw "$why Put it there, name it with -Attachments, or go on without the files with -AllowMissingFiles." }
        Write-Warning $why
    }
    if ($note) {
        $known = Get-TcMigrationCount
        if ([int]$note.migrations -gt $known) { throw "This backup is from a newer version of Kanban Craft ($($note.migrations) migrations; this version knows $known). Load it with that version or a later one." }
        Write-Host "Backup of $($note.created_at): $($note.migrations) of $known migrations, $count uploaded file(s). Checksums are right."
    } else {
        Write-Host "Backup $name.dump, $count uploaded file(s)."
    }
    return [pscustomobject]@{ dump = $found; zip = $zip; note = $note; files = $count }
}

# Unpacks the uploaded files, never outside the folder.
function Expand-Files([string]$Zip, [string]$To) {
    New-Item -ItemType Directory -Force $To | Out-Null
    $To = (Resolve-Path -LiteralPath $To).Path.TrimEnd('\') + '\'
    $archive = [IO.Compression.ZipFile]::OpenRead($Zip)
    try {
        foreach ($e in $archive.Entries) {
            if (-not $e.Name) { continue }
            $path = [IO.Path]::GetFullPath([IO.Path]::Combine($To, $e.FullName.Replace('/', '\')))
            if (-not $path.StartsWith($To, [StringComparison]::OrdinalIgnoreCase)) { throw 'The ZIP file has an entry that points outside its folder.' }
            New-Item -ItemType Directory -Force (Split-Path $path) | Out-Null
            [IO.Compression.ZipFileExtensions]::ExtractToFile($e, $path)
        }
    } finally { $archive.Dispose() }
}

# One of the program's own commands on the new database and folder.
function Invoke-Program([string]$Database, [string]$DataDir, [string[]]$Arguments) {
    $keep = @{}
    foreach ($n in 'TC_DATABASE_URL', 'TC_DATABASE_OWNER_URL', 'TC_DATA_DIR') { $keep[$n] = (Get-Item "Env:$n" -ErrorAction SilentlyContinue).Value }
    $ErrorActionPreference = 'Continue'
    Push-Location $root
    try {
        $env:TC_DATABASE_URL = $env:TC_DATABASE_URL -replace '/[^/?]+(\?.*)?$', "/$Database`$1"
        $env:TC_DATABASE_OWNER_URL = $env:TC_DATABASE_OWNER_URL -replace '/[^/?]+(\?.*)?$', "/$Database`$1"
        $env:TC_DATA_DIR = $DataDir
        $out = & $script:program @Arguments 2>&1 | ForEach-Object { "$_" }
        return [pscustomobject]@{ code = $LASTEXITCODE; text = ($out -join "`n") }
    } finally {
        Pop-Location
        foreach ($n in $keep.Keys) { Set-Item "Env:$n" $keep[$n] }
    }
}

function Get-Databases([string]$Prefix) {
    return @(Read-TcSql 'postgres' "select datname from pg_database where starts_with(datname, '$Prefix') order by 1" | Where-Object { $_ })
}
function Remove-Database([string]$Name) {
    if ($Name -eq $live -or -not $Name.StartsWith("${live}_")) { throw "Refusing to remove $Name" }
    Invoke-TcPsql 'postgres' "drop database if exists $Name with (force);" | Out-Null
}

# ---------------------------------------------------------------------------

if (-not $Backup -and -not $RemoveOld) {
    Write-Host 'Which backup? Pass one with -Backup <file>. The newest here:'
    if (Test-Path $backups) { Get-ChildItem $backups -Filter '*.dump' | Sort-Object LastWriteTime -Descending | Select-Object -First 8 | ForEach-Object { Write-Host "  $($_.FullName)" } }
    exit 2
}
if ($CheckOnly) {
    try { Read-Backup $Backup | Out-Null } catch { Write-Host "Not usable: $($_.Exception.Message)" -ForegroundColor Red; exit 1 }
    Write-Host 'The files are complete and readable. To be sure they can be loaded, run this without -CheckOnly.' -ForegroundColor Green
    exit 0
}

$wasRunning = Test-TcPgRunning
$mutex = New-Object System.Threading.Mutex($false, ('Local\KanbanCraftRestore' + ($root -replace '\W', '')))
try { $mine = $mutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $mine = $true }
if (-not $mine) { Write-Host 'Another restore is running. Wait until it has finished.' -ForegroundColor Yellow; exit 2 }

$dataDir = Get-TcDataDir
$files = Join-Path $dataDir 'attachments'
$stamp = Get-Date -Format 'yyyyMMdd_HHmmss'
$work = "${live}_restoring_$stamp"
$old = "${live}_before_restore_$stamp"
$workDir = Join-Path $dataDir "restoring-$stamp"
$oldFiles = Join-Path $dataDir "attachments-before-restore-$stamp"
$script:swapped = $false
$script:code = 1

function Invoke-Restore {
    Start-TcPg
    Complete-TcRestore

    if ($RemoveOld) {
        $databases = @(Get-Databases "${live}_before_restore_") + @(Get-Databases "${live}_restored_")
        $folders = @(Get-ChildItem $dataDir -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^(attachments-before-restore|restored)-\d{8}_\d{6}$' })
        if ($databases.Count + $folders.Count -eq 0) { Write-Host 'Earlier restores kept nothing.'; $script:code = 0; return }
        $databases | ForEach-Object { Write-Host "  database $_" }
        $folders | ForEach-Object { Write-Host "  folder   $($_.FullName)" }
        Confirm-Operator 'These copies are removed for good. Your present data stays.'
        $databases | ForEach-Object { Remove-Database $_ }
        $folders | ForEach-Object { [IO.Directory]::Delete($_.FullName, $true) }
        Write-Host 'Removed.' -ForegroundColor Green
        $script:code = 0
        return
    }

    Write-Host '==> Checking the backup' -ForegroundColor Cyan
    if ("$live".Length -gt 30) { throw "The database name $live is too long for this script (at most 30 letters)." }
    $script:program = Get-TcServerExe
    if (-not (Test-Path $script:program)) { throw "$script:program is missing. Start Kanban Craft once (it is built then), and try again." }
    $b = Read-Backup $Backup
    if (-not (Test-TcDatabase $live)) { throw "The database $live does not exist. Run scripts\setup-db.ps1 first." }
    $liveHasData = "$(Read-TcSql $live "select to_regclass('public.users') is not null")".Trim() -eq 't'

    if ($InPlace) {
        $now = if ($liveHasData) { "$(Read-TcSql $live "select (select count(*) from users) || ' account(s), ' || (select count(*) from workspaces) || ' workspace(s), ' || (select count(*) from cards) || ' card(s)'")".Trim() } else { 'nothing yet' }
        Confirm-Operator "This replaces the data of this installation ($root), now $now, with the backup. Everything entered since the backup was made will no longer be there, and everybody has to sign in again."
    }

    # What an interrupted run left behind.
    foreach ($d in Get-Databases "${live}_restoring_") { Remove-Database $d }
    Get-ChildItem $dataDir -Directory -Filter 'restoring-*' -ErrorAction SilentlyContinue | ForEach-Object { [IO.Directory]::Delete($_.FullName, $true) }

    Write-Host "==> Loading the backup into the new database $work" -ForegroundColor Cyan
    Invoke-TcPsql 'postgres' "create database $work owner tc_owner;" | Out-Null
    try { Invoke-TcPgTool 'pg_restore' @('-d', $work, '--no-owner', '--role=tc_owner', '--exit-on-error', $b.dump) | Out-Null }
    catch { throw 'The backup could not be loaded completely; the reason is above.' }
    $rows = Get-TcRowCounts $work
    if ($b.note -and $b.note.rows -and $rows -ne $b.note.rows) { throw 'The loaded tables do not have as many rows as noted when the backup was made.' }
    Write-Host "Rows: $rows"
    $newFiles = Join-Path $workDir 'attachments'
    New-Item -ItemType Directory -Force $newFiles | Out-Null
    if ($b.zip) { Expand-Files $b.zip $newFiles }

    Write-Host '==> Bringing it up to this version and checking it' -ForegroundColor Cyan
    $r = Invoke-Program $work $workDir @('migrate')
    if ($r.code -ne 0) { Write-Host $r.text; throw 'The backup does not fit this version of Kanban Craft (see above).' }
    $r = Invoke-Program $work $workDir @('check-data')
    Write-Host $r.text
    if ($r.code -ne 0) {
        if (-not $AllowMissingFiles) { throw 'Uploaded files are missing or damaged (see above). To go on without them, add -AllowMissingFiles.' }
        Write-Warning 'Going on although uploaded files are missing or damaged.'
    }
    $r = Invoke-Program $work $workDir $(if ($EndIntegrations) { @('after-restore', '--end-integrations') } else { @('after-restore') })
    if ($r.code -ne 0) { Write-Host $r.text; throw 'Signing everybody out failed (see above).' }
    Write-Host $r.text

    # People who deleted their account after the backup was made stay deleted. Only
    # this installation's present data can tell; workspaces that still exist here
    # are never removed along with them.
    if ($liveHasData -and "$(Read-TcSql $live "select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'users' and column_name = 'deleted_at'")".Trim() -eq '1') {
        $gone = @(Read-TcSql $live 'select id from users where deleted_at is not null' | Where-Object { $_ })
        $there = "{$(@(Read-TcSql $live 'select id from workspaces' | Where-Object { $_ }) -join ',')}"
        $again = 0
        $left = 0
        foreach ($id in $gone) {
            if ("$(Read-TcSql $work "select count(*) from users where id = '$id' and deleted_at is null")".Trim() -ne '1') { continue }
            $sql = "do `$`$ begin perform tc_delete_account('$id', array(select workspace_id from workspace_members where user_id = '$id' and workspace_id <> all('$there'::uuid[]))); exception when sqlstate 'TC001' or sqlstate 'TC003' then null; end `$`$; select count(*) from users where id = '$id' and deleted_at is not null"
            if ("$(Read-TcSql $work $sql)".Trim() -eq '1') { $again++ } else { $left++ }
        }
        if ($again) { Write-Host "Deleted again: $again account(s) whose owners had deleted them after the backup was made." }
        if ($left) { Write-Warning "$left account(s) deleted after the backup are back: in the backup they are the only owner of a workspace with other members, or the only administrator. Ask those people to pass that on and delete their account again." }
    }

    if (-not $InPlace) {
        if ($Keep) {
            $kept = "${live}_restored_$stamp"
            Invoke-TcPsql 'postgres' "alter database $work rename to $kept;" | Out-Null
            Move-Item -LiteralPath $workDir -Destination (Join-Path $dataDir "restored-$stamp")
            Write-Host "Kept: database $kept, uploaded files in $(Join-Path $dataDir "restored-$stamp"). Remove them with -RemoveOld."
        }
        Write-Host 'Rehearsal passed: this backup can be loaded. Your data was not changed.' -ForegroundColor Green
        $script:code = 0
        return
    }

    Write-Host '==> Exchanging the data' -ForegroundColor Cyan
    Stop-TcServer
    $users = 0
    foreach ($try in 1..20) {
        $users = [int]"$(Read-TcSql 'postgres' "select count(*) from pg_stat_activity where datname = '$live' and backend_type = 'client backend'")".Trim()
        if ($users -eq 0) { break }
        Start-Sleep -Milliseconds 250
    }
    if ($users) { throw "$users connection(s) still use the database $live. Close every copy of Kanban Craft and other programs that use it, and try again." }
    if ($liveHasData -and -not $NoSafetyBackup) {
        $safety = & (Join-Path $PSScriptRoot 'backup-db.ps1') -Database $live -Label 'before-restore' | Select-Object -Last 1
        if (-not $safety -or -not (Test-Path $safety)) { throw 'The present data could not be backed up. If it is too damaged for that, add -NoSafetyBackup: it is kept aside anyway.' }
    }
    $hadFiles = Test-Path $files
    $j = [ordered]@{ old_database = $old; files = $files; new_files = $newFiles; old_files = $oldFiles; had_files = $hadFiles }
    [IO.File]::WriteAllText((Get-TcRestoreJournal), ($j | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))
    try {
        if ($hadFiles) { Move-Item -LiteralPath $files -Destination $oldFiles }
        Move-Item -LiteralPath $newFiles -Destination $files
        Invoke-TcPsql 'postgres' "begin; alter database $live rename to $old; alter database $work rename to $live; commit;" | Out-Null
        $script:swapped = $true
        [IO.File]::Delete((Get-TcRestoreJournal))
    } catch {
        Complete-TcRestore
        throw
    }
    if (-not $liveHasData) { Remove-Database $old }

    Write-Host ''
    Write-Host 'The backup is loaded. Start Kanban Craft and sign in with the password from the time of the backup.' -ForegroundColor Green
    if ($liveHasData) {
        if ($safety) { Write-Host "The data from before is backed up in $safety" }
        Write-Host "and kept in the database $old. When you are sure you don't need it: scripts\restore-db.ps1 -RemoveOld"
    }
    $script:code = 0
}

try { Invoke-Restore } catch {
    Write-Host ''
    $why = $_.Exception.Message
    if ($why.StartsWith('NOT STARTED: ')) {
        Write-Host $why.Substring(13) -ForegroundColor Yellow
        $script:code = 2
    } else {
        Write-Host "ERROR: $why" -ForegroundColor Red
        if (-not $script:swapped) { Write-Host 'Your data is as it was before.' -ForegroundColor Yellow }
    }
} finally {
    try {
        if (Test-TcPgRunning) { if (Test-TcDatabase $work) { Remove-Database $work } }
        if (Test-Path $workDir) { [IO.Directory]::Delete($workDir, $true) }
    } catch { Write-Warning "Could not tidy up: $($_.Exception.Message). The next restore does." }
    $mutex.ReleaseMutex()
    $mutex.Dispose()
    if (-not $wasRunning -and (Test-TcPgRunning)) { Stop-TcPg }
}
exit $script:code
