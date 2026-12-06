@echo off
setlocal
if "%~1"=="" goto usage
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0send.ps1" %*
exit /b %ERRORLEVEL%

:usage
echo Usage:
echo   send.bat ping
echo   send.bat save [slot]
echo   send.bat switch ^<id^> ^<state^>
echo   send.bat engine ^<id^> regulator^|brake^|reverser^|whistle^|handvalve ^<value^>
echo   send.bat teleport ^<x^> ^<y^> ^<z^>
exit /b 1
