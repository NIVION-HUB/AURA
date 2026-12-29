
@echo off
cd /d "%~dp0"
echo Starting AURA (Audio-Visual Response Avatar)...

set "AURA_BIN=%~dp0desktop_tauri\src-tauri\target\release\aura-desktop.exe"
if exist "%AURA_BIN%" (
    "%AURA_BIN%" %*
    goto :eof
)

set "AURA_DBG=%~dp0desktop_tauri\src-tauri\target\debug\aura-desktop.exe"
if exist "%AURA_DBG%" (
    "%AURA_DBG%" %*
    goto :eof
)

if exist "D:\AI\akira\.venv\Scripts\python.exe" (
    "D:\AI\akira\.venv\Scripts\python.exe" main.py %*
    goto :eof
)

python main.py %*
if errorlevel 1 pause
  