# Native startup and persistence smoke test (Windows).
#
#  1. Resets a throwaway database (kanban_craft_smoke) and starts the release
#     server against it; waits for /readyz; checks the web app, docs, headers and
#     API; records start-up time and idle memory.
#  2. Through the HTTP API: registers the first administrator, creates a
#     workspace, a board, two lists and two cards, and moves one card.
#  3. Stops the server, starts it again, signs in and verifies the board and card
#     positions survived the restart.
# Exits non-zero on any failure and writes bench\results\smoke.json.
#
#   powershell -ExecutionPolicy Bypass -File scripts\smoke.ps1 [-EnvFile <path>]

param([string]$EnvFile)
. "$PSScriptRoot\common.ps1"
$root = Get-TcRoot
if ($EnvFile) { $EnvFile = (Resolve-Path -LiteralPath $EnvFile).Path }
Set-Location $root
if ($EnvFile) {
    Import-TcEnv $EnvFile
    if (-not $env:TC_PG_DATA) { $env:TC_PG_DATA = Join-Path (Split-Path $EnvFile) '.data\postgres' }
} else { Import-TcEnv }
Start-TcPg

$exe = Join-Path $env:CARGO_TARGET_DIR 'release\kanban-craft.exe'
if (-not (Test-Path $exe)) { Invoke-TcChecked 'Building server (release)' { cargo build --release -p tc-app } }
if (-not (Test-Path (Join-Path $root 'dist\index.html'))) { Invoke-TcChecked 'Building web app' { npm run build } }

$db = 'kanban_craft_smoke'
Invoke-TcPsql 'postgres' "drop database if exists $db with (force); create database $db owner tc_owner;"
$port = 8799
$base = "http://127.0.0.1:$port"
$env:TC_BIND = "127.0.0.1:$port"
$env:TC_ALLOWED_ORIGINS = $base
$env:TC_DATABASE_URL = $env:TC_DATABASE_URL -replace '/[^/]+$', "/$db"
$env:TC_DATABASE_OWNER_URL = $env:TC_DATABASE_OWNER_URL -replace '/[^/]+$', "/$db"
$env:TC_LOG_FORMAT = 'json'
$testData = if ($EnvFile) { Join-Path (Split-Path $EnvFile) '.data' } else { Join-Path $root '.data' }
$env:TC_DATA_DIR = Join-Path $testData 'smoke'
$log = Join-Path $testData 'smoke-server.log'
New-Item -ItemType Directory -Force (Split-Path $log) | Out-Null

function Start-Server {
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $p = Start-Process -FilePath $exe -PassThru -WindowStyle Hidden -RedirectStandardOutput $log -RedirectStandardError "$log.err"
    for ($i = 0; $i -lt 120; $i++) {
        try {
            $r = Invoke-WebRequest -UseBasicParsing -Uri "$base/readyz" -TimeoutSec 2
            if ($r.StatusCode -eq 200) { $sw.Stop(); return @{ proc = $p; ms = $sw.ElapsedMilliseconds } }
        } catch { Start-Sleep -Milliseconds 200 }
    }
    Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
    throw "Server did not become ready; see $log"
}

function Invoke-Api([string]$Method, [string]$Path, $Body, $Session) {
    $args = @{ UseBasicParsing = $true; Method = $Method; Uri = "$base/api/$Path"; WebSession = $Session; Headers = @{ 'X-TC-Request' = '1' } }
    if ($null -ne $Body) { $args.Body = ($Body | ConvertTo-Json -Compress); $args.ContentType = 'application/json' }
    $r = Invoke-WebRequest @args
    if ($r.Content) { return $r.Content | ConvertFrom-Json }
}

$results = [ordered]@{}
$server = $null
try {
    $server = Start-Server
    $results.startup_to_ready_ms = $server.ms
    $results.readyz = (Invoke-WebRequest -UseBasicParsing "$base/readyz").Content | ConvertFrom-Json
    $results.healthz = (Invoke-WebRequest -UseBasicParsing "$base/healthz").Content
    $index = Invoke-WebRequest -UseBasicParsing "$base/"
    if ($index.Content -notmatch '<div id="root">') { throw 'Web app index.html not served' }
    $results.web_app = 'served'
    $results.csp_header = [string]$index.Headers['Content-Security-Policy']
    if ((Invoke-WebRequest -UseBasicParsing "$base/docs/index.html").StatusCode -ne 200) { throw 'Docs site not served' }
    $results.docs = 'served'
    try { Invoke-WebRequest -UseBasicParsing "$base/api/me" | Out-Null; throw '/api/me should require authentication' }
    catch { if ($_.Exception.Response.StatusCode.value__ -ne 401) { throw } }
    $results.api_me_unauthenticated = 401
    # The server must report the API version this web app needs (update banner otherwise).
    $instance = (Invoke-WebRequest -UseBasicParsing "$base/api/instance").Content | ConvertFrom-Json
    if ($instance.api_version -lt 3) { throw "server reports api_version $($instance.api_version), expected 3" }
    $results.api_version = $instance.api_version
    Start-Sleep -Seconds 2
    $p = Get-Process -Id $server.proc.Id
    $results.idle_working_set_mb = [math]::Round($p.WorkingSet64 / 1MB, 1)
    $results.idle_private_mb = [math]::Round($p.PrivateMemorySize64 / 1MB, 1)

    # Create data through the API.
    $s = New-Object Microsoft.PowerShell.Commands.WebRequestSession
    $creds = @{ email = 'smoke@example.test'; display_name = 'Smoke'; password = 'smoke test passphrase' }
    $user = Invoke-Api 'POST' 'auth/register' $creds $s
    if (-not $user.user.is_instance_admin) { throw 'first user should be the administrator' }
    $ws = (Invoke-Api 'POST' 'workspaces' @{ name = 'Smoke' } $s).workspace.id
    $board = (Invoke-Api 'POST' "workspaces/$ws/boards" @{ title = 'Restart' } $s).board.id
    $l1 = (Invoke-Api 'POST' "workspaces/$ws/boards/$board/lists" @{ title = 'To do' } $s).list.id
    $l2 = (Invoke-Api 'POST' "workspaces/$ws/boards/$board/lists" @{ title = 'Done' } $s).list.id
    $c1 = (Invoke-Api 'POST' "workspaces/$ws/boards/$board/lists/$l1/cards" @{ title = 'Stays' } $s).card.id
    $c2 = (Invoke-Api 'POST' "workspaces/$ws/boards/$board/lists/$l1/cards" @{ title = 'Moves' } $s).card.id
    Invoke-Api 'POST' "workspaces/$ws/boards/$board/cards/$c2/move" @{ to_list_id = $l2 } $s | Out-Null

    # Every background preset, saved through the same PATCH the settings panel uses.
    $src = Get-Content (Join-Path $root 'crates\tc-core\src\validation.rs') -Raw
    $block = ([regex]::Match($src, 'pub const BOARD_BACKGROUNDS\s*:\s*&\[&str\]\s*=\s*&\[([^\]]*)\]')).Groups[1].Value
    $presets = @([regex]::Matches($block, '"([a-z-]+)"') | ForEach-Object { $_.Groups[1].Value })
    if ($presets.Count -ne 32) { throw "expected 32 background presets, found $($presets.Count)" }
    $saved = [ordered]@{}
    foreach ($bg in $presets) {
        $b = (Invoke-Api 'POST' "workspaces/$ws/boards" @{ title = "Background $bg" } $s).board
        $u = (Invoke-Api 'PATCH' "workspaces/$ws/boards/$($b.id)" @{ background = $bg; expected_version = $b.version } $s).board
        if ($u.background -ne $bg) { throw "background $bg was not saved" }
        $saved[$b.id] = $bg
    }

    # Restart and verify.
    Stop-Process -Id $server.proc.Id -Force
    $server.proc.WaitForExit()
    $server = Start-Server
    $results.restart_to_ready_ms = $server.ms
    $s2 = New-Object Microsoft.PowerShell.Commands.WebRequestSession
    Invoke-Api 'POST' 'auth/sign-in' @{ email = $creds.email; password = $creds.password } $s2 | Out-Null
    $detail = (Invoke-Api 'GET' "workspaces/$ws/boards/$board" $null $s2).board
    $inFirst = ($detail.cards | Where-Object { $_.list_id -eq $l1 } | ForEach-Object { $_.title }) -join ','
    $inSecond = ($detail.cards | Where-Object { $_.list_id -eq $l2 } | ForEach-Object { $_.title }) -join ','
    if ($inFirst -ne 'Stays' -or $inSecond -ne 'Moves') {
        throw "data after restart does not match: $($detail.cards | ConvertTo-Json -Compress)"
    }
    foreach ($id in $saved.Keys) {
        $bg = (Invoke-Api 'GET' "workspaces/$ws/boards/$id" $null $s2).board.background
        if ($bg -ne $saved[$id]) { throw "background after restart is $bg, expected $($saved[$id])" }
    }
    $results.backgrounds_saved_and_kept_after_restart = $saved.Count
    $results.persistence_after_restart = 'PASS'
    $results.status = 'PASS'
} catch {
    $results.status = 'FAIL'
    $results.error = $_.Exception.Message
} finally {
    if ($server -and -not $server.proc.HasExited) { Stop-Process -Id $server.proc.Id -Force }
    Invoke-TcPsql 'postgres' "drop database if exists $db with (force);"
}
$results.measured_at = (Get-Date).ToString('o')
$out = Join-Path $root 'bench\results\smoke.json'
New-Item -ItemType Directory -Force (Split-Path $out) | Out-Null
$results | ConvertTo-Json -Depth 5 | Set-Content -Path $out -Encoding utf8
$results | ConvertTo-Json -Depth 5 | Write-Host
if ($results.status -ne 'PASS') { exit 1 }
