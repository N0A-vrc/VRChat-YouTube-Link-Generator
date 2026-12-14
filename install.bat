@echo off
setlocal EnableExtensions DisableDelayedExpansion

set "SCRIPT=%~dp0BuildAsset\install.ps1"

if not exist "%SCRIPT%" goto missing_script

echo.
echo ========================================
echo VRChat YouTube Direct Link Generator
echo Setup
echo ========================================
echo.
echo Starting installer...
echo.
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT%"
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" goto install_failed

echo.
echo [OK] Setup completed.
echo Next, load the extension folder in Chrome or Edge.
goto finish

:missing_script
echo [ERROR] BuildAsset\install.ps1 was not found.
echo Extract the entire ZIP, then run install.bat from the extracted root folder.
set "RC=2"
goto finish

:install_failed
echo.
echo [ERROR] Setup failed. Check the PowerShell error messages above.

:finish
echo.
pause
exit /b %RC%
