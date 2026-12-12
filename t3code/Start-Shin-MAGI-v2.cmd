@echo off
setlocal
title Shin MAGI v2
call "%~dp0magi\iphone\Start-MAGI-iPhone.cmd" --local
exit /b %errorlevel%
