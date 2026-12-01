@echo off
setlocal
where node >nul 2>nul
if %errorlevel%==0 (
  node "%~dp0hook-report.mjs"
  exit /b 0
)
set "AGY_EXE=%LOCALAPPDATA%\Programs\antigravity\Antigravity.exe"
if exist "%AGY_EXE%" (
  set "ELECTRON_RUN_AS_NODE=1"
  "%AGY_EXE%" "%~dp0hook-report.mjs"
  exit /b 0
)
echo {}
exit /b 0
