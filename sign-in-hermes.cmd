@echo off
setlocal
set "HERMES_HOME=%~dp0.hermes-runtime"
if not exist "%HERMES_HOME%\bin\hermes.exe" (
  echo Hermes is not installed in the MAGI runtime folder.
  exit /b 1
)
if /i "%~1"=="mcp" (
  "%HERMES_HOME%\bin\hermes.exe" mcp login magi_t3
) else (
  "%HERMES_HOME%\bin\hermes.exe" auth add openai-codex --type oauth --browser
)
exit /b %ERRORLEVEL%
