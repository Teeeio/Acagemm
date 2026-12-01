@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
if exist "%~dp0runtime\node.exe" goto launch
echo Bundled Node is missing. Extract the complete Acagemm trial package.
set "trial_exit=1"
goto finish
:launch
"%~dp0runtime\node.exe" "%~dp0trial.mjs" start
set "trial_exit=%errorlevel%"
:finish
pause
exit /b %trial_exit%
