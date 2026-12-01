#!/usr/bin/env bash
# Install an existing portable release on its target Linux host; no SSH/deployment defaults.
set -euo pipefail
usage() {
  cat <<'HELP'
用法：
  deploy-business-admin-server.sh deploy --archive /path/business-admin-server.tgz \
    --env-file /etc/xyuno/business-admin-server.env --user xyuno [--bun /usr/local/bin/bun] \
    [--nginx-config /path/site.conf --nginx-target /etc/nginx/conf.d/xyuno-business-admin.conf] \
    [--auth-release /opt/xyuno/service-admin-server/current --auth-config /etc/xyuno/service-admin.json \
     --auth-unit xyuno-service-admin-server.service --init-admin your_admin_username]
  deploy-business-admin-server.sh status
  deploy-business-admin-server.sh stop

仅部署 business-admin-server。目标：Linux + systemd，deploy/stop 由 root 执行。
使用已有专用用户、Bun 1.4.4 和同目录 .tgz.sha256；停止旧服务后迁移独立 Business schema。
认证选项须成组提供：迁移已有 platform 认证表并幂等绑定已有 root 用户名；不创建平台账号或密码。
Nginx 选项须成对提供：安装经过审阅的完整站点，nginx -t 后 reload。
固定目录 /opt/xyuno/business-admin-server，固定单实例 systemd 服务 xyuno-business-admin-server。
环境文件由 Bun --env-file 加载，须为服务用户可读的私有文件。路径不支持空格。
HELP
}
fail() { printf '%s\n' "$*" >&2; exit 1; }
command_name="${1:---help}"
case "$command_name" in -h|--help) usage; exit 0 ;; deploy|status|stop) shift ;; *) usage >&2; exit 2 ;; esac
archive='' env_file='' service_user='' bun_bin=''
nginx_config='' nginx_target='' auth_release='' auth_config='' auth_unit='' init_admin=''
while (( $# )); do
  case "$1" in
    --archive|--env-file|--user|--bun|--nginx-config|--nginx-target|--auth-release|--auth-config|--auth-unit|--init-admin)
      (( $# >= 2 )) || fail "缺少 $1 的值"
      case "$1" in
        --archive) archive="$2" ;; --env-file) env_file="$2" ;; --user) service_user="$2" ;; --bun) bun_bin="$2" ;;
        --nginx-config) nginx_config="$2" ;; --nginx-target) nginx_target="$2" ;;
        --auth-release) auth_release="$2" ;; --auth-config) auth_config="$2" ;;
        --auth-unit) auth_unit="$2" ;; --init-admin) init_admin="$2" ;;
      esac
      shift 2 ;;
    *) fail "未知参数：$1" ;;
  esac
done
[[ "$(uname -s)" == Linux ]] || fail '此脚本仅在目标 Linux 服务器运行。'
command -v systemctl >/dev/null || fail '需要 systemd/systemctl。'
unit=xyuno-business-admin-server.service
root=/opt/xyuno/business-admin-server
unit_file="/etc/systemd/system/$unit"
marker='# Managed by xyuno deploy-business-admin-server.sh'
if [[ "$command_name" == status ]]; then
  [[ -z "$archive$env_file$service_user$bun_bin$nginx_config$nginx_target$auth_release$auth_config$auth_unit$init_admin" ]] || fail 'status 不接受部署参数。'
  systemctl --no-pager status "$unit"
  exit
fi
(( EUID == 0 )) || fail 'deploy/stop 需要 root；请在目标服务器使用 sudo。'
for dependency in flock grep install; do command -v "$dependency" >/dev/null || fail "缺少命令：$dependency"; done
umask 077
[[ -d /opt/xyuno ]] || install -d -m 755 /opt/xyuno
mkdir -p "$root/releases"
exec 9>"$root/deploy.lock"
flock -n 9 || fail '另一个部署或停止操作正在进行。'
if [[ -e "$unit_file" ]]; then
  grep -Fxq "$marker" "$unit_file" || fail "已有非本脚本管理的 $unit_file；未修改服务。"
else
  [[ "$command_name" == deploy ]] || fail '服务尚未由本脚本安装。'
  [[ "$(systemctl show -p LoadState --value "$unit")" == not-found ]] || fail '同名服务已存在；未修改。'
fi
stop_service() {
  local target_unit="${1:-$unit}" state attempt
  systemctl --no-block stop "$target_unit"
  for ((attempt=0; attempt<75; attempt++)); do
    state="$(systemctl show -p ActiveState --value "$target_unit")"
    if [[ "$state" == inactive || "$state" == failed ]]; then
      [[ "$(systemctl show -p MainPID --value "$target_unit")" == 0 ]] && return 0
    fi
    sleep 1
  done
  fail "服务 $target_unit 75 秒内尚未退出；未强制杀进程，未迁移或切换版本。请检查 journalctl，等待操作结果确认后再处理。"
}
if [[ "$command_name" == stop ]]; then
  [[ -z "$archive$env_file$service_user$bun_bin$nginx_config$nginx_target$auth_release$auth_config$auth_unit$init_admin" ]] || fail 'stop 不接受部署参数。'
  stop_service
  echo 'business-admin-server 已停止。'
  exit
fi
[[ -n "$archive" && -n "$env_file" && -n "$service_user" ]] || { usage >&2; exit 2; }
for dependency in tar sha256sum runuser install readlink mktemp curl id date ss; do
  command -v "$dependency" >/dev/null || fail "缺少命令：$dependency"
done
[[ "$service_user" =~ ^[a-z_][a-z0-9_-]*\$?$ && "$service_user" != root ]] || fail '请指定已有的专用非 root 用户。'
id "$service_user" >/dev/null || fail '服务用户不存在；请由服务器管理员先创建。'
bun_bin="${bun_bin:-$(command -v bun || true)}"
[[ -n "$bun_bin" ]] || fail '未找到 Bun；使用 --bun 指定绝对路径。'
bun_bin="$(readlink -f "$bun_bin")"
env_file="$(readlink -f "$env_file")"
for path in "$bun_bin" "$env_file"; do
  [[ "$path" =~ ^/[A-Za-z0-9_./-]+$ ]] || fail 'Bun/环境文件需要不含空格及特殊字符的绝对路径。'
done
[[ -f "$env_file" && -f "$archive" && -f "$archive.sha256" ]] || fail '缺少环境文件、发布包或同目录 .sha256。'
[[ "$("$bun_bin" --version)" == 1.4.4 ]] || fail '需要项目锁定的 Bun 1.4.4。'
# These opt-ins identify external resources explicitly; never infer an auth database or site.
if [[ -n "$nginx_config$nginx_target" ]]; then
  [[ -n "$nginx_config" && -n "$nginx_target" ]] || fail 'Nginx 两个选项须同时指定。'
  for dependency in nginx cp mv; do command -v "$dependency" >/dev/null || fail "缺少命令：$dependency"; done
  [[ -f "$nginx_config" ]] || fail 'Nginx 源配置不存在。'
  [[ "$nginx_target" =~ ^/etc/nginx/(conf.d|sites-enabled)/[A-Za-z0-9_.-]+$ && ! -L "$nginx_target" && -d "${nginx_target%/*}" ]] || fail 'Nginx 目标须为现有 conf.d 或 sites-enabled 内的普通文件路径，不能是符号链接。'
  if [[ -e "$nginx_target" ]]; then
    [[ -f "$nginx_target" ]] && grep -Fxq "$marker" "$nginx_target" || fail '拒绝覆盖非本脚本管理的 Nginx 文件；请使用新的专用站点文件。'
  fi
  [[ "$(systemctl show -p ActiveState --value nginx.service)" == active ]] || fail '请先安装并启动已有 Nginx 服务。'
  nginx -t || fail '现有 Nginx 配置检查失败；未停止业务服务。'
  # Snapshot input before stopping services; do not reread a changing operator file later.
  nginx_stage="$(mktemp "$root/nginx-candidate.XXXXXX")"
  { printf '%s\n' "$marker"; cat "$nginx_config"; } > "$nginx_stage"
fi
if [[ -n "$auth_release$auth_config$auth_unit$init_admin" ]]; then
  [[ -n "$auth_release" && -n "$auth_config" && -n "$auth_unit" && -n "$init_admin" ]] || fail '认证四个选项须同时指定。'
  [[ "$init_admin" =~ ^[a-z0-9_.-]{3,64}$ ]] || fail '初始用户名须为 3–64 位小写 ASCII 字母、数字、点、下划线或短横线。'
  [[ "$auth_unit" =~ ^[A-Za-z0-9_.@-]+\.service$ && "$auth_unit" != "$unit" && "$auth_unit" != nginx.service ]] || fail '请指定独立认证服务 unit。'
  auth_release="$(readlink -f "$auth_release")"; auth_config="$(readlink -f "$auth_config")"
  for path in "$auth_release" "$auth_config"; do
    [[ "$path" =~ ^/[A-Za-z0-9_./-]+$ ]] || fail '认证包与配置需要不含特殊字符的绝对路径。'
  done
  [[ "$(systemctl show -p LoadState --value "$auth_unit")" == loaded ]] || fail '认证 unit 未安装；本脚本不会部署或替代控制面。'
  [[ "$(systemctl show -p User --value "$auth_unit")" == "$service_user" ]] || fail '认证 unit 须使用相同专用用户，以便安全执行管理工具。'
  auth_state="$(systemctl show -p ActiveState --value "$auth_unit")"
  [[ "$auth_state" == active || "$auth_state" == inactive ]] || fail '认证 unit 状态未确认；请先核实。'
  if ! (cd "$auth_release" && runuser -u "$service_user" -- env -i PATH=/usr/bin:/bin "$bun_bin" -e '
    import {statSync} from "node:fs";
    const [configPath]=process.argv.slice(1);
    if(statSync(configPath).mode & 0o007) throw Error("Private config required");
    const c=await Bun.file(configPath).json(), m=await Bun.file("release-manifest.json").json();
    if(m.service!=="service-admin-server"||m.bun!=="1.4.4"||!c.postgres||!c.rootToken||!c.bootstrap||!c.secrets) throw Error("Invalid auth release/config");
    await import("./src/data/admin-auth.ts"); await import("./src/business/admin-auth.ts");
    if(!await Bun.file("src/runtime/admin-auth-main.ts").exists()) throw Error("Auth CLI missing");
  ' "$auth_config" >/dev/null 2>&1); then
    fail '认证发布包/依赖或私有配置无效；需单独安装 service-admin-server portable 包并匹配已有平台库。旧服务未停止。'
  fi
fi
read -r expected _ < "$archive.sha256"
[[ "$expected" =~ ^[a-fA-F0-9]{64}$ ]] || fail '无效 SHA256 文件。'
actual="$(sha256sum "$archive")"; actual="${actual%% *}"
[[ "$actual" == "$expected" ]] || fail '发布包 SHA256 不匹配。'
# Only consume archives produced by xyuno-backend/scripts/package-server.ts, never arbitrary tar files.
tar -tzf "$archive" | while IFS= read -r entry; do
  [[ "$entry" == business-admin-server || "$entry" == business-admin-server/* ]] || exit 1
  [[ "/$entry/" != *'/../'* ]] || exit 1
done || fail '发布包目录不是预期的 business-admin-server。'
release="$(mktemp -d "$root/releases/$(date -u +%Y%m%dT%H%M%SZ)-${actual:0:12}-XXXXXX")"
chmod 755 "$root" "$root/releases" "$release"
tar --no-same-owner -xzf "$archive" -C "$release" --strip-components=1
[[ -f "$release/vendor/xinyuzhou-api/src/runtime/business-case-migration.ts" && -f "$release/src/main.ts" && -f "$release/bun.lock" && -f "$release/release-manifest.json" ]] || fail '发布包不完整；旧服务未停止。'
"$bun_bin" -e 'const m=await Bun.file(process.argv[1]).json(); if(m.service!=="business-admin-server"||m.bun!=="1.4.4") throw Error("Unexpected release manifest");' "$release/release-manifest.json"
# Install on the target OS/CPU/libc. Never run package lifecycle scripts as root.
(cd "$release" && "$bun_bin" install --production --frozen-lockfile --ignore-scripts)
chmod -R a+rX "$release"
validation_code="$(cat <<'JS'
import { accessSync, constants, readFileSync, statSync } from 'node:fs';
const e=process.env;
function required(name) { if(!e[name]) throw Error(`Missing ${name}`); return e[name]; }
const database=required('BUSINESS_ADMIN_DATABASE_URL');
if(!['postgres:','postgresql:'].includes(new URL(database).protocol)) throw Error('Invalid database protocol');
required('WEBAPP2_MANAGEMENT_URL');
const peer=new URL(required('ADMIN_CLIENT_ORIGIN'));
if(peer.protocol!=='https:' && !(peer.protocol==='http:' && ['127.0.0.1','localhost','[::1]'].includes(peer.hostname))) throw Error('ADMIN_CLIENT_ORIGIN requires HTTPS or loopback');
function token(name) {
  const path=required(name);
  if(!path.startsWith('/')) throw Error(`${name} must be absolute`);
  accessSync(path, constants.R_OK);
  const value=readFileSync(path,'utf8').trim();
  if(Buffer.byteLength(value)<32) throw Error(`${name} requires at least 32 bytes`);
  return value;
}
const delegation=token('ADMIN_SERVICE_TOKEN_FILE');
if(e.CASE_ARCHIVE_TOKEN_FILE && token('CASE_ARCHIVE_TOKEN_FILE')===delegation) throw Error('Case and admin delegation tokens must differ');
if((e.BUSINESS_ADMIN_SERVER_HOST || '127.0.0.1')!=='127.0.0.1') throw Error('This deployment requires BUSINESS_ADMIN_SERVER_HOST=127.0.0.1');
const port=Number(e.BUSINESS_ADMIN_SERVER_PORT || 18087);
if(!Number.isInteger(port)||port<1||port>65535) throw Error('Invalid business admin port');
if(statSync(process.argv[1]).mode & 0o007) throw Error('Environment file must not be accessible to other users');
const casePort=e.CASE_ARCHIVE_TOKEN_FILE ? Number(e.CASE_ARCHIVE_INTERNAL_PORT || 18090) : 0;
if(e.CASE_ARCHIVE_TOKEN_FILE && (!Number.isInteger(casePort)||casePort<1||casePort>65535||casePort===port)) throw Error('Invalid case archive port');
console.log(`http://127.0.0.1:${port}/readyz ${casePort}`);
JS
)"
# Use the same clean process environment as the systemd service; never source secret files in bash.
# Bun errors from URL parsing can include input; report only a generic failure here.
if ! checked_config="$(cd "$release" && runuser -u "$service_user" -- env -i PATH=/usr/bin:/bin NODE_ENV=production "$bun_bin" --env-file="$env_file" -e "$validation_code" "$env_file" 2>/dev/null)"; then
  fail '服务用户无法加载配置：检查 Bun/路径权限、私有环境文件、数据库 URL、loopback 监听及独立内部凭据。旧服务未停止。'
fi
read -r ready_url case_port <<< "$checked_config"
(cd "$release" && runuser -u "$service_user" -- env -i PATH=/usr/bin:/bin "$bun_bin" -e 'await import("xinyuzhou-api/runtime/server"); await import("@xinyuzhou/contracts");')
if [[ -e "$unit_file" ]]; then stop_service; fi
port="${ready_url#http://127.0.0.1:}"; port="${port%/readyz}"
for listener_port in "$port" "$case_port"; do
  [[ "$listener_port" != 0 ]] || continue
  [[ -z "$(ss -H -ltn "sport = :$listener_port")" ]] || fail "端口 $listener_port 已被其他进程占用；未切换版本。"
done
# All writers controlled here must be fully stopped before migration. External writers are
# an operator prerequisite; this script never performs archive backfill/cutover.
if [[ -n "$auth_unit" ]]; then stop_service "$auth_unit"; fi
if ! (cd "$release" && runuser -u "$service_user" -- env -i PATH=/usr/bin:/bin NODE_ENV=production "$bun_bin" --env-file="$env_file" run migrate >/dev/null 2>&1); then
  fail 'Business schema 迁移失败或结果未知；保留旧 current，服务保持停止。核实数据库迁移记录后再处理；不自动重试或回退数据库。'
fi
if [[ -n "$auth_unit" ]]; then
  # Reuse the existing migrations and business initializer, never insert platform accounts.
  if ! (cd "$auth_release" && runuser -u "$service_user" -- env -i PATH=/usr/bin:/bin SERVICE_ADMIN_CONFIG="$auth_config" "$bun_bin" run src/runtime/admin-auth-main.ts migrate >/dev/null 2>&1); then
    fail '管理认证迁移失败或结果未知；服务保持停止，未切换 Business 版本。核实 platform.admin_auth_migrations 后再处理。'
  fi
  if ! auth_binding="$(cd "$auth_release" && runuser -u "$service_user" -- env -i PATH=/usr/bin:/bin "$bun_bin" -e '
    import pg from "pg";
    import {PgAuthRepository} from "./src/data/admin-auth.ts";
    const c=await Bun.file(process.argv[1]).json(), pool=new pg.Pool(c.postgres);
    try {
      const root=await new PgAuthRepository(pool).user("root");
      if(!root||root.disabled||root.role!=="superadmin") throw Error("Existing active platform root required");
      if(root.username && root.username!==process.argv[2]) throw Error("Existing username differs");
      console.log(root.username ? "same" : "unbound");
    } finally { await pool.end(); }
  ' "$auth_config" "$init_admin" 2>/dev/null)"; then
    fail '无法初始化管理员：需要已有、启用的 platform superadmin root，且用户名为空或与指定值一致。未创建账号、覆盖登录资料或修改权限；核实平台库及既有用户名。'
  fi
  if [[ "$auth_binding" == unbound ]]; then
    if ! (cd "$auth_release" && runuser -u "$service_user" -- env -i PATH=/usr/bin:/bin SERVICE_ADMIN_CONFIG="$auth_config" "$bun_bin" run src/runtime/admin-auth-main.ts init-root "$init_admin" >/dev/null 2>&1); then
      fail '管理员初始化失败或结果未知；未自动重试。服务保持停止，请核实 root 登录资料及 admin_initialize_root 审计记录。'
    fi
  elif [[ "$auth_binding" != same ]]; then
    fail '管理员查询结果异常；服务保持停止，未自动重试。'
  fi
  if [[ "$auth_state" == active ]]; then
    systemctl start "$auth_unit"
    systemctl is-active --quiet "$auth_unit" || fail '认证服务未恢复运行；未切换 Business 版本，请检查对应 journal。'
  fi
  echo '初始管理员用户名已就绪；密码须通过原管理口令登录后签发一次性设置凭据，不提供默认密码。'
fi
previous="$(readlink -f "$root/current" 2>/dev/null || true)"
# Update only after the old process has completely exited. Keep every release for review/rollback.
ln -s "$release" "$root/current.$$.next"
mv -Tf "$root/current.$$.next" "$root/current"
unit_stage="$(mktemp)"
cat > "$unit_stage" <<UNIT
$marker
[Unit]
Description=xyuno business-admin-server (single instance)
Wants=network-online.target
After=network-online.target

[Service]
Type=simple
User=$service_user
WorkingDirectory=$root/current
Environment=NODE_ENV=production
Environment=PATH=/usr/bin:/bin
ExecStart=$bun_bin --env-file=$env_file run src/main.ts
Restart=no
KillSignal=SIGTERM
KillMode=control-group
TimeoutStopSec=infinity
SendSIGKILL=no
UMask=0077
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
UNIT
install -m 644 "$unit_stage" "$unit_file"
rm -f "$unit_stage"
systemctl daemon-reload
systemctl enable "$unit"
systemctl start "$unit"
for ((attempt=0; attempt<60; attempt++)); do
  if ! systemctl is-active --quiet "$unit"; then break; fi
  if curl --fail --silent --max-time 2 "$ready_url" >/dev/null; then
    if [[ -n "$nginx_target" ]]; then
      nginx_backup=''
      if [[ -e "$nginx_target" ]]; then
        nginx_backup="$(mktemp "$root/nginx-previous.XXXXXX")"
        cp -p "$nginx_target" "$nginx_backup"
      fi
      # Rename on the destination filesystem; preserve previous disk config on test failure.
      nginx_next="$(mktemp "${nginx_target%/*}/.xyuno-business.XXXXXX")"
      install -m 644 "$nginx_stage" "$nginx_next"
      mv -f "$nginx_next" "$nginx_target"
      if ! nginx -t || ! nginx -T 2>/dev/null | grep -Fx "# configuration file $nginx_target:" >/dev/null; then
        if [[ -n "$nginx_backup" ]]; then cp -p "$nginx_backup" "$nginx_target"; else rm -f "$nginx_target"; fi
        fail '新 Nginx 配置检查失败或目标文件未被主配置 include，已恢复原磁盘配置；未 reload。Business 已启动，请修正站点后再发布。'
      fi
      if ! systemctl reload nginx.service; then
        fail 'Nginx reload 失败或结果未知；保留候选及原配置备份，不自动重试。请检查 Nginx 状态与实际路由。'
      fi
      rm -f "$nginx_stage"
      printf 'Nginx 站点已检查并 reload：%s；原配置备份：%s\n' "$nginx_target" "${nginx_backup:-无}"
    fi
    printf 'business-admin-server 已就绪：%s\n当前版本：%s\n上一版本：%s\n' "$ready_url" "$release" "${previous:-无}"
    exit 0
  fi
  sleep 1
done
printf '部署健康检查失败；当前版本 %s，上一版本 %s。未自动回滚或删除现场。\n' "$release" "${previous:-无}" >&2
printf '检查：systemctl status %s；journalctl -u %s -n 100 --no-pager\n' "$unit" "$unit" >&2
exit 1
