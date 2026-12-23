# Development mode: runs the Rust server (debug build) in a separate window and
# the Vite dev server with hot reload in this one. Open http://localhost:5173
# (Vite proxies /api to the Rust server on 8787). Stop both with Ctrl+C / closing
# the server window.

. "$PSScriptRoot\common.ps1"
$root = Get-TcRoot
Set-Location $root
Import-TcEnv
Start-TcPg
$server = "Set-Location '$root'; `$env:CARGO_HOME='$env:CARGO_HOME'; `$env:TC_LOG_FORMAT='pretty'; cargo run -p tc-app"
Start-Process powershell -ArgumentList @('-NoExit', '-NoProfile', '-Command', $server) | Out-Null
npm run dev -w web
