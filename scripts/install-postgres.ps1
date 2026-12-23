# Downloads the official PostgreSQL 16 Windows binaries (EnterpriseDB zip, no
# installer, no Windows service, no administrator rights) into .tools\pgsql.
# Skip this if PostgreSQL 16+ is already installed: set TC_PG_BIN to its bin
# folder instead (scripts\setup-db.ps1 still creates a private cluster).
#
#   powershell -ExecutionPolicy Bypass -File scripts\install-postgres.ps1

param([string]$Version = '16.16-1')
. "$PSScriptRoot\common.ps1"
$root = Get-TcRoot
$target = Join-Path $root '.tools\pgsql'
if (Test-Path (Join-Path $target 'bin\pg_ctl.exe')) {
    Write-Host "PostgreSQL binaries already present in $target"
    & (Join-Path $target 'bin\postgres.exe') --version
    return
}
$downloads = Join-Path $root '.tools\downloads'
New-Item -ItemType Directory -Force $downloads | Out-Null
$zip = Join-Path $downloads "postgresql-$Version-windows-x64-binaries.zip"
$url = "https://get.enterprisedb.com/postgresql/postgresql-$Version-windows-x64-binaries.zip"
if (-not (Test-Path $zip)) {
    Write-Host "==> Downloading $url" -ForegroundColor Cyan
    Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $zip
}
Write-Host ('SHA-256: ' + (Get-FileHash $zip -Algorithm SHA256).Hash)
Write-Host '==> Extracting (server and command-line tools only)' -ForegroundColor Cyan
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [System.IO.Compression.ZipFile]::OpenRead($zip)
try {
    foreach ($entry in $archive.Entries) {
        if ($entry.FullName -match '^pgsql/(pgAdmin 4|StackBuilder|symbols)/' -or $entry.Name -eq '') { continue }
        $dest = Join-Path (Join-Path $root '.tools') ($entry.FullName -replace '/', '\')
        New-Item -ItemType Directory -Force (Split-Path $dest) | Out-Null
        [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $dest, $true)
    }
} finally {
    $archive.Dispose()
}
& (Join-Path $target 'bin\postgres.exe') --version
