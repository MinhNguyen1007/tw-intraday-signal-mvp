@echo off
rem Starts the server with Docker in the background and opens the dashboard in the browser.
rem Double-click it, or run it in a terminal. It ends with a pause, so the window stays open.
setlocal
cd /d "%~dp0"
set "output=%TEMP%\start-dashboard-%RANDOM%.txt"

where docker >nul 2>&1
if errorlevel 1 goto not_installed
docker info >nul 2>&1
if errorlevel 1 goto not_running

rem "docker compose up --build" in two steps, to tell a failed build from a port that is taken.
docker compose build
if errorlevel 1 goto build_failed
echo.
echo Starting the server...
docker compose up --detach --wait >"%output%" 2>&1
if errorlevel 1 goto not_started
del "%output%"

rem Docker knows the port, wherever it was set.
for /f %%a in ('docker compose port app 8000') do set "link=http://%%a/"
start "" "%link%"
echo.
echo   Open the dashboard: %link%
echo.
echo The server keeps running when you close this window.
echo To stop it, open a terminal in this folder and run: docker compose down
echo.
pause
exit /b 0

:not_installed
echo Docker is not installed. Get Docker Desktop from https://www.docker.com/ and start it.
goto failed

:not_running
echo Docker is not running. Open Docker Desktop, wait until it is ready, and try again.
goto failed

:build_failed
echo.
echo The build failed. The lines above say why.
goto failed

:not_started
findstr /i /c:"already allocated" /c:"already in use" /c:"ports are not available" "%output%" >nul
if errorlevel 1 goto broken
findstr /b /c:"Error response" "%output%"
echo.
echo Another program is using the port of the dashboard. Close it, or choose another port.
echo In PowerShell: $env:APP_PORT = "8080"; .\start.cmd
goto failed

:broken
type "%output%"
docker compose logs --tail 20
echo.
echo The server did not start. The lines above say why.

:failed
if exist "%output%" del "%output%"
echo.
pause
exit /b 1
