# Stands in for scripts\restore-db.ps1 in tests: a check that passes, unless
# "fail.txt" in the folder above holds the words to fail with.
param([string]$Backup = '', [string]$ConfirmDatabase = '', [switch]$RemoveOld)
$root = Split-Path $PSScriptRoot
Write-Host '==> Checking the backup'
if ($Backup -and -not (Test-Path (Join-Path $root ".data\backups\$Backup"))) { Write-Host "ERROR: There is no file $Backup."; exit 1 }
Write-Host '==> Loading the backup into the new database x'
if (Test-Path (Join-Path $root 'fail.txt')) { Write-Host "ERROR: $(Get-Content (Join-Path $root 'fail.txt') -Raw)"; exit 1 }
Write-Host 'Rehearsal passed'
exit 0
