@echo off
cd /d "%~dp0"
echo Starting AURA (Audio-Visual Response Avatar)...
"D:\AI\akira\.venv\Scripts\python.exe" main.py
if errorlevel 1 pause
