#!/usr/bin/env bash
# 本工作区的隔离开发环境。Ctrl-C 只停止本次启动的应用。
set -euo pipefail
usage() {
  printf '用法：%s [dev|run|stop]\n  dev   前端热更新，后端源码修改后自动重启\n  run   构建并启动本地服务（默认）\n  stop  关闭本脚本启动的前后端服务\n' "$0"
}
if (( $# > 1 )); then usage >&2; exit 2; fi
mode="${1-run}"
case "$mode" in
  dev|run|stop) ;;
  -h|--help) usage; exit 0 ;;
  *) usage >&2; exit 2 ;;
esac

umask 077
root="$(cd "$(dirname "$0")/.." && pwd)"
dev="$root/.runtime/dev-admin"
run="$root/.runtime/business-admin-local"
# Explicit, user-owned local asset preview configuration; contains only local paths.
if [[ -f "$run/local-assets.env" ]]; then source "$run/local-assets.env"; fi
if [[ "$mode" == stop ]]; then
  stopped=0
  for instance in "$run"/supervisor.*.pid; do
    [[ -f "$instance" ]] || continue
    pid="${instance%.pid}"
    pid="${pid##*.}"
    [[ "$pid" =~ ^[1-9][0-9]*$ ]] || continue
    # The running launcher holds its own file open on fd 9 until cleanup finishes.
    if ! lsof -w -a -p "$pid" -d 9 -t "$instance" >/dev/null; then
      if kill -0 "$pid" 2>/dev/null; then
        echo "无法确认记录 $instance 属于当前进程，没有发送停止信号。" >&2
        exit 1
      fi
      rm -f "$instance"
      continue
    fi
    kill -TERM "$pid" 2>/dev/null || [[ ! -f "$instance" ]]
    for ((i=0;i<600;i++)); do
      [[ -f "$instance" ]] || break
      sleep 0.1
    done
    [[ ! -f "$instance" ]] || { echo "服务尚未完成退出，请查看 $run 下的日志。" >&2; exit 1; }
    stopped=1
  done
  if (( stopped )); then echo '本地前后端服务已停止。'; else echo '没有本启动器管理的活动服务；其他进程的端口占用不受影响。'; fi
  exit 0
fi
services="$root/xyuno-backend/services"
backend=(bun)
if [[ "$mode" == dev ]]; then
  contracts="$root/xyuno-backend/packages/xinyuzhou-contracts"
  backend=(node --watch-preserve-output
    --watch-path="$services/xinyuzhou-api/src" --watch-path="$services/xinyuzhou-api/backend"
    --watch-path="$services/xinyuzhou-api/compat" --watch-path="$services/service-admin-server/src"
    --watch-path="$contracts/runtime" --watch-path="$contracts/index.mjs"
    "$root/scripts/watch-local-service.mjs")
fi
mkdir -p "$run"
for file in socket-path service.token service-admin.json pgdata/PG_VERSION; do
  [[ -f "$dev/$file" ]] || { echo "缺少本地开发配置 $dev/$file" >&2; exit 1; }
done
socket_dir="$(cat "$dev/socket-path")"
[[ "$socket_dir" =~ ^/private/tmp/xyuno-admin-pg-[a-zA-Z0-9]+$ ]] || { echo '本地数据库 socket 路径不符' >&2; exit 1; }
pg=(psql -X -h "$socket_dir" -p 5432 -U postgres -d postgres -v ON_ERROR_STOP=1 -At)
port_base="${BUSINESS_ADMIN_PORT_BASE-18180}"
[[ "$port_base" =~ ^[1-9][0-9]{0,4}$ ]] && (( port_base <= 65525 )) || { echo 'BUSINESS_ADMIN_PORT_BASE 必须是 1–65525 的整数' >&2; exit 1; }
client=$((port_base + 5))
admin=$((port_base + 7))
peer=$((port_base + 9))
case_port=$((port_base + 10))
ui=5175
client_db=xyuno_client_admin_local
case_client=()
case_admin=()
provenance_options=(AIGC_PROVENANCE_SPOOL_DIR="${AIGC_PROVENANCE_SPOOL_DIR:-$run/content-provenance-spool}")
for name in AIGC_PRODUCER_NAME AIGC_CONTENT_PRODUCER AIGC_ALGORITHM_NAME; do
  if [[ ${!name+x} ]]; then provenance_options+=("$name=${!name}"); fi
done
ports=("$client" "$admin" "$peer" "$ui")
technical_port=
technical_config="$dev/technical-readonly.json"
if [[ -f "$technical_config" ]]; then
  technical_port="$(python3 -c 'import json,sys; v=json.load(open(sys.argv[1]))["port"]; assert isinstance(v,int) and not isinstance(v,bool) and 1<=v<=65535; print(v)' "$technical_config")"
  ports+=("$technical_port")
fi
# Written only after the preview cutover has staged and verified the historical copy.
if [[ -f "$run/history-preview.enabled" ]]; then
  client_db=xyuno_client_admin_history_20261117
  provenance_options+=(CONTENT_PROVENANCE_HISTORY_SOURCE="阿里云历史快照（2026-11-17）")
  [[ -s "$run/case.token" ]] || { echo '缺少预览案卷内部凭据' >&2; exit 1; }
  ports+=("$case_port")
  case_client=(CASE_ARCHIVE_BUSINESS_ORIGIN="http://127.0.0.1:$case_port" CASE_ARCHIVE_TOKEN_FILE="$run/case.token")
  case_admin=(CASE_ARCHIVE_INTERNAL_PORT="$case_port" CASE_ARCHIVE_TOKEN_FILE="$run/case.token")
fi
# Reject overlapping configured listeners before selecting authentication.
for ((i=0;i<${#ports[@]};i++)); do
  for ((j=0;j<i;j++)); do
    [[ "${ports[i]}" != "${ports[j]}" ]] || { echo '本地服务监听端口配置重复' >&2; exit 1; }
  done
done
# Never attach this workspace to an unknown authentication process.
# An explicit port is strict; automatic selection skips every occupied/reserved port.
auth_port="${BUSINESS_ADMIN_AUTH_PORT:-}"
if [[ -n "$auth_port" ]]; then
  [[ "$auth_port" =~ ^[1-9][0-9]{0,4}$ ]] && (( auth_port <= 65535 )) || { echo 'BUSINESS_ADMIN_AUTH_PORT 必须是 1–65535 的端口' >&2; exit 1; }
  for port in "${ports[@]}"; do
    [[ "$auth_port" != "$port" ]] || { echo '认证端口与本地服务端口冲突' >&2; exit 1; }
  done
else
  for candidate in 18086 18186 {18188..18288}; do
    reserved=0
    for port in "${ports[@]}"; do [[ "$candidate" != "$port" ]] || reserved=1; done
    if (( ! reserved )) && ! lsof -nP -iTCP:"$candidate" -sTCP:LISTEN >/dev/null; then
      auth_port="$candidate"
      break
    fi
  done
  [[ -n "$auth_port" ]] || { echo '没有可用的本地认证端口' >&2; exit 1; }
fi
auth_origin="http://127.0.0.1:$auth_port"
ports+=("$auth_port")
pids=()
instance="$run/supervisor.$$.pid"
cleanup() {
  trap '' INT TERM
  for pid in "${pids[@]:-}"; do [[ -z "$pid" ]] || kill "$pid" 2>/dev/null || true; done
  wait || true
  rm -f "$instance"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
port_conflict=0
fixed_port_conflict=0
for port in "${ports[@]}"; do
  if listeners="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN)"; then
    printf '端口 %s 已被占用：\n%s\n' "$port" "$listeners" >&2
    for listener_pid in $(printf '%s\n' "$listeners" | awk 'NR > 1 {print $2}' | sort -u); do
      [[ "$listener_pid" =~ ^[1-9][0-9]*$ ]] || continue
      listener_cwd="$(lsof -w -a -p "$listener_pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' || true)"
      printf '  PID %s 工作目录：%s\n' "$listener_pid" "${listener_cwd:-无法读取}" >&2
    done
    [[ "$port" != "$ui" && "$port" != "${technical_port:-}" && "$port" != "$auth_port" ]] || fixed_port_conflict=1
    port_conflict=1
  fi
done
if (( port_conflict )); then
  if (( ! fixed_port_conflict )); then
    suggested_base=18380
    [[ "$port_base" != "$suggested_base" ]] || suggested_base=18580
    printf '可使用另一组业务端口，例如：BUSINESS_ADMIN_PORT_BASE=%s bash "%s/scripts/run-business-admin.sh" %s（前端仍使用 5175）。\n' "$suggested_base" "$root" "$mode" >&2
  fi
  active_launcher=0
  for recorded_instance in "$run"/supervisor.*.pid; do
    [[ -f "$recorded_instance" ]] || continue
    recorded_pid="${recorded_instance%.pid}"
    recorded_pid="${recorded_pid##*.}"
    [[ "$recorded_pid" =~ ^[1-9][0-9]*$ ]] || continue
    if lsof -w -a -p "$recorded_pid" -d 9 -t "$recorded_instance" >/dev/null; then
      printf '已确认本启动器的活动记录：PID %s\n' "$recorded_pid" >&2
      active_launcher=1
    fi
  done
  if (( active_launcher )); then
    printf '如需停止该启动器管理的服务，可执行：bash "%s/scripts/run-business-admin.sh" stop\n' "$root" >&2
  else
    echo '未找到可确认的本启动器活动记录；stop 不会停止独立启动的服务。' >&2
  fi
  echo '请核对上述占用进程；独立启动的服务请在原终端按 Ctrl-C，或通过其所属启动器停止，再重试。' >&2
  echo '端口监听不代表前后端已就绪；本次未启动服务。' >&2
  exit 1
fi
exec 9>"$instance"
printf '%s\n' "$$" >&9
if ! pg_ctl -D "$dev/pgdata" status >/dev/null; then
  mkdir -p "$socket_dir"
  pg_ctl -D "$dev/pgdata" -l "$dev/postgres.log" -o "-h '' -k $socket_dir -p 5432" -w start
fi
[[ "$("${pg[@]}" -c 'show data_directory')" == "$dev/pgdata" ]] || { echo '数据库不属于当前本地开发目录' >&2; exit 1; }
# Refresh Bun file dependencies so newly added local API files reach the auth process.
(cd "$services/service-admin-server" && bun install --frozen-lockfile --ignore-scripts --force)
# Prepare the dedicated control-plane database before launching the auth service.
bun "$services/service-admin-server/scripts/prepare-local-db.ts"
for db in xyuno_business_admin_local xyuno_client_admin_local; do
  if [[ "$("${pg[@]}" -c "select count(*) from pg_database where datname='$db'")" == 0 ]]; then
    "${pg[@]}" -c "CREATE DATABASE $db"
  fi
done
[[ -s "$run/peer.token" ]] || openssl rand -hex 32 > "$run/peer.token"
base=(env -i PATH="$PATH" HOME="$HOME" TMPDIR="${TMPDIR:-/tmp}")
if [[ -f "$run/history-preview.enabled" ]]; then
  "${base[@]}" BUSINESS_ADMIN_DATABASE_URL="postgresql://postgres@localhost/xyuno_business_admin_local?host=$socket_dir" node "$root/scripts/lib/local-service-output.mjs" case-migration "$run/case-migration.log" bun "$services/xinyuzhou-api/src/runtime/business-case-migration.ts" || { echo "本地案卷库迁移失败：$run/case-migration.log" >&2; exit 1; }
fi
start() {
  local name="$1"; shift
  local options=()
  while (( $# )) && [[ "$1" == *=* ]]; do options+=("$1"); shift; done
  "${base[@]}" ${options[@]+"${options[@]}"} node "$root/scripts/lib/local-service-output.mjs" "$name" "$run/$name.log" "$@" &
  pids+=("$!")
}
# Keep SMS credentials scoped to the authentication process, never browser or business services.
for sms_config in "$dev/admin-sms-provider.env" "$dev/admin-sms-local.env"; do
  if [[ -f "$sms_config" ]]; then
    source "$sms_config"
  fi
done
sms_options=()
for name in ADMIN_SMS_ENABLED ADMIN_SMS_ALIYUN_ACCESS_KEY_ID ADMIN_SMS_ALIYUN_ACCESS_KEY_SECRET ADMIN_SMS_ALIYUN_SIGN_NAME ADMIN_SMS_ALIYUN_TEMPLATE_CODE ADMIN_SMS_HMAC_KEY_HEX ADMIN_SMS_HOURLY_BUDGET; do
  if [[ ${!name+x} ]]; then sms_options+=("$name=${!name}"); fi
done
start auth ${sms_options[@]+"${sms_options[@]}"} SERVICE_ADMIN_CONFIG="$dev/service-admin.json" SERVICE_ADMIN_READONLY_SLICE=1 SERVICE_ADMIN_HOST=127.0.0.1 PORT="$auth_port" "${backend[@]}" "$services/service-admin-server/src/runtime/main.ts"
email_options=()
# Dedicated app scope for this verified local development database only.
app_id="${BUSINESS_ADMIN_REGISTRATION_APP_ID:-pa_xyuno_admin_local}"
if [[ -n "${WEBAPP2_EMAIL_AUTH_CONFIG_FILE:-}" ]]; then
  app_id="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["appId"])' "$WEBAPP2_EMAIL_AUTH_CONFIG_FILE")"
  email_options+=("WEBAPP2_EMAIL_AUTH_CONFIG_FILE=$WEBAPP2_EMAIL_AUTH_CONFIG_FILE")
  if [[ -n "${BUSINESS_ADMIN_REGISTRATION_APP_ID:-}" && "$BUSINESS_ADMIN_REGISTRATION_APP_ID" != "$app_id" ]]; then
    echo "管理端注册应用与邮箱注册配置不一致" >&2; exit 1
  fi
fi
origin_options=()
if [[ -n "${WEBAPP2_PUBLIC_ORIGIN:-}" || -z "${WEBAPP2_EMAIL_AUTH_CONFIG_FILE:-}" ]]; then
  origin_options+=("WEBAPP2_PUBLIC_ORIGIN=${WEBAPP2_PUBLIC_ORIGIN:-http://127.0.0.1:5188}")
fi
client_url="postgresql://postgres@localhost/$client_db?host=$socket_dir"
"${base[@]}" ${email_options[@]+"${email_options[@]}"} WEBAPP2_DATABASE_URL="$client_url" WEBAPP2_SERVICE_TOKEN_FILE="$dev/service.token" XINYUZHOU_LEGACY_MODE=none node "$root/scripts/lib/local-service-output.mjs" migration "$run/migration.log" bun "$services/xinyuzhou-api/src/runtime/migration-main.ts" || { echo "本地开发库初始化失败：$run/migration.log" >&2; exit 1; }
start dashboard-refresh CLIENT_DATABASE_URL="$client_url" "${backend[@]}" "$services/xinyuzhou-api/src/runtime/dashboard-preview-main.ts"
if (( ${#case_client[@]} )); then
  start client-ingest ${provenance_options[@]+"${provenance_options[@]}"} ${case_client[@]+"${case_client[@]}"} CLIENT_WORKER_MODE=ingest-only CLIENT_DATABASE_URL="$client_url" WEBAPP2_SERVICE_TOKEN_FILE="$dev/service.token" XINYUZHOU_LEGACY_MODE=none "${backend[@]}" "$services/xinyuzhou-api/src/runtime/worker-main.ts"
fi
asset_options=()
if [[ -n ${XINYUZHOU_LOCAL_ASSETS_DIRECTORY:-} ]]; then
  asset_options=(XINYUZHOU_LOCAL_ASSETS_DIRECTORY="$XINYUZHOU_LOCAL_ASSETS_DIRECTORY"
    XINYUZHOU_LOCAL_ASSETS_ORIGIN="${XINYUZHOU_LOCAL_ASSETS_ORIGIN:?}"
    XINYUZHOU_LOCAL_ASSETS_SECRET_FILE="${XINYUZHOU_LOCAL_ASSETS_SECRET_FILE:?}")
fi
start client ${provenance_options[@]+"${provenance_options[@]}"} ${asset_options[@]+"${asset_options[@]}"} ${case_client[@]+"${case_client[@]}"} BUSINESS_ADMIN_REGISTRATION_APP_ID="$app_id" ${origin_options[@]+"${origin_options[@]}"} ${email_options[@]+"${email_options[@]}"} CLIENT_DATABASE_URL="$client_url" WEBAPP2_SERVICE_TOKEN_FILE="$dev/service.token" WEBAPP2_MANAGEMENT_URL="$auth_origin" ADMIN_AUTH_ORIGIN="$auth_origin" WEBAPP2_UPSTREAM=http://127.0.0.1:19999 XINYUZHOU_LEGACY_MODE=none CLIENT_SERVER_PORT="$client" ADMIN_INTERNAL_PORT="$peer" ADMIN_SERVICE_TOKEN_FILE="$run/peer.token" "${backend[@]}" -e 'const {main}=await import(process.argv[2]); main(process.argv[1])' client "$services/xinyuzhou-api/src/runtime/server.ts"
# Forward only dedicated Aliyun read credentials to Business; env -i otherwise drops them.
audit_options=()
# Opt-in dataset is provisioned by seed-security-audit-local.mjs, never on normal startup.
if [[ -f "$run/security-audit-local.enabled" ]]; then
  audit_options+=(SECURITY_AUDIT_LOCAL_DATABASE_URL="postgresql://postgres@localhost/xyuno_security_audit_local?host=$socket_dir")
fi
for name in ALIBABA_CLOUD_ACCESS_KEY_ID ALIBABA_CLOUD_ACCESS_KEY_SECRET ALIBABA_CLOUD_SECURITY_TOKEN ALIBABA_CLOUD_ACCESS_KEY_ID_FILE ALIBABA_CLOUD_ACCESS_KEY_SECRET_FILE ALIBABA_CLOUD_SECURITY_TOKEN_FILE; do
  if [[ ${!name+x} ]]; then audit_options+=("$name=${!name}"); fi
done
start admin ${audit_options[@]+"${audit_options[@]}"} ${case_admin[@]+"${case_admin[@]}"} BUSINESS_ADMIN_REGISTRATION_APP_ID="$app_id" BUSINESS_ADMIN_DATABASE_URL="postgresql://postgres@localhost/xyuno_business_admin_local?host=$socket_dir" WEBAPP2_MANAGEMENT_URL="$auth_origin" ADMIN_AUTH_ORIGIN="$auth_origin" BUSINESS_ADMIN_SERVER_PORT="$admin" ADMIN_CLIENT_ORIGIN="http://127.0.0.1:$peer" ADMIN_SERVICE_TOKEN_FILE="$run/peer.token" "${backend[@]}" -e 'const {main}=await import(process.argv[2]); main(process.argv[1])' business-admin "$services/xinyuzhou-api/src/runtime/server.ts"
# Explicit optional read-only technical source; never starts the full technical role.
if [[ -f "$technical_config" ]]; then
  start technical-readonly TECHNICAL_READONLY_CONFIG="$technical_config" "${backend[@]}" "$services/xinyuzhou-api/src/runtime/technical-readonly.ts"
fi
cd "$root/xyuno-business-admin"
vite=(node node_modules/vite/bin/vite.js)
if [[ "$mode" == run ]]; then
  dist="$run/frontend-dist"
  "${base[@]}" BUSINESS_ADMIN_AUTH_TARGET="$auth_origin" BUSINESS_ADMIN_API_TARGET="http://127.0.0.1:$admin" node "$root/scripts/lib/local-service-output.mjs" frontend-build "$run/frontend-build.log" "${vite[@]}" build --outDir "$dist" --emptyOutDir || {
    echo "前端构建失败：$run/frontend-build.log" >&2; exit 1
  }
  vite+=(preview --outDir "$dist")
fi
start frontend BUSINESS_ADMIN_AUTH_TARGET="$auth_origin" BUSINESS_ADMIN_API_TARGET="http://127.0.0.1:$admin" "${vite[@]}" --host 127.0.0.1 --port "$ui" --strictPort
# Check API readiness without issuing sessions or changing the local admin database.
ready=0
for ((i=0;i<60;i++)); do
  for pid in "${pids[@]}"; do kill -0 "$pid" 2>/dev/null || { echo "服务已退出，查看 $run/*.log" >&2; exit 1; }; done
  if curl -fsS --max-time 2 "$auth_origin/healthz" >/dev/null 2>&1 &&
     curl -fsS --max-time 2 "http://127.0.0.1:$ui/" >/dev/null 2>&1 &&
     { printf 'Authorization: Bearer '; tr -d '\r\n' < "$dev/service.token"; printf '\n'; } |
       curl -fsS --max-time 3 -H @- "http://127.0.0.1:$ui/admin/v1/product/overview" 2>/dev/null |
       python3 -c 'import json,sys; d=json.load(sys.stdin); sys.exit(d.get("code")!="ok" or "reviews" not in (d.get("data") or {}))' 2>/dev/null; then ready=1; break; fi
  sleep 1
done
[[ "$ready" == 1 ]] || { echo "管理 API 或运营前端未就绪，查看 $run/*.log" >&2; exit 1; }
if [[ -f "$technical_config" ]]; then
  curl -fsS --max-time 3 "http://127.0.0.1:$technical_port/readyz" >/dev/null || { echo '只读技术 API 尚未就绪' >&2; exit 1; }
fi
if [[ "$port_base" != 18180 ]]; then
  printf '客户端另行启动时使用：CLIENT_API_ORIGIN=http://127.0.0.1:%s bash "%s/scripts/start-v1-client.sh"\n' "$client" "$root"
fi
printf '实时日志使用 [服务名] 前缀，同时保存在：%s/*.log\n' "$run"
printf '启动模式：%s\n运营管理台：http://127.0.0.1:%s/\n另开终端执行：pbcopy < "%s/service.token"\n选择「Token 登录」，粘贴到「管理令牌」并点击「登录」。Ctrl-C 停止本次应用。\n' "$mode" "$ui" "$dev"
while :; do
  for pid in "${pids[@]}"; do kill -0 "$pid" 2>/dev/null || { echo "服务已退出，查看 $run/*.log" >&2; exit 1; }; done
  sleep 1
done
