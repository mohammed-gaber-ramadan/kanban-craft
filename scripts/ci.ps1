# Local quality gates — the same checks as .github/workflows/ci.yml, runnable on
# Windows without a remote repository. Prints a PASS/FAIL/NOT TESTED table,
# writes test-results\ci-summary.json and records the run on the quality
# dashboard (dist\docs\quality.html). "Full Quality Check.bat" runs this.
#
# Safe next to a running Kanban Craft and its data: builds go to TC_TARGET_DIR
# when set (the launcher uses target-ci), and every database test uses its own
# throwaway database (tc_test_*, tc_ci_migrate, kanban_craft_smoke,
# kanban_craft_e2e) — the application database is never touched. Only one
# quality check runs at a time (shared lock with Quick Check).
#
#   powershell -ExecutionPolicy Bypass -File scripts\ci.ps1 [-SkipE2E] [-EnvFile <path>]

param([switch]$SkipE2E, [string]$EnvFile)
. "$PSScriptRoot\common.ps1"
. "$PSScriptRoot\quality-results.ps1"
$ErrorActionPreference = 'Continue'
$held = $false
$started = Get-Date
$total = [System.Diagnostics.Stopwatch]::StartNew()
$results = New-Object System.Collections.Generic.List[object]
try {
    $held = Enter-TcQualityLock
    if (-not $held) { throw 'Another Kanban Craft quality check is already running. Wait for it to finish, then try again.' }
    $git = Get-TcGitState
    $root = Get-TcRoot
    Set-Location $root
    if ($EnvFile) {
        $EnvFile = (Resolve-Path -LiteralPath $EnvFile -ErrorAction Stop).Path
        $env:TC_E2E_ENV_FILE = $EnvFile
        Import-TcEnv $EnvFile
        if (-not $env:TC_PG_DATA) { $env:TC_PG_DATA = Join-Path (Split-Path $EnvFile) '.data\postgres' }
    } else { Import-TcEnv }
    Start-TcPg

    $script:gateNo = 0
    function Invoke-Gate([string]$Name, [scriptblock]$Block, [scriptblock]$Detail = $null) {
        $script:gateNo++
        Write-Host "==> [$script:gateNo] $Name" -ForegroundColor Cyan
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        $out = & $Block 2>&1 | Out-String
        $code = $LASTEXITCODE
        $sw.Stop()
        $status = if ($code -eq 0) { 'PASS' } else { 'FAIL' }
        $info = if ($Detail) { & $Detail $out } else { '' }
        $failure = ''
        if ($status -eq 'FAIL') {
            Write-Host ($out.Split("`n") | Select-Object -Last 25 | Out-String) -ForegroundColor Red
            $failure = Get-TcFailureSummary $out
        }
        $secs = [math]::Round($sw.Elapsed.TotalSeconds, 1)
        Write-Host "    $status in $secs s $info" -ForegroundColor $(if ($status -eq 'PASS') { 'Green' } else { 'Red' })
        $results.Add([pscustomobject]@{ gate = $Name; status = $status; seconds = $secs; detail = $info; failure = $failure })
    }
    function Add-NotTested([string]$Name, [string]$Why) {
        $results.Add([pscustomobject]@{ gate = $Name; status = 'NOT TESTED'; seconds = 0; detail = $Why; failure = '' })
    }

    Invoke-Gate 'Rust format (cargo fmt --check)' { cargo fmt --all -- --check }
    Invoke-Gate 'Rust lint (clippy -D warnings)' { cargo clippy --workspace --all-targets -- -D warnings }
    Invoke-Gate 'Rust tests: unit + PostgreSQL integration + API (cargo test)' { cargo test --workspace } { param($o) Get-TcCargoCounts $o }
    Invoke-Gate 'Web lint (ESLint + logical-CSS RTL check)' { npm run lint -w web }
    Invoke-Gate 'Web unit tests (Vitest)' { npm run test -w web } { param($o) Get-TcVitestCounts $o }
    Invoke-Gate 'Web production build (tsc -b + Vite) and docs' { npm run build }
    # Enforced: fails when the initial board JavaScript exceeds the approved 170 KB gzip.
    Invoke-Gate 'Bundle budget: initial board JS <= 170 KB gzip (enforced)' { node (Join-Path $root 'scripts\measure-bundle.mjs') ci --check } {
        param($o) (($o.Split("`n") | Where-Object { $_ -match 'Initial board JS|FAIL' }) | ForEach-Object { $_.Trim() }) -join '; '
    }
    Invoke-Gate 'Server release build (cargo build --release)' { cargo build --release -p tc-app }
    # A process of its own: the script stops at its first error.
    Invoke-Gate 'Claude Desktop extension (.mcpb) build' { powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'scripts\build-extension.ps1') } {
        param($o) ([regex]::Match($o, '\(\d+ KB, SHA-256 \w{12}')).Value.TrimStart('(')
    }

    Invoke-Gate 'Migrations on a clean dedicated database' {
        $db = 'tc_ci_migrate'
        Invoke-TcPsql 'postgres' "drop database if exists $db with (force); create database $db owner tc_owner;"
        $env:TC_DATABASE_OWNER_URL = $env:TC_DATABASE_OWNER_URL -replace '/[^/]+$', "/$db"
        & (Join-Path $env:CARGO_TARGET_DIR 'release\kanban-craft.exe') migrate
        $ok = $LASTEXITCODE
        Invoke-TcPsql $db 'select count(*) as applied_migrations from _sqlx_migrations where success;'
        Invoke-TcPsql 'postgres' "drop database if exists $db with (force);"
        if ($EnvFile) { Import-TcEnv $EnvFile } else { Import-TcEnv }
        $global:LASTEXITCODE = $ok
    }
    $smokeArgs = if ($EnvFile) { @('-EnvFile', $EnvFile) } else { @() }
    Invoke-Gate 'Native startup + restart persistence smoke test (Windows)' { powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'scripts\smoke.ps1') @smokeArgs } {
        param($o)
        $s = Get-Content (Join-Path $root 'bench\results\smoke.json') -Raw | ConvertFrom-Json
        "ready_in=$($s.startup_to_ready_ms)ms idle_working_set=$($s.idle_working_set_mb)MB persistence_after_restart=$($s.persistence_after_restart) api_version=$($s.api_version) backgrounds_kept=$($s.backgrounds_saved_and_kept_after_restart)"
    }
    # Two installations of their own, with their own database servers.
    Invoke-Gate 'Backup and restore rehearsal (two throwaway installations)' { node (Join-Path $root 'scripts\rehearse-restore.mjs') } {
        param($o) ([regex]::Match($o, '\d+ checks passed')).Value
    }
    Invoke-Gate 'Backup and restore from the app (throwaway installation)' { node (Join-Path $root 'scripts\rehearse-app-backups.mjs') } {
        param($o) ([regex]::Match($o, '\d+ checks passed')).Value
    }
    if ($SkipE2E) { Add-NotTested 'End-to-end (Playwright)' 'skipped with -SkipE2E' }
    else {
        # TC_E2E_EXE lets the browser tests use the release build made above.
        if (-not $env:TC_E2E_EXE) { $env:TC_E2E_EXE = Join-Path $env:CARGO_TARGET_DIR 'release\kanban-craft.exe' }
        Invoke-Gate 'End-to-end + accessibility (Playwright, Chromium desktop/phone/tablet)' { node (Join-Path $root 'scripts\e2e-parts.mjs') } {
            param($o) Get-TcPlaywrightCounts $o
        }
    }
    Invoke-Gate 'Dependency audit: npm (production dependencies)' { npm audit --omit=dev --audit-level=moderate } {
        param($o) if ($o -match 'found 0 vulnerabilities') { 'found 0 vulnerabilities' } else { ($o.Split("`n") | Select-Object -Last 3) -join ' ' }
    }
    if (Get-Command cargo-audit -ErrorAction SilentlyContinue) {
        # Documented exceptions (crates locked but not compiled) are in .cargo/audit.toml.
        Invoke-Gate 'Dependency audit: cargo audit (RustSec)' { cargo audit } {
            param($o) if ($o -match 'error: (\d+) vulnerabilit') { "$($Matches[1]) vulnerabilities" } else { 'no unignored vulnerabilities (2 documented exceptions)' }
        }
    } else {
        Add-NotTested 'Dependency audit: cargo audit (RustSec)' 'cargo-audit not installed (cargo install --locked cargo-audit)'
    }
    if (Get-Command cargo-deny -ErrorAction SilentlyContinue) {
        Invoke-Gate 'cargo deny (advisories, licences, bans, sources)' { cargo deny check advisories licenses bans sources } {
            param($o) ([regex]::Match($o, 'advisories \w+, bans \w+, licenses \w+, sources \w+')).Value
        }
    } else {
        Add-NotTested 'cargo deny (advisories, licences, bans, sources)' 'cargo-deny not installed (cargo install --locked cargo-deny)'
    }
    $gitleaks = Join-Path $root '.tools\gitleaks\gitleaks.exe'
    if (Test-Path $gitleaks) {
        Invoke-Gate 'Secret scan: gitleaks (full git history)' { & $gitleaks git --no-banner --redact $root } {
            param($o) ([regex]::Match($o, '(\d+) commits scanned')).Value + '; ' + ([regex]::Match($o, 'no leaks found|leaks found: \d+')).Value
        }
    } else {
        Add-NotTested 'Secret scan: gitleaks (full git history)' 'gitleaks not found in .tools\gitleaks'
    }

    $total.Stop()
    $results | Format-Table gate, status, seconds, detail -AutoSize -Wrap | Out-Host
    $out = Join-Path $root 'test-results\ci-summary.json'
    New-Item -ItemType Directory -Force (Split-Path $out) | Out-Null
    [pscustomobject]@{ ran_at = (Get-Date).ToString('o'); gates = $results } | ConvertTo-Json -Depth 4 | Set-Content $out -Encoding utf8
    Save-TcQualityResults 'Full' $results $started $total.Elapsed.TotalSeconds $git
    $p = @($results | Where-Object { $_.status -eq 'PASS' }).Count
    $f = @($results | Where-Object { $_.status -eq 'FAIL' }).Count
    $n = @($results | Where-Object { $_.status -eq 'NOT TESTED' }).Count
    Write-Host "`nFull check: $p passed, $f failed, $n not tested, in $([math]::Round($total.Elapsed.TotalSeconds, 1)) seconds." -ForegroundColor $(if ($f) { 'Red' } else { 'Green' })
    if ($f) { exit 1 }
} catch {
    Write-Host "`nFull quality check could not complete: $($_.Exception.Message)" -ForegroundColor Red
    if ($held) {
        try {
            $results.Add([pscustomobject]@{ gate = 'Full check interrupted'; status = 'NOT TESTED'; seconds = 0; detail = 'stopped before all gates ran; see the console'; failure = (Get-TcFailureSummary $_.Exception.Message) })
            Save-TcQualityResults 'Full' $results $started $total.Elapsed.TotalSeconds $git
        } catch { Write-Host 'Could not save the incomplete result.' -ForegroundColor Red }
    }
    exit 1
} finally {
    Exit-TcQualityLock $held
}
