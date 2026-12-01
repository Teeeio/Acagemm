@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 20 or newer is required to preview the source TUI.
  pause
  exit /b 1
)
node "%~dp0scripts\start-local-tui.mjs"
set "tui_exit=%errorlevel%"
if not "%tui_exit%"=="0" pause
exit /b %tui_exit%
