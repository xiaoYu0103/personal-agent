@echo off
setlocal
set "PATH=%LOCALAPPDATA%\Programs\personal-agent-runtime\node-v24.24.0-win-x64;%PATH%"
node "%~dp0dist\cli.js" %*
