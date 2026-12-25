# Run outside the restricted agent environment. Creates new test-only installations;
# never touches the existing installation or a previously created test folder.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$env:TC_PG_BIN = Join-Path $root '.tools\pgsql\bin'
if (-not (Test-Path (Join-Path $env:TC_PG_BIN 'initdb.exe'))) { throw 'PostgreSQL binaries are missing from app\.tools\pgsql\bin.' }
$env:TC_LAUNCHER_NO_BROWSER = '1'
$base = 'http://127.0.0.1:8787'
if (Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue) { throw 'Port 8787 is in use; stop the application using it before running this rehearsal.' }
$run = Join-Path $root ('test-results\manual-upgrades-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Path $run | Out-Null
function Invoke-Launcher($dir, $name) {
    Push-Location $dir
    try {
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $dir "scripts\$name.ps1") -NoBrowser
        if ($LASTEXITCODE -ne 0) { throw "$name failed in $dir" }
    } finally { Pop-Location }
}
function Stop-Installation($dir) {
    Push-Location $dir
    try {
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $dir 'scripts\shutdown.ps1')
        if ($LASTEXITCODE -ne 0) { throw "Shutdown failed in $dir" }
    } finally { Pop-Location }
}
function Api($method, $path, $body, $session) {
    $args = @{ Method=$method; Uri="$base/api/$path"; WebSession=$session; UseBasicParsing=$true; Headers=@{'X-TC-Request'='1'} }
    if ($null -ne $body) { $args.Body = ConvertTo-Json -InputObject $body -Compress -Depth 10; $args.ContentType='application/json' }
    $response = Invoke-WebRequest @args
    if ($response.Content) { return $response.Content | ConvertFrom-Json }
}
foreach ($case in @(@{version='0.1.0'; port=55431; migrations=6}, @{version='0.2.0'; port=55432; migrations=7})) {
    if (Get-NetTCPConnection -LocalPort $case.port -State Listen -ErrorAction SilentlyContinue) { throw "Port $($case.port) is in use; choose a free port in the script." }
    $env:TC_PG_PORT = [string]$case.port
    $caseDir = Join-Path $run $case.version
    $oldDir = Join-Path $caseDir 'old'
    $newDir = Join-Path $caseDir 'new'
    New-Item -ItemType Directory -Path $oldDir,$newDir | Out-Null
    Expand-Archive -LiteralPath (Join-Path $root "release\KanbanCraft-$($case.version)-alpha-windows-x64.zip") -DestinationPath $oldDir
    Expand-Archive -LiteralPath (Join-Path $root 'release\KanbanCraft-0.3.0-alpha-windows-x64.zip') -DestinationPath $newDir
    $old = Join-Path $oldDir "KanbanCraft-$($case.version)-alpha-windows-x64"
    $new = Join-Path $newDir 'KanbanCraft-0.3.0-alpha-windows-x64'
    Invoke-Launcher $old 'launch'
    $session = New-Object Microsoft.PowerShell.Commands.WebRequestSession
    $creds = @{email='upgrade@example.test';display_name='Upgrade test';password='upgrade test passphrase'}
    $null = Api POST 'auth/register' $creds $session
    $ws = (Api POST 'workspaces' @{name='Upgrade rehearsal'} $session).workspace.id
    $board = (Api POST "workspaces/$ws/boards" @{title='Preserved board'} $session).board.id
    $list = (Api POST "workspaces/$ws/boards/$board/lists" @{title='Preserved list'} $session).list.id
    $first = (Api POST "workspaces/$ws/boards/$board/lists/$list/cards" @{title='First preserved card'} $session).card.id
    $second = (Api POST "workspaces/$ws/boards/$board/lists/$list/cards" @{title='Second preserved card'} $session).card.id
    $before = (Api GET "workspaces/$ws/boards/$board" $null $session).board
    $beforeCards = @($before.cards | Sort-Object position | ForEach-Object { "$($_.id)|$($_.list_id)|$($_.title)|$($_.position)" }) -join "`n"
    if ($beforeCards -notmatch [regex]::Escape($first) -or $beforeCards -notmatch [regex]::Escape($second)) { throw 'Old version did not return both test cards.' }
    Stop-Installation $old
    Move-Item -LiteralPath (Join-Path $old '.data') -Destination $new
    Move-Item -LiteralPath (Join-Path $old '.env') -Destination $new
    Invoke-Launcher $new 'launch'
    $log = Get-Content (Join-Path $new '.data\launcher.log') -Raw
    if ($log -notmatch 'Backup verified: every table restored with the same row count') { throw 'The launcher did not report a verified automatic backup.' }
    $dumps = @(Get-ChildItem (Join-Path $new '.data\backups') -Filter "*-before-migration-$($case.migrations + 1).dump")
    if ($dumps.Count -ne 1) { throw 'The expected automatic backup was not found.' }
    & (Join-Path $env:TC_PG_BIN 'pg_restore.exe') --list $dumps[0].FullName | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Automatic backup is unreadable.' }
    $session = New-Object Microsoft.PowerShell.Commands.WebRequestSession
    $null = Api POST 'auth/sign-in' @{email=$creds.email;password=$creds.password} $session
    $after = (Api GET "workspaces/$ws/boards/$board" $null $session).board
    $afterCards = @($after.cards | Sort-Object position | ForEach-Object { "$($_.id)|$($_.list_id)|$($_.title)|$($_.position)" }) -join "`n"
    if ($before.title -ne $after.title -or $beforeCards -ne $afterCards) { throw 'Board or card IDs, lists, titles or ordering changed during upgrade.' }
    $null = Api POST "workspaces/$ws/boards/$board/lists/$list/cards" @{title='Created after upgrade'} $session
    $envFile = Get-Content (Join-Path $new '.env')
    $env:PGPASSWORD = ($envFile | Where-Object { $_ -match '^TC_PG_SUPERUSER_PASSWORD=' } | Select-Object -First 1) -replace '^[^=]*=', ''
    $db = (($envFile | Where-Object { $_ -match '^TC_DATABASE_URL=' } | Select-Object -First 1) -split '/')[-1]
    $count = (& (Join-Path $env:TC_PG_BIN 'psql.exe') -X -A -t -h 127.0.0.1 -p $case.port -U postgres -d $db -c 'select count(*) from _sqlx_migrations where success').Trim()
    Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
    if ($LASTEXITCODE -ne 0 -or $count -ne '8') { throw "Expected 8 successful migrations; got $count." }
    Stop-Installation $new
    "PASS $($case.version) -> 0.3.0: verified automatic backup, $($case.migrations) -> $count migrations, preserved board/card data and order, sign-in and card creation, clean shutdown. Backup: $($dumps[0].FullName)" | Tee-Object -FilePath (Join-Path $run 'results.txt') -Append
}
Write-Host "Results: $run\results.txt"
