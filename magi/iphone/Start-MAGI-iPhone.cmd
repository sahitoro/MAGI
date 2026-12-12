@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0..\.." || exit /b 1
node magi\iphone\start.mjs %*
if errorlevel 1 (
  pause
  exit /b 1
)
