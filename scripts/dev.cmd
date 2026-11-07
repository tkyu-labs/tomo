@echo off
rem Windows: start Tomo in development (the isolated .dev\ environment, then npm run dev). Double-click or run:
rem   scripts\dev.cmd
rem First time: scripts\dev-hermes.cmd, then npm ci and node node_modules\electron\install.js (see BUILDING.md).
setlocal
call "%~dp0dev-env.cmd"
cd /d "%~dp0.."
call npm run dev
endlocal
