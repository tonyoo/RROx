@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
    echo Node.js was not found. The map needs Node.
    exit /b 1
)
call "%~dp0kill_map.bat" /nopause
if errorlevel 1 (
    echo Could not free port 4732. The map server was not started.
    exit /b 1
)
echo Starting the RailLink hub and map. This does not launch the game.
rem The hub shares this window: closing the window stops both. Without the hub the map uses the files.
set "RRHUB_QUIET=1"
start "" /b node hub.js
start "" "http://127.0.0.1:4732/"
node server.js
