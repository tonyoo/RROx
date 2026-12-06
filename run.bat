@echo off
setlocal
set "ROOT=%~dp0"
set "MOD=E:\SteamLibrary\steamapps\common\Railroads Online\arr\Binaries\Win64\ue4ss\Mods\RRWorld\Scripts"
set "APP=1696810"

if not exist "%ROOT%RRWorld\Scripts\main.lua" (
    echo RRWorld source was not found next to this file.
    exit /b 1
)

if not exist "%MOD%" mkdir "%MOD%"
copy /Y "%ROOT%RRWorld\Scripts\*.lua" "%MOD%" >nul
if errorlevel 1 (
    echo Could not copy RRWorld into the game folder.
    exit /b 1
)

echo RRWorld copied. Starting Railroads Online.
start "" "steam://rungameid/%APP%"
endlocal
