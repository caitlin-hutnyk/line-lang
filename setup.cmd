@echo off
rem One-step setup for the Line checker on Windows (the same as ./setup in Git Bash): double-click it, or run it from the repo folder.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tool\setup\bootstrap.ps1" %*
set RNB_SETUP_EXIT=%errorlevel%
if not "%RNB_SETUP_EXIT%"=="0" (echo. & echo Setup failed; see the messages above.)
rem a double-clicked window closes when the script ends, so it waits for a key first (not in CI, where nobody presses one)
if not defined CI pause
exit /b %RNB_SETUP_EXIT%
