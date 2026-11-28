#!/usr/bin/env bash
# One-command local run. `./run_local.sh` starts everything; `./run_local.sh down` stops Postgres.
set -euo pipefail
cd "$(dirname "$0")"

if [[ "${1:-}" == "down" ]]; then
  docker compose down
  exit 0
fi

# Settings come from .env (shell env wins). First run copies the template.
[[ -f .env ]] || cp config.example .env

docker compose up -d --wait postgres
[[ -d node_modules ]] || npm install
npm run db:migrate

port="${PORT:-$(grep -E '^PORT=' .env | cut -d= -f2 || true)}"
port="${port:-3000}"

# Ctrl+C stops all three; fake A waits until the aggregator answers before it posts.
exec npx concurrently --kill-others-on-fail --names aggregator,fake-b,fake-a --prefix-colors blue,magenta,green \
  "npm run dev" \
  "AUTO_ADVANCE_MS=${AUTO_ADVANCE_MS:-3000} node --watch --env-file-if-exists=.env src/mock-provider-b/main.ts" \
  "until curl -sf http://localhost:${port}/matches >/dev/null; do sleep 0.5; done; node --watch --env-file-if-exists=.env src/mock-provider-a/main.ts full-demo"
