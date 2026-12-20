@echo off
setlocal
cd /d "%~dp0"
set "RT=%LOCALAPPDATA%\Programs\personal-agent-runtime"
set "PATH=%RT%\node-v24.24.0-win-x64;%RT%\dsh-0.3.0-rc.4\node_modules\.bin;%PATH%"
set "DSH_HOME=%~dp0.dsh"
set "DSH_TELEMETRY_DISABLED=1"
if not defined BRAIN_VAULT set "BRAIN_VAULT=%~dp0..\personal-brain"
if not exist "dist\host.js" (
  echo Run pnpm install and pnpm run build first.
  exit /b 1
)
if not exist ".dsh\profiles\personal\package.json" (
  call dsh.cmd plugin --profile personal add .
  if errorlevel 1 exit /b 1
)
call dsh.cmd --profile personal
if errorlevel 1 pause
