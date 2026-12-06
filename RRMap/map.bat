@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
    echo Node.js was not found. The map needs Node.
    exit /b 1
)
echo Starting the RailLink map. This does not launch the game.
start "" "http://127.0.0.1:4732/"
node server.js
