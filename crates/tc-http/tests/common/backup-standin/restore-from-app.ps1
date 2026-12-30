# Stands in for scripts\restore-from-app.ps1 in tests: writes the note the real one
# writes, and replaces nothing. "asked.txt" says what it was asked to do.
param([string]$Backup, [string]$ConfirmDatabase, [switch]$EndIntegrations)
$root = Split-Path $PSScriptRoot
[IO.File]::WriteAllText((Join-Path $root 'asked.txt'), "$Backup $ConfirmDatabase $EndIntegrations")
$now = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
$failure = Join-Path $root 'fail.txt'
$detail = if (Test-Path $failure) { "$(Get-Content $failure -Raw)" } else { '' }
$note = @{ backup = $Backup; state = $(if ($detail) { 'failed' } else { 'done' }); line = ''; detail = $detail; started_at = $now; at = $now }
[IO.File]::WriteAllText((Join-Path $root '.data\restore-status.json'), ($note | ConvertTo-Json))
exit 0
