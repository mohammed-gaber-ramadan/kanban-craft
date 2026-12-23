# Quick Check: formatting, linting and the database-independent unit tests.
# Shares the quality-check lock with Full Quality Check (never two at once),
# never touches the database or a running Kanban Craft, and records its result
# on the quality dashboard.
. "$PSScriptRoot\common.ps1"
. "$PSScriptRoot\quality-results.ps1"
Set-Location (Get-TcRoot)
$ErrorActionPreference = 'Continue'
$held = $false
$failed = $false
$results = @()
$started = Get-Date
$total = [System.Diagnostics.Stopwatch]::StartNew()
try {
    $held = Enter-TcQualityLock
    if (-not $held) { throw 'Another Kanban Craft quality check is already running. Wait for it to finish, then try again.' }
    $git = Get-TcGitState
    $checks = @(
        @{ Name = 'Rust formatting (cargo fmt --check)'; Run = { cargo fmt --all -- --check }; Count = $null },
        @{ Name = 'Web lint (ESLint + logical-CSS RTL check)'; Run = { npm run lint:web }; Count = $null },
        @{ Name = 'Rust core unit tests (permissions, validation, ordering)'; Run = { cargo test -p tc-core --lib }; Count = { param($o) Get-TcCargoCounts $o } },
        @{ Name = 'Web unit tests (Vitest)'; Run = { npm run test:web }; Count = { param($o) Get-TcVitestCounts $o } }
    )
    $n = 0
    foreach ($check in $checks) {
        $n++
        Write-Host "`n[$n/$($checks.Count)] $($check.Name)" -ForegroundColor Cyan
        $timer = [System.Diagnostics.Stopwatch]::StartNew()
        # Show the output live and keep it for the counts.
        $out = & $check.Run 2>&1 | ForEach-Object { $s = "$_"; Write-Host $s; $s } | Out-String
        $code = $LASTEXITCODE
        $timer.Stop()
        $secs = [math]::Round($timer.Elapsed.TotalSeconds, 1)
        $status = if ($code -eq 0) { 'PASS' } else { 'FAIL' }
        $detail = if ($check.Count) { & $check.Count $out } else { '' }
        $failure = if ($code -ne 0) { Get-TcFailureSummary $out } else { '' }
        $results += [pscustomobject]@{ gate = $check.Name; status = $status; seconds = $secs; detail = $detail; failure = $failure }
        if ($code -ne 0) { $failed = $true; Write-Host "FAIL ($secs seconds)" -ForegroundColor Red }
        else { Write-Host "PASS ($secs seconds) $detail" -ForegroundColor Green }
    }
    $total.Stop()
    Save-TcQualityResults 'Quick' $results $started $total.Elapsed.TotalSeconds $git
    $results | Format-Table gate, status, seconds, detail -AutoSize | Out-Host
    if ($failed) { Write-Host "`nQuick check FAILED after $([math]::Round($total.Elapsed.TotalSeconds, 1)) seconds." -ForegroundColor Red; exit 1 }
    Write-Host "`nQuick check PASSED in $([math]::Round($total.Elapsed.TotalSeconds, 1)) seconds." -ForegroundColor Green
} catch {
    Write-Host "`nQuick check could not complete: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
} finally {
    Exit-TcQualityLock $held
}
