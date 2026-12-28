@echo off
cd /d "%~dp0"
echo Starting AKIRA Standalone (VRM Companion)...
"D:\AI\akira\.venv\Scripts\python.exe" main.py
if errorlevel 1 pause
