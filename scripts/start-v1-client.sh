#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT/xyuno-client/legacy"
export CLIENT_API_ORIGIN="${CLIENT_API_ORIGIN:-http://127.0.0.1:18185}"
if [[ ! -d node_modules ]]; then
  bun install --frozen-lockfile
fi
exec bun run dev --host 127.0.0.1 --port 5188 --strictPort
