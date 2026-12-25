# Builds the Claude Desktop extension (ADR-0030):
#   target\extension\kanban-craft.mcpb
# and puts it where Kanban Craft offers it for download (dist\downloads).
#
# An .mcpb file is a ZIP with manifest.json, an icon and the program Claude
# Desktop starts. The program has the C runtime linked in, so it needs nothing
# installed. It is built in a folder of its own: other build settings than the
# server's would make both build again and again.
#
#   powershell -ExecutionPolicy Bypass -File scripts\build-extension.ps1

param([string]$Out)
. "$PSScriptRoot\common.ps1"
$root = Get-TcRoot
Set-Location $root
if (-not $Out) { $Out = Get-TcExtensionFile }

$target = Join-Path $root 'target\extension'
$sep = [char]0x1f
$before = $env:CARGO_TARGET_DIR
$env:CARGO_TARGET_DIR = $target
$env:CARGO_ENCODED_RUSTFLAGS = "-Ctarget-feature=+crt-static$sep--remap-path-prefix=$root=kanban-craft"
try { Invoke-TcChecked 'Building the Claude Desktop extension' { cargo build --release --locked -p tc-bridge } }
finally { $env:CARGO_ENCODED_RUSTFLAGS = $null; $env:CARGO_TARGET_DIR = $before }

$source = Join-Path $root 'packaging\claude-desktop'
$manifest = Get-Content (Join-Path $source 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$entries = [ordered]@{
    'manifest.json'              = (Join-Path $source 'manifest.json')
    'icon.png'                   = (Join-Path $source 'icon.png')
    'LICENSE'                    = (Join-Path $root 'LICENSE')
    $manifest.server.entry_point = (Join-Path $target 'release\kanban-craft-mcp.exe')
}

# Written directly, like the release package: forward slashes in the names, and
# one fixed date, so the same contents always give the same file.
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
New-Item -ItemType Directory -Force (Split-Path $Out) | Out-Null
$file = [IO.File]::Create($Out)
$archive = New-Object IO.Compression.ZipArchive($file, [IO.Compression.ZipArchiveMode]::Create)
try {
    foreach ($name in $entries.Keys) {
        $entry = $archive.CreateEntry($name, [IO.Compression.CompressionLevel]::Optimal)
        $entry.LastWriteTime = New-Object DateTimeOffset(2026, 1, 1, 0, 0, 0, [TimeSpan]::Zero)
        $to = $entry.Open()
        $from = [IO.File]::OpenRead($entries[$name])
        try { $from.CopyTo($to) } finally { $from.Dispose(); $to.Dispose() }
    }
} finally { $archive.Dispose(); $file.Dispose() }

$sha = (Get-FileHash $Out -Algorithm SHA256).Hash.ToLowerInvariant()
Write-Host "Extension: $Out ($([math]::Round((Get-Item $Out).Length / 1KB)) KB, SHA-256 $sha)" -ForegroundColor Green
Copy-TcExtension
