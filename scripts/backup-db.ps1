# Backs up the Kanban Craft database and the uploaded files to .data\backups\ and
# verifies the backup by restoring it into a temporary database and comparing row
# counts table by table. The temporary database is dropped afterwards; the live
# database is only read, so people can keep working meanwhile.
#
#   powershell -ExecutionPolicy Bypass -File scripts\backup-db.ps1 [-Label <name>] [-OutDir <folder>]
#
# A backup is up to three files with the same name, kept together:
#   <name>.dump                   the database (PostgreSQL custom format)
#   <name>.attachments.zip        the uploaded files, if there are any
#   <name>.json                   what belongs to it, with checksums
#
# It holds everything people wrote, and their (hashed) passwords: keep it as private
# as the installation. The settings in .env are not part of it.
#
# Options: -Database <name> backs up another database (without uploaded files);
# -NoVerify skips the test restore. To load a backup, use scripts\restore-db.ps1.

param([string]$Database = '', [switch]$NoVerify, [string]$Label = '', [string]$OutDir = '')
. "$PSScriptRoot\common.ps1"
$root = Get-TcRoot
Import-TcEnv
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
if ($Label -and $Label -notmatch '^[A-Za-z0-9_-]+$') { throw 'A label can only have letters, digits, - and _.' }
$appDatabase = Get-TcDatabaseName
if (-not $Database) { $Database = $appDatabase }
$wasRunning = Test-TcPgRunning
Start-TcPg

$dir = if ($OutDir) { [IO.Path]::GetFullPath((Join-Path (Get-Location).Path $OutDir)) } else { Join-Path $root '.data\backups' }
if ($OutDir -and [IO.Path]::IsPathRooted($OutDir)) { $dir = $OutDir }
New-Item -ItemType Directory -Force $dir | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$suffix = if ($Label) { "-$Label" } else { '' }
$name = "$Database-$stamp$suffix"
$file = Join-Path $dir "$name.dump"
$zip = Join-Path $dir "$name.attachments.zip"
$note = Join-Path $dir "$name.json"
$done = $false

try {
    Write-Host "==> Backing up $Database to $file" -ForegroundColor Cyan
    $before = Get-TcRowCounts $Database
    Invoke-TcPgTool 'pg_dump' @('-d', $Database, '-Fc', '-f', $file) | Out-Null
    $after = Get-TcRowCounts $Database
    & (Join-Path (Get-TcPgBin) 'pg_restore.exe') --list $file | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'backup file is not readable (pg_restore --list failed)' }
    $sha = (Get-FileHash $file -Algorithm SHA256).Hash.ToLowerInvariant()
    Write-Host "Backup written: $([math]::Round((Get-Item $file).Length / 1KB, 1)) KB, SHA-256 $sha"

    # Uploaded files live on disk beside the database. They are copied after it, so
    # every file the backup's database knows is there, unless it was deleted since.
    $files = $null
    $folder = Join-Path (Get-TcDataDir) 'attachments'
    if ($Database -eq $appDatabase -and (Test-Path $folder)) {
        $sources = @(Get-ChildItem $folder -Recurse -File)
        if ($sources.Count -gt 0) {
            $folder = (Resolve-Path $folder).Path.TrimEnd('\')
            $archive = [IO.Compression.ZipFile]::Open($zip, [IO.Compression.ZipArchiveMode]::Create)
            $count = 0
            try {
                foreach ($f in $sources) {
                    if (-not (Test-Path -LiteralPath $f.FullName)) { continue } # deleted in the app meanwhile
                    $entry = $f.FullName.Substring($folder.Length + 1).Replace('\', '/')
                    [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $f.FullName, $entry, [IO.Compression.CompressionLevel]::Fastest)
                    $count++
                }
            } finally { $archive.Dispose() }
            $files = [ordered]@{
                file   = Split-Path $zip -Leaf
                count  = $count
                bytes  = (Get-Item $zip).Length
                sha256 = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLowerInvariant()
            }
            Write-Host "Attachments copied: $count file(s) to $zip"
        }
    }

    $rows = ''
    if (-not $NoVerify) {
        $tmp = "tc_backup_verify_$stamp".Replace('-', '_')
        Write-Host "==> Verifying by restoring into temporary database $tmp" -ForegroundColor Cyan
        Invoke-TcPsql 'postgres' "create database $tmp owner tc_owner;" | Out-Null
        try {
            Invoke-TcPgTool 'pg_restore' @('-d', $tmp, '--no-owner', '--role=tc_owner', $file) | Out-Null
            $rows = Get-TcRowCounts $tmp
            Write-Host "Live rows:     $after"
            Write-Host "Restored rows: $rows"
            if ($before -eq $after) {
                if ($rows -ne $after) { throw 'row counts differ between the live database and the restored backup' }
                Write-Host 'Backup verified: every table restored with the same row count.' -ForegroundColor Green
            } else {
                Write-Host 'Backup verified: it restores completely. Somebody was working meanwhile, so the counts may differ by what they did.' -ForegroundColor Green
            }
            # Files the database knows and the installation itself no longer has.
            if ($Database -eq $appDatabase -and "$(Read-TcSql $tmp "select to_regprocedure('public.tc_attachment_files()') is not null")".Trim() -eq 't') {
                $known = @(Read-TcSql $tmp "select workspace_id || '/' || attachment_id from tc_attachment_files()" | Where-Object { $_ })
                $have = @{}
                if ($files) {
                    $archive = [IO.Compression.ZipFile]::OpenRead($zip)
                    try { foreach ($e in $archive.Entries) { $have[$e.FullName] = $true } } finally { $archive.Dispose() }
                }
                $gone = @($known | Where-Object { -not $have.ContainsKey($_) })
                if ($gone.Count -gt 0) { Write-Warning "$($gone.Count) of $($known.Count) uploaded files are missing in this installation, so they are not in the backup either. 'kanban-craft check-data' names them." }
            }
        } finally {
            Invoke-TcPsql 'postgres' "drop database if exists $tmp with (force);" | Out-Null
        }
    }

    $migrations = 0
    $last = ''
    if ("$(Read-TcSql $Database "select to_regclass('public._sqlx_migrations') is not null")".Trim() -eq 't') {
        $migrations = [int]"$(Read-TcSql $Database 'select count(*) from _sqlx_migrations where success')".Trim()
        $last = "$(Read-TcSql $Database 'select coalesce(max(version)::text, '''') from _sqlx_migrations where success')".Trim()
    }
    $manifest = [ordered]@{
        what           = 'Kanban Craft backup'
        format         = 1
        database       = $Database
        created_at     = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
        migrations     = $migrations
        last_migration = $last
        verified       = (-not $NoVerify)
        rows           = $rows
        dump           = [ordered]@{ file = Split-Path $file -Leaf; bytes = (Get-Item $file).Length; sha256 = $sha }
        attachments    = $files
    }
    [IO.File]::WriteAllText($note, ($manifest | ConvertTo-Json -Depth 4), (New-Object Text.UTF8Encoding $false))
    $done = $true
    Write-Host 'Keep these files together and private. To check or load them: scripts\restore-db.ps1'
    $file
} finally {
    # Half a backup must not look like one.
    if (-not $done) { foreach ($f in $file, $zip, $note) { if (Test-Path $f) { [IO.File]::Delete($f) } } }
    if (-not $wasRunning) { Stop-TcPg }
}
