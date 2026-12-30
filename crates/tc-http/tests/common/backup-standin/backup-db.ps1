# Stands in for scripts\backup-db.ps1 in tests: writes small files with made-up
# contents and touches no database. "fail.txt" in the folder above makes it fail.
param([string]$Database, [string]$Label = '')
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$dir = New-Item -ItemType Directory -Force (Join-Path $root '.data\backups')
Write-Host "==> Backing up $Database"
if (Test-Path (Join-Path $root 'slow.txt')) { Start-Sleep -Milliseconds 1500 }
if (Test-Path (Join-Path $root 'fail.txt')) { throw (Get-Content (Join-Path $root 'fail.txt') -Raw) }
Write-Host '==> Verifying by restoring into temporary database x'
do {
    $name = "$Database-$(Get-Date -Format 'yyyyMMdd-HHmmss')$(if ($Label) { "-$Label" })"
    $file = Join-Path $dir "$name.dump"
    $taken = Test-Path $file
    if ($taken) { Start-Sleep -Milliseconds 200 }
} while ($taken)
[IO.File]::WriteAllText($file, 'made-up data')
[IO.File]::WriteAllText((Join-Path $dir "$name.attachments.zip"), 'made-up files')
$note = @{ what = 'Kanban Craft backup'; format = 1; database = $Database; created_at = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'); migrations = 23; verified = $true; rows = 'boards=3, cards=42, users=5, workspaces=2'; dump = @{ file = "$name.dump"; bytes = 12; sha256 = '' }; attachments = @{ file = "$name.attachments.zip"; count = 4; bytes = 13; sha256 = '' } }
[IO.File]::WriteAllText((Join-Path $dir "$name.json"), ($note | ConvertTo-Json))
$file
