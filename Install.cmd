@echo off
setlocal
cd /d "%~dp0"
set "PYLAUNCHER_ALLOW_INSTALL="
py -3.12 -I -c "import sys;sys.exit(sys.version_info<(3,12))" >nul 2>&1
if not errorlevel 1 (
    py -3.12 -B -X utf8 deploy.py %*
    goto done
)
python -I -c "import sys;sys.exit(sys.version_info<(3,12))" >nul 2>&1
if errorlevel 1 (
    echo Python 3.12 is required. See README.md.
    pause
    exit /b 1
)
python -B -X utf8 deploy.py %*
:done
set "result=%errorlevel%"
if "%~1"=="" pause
exit /b %result%
