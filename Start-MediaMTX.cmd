@echo off
cd /d "%~dp0"
python -B -X utf8 wireless.py --mediamtx
if errorlevel 1 pause
