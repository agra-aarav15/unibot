@echo off
setlocal
cd /d "%~dp0"

title UniBot

rem UniBot uses the packaged unibot.exe when it is there, otherwise Node.
if exist "%~dp0unibot.exe" (
  "%~dp0unibot.exe" %*
  goto done
)

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo UniBot needs Node.js 24 or newer, or the packaged unibot.exe.
  echo Install it from https://nodejs.org and run this file again.
  echo.
  pause
  goto done
)

node "%~dp0src\main.js" %*

:done
rem Keep the window open only when something went wrong.
if errorlevel 1 pause
endlocal