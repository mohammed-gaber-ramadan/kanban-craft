@echo off
setlocal
cd /d "%~dp0"
if not exist "%~dp0dist\docs\quality.html" (
  echo No quality dashboard exists yet. Run Quick Check or Full Quality Check first.
  if not defined TC_LAUNCHER_NO_PAUSE pause
  exit /b 1
)
start "" "%~dp0dist\docs\quality.html"
