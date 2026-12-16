@echo off
setlocal
where.exe node.exe >nul 2>&1
if errorlevel 1 (
  echo Node.js was not found. Install Node.js and reopen this script.
  pause
  exit /b 1
)
pushd "%~dp0" || exit /b 1
echo Starting the LED editor server. Press Ctrl+C to stop it.
if "%~1"=="" (
  node.exe scripts\serve.js
) else (
  node.exe scripts\serve.js "%~1"
)
set "server_exit=%errorlevel%"
popd
if not "%server_exit%"=="0" pause
exit /b %server_exit%
