#!/usr/bin/env bash
# Sets up the pinned Hermes Agent for development under .dev/ (idempotent):
#   .dev/hermes-src   source at the pinned commit
#   .dev/hermes-venv  Python environment (uv, locked dependencies)
#   .dev/home         HERMES_HOME for development
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=/dev/null
source "$here/hermes-pin.env"
# shellcheck source=/dev/null
source "$here/dev-env.sh"
command -v uv >/dev/null || { echo "uv is required (https://docs.astral.sh/uv/)" >&2; exit 1; }
mkdir -p "$TOMO_DEV_DIR" "$HERMES_HOME" "$HERMES_RUNTIME_DIR" "$HERMES_GATEWAY_LOCK_DIR"

# the pinned source archive, from Tomo's mirror first (GitHub second), checked against HERMES_ARCHIVE_SHA256
node "$here/fetch-hermes-src.mjs" "$HERMES_SRC"

# Minimal development config until Tomo writes its own (M4): no update checks, no remote catalog, no free tier.
if [ ! -f "$HERMES_HOME/config.yaml" ]; then
  cat > "$HERMES_HOME/config.yaml" <<'YAML'
updates:
  check: false
model_catalog:
  enabled: false
onboarding:
  profile_build: "off"
nous:
  guest: false
YAML
fi

echo "Installing Python and Hermes' packages (uv sync; the first time takes a few minutes)..."
( cd "$HERMES_SRC" && uv sync --frozen --python "$HERMES_PYTHON" --no-dev --extra ddgs ) # extras: src/main/engine/installer.ts ENGINE_EXTRAS
py="$HERMES_VENV/bin/python"; [ -x "$py" ] || py="$HERMES_VENV/Scripts/python.exe" # macOS / Windows
( cd "$HERMES_SRC" && "$py" -c "import tui_gateway.entry" )
# The browser runtime (agent-browser) in the development tools folder, without Hermes' own Chromium; once.
node "$here/fetch-agent-browser.mjs" "$HERMES_RUNTIME_DIR" || echo "agent-browser could not be installed; browser features stay off" >&2
# Separate small environment for the Tomo plugin unit tests (pytest), same Python.
if [ ! -x "$TOMO_DEV_DIR/test-venv/bin/python" ] && [ ! -x "$TOMO_DEV_DIR/test-venv/Scripts/python.exe" ]; then
  uv venv -q "$TOMO_DEV_DIR/test-venv" --python "$HERMES_PYTHON"
  uv pip install -q -p "$TOMO_DEV_DIR/test-venv" pytest
fi
echo "Hermes $HERMES_TAG ($HERMES_COMMIT) ready in $HERMES_VENV"
