@echo off
rem Runs the CLI from the installed MAGI build against the same data folder (.hermes-magi).
setlocal
set "MAGI_APP=%ProgramFiles%\MAGI"
if not exist "%MAGI_APP%\MAGI.exe" (
  echo MAGI is not installed in "%MAGI_APP%".
  exit /b 1
)
set "ELECTRON_RUN_AS_NODE=1"
"%MAGI_APP%\MAGI.exe" "%MAGI_APP%\resources\server\dist\bin.mjs" %* --base-dir "%~dp0.hermes-magi"
exit /b %ERRORLEVEL%
