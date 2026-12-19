#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if [ -n "${BROWSER_BRIDGE_NODE:-${GROK_BROWSER_NODE:-}}" ] && [ -x "${BROWSER_BRIDGE_NODE:-${GROK_BROWSER_NODE:-}}" ]; then
  NODE_BIN="${BROWSER_BRIDGE_NODE:-${GROK_BROWSER_NODE:-}}"
elif [ -x /opt/homebrew/bin/node ]; then
  NODE_BIN=/opt/homebrew/bin/node
elif command -v node >/dev/null 2>&1; then
  NODE_BIN="$(command -v node)"
elif [ -x /usr/local/bin/node ]; then
  NODE_BIN=/usr/local/bin/node
else
  NODE_BIN="$(ls -1d "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | tail -1 || true)"
fi
if [ -z "${NODE_BIN:-}" ] || [ ! -x "$NODE_BIN" ]; then
  echo "browser-bridge native host: node not found" >&2
  exit 1
fi
exec "$NODE_BIN" "$ROOT/host/native-host.mjs"
