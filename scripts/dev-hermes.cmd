@echo off
rem Windows (cmd) twin of dev-hermes.sh: the pinned Hermes Agent for development under .dev\ (safe to run again).
rem   scripts\dev-hermes.cmd
setlocal EnableExtensions
call "%~dp0dev-env.cmd"
for /f "usebackq eol=# tokens=1,* delims==" %%A in ("%~dp0hermes-pin.env") do set "%%A=%%B"
where uv >nul 2>&1 || (echo uv is required: https://docs.astral.sh/uv/ & exit /b 1)
where git >nul 2>&1 || (echo git is required: https://git-scm.com/download/win & exit /b 1)
for %%D in ("%TOMO_DEV_DIR%" "%HERMES_HOME%" "%HERMES_RUNTIME_DIR%" "%HERMES_GATEWAY_LOCK_DIR%") do if not exist "%%~D" mkdir "%%~D"

if not exist "%HERMES_SRC%\.git" (
  git init -q "%HERMES_SRC%" || exit /b 1
  git -C "%HERMES_SRC%" remote add origin "%HERMES_REPO%" || exit /b 1
)
set "CURRENT="
for /f %%H in ('git -C "%HERMES_SRC%" rev-parse HEAD 2^>nul') do set "CURRENT=%%H"
if not "%CURRENT%"=="%HERMES_COMMIT%" (
  git -C "%HERMES_SRC%" fetch -q --depth 1 origin %HERMES_COMMIT% || exit /b 1
  git -C "%HERMES_SRC%" checkout -q --detach FETCH_HEAD || exit /b 1
)
set "CURRENT="
for /f %%H in ('git -C "%HERMES_SRC%" rev-parse HEAD') do set "CURRENT=%%H"
if not "%CURRENT%"=="%HERMES_COMMIT%" (echo Hermes is not at the pinned commit & exit /b 1)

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
uv sync --frozen --python %HERMES_PYTHON% --no-dev --extra ddgs -q || (popd & exit /b 1)
set "PY=%HERMES_VENV%\Scripts\python.exe"
"%PY%" -c "import tui_gateway.entry" || (popd & exit /b 1)
rem The browser tool Tomo uses (agent-browser), in the development tools folder; once.
dir /b "%HERMES_RUNTIME_DIR%" 2>nul | findstr /b "agent-browser" >nul || ("%PY%" -m hermes_cli.main pm install agent-browser || echo agent-browser could not be installed; browser features stay off)
popd

rem Separate small environment for the Tomo plugin unit tests (pytest), same Python.
if not exist "%TOMO_DEV_DIR%\test-venv\Scripts\python.exe" (
  uv venv -q "%TOMO_DEV_DIR%\test-venv" --python %HERMES_PYTHON% || exit /b 1
  uv pip install -q -p "%TOMO_DEV_DIR%\test-venv" pytest || exit /b 1
)
echo Hermes %HERMES_TAG% (%HERMES_COMMIT%) ready in %HERMES_VENV%
endlocal
