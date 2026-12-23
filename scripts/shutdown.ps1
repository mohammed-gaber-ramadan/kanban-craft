# Used by "Stop Kanban Craft.bat": stops this project's Kanban Craft server
# gracefully, then its own PostgreSQL cluster (clean "fast" shutdown). Processes
# and databases of other projects are never touched; all saved data is kept.

. "$PSScriptRoot\common.ps1"
$root = Get-TcRoot
Set-Location $root
Import-TcEnv
$failed = $false
Write-Host 'Stopping Kanban Craft' -ForegroundColor Cyan
Write-Host '---------------------'
try { Stop-TcServer } catch { Write-Host "ERROR stopping the server: $($_.Exception.Message)" -ForegroundColor Red; $failed = $true }
if (Test-TcPgBinAvailable) {
    try { Stop-TcPg } catch { Write-Host "ERROR stopping the database: $($_.Exception.Message)" -ForegroundColor Red; $failed = $true }
}
if ($failed) { exit 1 }
Write-Host ''
Write-Host 'Kanban Craft and its database are stopped. Your data is saved.' -ForegroundColor Green
