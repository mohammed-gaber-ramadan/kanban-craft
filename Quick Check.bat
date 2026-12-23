@echo off
setlocal
title Kanban Craft Quick Check
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\quick-check.ps1"
set "result=%errorlevel%"
echo.
if not defined TC_LAUNCHER_NO_PAUSE pause
exit /b %result%
