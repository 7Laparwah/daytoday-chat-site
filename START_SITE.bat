@echo off
cd /d "%~dp0"
echo Starting DayToDay Chat Site on http://localhost:8090 ...
start "" http://localhost:8090
node server.js
pause
