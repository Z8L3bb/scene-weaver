#!/usr/bin/env bash
set -euo pipefail
SW_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$SW_ROOT"

if [[ -n "${SCENE_PYTHON:-}" && -x "$SCENE_PYTHON" ]]; then
  SW_PYTHON="$SCENE_PYTHON"
elif [[ -x .envs/sdxl/bin/python ]]; then
  SW_PYTHON=".envs/sdxl/bin/python"
elif [[ -x .venv/bin/python ]]; then
  SW_PYTHON=".venv/bin/python"
elif command -v python3 >/dev/null 2>&1; then
  SW_PYTHON="$(command -v python3)"
else
  printf 'Missing Python 3 runtime. Create .venv or set SCENE_PYTHON.\n' >&2
  exit 1
fi

SW_NODE_PATH="$("$SW_PYTHON" scripts/node_runtime.py)"
export PATH="$SW_NODE_PATH"
if [[ ! -d app/node_modules/@sparkjsdev/spark ]]; then
  npm --prefix app ci --no-audit --no-fund
fi
npm --prefix app run build
exec "$SW_PYTHON" scripts/start_server.py "$@"
