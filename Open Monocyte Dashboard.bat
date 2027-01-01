@echo off
setlocal
title MONOCYTE Dashboard
cd /d "%~dp0"
rem Pick the newest local CLI. A fresh checkout includes a standalone fallback.
for /f "delims=" %%F in ('dir /b /a-d /o-d "%~dp0..\build\cyte*.exe" 2^>nul') do (
  if /i "%%F"=="cyte-pgo.exe" goto optimized
  if /i "%%F"=="cyte.exe" goto standard
)
if exist "%~dp0dashboard\vendor\cyte.exe" (
  "%~dp0dashboard\vendor\cyte.exe" serve --live --dir "%~dp0dashboard" %*
  goto :eof
)
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 18+ is required to run the Monocyte Dashboard.
  echo Install Node, then run: node dashboard\serve.mjs
  pause
  exit /b 1
)
node dashboard\serve.mjs %*
endlocal
goto :eof

:optimized
"%~dp0..\build\cyte-pgo.exe" serve --live --dir "%~dp0dashboard" %*
goto :eof

:standard
"%~dp0..\build\cyte.exe" serve --live --dir "%~dp0dashboard" %*
