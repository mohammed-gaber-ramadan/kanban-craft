# Background launcher used by "Start Kanban Craft.bat".
#
#  - First run: installs the portable PostgreSQL binaries and creates the private
#    database (reusing install-postgres.ps1 and setup-db.ps1).
#  - Starts this project's PostgreSQL cluster if it is not running.
#  - Refuses to start a second copy: if Kanban Craft is already running it just
#    opens the browser.
#  - Builds the web app and server only when they are missing or out of date.
#  - Starts the server in the background (hidden window, log in .data\app.log),
#    waits for /readyz, then opens http://localhost:8787.
#
# Options: -NoBrowser, -Rebuild. Environment: TC_LAUNCHER_NO_BROWSER=1 (tests).
# Everything printed is also saved to .data\launcher.log.

param([switch]$NoBrowser, [switch]$Rebuild)
. "$PSScriptRoot\common.ps1"
$root = Get-TcRoot
Set-Location $root
New-Item -ItemType Directory -Force (Join-Path $root '.data') | Out-Null
try { Start-Transcript -Path (Join-Path $root '.data\launcher.log') -Force | Out-Null } catch {}

function Open-TcBrowser([string]$Url) {
    if ($NoBrowser -or $env:TC_LAUNCHER_NO_BROWSER) { Write-Host "Browser not opened (disabled). Address: $Url"; return }
    try {
        Start-Process $Url
        Write-Host "Opened $Url in the default browser."
    } catch {
        Write-Host "Could not open the browser automatically ($($_.Exception.Message)). Open $Url yourself." -ForegroundColor Yellow
    }
}

function Fail([string]$Message) {
    Write-Host ''
    Write-Host "ERROR: $Message" -ForegroundColor Red
    try { Stop-Transcript | Out-Null } catch {}
    exit 1
}

# Only one launcher at a time (two quick double-clicks must not start two servers).
$mutex = New-Object System.Threading.Mutex($false, 'Local\KanbanCraftLauncher')
if (-not $mutex.WaitOne(0)) { Write-Host 'Kanban Craft is already being started in another window.'; exit 0 }

$exitCode = 0
try {
    Write-Host 'Kanban Craft' -ForegroundColor Cyan
    Write-Host '------------'

    # 1. First-run setup.
    if (-not (Test-Path (Join-Path $root '.env'))) {
        Write-Host 'First run: setting up the local database (one time only).'
        if (-not (Test-TcPgBinAvailable)) {
            & (Join-Path $PSScriptRoot 'install-postgres.ps1')
        }
        & (Join-Path $PSScriptRoot 'setup-db.ps1')
    }
    Import-TcEnv
    $port = Get-TcPort
    $url = "http://localhost:$port"

    # 2. Database.
    try { Start-TcPg } catch { Fail "The database could not start. $($_.Exception.Message)" }

    try { Complete-TcRestore } catch { Fail "An interrupted restore could not be undone: $($_.Exception.Message)" }

    # 3. Already running? Then just open it.
    if ((Get-TcServerProcesses).Count -gt 0) {
        $deadline = (Get-Date).AddSeconds(30)
        while (-not (Test-TcServerReady $port) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 500 }
        if (Test-TcServerReady $port) {
            Write-Host "Kanban Craft is already running at $url"
            # The running server may predate the latest changes (it is only rebuilt
            # when it starts). Say so plainly instead of silently serving a mix.
            if ((Test-TcServerBuildNeeded) -or (Test-TcWebBuildNeeded)) {
                Write-Host ''
                Write-Host 'NOTE: a newer version of Kanban Craft is available, but the running copy is older.' -ForegroundColor Yellow
                Write-Host "      To update it, double-click 'Stop Kanban Craft.bat', then 'Start Kanban Craft.bat'." -ForegroundColor Yellow
                Write-Host '      Your data is kept; the update is built automatically on start.' -ForegroundColor Yellow
            }
            Open-TcBrowser $url
            return
        }
        Fail "Kanban Craft is running but not answering on $url. Double-click 'Stop Kanban Craft.bat', then start it again."
    }
    $owner = Get-TcPortOwner $port
    if ($owner) {
        $detail = if ($owner.ProcessName) { " ($($owner.ProcessName), process $($owner.Id))" }
        elseif ($owner.Id) { " (process $($owner.Id))" }
        else { '' }
        Fail "Port $port is already used by another program$detail. Close it, or change TC_BIND in .env."
    }

    # 4. Build only when needed.
    try { Invoke-TcBuild -Force:$Rebuild } catch { Fail "The build failed. $($_.Exception.Message) Scroll up for details." }
    try { Backup-TcBeforeUpgrade } catch { Fail "Could not back up the database before upgrading it: $($_.Exception.Message)" }

    # 5. Start the server in the background. ShellExecute (no output redirection)
    #    gives it its own hidden console, so closing this window does not stop it;
    #    cmd.exe only appends its output to the log file.
    $exe = Get-TcServerExe
    $log = Join-Path $root '.data\app.log'
    # A backup that was being made when the server stopped may still hold it; then it goes on in the same file.
    if (Test-Path $log) { try { Move-Item $log (Join-Path $root '.data\app.previous.log') -Force } catch { Write-Host 'The earlier log is still in use and is continued.' } }
    Write-Host "Starting the server on port $port ..."
    $cmdLine = "/d /c `"`"$exe`" serve >> `"$log`" 2>&1`""
    Start-Process -FilePath $env:ComSpec -ArgumentList $cmdLine -WorkingDirectory $root -WindowStyle Hidden | Out-Null

    # 6. Wait for readiness.
    $started = Get-Date
    while (((Get-Date) - $started).TotalSeconds -lt 90) {
        if (Test-TcServerReady $port) { break }
        # No server process after a few seconds means it exited: startup failed.
        if ((Get-TcServerProcesses).Count -eq 0 -and ((Get-Date) - $started).TotalSeconds -gt 5) { break }
        Start-Sleep -Milliseconds 400
    }
    if (-not (Test-TcServerReady $port)) {
        Write-Host ''
        Write-Host 'Last lines of the server log (.data\app.log):' -ForegroundColor Yellow
        if (Test-Path $log) { Get-Content $log -Tail 15 | ForEach-Object { Write-Host "  $_" } }
        if ((Get-TcServerProcesses).Count -gt 0) { Stop-TcServer }
        Fail 'The Kanban Craft server did not start. See the log lines above.'
    }

    Write-Host ''
    Write-Host "Kanban Craft is running at $url" -ForegroundColor Green
    Write-Host "Documents: $url/docs/"
    Write-Host "To stop it, double-click 'Stop Kanban Craft.bat'."
    Open-TcBrowser $url
} catch {
    Write-Host ''
    Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red
    $exitCode = 1
} finally {
    $mutex.ReleaseMutex()
    $mutex.Dispose()
    try { Stop-Transcript | Out-Null } catch {}
}
exit $exitCode
