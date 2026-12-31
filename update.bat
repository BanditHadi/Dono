@echo off
setlocal EnableDelayedExpansion
chcp 65001 >nul
title Sibmo / Reymit Pixel Donors Overlay - Update
cd /d "%~dp0"

echo ============================================================
echo    Sibmo / Reymit Pixel Donors Overlay  -  Update / Setup
echo ============================================================
echo.

REM ---------------------------------------------------------------- find Python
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
echo [OK] Python found: !SYSPY!

REM ---------------------------------------------------------------- virtual env
set "VPY=%~dp0.venv\Scripts\python.exe"
if not exist "!VPY!" (
    echo [..] Creating virtual environment ^(.venv^) ...
    "!SYSPY!" -m venv "%~dp0.venv"
    if not exist "!VPY!" (
        echo [!!] Could not create venv, using system Python instead.
        set "VPY=!SYSPY!"
    )
) else (
    echo [OK] Virtual environment already exists.
)

REM ---------------------------------------------------------------- install / update libraries (Iran mirrors first)
set "MIRRORS=https://mirror-pypi.runflare.com/simple https://package-mirror.liara.ir/repository/pypi/simple https://repo.hmirror.ir/python/simple https://mirror2.chabokan.net/pypi/simple https://pypi.org/simple"
set "INSTALLED="
for %%M in (!MIRRORS!) do (
    if not defined INSTALLED (
        for /f "tokens=2 delims=/" %%H in ("%%M") do set "MHOST=%%H"
        echo.
        echo [..] Trying mirror: %%M
        "!VPY!" -m pip install --disable-pip-version-check --timeout 25 --retries 1 -i %%M --trusted-host !MHOST! --upgrade pip >nul 2>nul
        "!VPY!" -m pip install --disable-pip-version-check --timeout 25 --retries 1 -i %%M --trusted-host !MHOST! --upgrade -r "%~dp0requirements.txt"
        if !errorlevel! equ 0 (
            set "INSTALLED=1"
            echo [OK] Libraries are installed and up to date. ^(mirror: !MHOST!^)
        ) else (
            echo [!!] Mirror failed: !MHOST!
        )
    )
)
if not defined INSTALLED (
    echo.
    echo [!!] Could not install libraries from any mirror.
    echo      The server will still try to run using built-in Python modules.
)

REM ---------------------------------------------------------------- checks
if not exist "%~dp0dist\index.html" (
    echo.
    echo [!!] dist\index.html not found!
    echo      Build the overlay first:  npm install  ^&^&  npm run build
    echo      Then copy the generated dist\ folder next to server.py.
)
if not exist "%~dp0config.json" (
    echo [..] config.json will be created on first run - put your API key inside it.
)

echo.
echo ============================================================
echo    Update finished.
echo    Now run start.bat to launch the server.
echo ============================================================
echo.
pause
exit /b 0

:nopython
echo [!!] Python 3 was not found on this computer.
echo.
echo      1. Download Python 3.10+ from:  https://www.python.org/downloads/
echo      2. During setup, CHECK the option "Add python.exe to PATH".
echo      3. Run update.bat again.
echo.
pause
exit /b 1