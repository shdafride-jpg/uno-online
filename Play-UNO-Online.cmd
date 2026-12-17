@echo off
title UNO Online - Multiplayer Server & Public Link
cd /d "%~dp0"

echo.
echo ============================================================
echo   UNO ONLINE (2-8 Players) - Starting Server & Online Link
echo ============================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js is not installed or not on PATH.
  pause
  exit /b 1
)

if not exist "node_modules\ws" (
  echo Installing dependencies...
  call npm.cmd install
)

echo [1/2] Starting UNO multiplayer server on http://localhost:3000 ...
start "UNO-Server" /min cmd /c "node server.js"
timeout /t 2 /nobreak >nul

echo [2/2] Opening a FREE public HTTPS online link for your friends...
echo.
echo   - Open the https:// link printed below in your browser.
echo   - Click "Create Private Room ^& Get Link" and send the room link to 1-7 friends!
echo   - Every device that opens the link automatically gets a new unique Player ID
echo     and can set or change their preferred name anytime.
echo   - Keep this window open while playing. Press Ctrl+C to stop.
echo.

where cloudflared >nul 2>nul
if %errorlevel%==0 (
  cloudflared tunnel --url http://localhost:3000
) else (
  ssh -o StrictHostKeyChecking=no -o ServerAliveInterval=30 -R 80:localhost:3000 nokey@localhost.run
)

echo.
echo Tunnel closed. Stopping background UNO server...
taskkill /FI "WINDOWTITLE eq UNO-Server*" /T /F >nul 2>nul
pause
