@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

echo ==================================================
echo  Autonomous Browser Agent - Bootstrap ^& Run
echo ==================================================

where node >nul 2>nul
if errorlevel 1 (
    echo [Error] Node.js was not found on PATH. Install Node.js 18+ from https://nodejs.org and re-run this script.
    pause
    exit /b 1
)
for /f "delims=" %%v in ('node -v') do echo [Setup] Detected Node.js %%v

if not exist "node_modules" (
    echo [Setup] node_modules not found. Installing dependencies...
    call npm install
    if errorlevel 1 (
        echo [Error] npm install failed.
        pause
        exit /b 1
    )
    echo [Setup] Installing Playwright browser binaries...
    call npx playwright install
    if errorlevel 1 (
        echo [Error] Playwright browser install failed.
        pause
        exit /b 1
    )
) else (
    echo [Setup] node_modules found. Skipping install.
)

echo [Build] Compiling TypeScript source...
call npm run build
if errorlevel 1 (
    echo [Error] TypeScript compilation failed. Fix the errors above and re-run.
    pause
    exit /b 1
)

if not exist "models\glyph-templates.json" (
    echo [Model] Generating neural CAPTCHA glyph template bank ^(one-time^)...
    call npm run build:templates
    if errorlevel 1 (
        echo [Error] Template bank generation failed.
        pause
        exit /b 1
    )
) else (
    echo [Model] Glyph template bank found. Skipping generation.
)

echo [Server] Launching the randomized test server in a new window...
start "Autonomous Agent - Mock Server" cmd /k "npm run start:server"

echo [Solver] Launching the local CAPTCHA solver service in a new window...
start "Autonomous Agent - CAPTCHA Solver" cmd /k "npm run solver:service"
set "CAPTCHA_SOLVER_URL=http://localhost:5005/solve"

echo [Server] Waiting for services to become reachable...
timeout /t 6 /nobreak >nul

echo [Benchmark] Running 10-page autonomous agent benchmark suite...
call npm run benchmark

echo.
echo [Done] Benchmark run finished. The mock server window is still running.
echo        Close that window manually when you are finished testing.
pause
