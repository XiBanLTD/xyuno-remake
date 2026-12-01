#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONFIG="$ROOT/.env.business.local"
if [[ ${1:-} != --* && -n ${1:-} ]]; then CONFIG="$1"; shift; fi
if [[ ! -f "$CONFIG" ]]; then
  echo "缺少配置：$CONFIG"
  echo "先复制 scripts/local/business.env.example 为 .env.business.local，填写开发数据库和开发密钥路径。"
  exit 1
fi
set -a
source "$CONFIG"
set +a
exec python3 "$ROOT/scripts/lib/start-business.py" "$@"
