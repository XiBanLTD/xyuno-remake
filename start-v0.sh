#!/bin/sh
set -eu
cd "$(dirname "$0")"
exec node deploy/versions/start-v0.mjs "$@"
