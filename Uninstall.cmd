@echo off
setlocal DisableDelayedExpansion
set "PYLAUNCHER_ALLOW_INSTALL="
set "python=py -3.12"
py -3.12 -I -V >nul 2>&1
if errorlevel 1 set "python=python"
rem Read the complete block before the installed copy of this file is removed.
rem A normal exit /b reopens the batch file. If it is gone, end the batch
rem context with (goto) and restore the successful exit code using ver.
(
    %python% -I -B -X utf8 "%~dp0uninstall.py" %*
    if errorlevel 1 goto failed
    if "%~1"=="" pause
    if exist "%~f0" exit /b 0
    (goto) 2>nul & ver >nul
)
:failed
if "%~1"=="" pause
exit /b 1
