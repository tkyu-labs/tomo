@echo off
rem Windows: start Tomo in development (the isolated .dev\ environment, then npm run dev). Double-click or run:
rem   scripts\dev.cmd
rem First time: npm ci and node node_modules\electron\install.js (see BUILDING.md). Tomo installs the AI engine into
rem .dev\tomo-data\engine itself (with progress, and the update screen after a pin change), as the installed app does.
setlocal
call "%~dp0dev-env.cmd"
cd /d "%~dp0.."
call npm run dev
endlocal
