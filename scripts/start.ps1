# Runs Kanban Craft in the foreground of this PowerShell window (for developers).
# Most people should double-click "Start Kanban Craft.bat" instead, which runs it
# in the background and opens the browser.
#
#   powershell -ExecutionPolicy Bypass -File scripts\start.ps1            # build if needed + run
#   powershell -ExecutionPolicy Bypass -File scripts\start.ps1 -Rebuild   # force a full rebuild
#   powershell -ExecutionPolicy Bypass -File scripts\start.ps1 -NoBuild   # run the last build as is
#
# Then open http://localhost:8787 . Stop with Ctrl+C (PostgreSQL keeps running;
# stop it with scripts\db-stop.ps1 or "Stop Kanban Craft.bat").

param([switch]$NoBuild, [switch]$Rebuild)
. "$PSScriptRoot\common.ps1"
$root = Get-TcRoot
Set-Location $root
if (-not (Test-Path (Join-Path $root '.env'))) { throw 'No .env found. Run scripts\setup-db.ps1 first (or double-click "Start Kanban Craft.bat").' }
Import-TcEnv
Start-TcPg

if ((Get-TcServerProcesses).Count -gt 0) {
    Write-Host "Kanban Craft is already running at http://localhost:$(Get-TcPort). Stop it first with 'Stop Kanban Craft.bat'." -ForegroundColor Yellow
    exit 0
}
if (-not $NoBuild) { Invoke-TcBuild -Force:$Rebuild }
$exe = Get-TcServerExe
if (-not (Test-Path $exe)) { throw "Server binary not found at $exe; run without -NoBuild." }

$env:TC_LOG_FORMAT = 'pretty'
Write-Host ''
Write-Host "Kanban Craft: http://localhost:$(Get-TcPort)" -ForegroundColor Green
Write-Host 'Press Ctrl+C to stop.'
& $exe
