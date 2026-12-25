# Installs a project-local Rust toolchain (the version pinned in
# rust-toolchain.toml) into .tools\rustup and .tools\cargo-home using the
# official rustup installer. It does not change PATH, the registry or any other
# global setting; the Kanban Craft scripts point to it themselves.
#
#   powershell -ExecutionPolicy Bypass -File scripts\install-rust.ps1
# Needs the Visual Studio C++ Build Tools (MSVC linker), which are free.

$ErrorActionPreference = 'Stop'
# See common.ps1: Windows PowerShell's own modules first, for Get-FileHash.
if ($PSVersionTable.PSVersion.Major -le 5) { $env:PSModulePath = (Join-Path $PSHOME 'Modules') + ';' + $env:PSModulePath }
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$cargoHome = Join-Path $root '.tools\cargo-home'
if (Test-Path (Join-Path $cargoHome 'bin\cargo.exe')) { Write-Host 'Project-local Rust is already installed.'; return }
$downloads = Join-Path $root '.tools\downloads'
New-Item -ItemType Directory -Force $downloads | Out-Null
$exe = Join-Path $downloads 'rustup-init.exe'
$base = 'https://static.rust-lang.org/rustup/dist/x86_64-pc-windows-msvc/rustup-init.exe'
Invoke-WebRequest -UseBasicParsing -Uri $base -OutFile $exe
$published = ((Invoke-WebRequest -UseBasicParsing -Uri "$base.sha256").Content -split '\s+')[0]
$actual = (Get-FileHash $exe -Algorithm SHA256).Hash.ToLowerInvariant()
if ($published -ne $actual) { throw "rustup-init.exe checksum mismatch ($actual vs $published)" }
$version = ((Get-Content (Join-Path $root 'rust-toolchain.toml')) -match '^channel' -split '"')[1]
$env:RUSTUP_HOME = Join-Path $root '.tools\rustup'
$env:CARGO_HOME = $cargoHome
& $exe -y --no-modify-path --profile minimal --default-toolchain $version -c rustfmt -c clippy
if ($LASTEXITCODE -ne 0) { throw 'rustup-init failed' }
& (Join-Path $cargoHome 'bin\rustc.exe') --version
