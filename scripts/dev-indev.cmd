@echo off
rem Windows: start Tomo in development with the school packs still being worked on (the mirror's packs/indev).
rem   scripts\dev-indev.cmd
setlocal
set "TOMO_PACKS_CHANNEL=indev"
call "%~dp0dev.cmd"
endlocal
