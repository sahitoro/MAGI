@echo off
setlocal
cd /d "%~dp0t3code"
set "T3CODE_WORKFLOWS=%CD%\magi\hermes\research-workflow.ts"
set "MAGI_HERMES_BASE_DIR=%~dp0.hermes-magi"
set "MAGI_HERMES_PORT=3774"
if not exist "%~dp0.hermes-magi\userdata\settings.json" (
  echo Run node magi\hermes\setup.mjs first.
  exit /b 1
)
node apps\server\dist\bin.mjs serve --host 127.0.0.1 --port 3774 --base-dir "%~dp0.hermes-magi"
