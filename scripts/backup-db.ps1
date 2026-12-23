# Backs up the Kanban Craft database to .data\backups\ (PostgreSQL custom format)
# and verifies the backup by restoring it into a temporary database and comparing
# row counts table by table. The temporary database is dropped afterwards; the
# live database is only read.
#
#   powershell -ExecutionPolicy Bypass -File scripts\backup-db.ps1 [-Database <name>] [-NoVerify]
#
# Without -Database it backs up the application database named in .env.
# Restore (overwrites the target!) with:
#   pg_restore -h 127.0.0.1 -p 54329 -U postgres --clean --if-exists -d <database> <file>

param([string]$Database = '', [switch]$NoVerify, [string]$Label = '')
. "$PSScriptRoot\common.ps1"
$root = Get-TcRoot
Import-TcEnv
$appDatabase = Get-TcDatabaseName
if (-not $Database) { $Database = $appDatabase }
$wasRunning = Test-TcPgRunning
Start-TcPg

$bin = Get-TcPgBin
$port = Get-TcPgPort
$dir = Join-Path $root '.data\backups'
New-Item -ItemType Directory -Force $dir | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$suffix = if ($Label) { "-$Label" } else { '' }
$file = Join-Path $dir "$Database-$stamp$suffix.dump"

# The superuser is used on purpose: row-level security is forced on tenant
# tables, so any other role would not see every row.
$env:PGPASSWORD = $env:TC_PG_SUPERUSER_PASSWORD
try {
    Write-Host "==> Backing up $Database to $file" -ForegroundColor Cyan
    & (Join-Path $bin 'pg_dump.exe') -h 127.0.0.1 -p $port -U postgres -d $Database -Fc -f $file
    if ($LASTEXITCODE -ne 0) { throw 'pg_dump failed' }
    & (Join-Path $bin 'pg_restore.exe') --list $file | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'backup file is not readable (pg_restore --list failed)' }
    $sha = (Get-FileHash $file -Algorithm SHA256).Hash
    Write-Host "Backup written: $([math]::Round((Get-Item $file).Length / 1KB, 1)) KB, SHA-256 $sha"

    if (-not $NoVerify) {
        $tmp = "tc_backup_verify_$stamp".Replace('-', '_')
        Write-Host "==> Verifying by restoring into temporary database $tmp" -ForegroundColor Cyan
        & (Join-Path $bin 'psql.exe') -X -q -h 127.0.0.1 -p $port -U postgres -d postgres -c "create database $tmp owner tc_owner" | Out-Null
        try {
            & (Join-Path $bin 'pg_restore.exe') -h 127.0.0.1 -p $port -U postgres -d $tmp --no-owner --role=tc_owner $file
            if ($LASTEXITCODE -ne 0) { throw 'restore into the temporary database failed' }
            $countSql = "select string_agg(format('%s=%s', c.relname, (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from public.%I', c.relname), false, true, '')))[1]::text), ', ' order by c.relname) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r'"
            $live = (& (Join-Path $bin 'psql.exe') -X -A -t -h 127.0.0.1 -p $port -U postgres -d $Database -c $countSql).Trim()
            $restored = (& (Join-Path $bin 'psql.exe') -X -A -t -h 127.0.0.1 -p $port -U postgres -d $tmp -c $countSql).Trim()
            Write-Host "Live rows:     $live"
            Write-Host "Restored rows: $restored"
            if ($live -ne $restored) { throw 'row counts differ between the live database and the restored backup' }
            Write-Host 'Backup verified: every table restored with the same row count.' -ForegroundColor Green
        } finally {
            & (Join-Path $bin 'psql.exe') -X -q -h 127.0.0.1 -p $port -U postgres -d postgres -c "drop database if exists $tmp with (force)" | Out-Null
        }
    }

    # Uploaded card attachments live on disk beside the database; copy them too
    # (read-only for the originals).
    $dataDir = if ($env:TC_DATA_DIR) { $env:TC_DATA_DIR } else { '.data/app' }
    if (-not [System.IO.Path]::IsPathRooted($dataDir)) { $dataDir = Join-Path $root $dataDir }
    $attachments = Join-Path $dataDir 'attachments'
    if ($Database -eq $appDatabase -and (Test-Path $attachments) -and (Get-ChildItem $attachments -Recurse -File | Select-Object -First 1)) {
        $zip = Join-Path $dir "attachments-$stamp$suffix.zip"
        Compress-Archive -Path (Join-Path $attachments '*') -DestinationPath $zip
        $count = (Get-ChildItem $attachments -Recurse -File).Count
        Write-Host "Attachments copied: $count file(s) to $zip"
    }
    $file
} finally {
    Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
    if (-not $wasRunning) { Stop-TcPg }
}
