#!/bin/sh
set -eu
umask 077
cd "$(dirname "$0")"
state=.runtime
if [ -e "$state" ]; then
  for file in db_password service_token admin_token mock_keys mock_enterprise; do
    test -s "$state/$file" || { echo "Incomplete $state: missing $file. Recover the original files before starting." >&2; exit 1; }
  done
  echo "Using existing integration secrets."
  exit 0
fi
mkdir "$state"
for file in db_password service_token admin_token; do openssl rand -hex 32 > "$state/$file"; done
cat > "$state/mock_keys" <<'KEYS'
License Key 绑定SN序列号
00000000-0000-4000-8000-000000000000 ali_sn_admin_test_only
App Code
app_t_admin_test_only
SKU_CODE
admin_test_only
appid
admin_test_only
KEYS
{ printf 'App ID\nadmin_test_only\nEnterprise App Key\n'; openssl rand -hex 32; } > "$state/mock_enterprise"
echo "Created fresh secrets for the isolated admin environment."
