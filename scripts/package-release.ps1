# Builds the distributable Windows package of Kanban Craft:
#   release\KanbanCraft-<version>-windows-x64.zip (+ .sha256)
#   release\KanbanCraft-<version>-claude-desktop.mcpb (+ .sha256)
#
# The second file is the Claude Desktop extension on its own; the same file is
# inside the ZIP, where Developer integrations offers it for download.
#
# The package holds only what is needed to run: the prebuilt server, the web
# app, the public documents, the migrations (to detect upgrades), the start/stop
# and database scripts, a configuration TEMPLATE, the licence and a read-me.
# It never contains .env (passwords), .data (databases, attachments, backups,
# logs), test databases or their settings, node_modules, sources or reports.
# Everything is checked before zipping; the script fails if anything forbidden
# slipped in. Builds go to target-release, so a running copy and the quality
# gates are not disturbed.
#
# A package that already exists may have been published, so it is never replaced
# unless -Replace says so. -OutDir writes somewhere else, e.g. to try this script.
#
#   powershell -ExecutionPolicy Bypass -File scripts\package-release.ps1 [-Version 0.6.0-alpha] [-OutDir <folder>] [-Replace]

param([string]$Version = '0.6.0-alpha', [switch]$AllowDirty, [string]$OutDir, [switch]$Replace)
. "$PSScriptRoot\common.ps1"
$root = Get-TcRoot
Set-Location $root

# 1. The package must match a commit exactly.
$dirty = @(git status --porcelain)
if ($dirty.Count -gt 0 -and -not $AllowDirty) { throw 'Uncommitted changes: commit first so the package matches a revision.' }
$commit = (git rev-parse --short HEAD).Trim()
$date = (Get-Date).ToUniversalTime().ToString('yyyy-MM-dd')
$cargoVersion = (Select-String -Path (Join-Path $root 'Cargo.toml') -Pattern '^version\s*=\s*"([^"]+)"' | Select-Object -First 1).Matches[0].Groups[1].Value
if (-not $Version.StartsWith($cargoVersion)) { throw "Version $Version does not match Cargo.toml ($cargoVersion)." }

$name = "KanbanCraft-$Version-windows-x64"
$out = if ($OutDir) { [IO.Path]::GetFullPath((Join-Path $root $OutDir)) } else { Join-Path $root 'release' }
$stage = Join-Path $out $name
$zip = Join-Path $out "$name.zip"
$extension = Join-Path $out "KanbanCraft-$Version-claude-desktop.mcpb"
if (-not $Replace) {
    foreach ($old in @($zip, $extension)) { if (Test-Path $old) { throw "$old already exists and may have been published. Use another -Version or -OutDir, or -Replace to make it again." } }
}
New-Item -ItemType Directory -Force $out | Out-Null
foreach ($old in @($stage, $zip, "$zip.sha256", $extension, "$extension.sha256")) { if (Test-Path $old) { Remove-Item $old -Recurse -Force } }
New-Item -ItemType Directory -Force $stage | Out-Null

# 2. Web app (production build) and the public documents.
if (-not (Test-Path (Join-Path $root 'node_modules'))) { Invoke-TcChecked 'Installing web dependencies (npm ci)' { npm ci } }
Invoke-TcChecked 'Building the web app' { npm run build -w web }
$dist = Join-Path $stage 'dist'
New-Item -ItemType Directory -Force $dist | Out-Null
Copy-Item (Join-Path $root 'dist\index.html'), (Join-Path $root 'dist\favicon.svg') $dist
Copy-Item (Join-Path $root 'dist\assets'), (Join-Path $root 'dist\help') $dist -Recurse   # help: the Help Center's pictures
$env:TC_DOCS_RELEASE = $Version
$env:TC_DOCS_OUT = Join-Path $dist 'docs'
try { Invoke-TcChecked 'Building the public documents' { node (Join-Path $root 'scripts\build-docs.mjs') } }
finally { $env:TC_DOCS_RELEASE = ''; $env:TC_DOCS_OUT = '' }

# 3. Server: release build with the C runtime linked in (no Visual C++
#    redistributable needed) and this computer's folder names removed from the
#    program (panic locations show "kanban-craft\..." instead).
$env:CARGO_TARGET_DIR = Join-Path $root 'target-release'
$sep = [char]0x1f
$env:CARGO_ENCODED_RUSTFLAGS = "-Ctarget-feature=+crt-static$sep--remap-path-prefix=$root=kanban-craft"
try { Invoke-TcChecked 'Building the server (release)' { cargo build --release --locked -p tc-app } }
finally { $env:CARGO_ENCODED_RUSTFLAGS = '' }
New-Item -ItemType Directory -Force (Join-Path $stage 'bin') | Out-Null
Copy-Item (Join-Path $env:CARGO_TARGET_DIR 'release\kanban-craft.exe') (Join-Path $stage 'bin')

# The Claude Desktop extension, offered for download by the web app.
$desktopManifest = Get-Content (Join-Path $root 'packaging\claude-desktop\manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($desktopManifest.version -ne $cargoVersion) { throw "The extension's version $($desktopManifest.version) does not match Cargo.toml ($cargoVersion)." }
& (Join-Path $PSScriptRoot 'build-extension.ps1')
New-Item -ItemType Directory -Force (Join-Path $dist 'downloads') | Out-Null
Copy-Item (Get-TcExtensionFile) (Join-Path $dist 'downloads')

# 4. Launchers, scripts, licence, configuration template. The migrations are
#    built into the program; release.json records how many there are, so the
#    launcher knows when an upgrade (and a backup first) is due.
Copy-Item (Join-Path $root 'Start Kanban Craft.bat'), (Join-Path $root 'Stop Kanban Craft.bat'), (Join-Path $root 'LICENSE') $stage
New-Item -ItemType Directory -Force (Join-Path $stage 'scripts') | Out-Null
foreach ($s in 'common.ps1', 'launch.ps1', 'shutdown.ps1', 'send-ctrl-c.ps1', 'setup-db.ps1', 'install-postgres.ps1', 'backup-db.ps1', 'restore-db.ps1', 'restore-from-app.ps1', 'admin.ps1') {
    Copy-Item (Join-Path $root "scripts\$s") (Join-Path $stage 'scripts')
}
$migrationCount = @(Get-ChildItem (Join-Path $root 'migrations') -Filter '*.sql').Count
# The template without the developer-only test settings.
$template = Get-Content (Join-Path $root '.env.example') -Raw
$cut = $template.IndexOf('# --- Tests')
if ($cut -gt 0) { $template = $template.Substring(0, $cut).TrimEnd() + "`r`n" }
[IO.File]::WriteAllText((Join-Path $stage '.env.example'), $template, (New-Object Text.UTF8Encoding $false))
$readme = (Get-Content (Join-Path $root 'packaging\READ-ME-FIRST.txt') -Raw).Replace('__VERSION__', $Version).Replace('__COMMIT__', $commit).Replace('__DATE__', $date)
[IO.File]::WriteAllText((Join-Path $stage 'READ-ME-FIRST.txt'), $readme, (New-Object Text.UTF8Encoding $false))

# 5. Manifest with a checksum per file (its presence also tells the scripts
#    this is a ready-made release that never builds).
$files = Get-ChildItem $stage -Recurse -File | Sort-Object FullName | ForEach-Object {
    [ordered]@{
        path   = $_.FullName.Substring($stage.Length + 1).Replace('\', '/')
        bytes  = $_.Length
        sha256 = (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    }
}
$manifest = [ordered]@{ name = 'Kanban Craft'; version = $Version; commit = $commit; built = $date; platform = 'windows-x64'; migrations = $migrationCount; files = @($files) }
[IO.File]::WriteAllText((Join-Path $stage 'release.json'), ($manifest | ConvertTo-Json -Depth 4), (New-Object Text.UTF8Encoding $false))

# 6. Safety checks: nothing secret, personal or test-only may be inside.
Write-Host '==> Checking the package contents' -ForegroundColor Cyan
$problems = @()
$all = Get-ChildItem $stage -Recurse -Force
foreach ($f in $all) {
    $rel = $f.FullName.Substring($stage.Length + 1)
    if ($rel -match '(^|\\)\.env$' -or $rel -match '(^|\\)\.data(\\|$)' -or $rel -match 'node_modules' -or
        $rel -match '\.(dump|log|sqlite|db|pem|key|pfx)$' -or $rel -match '(^|\\)(target|target-ci|crates|web|docs\\reports|test-results)(\\|$)') {
        $problems += "forbidden file: $rel"
    }
}
$text = Get-ChildItem $stage -Recurse -File | Where-Object { $_.Extension -in '.txt', '.ps1', '.bat', '.json', '.html', '.js', '.css', '.sql', '.example', '.md', '.svg', '' }
$secretNames = @('TC_PG_SUPERUSER_PASSWORD', 'TC_PG_OWNER_PASSWORD', 'TC_PG_APP_PASSWORD')
Import-TcEnv  # this installation's real secrets, to prove none of them is inside
$secrets = @($secretNames | ForEach-Object { (Get-Item "Env:$_" -ErrorAction SilentlyContinue).Value } | Where-Object { $_ -and $_.Length -ge 12 })
# Private words (e.g. your own workspace and board names) are listed one per
# line in .data\private-words.txt, which is never committed or packaged.
$privateFile = Join-Path $root '.data\private-words.txt'
$privateWords = if (Test-Path $privateFile) { @(Get-Content $privateFile | ForEach-Object { $_.Trim() } | Where-Object { $_.Length -ge 3 }) } else { @() }
$personal = @($privateWords) + @('kanban_craft_e2e', 'tc_test_', 'TC_TEST_OWNER_URL', 'TC_E2E_DATABASE_URL')
foreach ($f in $text) {
    $content = [IO.File]::ReadAllText($f.FullName)
    foreach ($s in $secrets) { if ($content.Contains($s)) { $problems += "secret value in $($f.Name)" } }
    foreach ($p in $personal) {
        # setup-db.ps1 mentions the test database only to skip it in a release.
        if ($content.IndexOf($p, [StringComparison]::OrdinalIgnoreCase) -ge 0 -and -not ($f.Name -eq 'setup-db.ps1' -and $p -in 'kanban_craft_e2e', 'TC_E2E_DATABASE_URL')) {
            $problems += "'$p' found in $($f.FullName.Substring($stage.Length + 1))"
        }
    }
    # The product was renamed; the old name must not appear to users.
    if ($content.Contains('Trello Craft')) { $problems += "old product name in $($f.FullName.Substring($stage.Length + 1))" }
}
# Both programs, and the extension's own texts (they are inside an archive).
$programs = [ordered]@{
    'the server program'        = (Join-Path $stage 'bin\kanban-craft.exe')
    'the extension program'     = (Join-Path $root 'target\extension\release\kanban-craft-mcp.exe')
    "the extension's manifest"  = (Join-Path $root 'packaging\claude-desktop\manifest.json')
}
# (The server program embeds the migrations, whose original header comments still say
# "Trello Craft": they are checksummed, so changing them would break upgrades.)
foreach ($what in $programs.Keys) {
    $exeText = [Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($programs[$what]))
    foreach ($s in $secrets) { if ($exeText.Contains($s)) { $problems += "secret value inside $what" } }
    foreach ($p in @($root, $env:USERNAME) + $privateWords) {
        if ($p -and $p.Length -ge 4 -and $exeText.IndexOf($p, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $problems += "'$p' found inside $what" }
    }
}
if ($problems.Count -gt 0) { $problems | ForEach-Object { Write-Host "  $_" -ForegroundColor Red }; throw 'The package failed its safety checks.' }
Write-Host "  OK: $(@($files).Count) files; no .env, data, backups, logs, test databases, secrets or personal names."

# 7. Zip and checksum.
# Written directly (not Compress-Archive): Windows PowerShell 5.1 would store
# backslashes in entry names, which other unzip tools mishandle.
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$archive = [IO.Compression.ZipFile]::Open($zip, [IO.Compression.ZipArchiveMode]::Create)
try {
    foreach ($f in Get-ChildItem $stage -Recurse -File -Force | Sort-Object FullName) {
        $entry = "$name/" + $f.FullName.Substring($stage.Length + 1).Replace('\', '/')
        [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $f.FullName, $entry, [IO.Compression.CompressionLevel]::Optimal)
    }
} finally {
    $archive.Dispose()
}
$sha = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLowerInvariant()
[IO.File]::WriteAllText("$zip.sha256", "$sha  $name.zip`n", (New-Object Text.UTF8Encoding $false))
# The extension as a file of its own, for people who download it from a release page.
Copy-Item (Join-Path $dist 'downloads\kanban-craft.mcpb') $extension
$extensionSha = (Get-FileHash $extension -Algorithm SHA256).Hash.ToLowerInvariant()
[IO.File]::WriteAllText("$extension.sha256", "$extensionSha  $(Split-Path $extension -Leaf)`n", (New-Object Text.UTF8Encoding $false))
Write-Host ''
Write-Host "Package: $zip" -ForegroundColor Green
Write-Host "  $([math]::Round((Get-Item $zip).Length / 1MB, 1)) MB, SHA-256 $sha, commit $commit"
Write-Host "Claude Desktop extension: $extension" -ForegroundColor Green
Write-Host "  $([math]::Round((Get-Item $extension).Length / 1KB)) KB, SHA-256 $extensionSha"
