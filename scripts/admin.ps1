# Administrator commands: a password reset link, another administrator, checks.
#
#   powershell -ExecutionPolicy Bypass -File scripts\admin.ps1 help
#   powershell -ExecutionPolicy Bypass -File scripts\admin.ps1 reset-link --email name@example.com
#
# It runs kanban-craft.exe of this installation with this installation's settings, and
# starts the database for that moment when Kanban Craft isn't running.
# Commands and exit codes: docs\guides\administrator.md
. "$PSScriptRoot\common.ps1"
$command = @($args | ForEach-Object { [string]$_ })
if ($command.Count -eq 0) { $command = @('help') }
# Starting the server is the business of "Start Kanban Craft.bat".
if ($command[0] -in 'serve', 'migrate') {
    Write-Host "Use 'Start Kanban Craft.bat' for that: it makes a backup before the database changes." -ForegroundColor Yellow
    exit 2
}
$exe = Get-TcServerExe
if (-not (Test-Path $exe)) { Write-Host "kanban-craft.exe is missing. Start Kanban Craft once with 'Start Kanban Craft.bat'." -ForegroundColor Red; exit 1 }
$needsDatabase = $command[0] -in 'reset-link', 'make-admin', 'retention', 'check-data', 'after-restore'
if ($needsDatabase -and -not (Test-Path (Join-Path (Get-TcRoot) '.env'))) {
    Write-Host "There are no settings (.env) here. Start Kanban Craft once with 'Start Kanban Craft.bat'." -ForegroundColor Red
    exit 1
}
Import-TcEnv
Push-Location (Get-TcRoot)   # .env and the data folder are read from here
$started = $false
$code = 1
try {
    if ($needsDatabase -and -not (Test-TcPgRunning)) { Start-TcPg; $started = $true }
    & $exe @command
    $code = $LASTEXITCODE
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
} finally {
    if ($started) { Stop-TcPg }
    Pop-Location
}
exit $code
