@echo off
setlocal
title Kanban Craft Full Quality Check
cd /d "%~dp0"
set "TC_TARGET_DIR=%~dp0target-ci"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\ci.ps1"
set "result=%errorlevel%"
echo.
if not defined TC_LAUNCHER_NO_PAUSE pause
exit /b %result%
