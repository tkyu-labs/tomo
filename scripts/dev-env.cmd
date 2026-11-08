@echo off
rem Windows (cmd) twin of dev-env.sh. Run it with CALL so the variables stay in this window:
rem   call scripts\dev-env.cmd
rem Everything lives under .dev\ in the repository; %USERPROFILE%\.hermes is never used. The app and the tests
rem install the engine themselves into .dev\engine.
for %%I in ("%~dp0..") do set "TOMO_ROOT=%%~fI"
set "TOMO_DEV_DIR=%TOMO_ROOT%\.dev"
set "HERMES_HOME=%TOMO_DEV_DIR%\home"
set "HERMES_RUNTIME_DIR=%TOMO_DEV_DIR%\home\tools"
set "HERMES_GATEWAY_LOCK_DIR=%TOMO_DEV_DIR%\home\locks"
set "npm_config_cache=%TOMO_DEV_DIR%\cache\npm"
set "UV_CACHE_DIR=%TOMO_DEV_DIR%\cache\uv"
set "UV_PYTHON_INSTALL_DIR=%TOMO_DEV_DIR%\python"
set "NODE_COMPILE_CACHE=%TOMO_DEV_DIR%\cache\node-compile"
set "ELECTRON_CACHE=%TOMO_DEV_DIR%\cache\electron"
set "electron_config_cache=%TOMO_DEV_DIR%\cache\electron"
set "ELECTRON_BUILDER_CACHE=%TOMO_DEV_DIR%\cache\electron-builder"
set "TOMO_ROOT="
