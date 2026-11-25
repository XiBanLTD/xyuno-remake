#!/usr/bin/env bash
# Explicit isolated-test infrastructure preparation. Run manually on Ubuntu 24.04.
set -euo pipefail
fail() { printf '%s\n' "$*" >&2; exit 1; }
usage() {
  cat <<'HELP'
用法：sudo bash predeploy-business-admin-server.sh --public-ip 10.1.20.50 [--disable-ubuntu-default-site]
仅准备 Ubuntu 24.04 x86_64 内网测试基础设施；不打包、上传或启动业务代码。
安装 Bun 1.4.4、PostgreSQL、Nginx，创建 xyuno 用户、两个独立空库、私有测试配置、IP自签证书与站点候选。
默认不动 Ubuntu 默认站点；IPv4-only 主机可显式备份并移走未修改的包默认站点链接。
不初始化 platform schema/root，不启用 Client、不复制生产凭据、不改防火墙。
HELP
}
public_ip='' disable_default=0
while (( $# )); do
  case "$1" in
    --public-ip) (( $# >= 2 )) || fail '缺少 IP'; public_ip="$2"; shift 2 ;;
    --disable-ubuntu-default-site) disable_default=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) fail "未知参数：$1" ;;
  esac
done
[[ "$(uname -s)" == Linux && -r /etc/os-release ]] || fail '本脚本应上传到 Ubuntu 24.04 服务器 10.1.20.50 后运行，请勿在 Mac 上执行。'
[[ -n "$public_ip" ]] || { usage >&2; exit 2; }
(( EUID == 0 )) || fail '需要 root。'
source /etc/os-release
[[ "$ID" == ubuntu && "$VERSION_ID" == 24.04 && "$(uname -m)" == x86_64 ]] || fail '仅支持 Ubuntu 24.04 x86_64。'
python3 -c 'import ipaddress,sys; ipaddress.IPv4Address(sys.argv[1])' "$public_ip" || fail '需要 IPv4 地址。'
systemctl show >/dev/null || fail '需要运行中的 systemd。'
template="$(cd "$(dirname "$0")" && pwd)/business-admin-server.nginx.conf.example"
[[ -f "$template" ]] || fail '请将 business-admin-server.nginx.conf.example 与本脚本放在同一目录。'
exec 9>/run/lock/xyuno-business-predeploy.lock
flock -n 9 || fail '另一个预部署正在运行。'
umask 077
disable_default_site() {
if (( disable_default )) && [[ -e /etc/nginx/sites-enabled/default || -L /etc/nginx/sites-enabled/default ]]; then
  [[ -L /etc/nginx/sites-enabled/default && "$(readlink -f /etc/nginx/sites-enabled/default)" == /etc/nginx/sites-available/default ]] || fail '默认站点不是 Ubuntu 预期链接，未修改。'
  expected="$(dpkg-query -W -f='${Conffiles}\n' nginx-common | awk '$1=="/etc/nginx/sites-available/default" {print $2}')"
  actual="$(md5sum /etc/nginx/sites-available/default)"; actual="${actual%% *}"
  [[ -n "$expected" && "$expected" == "$actual" ]] || fail '默认站点已修改或包校验不可用，未移走；请自行审查 Nginx。'
  install -d -m 700 /etc/xyuno/predeploy-backups
  [[ ! -e /etc/xyuno/predeploy-backups/ubuntu-default-site && ! -L /etc/xyuno/predeploy-backups/ubuntu-default-site ]] || fail '默认站点备份已存在，未覆盖。'
  mv /etc/nginx/sites-enabled/default /etc/xyuno/predeploy-backups/ubuntu-default-site
fi
}
disable_default_site
export DEBIAN_FRONTEND=noninteractive
apt-get update
# Install the package default configuration before the daemon so IPv4-only
# hosts can disable the verified IPv6 default before nginx's postinst starts it.
apt-get install -y --no-install-recommends ca-certificates curl unzip nginx-common postgresql openssl
disable_default_site
apt-get install -y --no-install-recommends nginx
nginx -t || fail 'Nginx 配置无效；检查 journalctl -u nginx。未修改其他站点。'
systemctl enable --now postgresql nginx
if command -v bun >/dev/null; then
  [[ "$(bun --version)" == 1.4.4 ]] || fail '现有 Bun 版本不是 1.4.4，未覆盖。'
  [[ "$(readlink -f "$(command -v bun)")" == /usr/local/bin/bun ]] || fail '现有 Bun 不在 /usr/local/bin/bun，未覆盖。'
else
  [[ ! -e /usr/local/bin/bun ]] || fail '/usr/local/bin/bun 已存在，未覆盖。'
  stage="$(mktemp -d)"; trap 'rm -rf "$stage"' EXIT
  curl --fail --location --proto '=https' --tlsv1.2 https://github.com/oven-sh/bun/releases/download/bun-v1.4.4/bun-linux-x64.zip -o "$stage/bun.zip"
  unzip -q "$stage/bun.zip" -d "$stage"
  [[ "$("$stage/bun-linux-x64/bun" --version)" == 1.4.4 ]] || fail '下载的 Bun 版本不符。'
  install -m 755 "$stage/bun-linux-x64/bun" /usr/local/bin/bun
fi
if id xyuno >/dev/null 2>&1; then
  [[ "$(id -u xyuno)" != 0 && "$(id -gn xyuno)" == xyuno && "$(getent passwd xyuno | cut -d: -f7)" == /usr/sbin/nologin ]] || fail '已有 xyuno 用户配置不兼容，未修改。'
else
  useradd --system --user-group --home-dir /opt/xyuno --shell /usr/sbin/nologin xyuno
fi
install -d -m 755 /opt/xyuno /srv/xyuno /srv/xyuno/business-admin /srv/releases
install -d -m 750 -o root -g xyuno /etc/xyuno /etc/xyuno/secrets
install -d -m 700 /etc/xyuno/tls
# All credentials are generated on this host. This state is saved before database
# creation so an interrupted run can resume without replacing passwords.
python3 - "$public_ip" "$template" <<'PY'
import json, os, secrets, subprocess, sys
from pathlib import Path
ip, template = sys.argv[1:]
state_path = Path('/etc/xyuno/predeploy-test.json')
config_paths = ['/etc/xyuno/business-admin-server.env', '/etc/xyuno/service-admin.json', '/etc/xyuno/secrets/admin-peer.token', '/srv/releases/business-admin-site.conf']
if state_path.exists():
    state = json.loads(state_path.read_text())
    if state.get('purpose') != 'xyuno-isolated-test-v1' or state.get('publicIp') != ip:
        raise SystemExit('已有预部署配置不兼容；未更改 IP 或凭据。')
else:
    if any(Path(p).exists() for p in config_paths):
        raise SystemExit('已有配置但无本脚本状态记录；拒绝覆盖或接管。')
    found = subprocess.check_output(['runuser','-u','postgres','--','psql','-XAt','-v','ON_ERROR_STOP=1','-c',"SELECT rolname FROM pg_roles WHERE rolname IN ('xyuno_test_business','xyuno_test_platform') UNION ALL SELECT datname FROM pg_database WHERE datname IN ('xyuno_test_business','xyuno_test_platform')"], text=True).strip()
    if found: raise SystemExit('独立测试库/角色名称已存在但无状态记录，拒绝接管。')
    state = {'purpose':'xyuno-isolated-test-v1','publicIp':ip, 'businessPassword':secrets.token_hex(24),'platformPassword':secrets.token_hex(24),'rootToken':'mk-test-'+secrets.token_hex(32),'peerToken':secrets.token_hex(32)}
    with state_path.open('x') as f: json.dump(state, f, indent=2)
    os.chmod(state_path, 0o600)
def psql(sql):
    return subprocess.check_output(['runuser','-u','postgres','--','psql','-XAt','-v','ON_ERROR_STOP=1'], input=sql, text=True).strip()
for kind in ['business','platform']:
    name = 'xyuno_test_' + kind
    password = state[kind+'Password']
    if not psql(f"SELECT 1 FROM pg_roles WHERE rolname='{name}';"):
        psql(f"CREATE ROLE {name} LOGIN PASSWORD '{password}';")
    attributes = psql(f"SELECT rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR NOT rolcanlogin FROM pg_roles WHERE rolname='{name}';")
    if attributes != 'f': raise SystemExit('已有测试角色权限不兼容，未修改。')
    owner = psql(f"SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname='{name}';")
    if not owner: psql(f'CREATE DATABASE {name} OWNER {name};')
    elif owner != name: raise SystemExit('已有测试库 owner 不兼容，未修改。')
    env = dict(os.environ, PGPASSWORD=password)
    subprocess.run(['psql','-XAt','-h','127.0.0.1','-U',name,'-d',name,'-v','ON_ERROR_STOP=1','-c','SELECT 1'], env=env, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
gid = __import__('grp').getgrnam('xyuno').gr_gid
def write_once(path, text, mode=0o640, group=gid):
    p = Path(path)
    if p.exists():
        if p.is_symlink() or p.read_text() != text: raise SystemExit('已有配置不同，拒绝覆盖：'+path)
    else:
        with p.open('x') as f: f.write(text)
    os.chown(p, 0, group); os.chmod(p, mode)
write_once('/etc/xyuno/secrets/admin-peer.token', state['peerToken']+'\n')
write_once('/etc/xyuno/business-admin-server.env', f'''BUSINESS_ADMIN_DATABASE_URL="postgresql://xyuno_test_business:{state['businessPassword']}@127.0.0.1:5432/xyuno_test_business"
BUSINESS_ADMIN_SERVER_HOST=127.0.0.1
BUSINESS_ADMIN_SERVER_PORT=18087
WEBAPP2_MANAGEMENT_URL=http://127.0.0.1:18086
ADMIN_AUTH_ORIGIN=http://127.0.0.1:18086
ADMIN_CLIENT_ORIGIN=http://127.0.0.1:18089
ADMIN_SERVICE_TOKEN_FILE=/etc/xyuno/secrets/admin-peer.token
''')
config = {'postgres':{'host':'127.0.0.1','port':5432,'database':'xyuno_test_platform','user':'xyuno_test_platform','password':state['platformPassword']},'rootToken':state['rootToken'],'authTrustedProxies':['127.0.0.1'],'bootstrap':{'settings':{},'voices':[],'clientUrl':'','promptVariable':'','configuredSnCount':0},'secrets':[]}
write_once('/etc/xyuno/service-admin.json',json.dumps(config,indent=2)+'\n')
site = Path(template).read_text()
site = site.replace('listen 127.0.0.1:8087;', 'listen 0.0.0.0:8443 ssl;\n    ssl_certificate /etc/xyuno/tls/business-admin.crt;\n    ssl_certificate_key /etc/xyuno/tls/business-admin.key;')
site = site.replace('location / { return 404; }','location / {\n        root /srv/xyuno/business-admin;\n        try_files $uri $uri/ /index.html;\n    }')
site += f'\nserver {{\n    listen 0.0.0.0:8087;\n    server_name _;\n    return 302 https://{ip}:8443$request_uri;\n}}\n'
write_once('/srv/releases/business-admin-site.conf',site,0o644,0)
PY
key=/etc/xyuno/tls/business-admin.key
cert=/etc/xyuno/tls/business-admin.crt
if [[ ! -e "$key" && ! -e "$cert" ]]; then
  openssl req -x509 -newkey rsa:2048 -sha256 -nodes -days 365 -keyout "$key" -out "$cert" -subj "/CN=$public_ip" -addext "subjectAltName=IP:$public_ip" 2>/dev/null
  chmod 600 "$key"; chmod 644 "$cert"
elif [[ ! -f "$key" || ! -f "$cert" ]]; then
  fail '证书或私钥仅存在一份，未覆盖；请核实。'
fi
openssl x509 -in "$cert" -noout -checkip "$public_ip" >/dev/null || fail '已有证书 IP 不匹配。'
[[ "$(openssl pkey -in "$key" -pubout 2>/dev/null | sha256sum)" == "$(openssl x509 -in "$cert" -pubkey -noout | sha256sum)" ]] || fail '已有证书与私钥不匹配。'
runuser -u xyuno -- /usr/local/bin/bun --version
printf '基础设施已准备。凭据仅保存在 /etc/xyuno 私有文件；未输出。\n两个库为空或保留已有内容，未创建 platform schema/root、未启动认证/Business/Client。\n站点候选：/srv/releases/business-admin-site.conf（尚未启用）。发布后入口：https://%s:8443\n自签证书需要浏览器手动信任。继续步骤见 DEPLOY_BUSINESS_ADMIN_SERVER.md。\n' "$public_ip"
