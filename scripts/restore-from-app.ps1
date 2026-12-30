# Loads a backup that an administrator chose on the page "Backups and retention".
# Kanban Craft itself starts this; people use the page, or scripts\restore-db.ps1.
#
# The server is stopped while the data is exchanged, so the work is done by a
# program of its own: this script starts itself again without a window, ends, and
# the second copy runs scripts\restore-db.ps1 (with all its checks and the backup it
# makes first), starts Kanban Craft again and leaves a note for the page in
# .data\restore-status.json.

param([Parameter(Mandatory)][string]$Backup, [Parameter(Mandatory)][string]$ConfirmDatabase, [switch]$EndIntegrations, [switch]$Work)
. "$PSScriptRoot\common.ps1"
if ($Backup -notmatch '^[A-Za-z0-9_-]+$' -or $ConfirmDatabase -notmatch '^[A-Za-z0-9_]+$') { throw 'Not a name of a backup or a database.' }
$root = Get-TcRoot
$noteFile = Join-Path $root '.data\restore-status.json'
$utf8 = New-Object Text.UTF8Encoding $false
$now = { (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ') }
$started = & $now

function Write-Note([string]$State, [string]$Line, [string]$Detail = '') {
    $text = [ordered]@{ backup = $Backup; state = $State; line = $Line; detail = $Detail; started_at = $started; at = (& $now) } | ConvertTo-Json
    # The page may be reading it at this moment.
    foreach ($try in 1..20) {
        try { [IO.File]::WriteAllText("$noteFile.part", $text, $utf8); Move-Item -LiteralPath "$noteFile.part" -Destination $noteFile -Force; return }
        catch { Start-Sleep -Milliseconds 100 }
    }
}

if (-not $Work) {
    Write-Note 'running' '==> Checking the backup'
    $arguments = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"", '-Backup', $Backup, '-ConfirmDatabase', $ConfirmDatabase, '-Work')
    if ($EndIntegrations) { $arguments += '-EndIntegrations' }
    # Without redirection it gets none of the server's open files, so the server's
    # log can be put aside when it starts again.
    Start-Process powershell -ArgumentList $arguments -WorkingDirectory $root -WindowStyle Hidden | Out-Null
    exit 0
}

$said = New-Object Text.StringBuilder
$code = 1
try {
    $arguments = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $PSScriptRoot 'restore-db.ps1'), '-Backup', "$Backup.dump", '-InPlace', '-ConfirmDatabase', $ConfirmDatabase)
    if ($EndIntegrations) { $arguments += '-EndIntegrations' }
    $ErrorActionPreference = 'Continue'
    & powershell @arguments 2>&1 | ForEach-Object {
        [void]$said.AppendLine("$_")
        if ("$_".StartsWith('==> ')) { Write-Note 'running' "$_" }
    }
    $code = $LASTEXITCODE
} catch {
    [void]$said.AppendLine("$_")
}
$ErrorActionPreference = 'Stop'
[IO.File]::WriteAllText((Join-Path $root '.data\restore.log'), $said.ToString(), $utf8)
$detail = $said.ToString()
if ($detail.Length -gt 6000) { $detail = $detail.Substring($detail.Length - 6000) }

# Whatever happened, Kanban Craft runs again.
if ((Get-TcServerProcesses).Count -eq 0) {
    Write-Note 'running' '==> Starting Kanban Craft'
    Import-TcEnv
    # The launcher does nothing while another one is at work on this computer.
    foreach ($try in 1..30) {
        & powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'launch.ps1') -NoBrowser *> $null
        if ($LASTEXITCODE -ne 0 -or (Get-TcServerProcesses).Count -gt 0) { break }
        Start-Sleep -Seconds 2
    }
}
Write-Note $(if ($code -eq 0) { 'done' } else { 'failed' }) '' $detail
exit $code
