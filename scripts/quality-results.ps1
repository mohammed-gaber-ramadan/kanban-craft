# Shared by the quality launchers (Quick Check, Full Quality Check):
#  * one lock so two checks never run at the same time (Enter-/Exit-TcQualityLock);
#  * result parsers for test counts (cargo, Vitest, Playwright);
#  * Save-TcQualityResults: writes one structured record per run to
#    test-results\quality\ and regenerates the dashboard (dist\docs\quality.html).
#
# Records keep only a small, known-safe set of facts (gate names, statuses,
# durations, counts, measurements, short sanitised failure lines). Raw process
# output, environment values, connection strings and paths are never stored.

$script:TcQualityMutex = $null

# Returns $true when this process now holds the shared quality-check lock. The
# lock is a named Windows mutex: it disappears with the process, so an
# interrupted check never leaves a stale lock behind.
function Enter-TcQualityLock {
    $script:TcQualityMutex = New-Object System.Threading.Mutex($false, 'Local\KanbanCraftQualityChecks')
    try { return $script:TcQualityMutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { return $true }
}

function Exit-TcQualityLock([bool]$Held) {
    if (-not $script:TcQualityMutex) { return }
    if ($Held) { try { $script:TcQualityMutex.ReleaseMutex() } catch { } }
    $script:TcQualityMutex.Dispose()
    $script:TcQualityMutex = $null
}

function Remove-TcAnsi([string]$Text) { return [regex]::Replace($Text, '\x1b\[[0-?]*[ -/]*[@-~]', '') }

# "passed=N failed=N ignored=N" from cargo test output (all test binaries summed).
function Get-TcCargoCounts([string]$Output) {
    $p = 0; $f = 0; $i = 0; $found = $false
    foreach ($m in [regex]::Matches($Output, 'test result: \w+\. (\d+) passed; (\d+) failed; (\d+) ignored')) {
        $found = $true
        $p += [int]$m.Groups[1].Value; $f += [int]$m.Groups[2].Value; $i += [int]$m.Groups[3].Value
    }
    if (-not $found) { return '' }
    return "passed=$p failed=$f ignored=$i"
}

# "passed=N failed=N" from Vitest output.
function Get-TcVitestCounts([string]$Output) {
    $plain = Remove-TcAnsi $Output
    $line = [regex]::Match($plain, '(?m)^\s*Tests\s+[^\r\n]+').Value
    if (-not $line) { return '' }
    $p = [regex]::Match($line, '(\d+) passed')
    $f = [regex]::Match($line, '(\d+) failed')
    return "passed=$(if ($p.Success) { $p.Groups[1].Value } else { 0 }) failed=$(if ($f.Success) { $f.Groups[1].Value } else { 0 })"
}

# "passed=N failed=N skipped=N" from Playwright's line reporter.
function Get-TcPlaywrightCounts([string]$Output) {
    $plain = Remove-TcAnsi $Output
    $p = [regex]::Match($plain, '(\d+) passed'); $f = [regex]::Match($plain, '(\d+) failed'); $s = [regex]::Match($plain, '(\d+) skipped')
    if (-not $p.Success -and -not $f.Success) { return '' }
    return "passed=$(if ($p.Success) { $p.Groups[1].Value } else { 0 }) failed=$(if ($f.Success) { $f.Groups[1].Value } else { 0 }) skipped=$(if ($s.Success) { $s.Groups[1].Value } else { 0 })"
}

# Up to three short lines explaining a failure, with anything that could be
# sensitive removed (paths, URLs, connection strings, key=value secrets).
function Get-TcFailureSummary([string]$Output) {
    $plain = Remove-TcAnsi $Output
    $lines = $plain -split "`r?`n" | Where-Object { $_ -match '(error(\[|:)|FAILED|panicked|failed|Error:|assertion)' } | Select-Object -First 3
    $safe = foreach ($l in $lines) {
        $s = $l.Trim()
        $s = [regex]::Replace($s, '[A-Za-z]+://\S+', '<url>')
        $s = [regex]::Replace($s, '(?i)(password|passwd|pwd|secret|token|key|cookie)\s*[=:]\s*\S+', '$1=<hidden>')
        $s = [regex]::Replace($s, '[A-Za-z]:\\[^\s:]*', '<path>')
        $s = [regex]::Replace($s, '[^a-zA-Z0-9 =;,.+_()<>/:''`"\[\]{}#!?-]', '')
        if ($s.Length -gt 160) { $s = $s.Substring(0, 160) + '...' }
        $s
    }
    return (@($safe) | Where-Object { $_ }) -join ' | '
}

function Read-TcJsonIfFresh([string]$Path, [datetime]$Since) {
    if (-not (Test-Path $Path)) { return $null }
    if ((Get-Item $Path).LastWriteTime -lt $Since) { return $null }
    try { return Get-Content $Path -Raw | ConvertFrom-Json } catch { return $null }
}

# Measurements produced by *this* run (older files are reported as not measured).
function Get-TcMeasurements([datetime]$Since) {
    $root = Get-TcRoot
    $m = [ordered]@{}
    $bundle = Read-TcJsonIfFresh (Join-Path $root 'bench\results\bundle.json') $Since
    if ($bundle) {
        $m.initial_board_js_gzip_kb = [double]$bundle.initial_board.js.gzip_kb
        $m.initial_board_budget_gzip_kb = [double]$bundle.budget_gzip_kb
        $m.initial_board_css_gzip_kb = [double]$bundle.initial_board.css.gzip_kb
        $m.initial_board_within_budget = [bool]$bundle.initial_board.js_within_budget
    }
    $smoke = Read-TcJsonIfFresh (Join-Path $root 'bench\results\smoke.json') $Since
    if ($smoke) {
        $m.startup_to_ready_ms = [double]$smoke.startup_to_ready_ms
        $m.restart_to_ready_ms = [double]$smoke.restart_to_ready_ms
        $m.idle_working_set_mb = [double]$smoke.idle_working_set_mb
        $m.persistence_after_restart = [string]$smoke.persistence_after_restart
    }
    return [pscustomobject]$m
}

# The tested code: git revision and whether uncommitted changes exist. Taken when
# a run starts, because some gates rewrite tracked files (report screenshots).
function Get-TcGitState {
    Push-Location (Get-TcRoot)
    try {
        $revision = (& git rev-parse HEAD 2>$null | Select-Object -First 1)
        $dirty = [bool](@(& git status --porcelain 2>$null).Count)
    } finally { Pop-Location }
    return [pscustomobject]@{ revision = $revision; dirty = $dirty }
}

function Save-TcQualityResults([string]$Kind, $Gates, [datetime]$Started = (Get-Date), [double]$TotalSeconds = 0, $Git = $null) {
    $root = Get-TcRoot
    $folder = Join-Path $root 'test-results\quality'
    New-Item -ItemType Directory -Force $folder | Out-Null
    $safe = @($Gates | ForEach-Object {
        $detail = ([string]$_.detail -replace '[^\x20-\x7E]', '-').Trim()
        if ($detail -notmatch '^[a-zA-Z0-9 =;:,.+_()<>/-]{0,300}$') { $detail = '' }
        $failure = [string]$_.failure
        if ($failure.Length -gt 600) { $failure = $failure.Substring(0, 600) }
        [pscustomobject]@{ gate = [string]$_.gate; status = [string]$_.status; seconds = [double]$_.seconds; detail = $detail; failure = $failure }
    })
    if (-not $Git) { $Git = Get-TcGitState }
    $record = [pscustomobject]@{
        kind = $Kind
        ran_at = (Get-Date).ToString('o')
        started_at = $Started.ToString('o')
        total_seconds = [math]::Round($TotalSeconds, 1)
        revision = $Git.revision
        dirty = $Git.dirty
        gates = $safe
        measurements = (Get-TcMeasurements $Started)
    }
    $name = '{0}-{1}-{2}.json' -f (Get-Date -Format 'yyyyMMdd-HHmmss-fff'), $Kind.ToLowerInvariant(), ([guid]::NewGuid().ToString('N').Substring(0, 8))
    $record | ConvertTo-Json -Depth 6 | Set-Content (Join-Path $folder $name) -Encoding utf8
    & node (Join-Path $root 'scripts\quality-dashboard.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Could not generate the quality dashboard.' }
    Write-Host "Quality dashboard updated: dist\docs\quality.html (double-click 'View Test Results')."
}
