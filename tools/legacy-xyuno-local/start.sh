#!/bin/sh
set -eu
umask 077
password=$(cat /run/secrets/db_password)
dsn="postgresql://xyuno:$password@db:5432/xyuno"
case "$1" in
  gateway)
    export GATEWAY_DATABASE_URL="$dsn"
    lingxin-gateway migrate
    exec lingxin-gateway serve --mock 18081
    ;;
  issue-app-key)
    export GATEWAY_DATABASE_URL="$dsn"
    exec lingxin-gateway issue-key xyuno-admin-test app-tester history:read,history:write
    ;;
  control)
    export PLATFORM_DATABASE_URL="$dsn"
    python -B -c 'import os; from webui.platform_db import bootstrap; bootstrap(os.environ["PLATFORM_DATABASE_URL"])'
    exec python -B apps/webui/server.py --host 0.0.0.0 --port 19190 \
      --keys /run/secrets/mock_keys --credentials /run/secrets/mock_enterprise \
      --state-dir /state --task-state-dir /state/tasks
    ;;
  webapp2)
    export WEBAPP2_DATABASE_URL="$dsn"
    node --input-type=module -e '
      import {writeFileSync} from "node:fs";
      const env = process.env;
      writeFileSync(env.WEBAPP2_EMAIL_AUTH_CONFIG_FILE, JSON.stringify({
        loginOnly: true, publicOrigin: env.WEBAPP2_PUBLIC_ORIGIN,
        management: env.WEBAPP2_MANAGEMENT_URL, managementTokenFile: env.WEBAPP2_MANAGEMENT_TOKEN_FILE,
        appId: "pa_admin_test", legalVersion: "admin-test", sender: "local@example.invalid", accessKeyFile: env.WEBAPP2_SERVICE_TOKEN_FILE
      }), {mode: 0o600});
    '
    exec node webapp2/server.mjs
    ;;
esac
echo "Unknown xyuno service: $1" >&2
exit 1
