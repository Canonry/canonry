#!/bin/sh
set -eu

# docker exec gets the container environment, not PID 1's exported variables.
# Resolve the port here for both the server and the CLI/MCP launchers.
export CANONRY_CONFIG_DIR="${CANONRY_CONFIG_DIR:-/data/canonry}"
export CANONRY_PORT="${CANONRY_PORT:-${PORT:-4100}}"
case "${0##*/}" in
  cnry|canonry) exec node /app/bin/canonry.mjs "$@" ;;
  canonry-mcp) exec node /app/bin/canonry-mcp.mjs "$@" ;;
esac
if [ "$#" -gt 0 ]; then
  exec "$@"
fi

# Seed a new install from the platform. Never overwrite an operator's saved
# custom domain with a platform hostname on restart.
if [ ! -f "$CANONRY_CONFIG_DIR/config.yaml" ] && [ -z "$(printf '%s' "${CANONRY_PUBLIC_URL:-}" | tr -d '[:space:]')" ]; then
  if [ -n "${RENDER_EXTERNAL_URL:-}" ]; then
    export CANONRY_PUBLIC_URL="$RENDER_EXTERNAL_URL"
  elif [ -n "${FLY_APP_NAME:-}" ]; then
    export CANONRY_PUBLIC_URL="https://$FLY_APP_NAME.fly.dev"
  fi
fi

# Only errors belong in the logs. The receipt can contain the root API key.
node /app/bin/canonry.mjs bootstrap >/dev/null
exec node /app/bin/canonry.mjs serve --host 0.0.0.0 --port "$CANONRY_PORT"
