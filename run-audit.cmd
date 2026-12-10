@echo off
setlocal
cd /d "%~dp0t3code"
echo [1/2] Running static local-only audit...
node scripts\local-only-audit.mjs
if errorlevel 1 exit /b %errorlevel%
echo [2/2] Running offline localhost smoke test with network tripwire...
node scripts\offline-smoke-test.mjs
if errorlevel 1 exit /b %errorlevel%
echo All local-only checks PASSED.
pause
