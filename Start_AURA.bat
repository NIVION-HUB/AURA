@echo off
setlocal
cd /d "%~dp0"

set "PYTHON_EXE="
if defined AURA_PYTHON if exist "%AURA_PYTHON%" set "PYTHON_EXE=%AURA_PYTHON%"
if not defined PYTHON_EXE if exist ".venv\Scripts\python.exe" set "PYTHON_EXE=.venv\Scripts\python.exe"
if not defined PYTHON_EXE if exist "venv\Scripts\python.exe" set "PYTHON_EXE=venv\Scripts\python.exe"
if not defined PYTHON_EXE (
    where python >nul 2>nul
    if not errorlevel 1 set "PYTHON_EXE=python"
)

if not defined PYTHON_EXE (
    echo [AURA] Python was not found. Create a virtual environment first:
    echo   python -m venv .venv
    echo   .venv\Scripts\pip.exe install -r requirements.txt
    echo Or set AURA_PYTHON to an existing python.exe path.
    pause
    exit /b 1
)

if not exist ".env" (
    echo [AURA] Note: .env not found. Launching in Offline Preview Mode.
    echo [AURA] Copy .env.example to .env and add GEMINI_API_KEY to enable chat.
)

echo Starting AURA (Audio-Visual Response Avatar)...
"%PYTHON_EXE%" main.py
if errorlevel 1 pause
