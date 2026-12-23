@echo off
rem Double-click to stop Kanban Craft and its private database.
rem Only this project's processes are stopped; your data is kept.
setlocal
title Stop Kanban Craft
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\shutdown.ps1"
if errorlevel 1 (
  echo.
  echo Something could not be stopped. The reason is shown above.
  if not defined TC_LAUNCHER_NO_PAUSE pause
  exit /b 1
)
if not defined TC_LAUNCHER_NO_PAUSE timeout /t 4 >nul
exit /b 0
