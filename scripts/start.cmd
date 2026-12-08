@echo off
setlocal enabledelayedexpansion

REM Move to the repository root (parent directory of scripts\)
cd /d "%~dp0.."

echo ============================================================
echo   Day 27 - SurveyMonkey Apply Reference Anonymiser
echo ============================================================
echo.

REM 1. Check Node.js
where node >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Node.js was not found on your PATH.
  echo Please install Node.js 20 or newer, or add portable Node to your PATH.
  echo See docs\windows-setup.md for step-by-step instructions.
  echo.
  pause
  exit /b 1
)

for /f "delims=" %%v in ('node -v') do set "NODE_VER=%%v"
echo Node.js: !NODE_VER!

REM 2. Check pnpm
where pnpm >nul 2>&1
if errorlevel 1 (
  echo [ERROR] pnpm was not found on your PATH.
  echo Try running "corepack enable" in PowerShell, or see docs\windows-setup.md.
  echo.
  pause
  exit /b 1
)

for /f "delims=" %%v in ('pnpm -v') do set "PNPM_VER=%%v"
echo pnpm:    v!PNPM_VER!
echo.

REM 3. Check for .env file
if not exist ".env" (
  echo [NOTE] No .env file found in the project folder.
  echo Copy .env.example to .env and fill in your credentials before scanning live Apply data.
  echo (You can still test offline by setting REVIEWER_MOCK_MODE=true.)
  echo.
)

REM 4. Install dependencies if node_modules is missing
if not exist "node_modules" (
  echo Installing dependencies...
  call pnpm install
  if errorlevel 1 (
    echo [ERROR] pnpm install failed. See output above.
    echo.
    pause
    exit /b 1
  )
  echo.
)

REM 5. Build the workspace if apps\reviewer\dist is missing
if not exist "apps\reviewer\dist" (
  echo Building the reviewer app (first run)...
  call pnpm run build
  if errorlevel 1 (
    echo [ERROR] Build failed. See output above.
    echo.
    pause
    exit /b 1
  )
  echo.
)

REM 6. Determine port (default 4327, overridden by PORT env var or .env)
set "APP_PORT=4327"
if exist ".env" (
  for /f "usebackq eol=# tokens=1,* delims==" %%a in (".env") do (
    if /i "%%a"=="PORT" if not "%%b"=="" set "APP_PORT=%%b"
  )
)
if not "%PORT%"=="" set "APP_PORT=%PORT%"

set "APP_URL=http://localhost:!APP_PORT!"
echo Starting local reviewer server at !APP_URL!
echo Keep this window open while reviewing references. Press Ctrl+C to stop.
echo.

REM Open the browser shortly after launching the server
start /b "" cmd /c "timeout /t 2 /nobreak >nul && start \"\" !APP_URL!"

call pnpm --filter @day27/reviewer start
if errorlevel 1 (
  echo.
  echo [ERROR] The reviewer app exited with an error.
  pause
  exit /b 1
)

endlocal
