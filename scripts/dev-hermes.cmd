@echo off
rem Windows (cmd) twin of dev-hermes.sh: the pinned Hermes Agent for development under .dev\ (safe to run again).
rem   scripts\dev-hermes.cmd
setlocal EnableExtensions
call "%~dp0dev-env.cmd"
for /f "usebackq eol=# tokens=1,* delims==" %%A in ("%~dp0hermes-pin.env") do set "%%A=%%B"
where uv >nul 2>&1 || (echo uv is required: https://docs.astral.sh/uv/ & exit /b 1)
for %%D in ("%TOMO_DEV_DIR%" "%HERMES_HOME%" "%HERMES_RUNTIME_DIR%" "%HERMES_GATEWAY_LOCK_DIR%") do if not exist "%%~D" mkdir "%%~D"

rem the pinned source archive, from Tomo's mirror first (GitHub second), checked against HERMES_ARCHIVE_SHA256
node "%~dp0fetch-hermes-src.mjs" "%HERMES_SRC%" || exit /b 1

rem Minimal development config until Tomo writes its own: no update checks, no remote catalog, no free tier.
if not exist "%HERMES_HOME%\config.yaml" (
  > "%HERMES_HOME%\config.yaml" (
    echo updates:
    echo   check: false
    echo model_catalog:
    echo   enabled: false
    echo onboarding:
    echo   profile_build: "off"
    echo nous:
    echo   guest: false
  )
)

rem extras: src/main/engine/installer.ts ENGINE_EXTRAS
pushd "%HERMES_SRC%"
echo Installing Python and Hermes' packages (uv sync; the first time takes a few minutes)...
uv sync --frozen --python %HERMES_PYTHON% --no-dev --extra ddgs || (popd & exit /b 1)
set "PY=%HERMES_VENV%\Scripts\python.exe"
"%PY%" -c "import tui_gateway.entry" || (popd & exit /b 1)
rem The browser runtime (agent-browser) in the development tools folder, without Hermes' own Chromium; once.
"echo Browser runtime (agent-browser)...
node "%~dp0fetch-agent-browser.mjs" "%HERMES_RUNTIME_DIR%" || echo agent-browser could not be installed; browser features stay off
popd

rem Separate small environment for the Tomo plugin unit tests (pytest), same Python.
if not exist "%TOMO_DEV_DIR%\test-venv\Scripts\python.exe" (
  uv venv -q "%TOMO_DEV_DIR%\test-venv" --python %HERMES_PYTHON% || exit /b 1
  uv pip install -q -p "%TOMO_DEV_DIR%\test-venv" pytest || exit /b 1
)
echo Hermes %HERMES_TAG% (%HERMES_COMMIT%) ready in %HERMES_VENV%
endlocal
