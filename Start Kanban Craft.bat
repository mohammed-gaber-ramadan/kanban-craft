@echo off
rem Double-click to start Kanban Craft: starts its private database and the app
rem in the background (building only when needed), then opens your browser.
rem Stop everything with "Stop Kanban Craft.bat".
setlocal
title Start Kanban Craft
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\launch.ps1" %*
if errorlevel 1 (
  echo.
  echo Kanban Craft could not start. The reason is shown above.
  echo A copy of these messages is in .data\launcher.log
  if not defined TC_LAUNCHER_NO_PAUSE pause
  exit /b 1
)
echo.
echo This window will close in a few seconds. Kanban Craft keeps running.
if not defined TC_LAUNCHER_NO_PAUSE timeout /t 6 >nul
exit /b 0
