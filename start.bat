@echo off
setlocal EnableDelayedExpansion
chcp 65001 >nul
title Sibmo / Reymit Pixel Donors Overlay
cd /d "%~dp0"

echo ============================================================
echo    Sibmo / Reymit Pixel Donors Overlay  -  Launcher
echo ============================================================
echo.

REM ---------------------------------------------------------------- pick interpreter
REM Prefer the project venv; fall back to system Python if venv is missing.
set "VPY=%~dp0.venv\Scripts\python.exe"
if not exist "!VPY!" (
    echo [..] .venv not found. Falling back to system Python.
    echo      If this is the first run, please run update.bat first.
    echo.

    set "SYSPY="
    py -3 --version >nul 2>nul
    if !errorlevel! equ 0 (
        for /f "delims=" %%P in ('py -3 -c "import sys;print(sys.executable)"') do set "SYSPY=%%P"
    )
    if not defined SYSPY (
        python --version >nul 2>nul
        if !errorlevel! equ 0 (
            for /f "delims=" %%P in ('python -c "import sys;print(sys.executable)"') do set "SYSPY=%%P"
        )
    )
    if not defined SYSPY goto :nopython
    set "VPY=!SYSPY!"
)

REM ---------------------------------------------------------------- sanity checks
if not exist "%~dp0dist\index.html" (
    echo [!!] dist\index.html not found! The overlay page must be in the "dist" folder.
    echo      Run update.bat if you have not built the overlay yet.
    echo.
)
if not exist "%~dp0config.json" (
    echo [..] config.json will be created on first launch - put your API key inside it.
    echo.
)

REM ---------------------------------------------------------------- run
echo ============================================================
echo    Starting server...
echo    OBS Browser Source URL:  http://127.0.0.1:8765/
echo    Test donation panel:     http://127.0.0.1:8765/test
echo ============================================================
echo.
"!VPY!" "%~dp0server.py"
echo.
echo Server stopped.
pause
exit /b 0

:nopython
echo [!!] Python 3 was not found on this computer.
echo.
echo      1. Download Python 3.10+ from:  https://www.python.org/downloads/
echo      2. During setup, CHECK the option "Add python.exe to PATH".
echo      3. Run update.bat, then start.bat again.
echo.
pause
exit /b 1