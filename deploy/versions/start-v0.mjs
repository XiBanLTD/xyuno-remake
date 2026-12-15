import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const root = fileURLToPath(new URL('../../', import.meta.url));
process.chdir(root);
const args = new Set(process.argv.slice(2));
const supported = ['--help', '--status', '--build', '--build-web', '--external-legacy'];
if ([...args].some(arg => !supported.includes(arg))) throw new Error('未知参数；运行 ./start-v0.sh --help');
if (args.has('--help')) {
  console.log(`用法：./start-v0.sh [--build | --build-web] [--external-legacy]
  本地现有隔离环境启动器：复用已初始化的 PostgreSQL、v0 镜像和凭据。
  --build-web       只重建 v0 前端镜像并更新 v0 镜像锁
  --build           重建 v0 orders、v0 前端及 relay（不构建 v1）
  --external-legacy  只连接已运行的 18084/19190，不自动启动本地旧服务
  --status          只读检查容器及完整 v0 链路，不启动或迁移
  --help            显示帮助
前置：Docker、Node；自动启动旧服务还需要 Python3、已安装的 remake/旧源码依赖，
.runtime/dev-admin/environment.json 对应的本地 PostgreSQL、旧仓 ../xyuno。
须先具备 xyuno-versions-db-postgres-1 和其原始 secrets；此入口不初始化空数据库，
不重建丢失的 secrets，不启动/停止 v1，不删除数据。失败后保留已启动服务与日志。
日志：docker compose -f deploy/versions/compose.v0.yaml logs --tail 100
旧服务日志：.runtime/business-v0-local/server.log
使用与缺配置处理：docs/V0_REMAKE_SHARED_FEATURES_20261130.md
首次准备参考：docs/DOCKER_V0_V1_LOCAL_ACCEPTANCE_20261129.md（历史双版本流程，
会初始化 v1；本脚本不会自动执行，已有数据/secrets 时不得当作重置步骤重跑）。`);
  process.exit(0);
}
const run = (command, argv, capture = false) => execFileSync(command, argv, {
  cwd: root, encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
});
const inspect = (kind, name) => {
  const result = spawnSync('docker', [kind, 'inspect', name], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`缺少 ${kind} ${name}；请核对 Docker 和既有本地环境。缺镜像可用 --build；缺数据库请看 ./start-v0.sh --help 的首次准备说明。`);
  return JSON.parse(result.stdout)[0];
};
const runtime = '.runtime/docker-versions';
const credential = '.runtime/business-v0-local/admin.token';
const lockFile = `${runtime}/compose.v0.locked.json`;
const compose = ['compose', '-f', 'deploy/versions/compose.v0.yaml'];
const pgName = 'xyuno-versions-db-postgres-1';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function request(url, token) {
  const response = await fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(3000) });
  if (!response.ok) throw new Error(`${new URL(url).pathname} 返回 HTTP ${response.status}`);
  return response.json();
}
async function legacyReady(token) {
  await request('http://127.0.0.1:18084/readyz');
  const body = await request('http://127.0.0.1:19190/api/bootstrap', token);
  if (!body.principal?.id || body.local_fixture) throw new Error('旧认证未返回真实管理身份');
}
async function listening(port) {
  return new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.setTimeout(1000);
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
    socket.once('timeout', () => { socket.destroy(); resolve(false); });
  });
}
function output() {
  console.log(`v0 入口：http://v0.localhost:22800
管理凭据文件：${root}${credential}
镜像锁：${root}${lockFile}
数据库凭据目录：${root}${runtime}/secrets/（沿用已有值）
旧服务：127.0.0.1:18084 / 19190；此为本地受限联调，不代表云端依赖可用。`);
}
async function main() {
  run('docker', ['info', '--format', '{{.ServerVersion}}'], true);
  const postgres = inspect('container', pgName);
  const pgLabels = postgres.Config.Labels;
  if (pgLabels['com.docker.compose.project'] !== 'xyuno-versions-db'
      || pgLabels['com.docker.compose.service'] !== 'postgres'
      || pgLabels['com.docker.compose.project.working_dir'] !== root.replace(/\/$/, '') + '/deploy/versions') {
    throw new Error('现有 PostgreSQL 来源目录/服务与当前工作区不符；拒绝操作。');
  }
  for (const name of ['pg_admin', 'v0_orders_run', 'v0_orders_migrate']) {
    if (!existsSync(`${runtime}/secrets/${name}`)) throw new Error(`缺少原始本地 secret 文件 ${name}；请恢复原文件，不能重新生成后连接已有库。`);
  }
  if (!existsSync(credential)) throw new Error(`缺少 ${credential}；先准备既有隔离旧服务环境，不能复制生产凭据。`);
  const token = readFileSync(credential, 'utf8').trim();
  if (!token) throw new Error('本地管理凭据文件为空；请恢复原始凭据。');
  const containerIds = run('docker', ['ps', '-aq', '--filter', 'label=com.docker.compose.project=xyuno-v0'], true).trim();
  const existing = containerIds ? JSON.parse(run('docker', ['container', 'inspect', ...containerIds.split(/\s+/)], true)) : [];
  for (const container of existing) {
    if (container.Config.Labels['com.docker.compose.project.working_dir'] !== root.replace(/\/$/, '') + '/deploy/versions') {
      throw new Error('既有 v0 容器来源目录与当前工作区不符；拒绝接管。');
    }
  }
  const [api, auth] = await Promise.all([listening(18084), listening(19190)]);
  if (!api && !auth && !args.has('--status') && !args.has('--external-legacy')) {
    for (const path of ['.runtime/dev-admin/environment.json', 'tools/business-v0-local/prepare-baseline.mjs', 'xyuno-backend/legacy-v0/6b2807d-workflows.patch', 'xyuno-backend/legacy-v0/workflows.sql']) {
      if (!existsSync(path)) throw new Error(`自动启动旧服务缺少 ${path}；请先配置隔离的本地旧服务依赖。`);
    }
    run('python3', ['tools/business-v0-local/launch.py']);
  } else if (!api || !auth) {
    throw new Error('旧服务 18084 / 19190 未同时运行；检查本地旧服务日志或外部依赖，不会以静态 /healthz 代替整体就绪。');
  }
  await legacyReady(token);
  if (!args.has('--status')) {
    if (args.has('--build')) {
      run('docker', ['build', '--platform', 'linux/amd64', '-f', 'xyuno-backend/deploy/containers/Dockerfile', '--build-arg', 'SERVICE=business-admin-server', '-t', 'xyuno-business-admin-server:versions-base', 'xyuno-backend']);
      run('docker', ['build', '--platform', 'linux/amd64', '-f', 'deploy/versions/runtime/Dockerfile', '--build-arg', 'SERVICE=business-admin-server', '--build-arg', 'RELEASE_VERSION=v0', '-t', 'xyuno-v0-orders:local', '.']);
      run('docker', ['build', '-f', 'deploy/versions/relay/Dockerfile', '-t', 'xyuno-local-relay:local', '.']);
    }
    if (args.has('--build') || args.has('--build-web')) {
      run('docker', ['build', '--platform', 'linux/amd64', '-f', 'deploy/versions/web/Dockerfile', '--build-arg', 'RELEASE_VERSION=v0', '--build-arg', 'RELEASE_TARGET_ID=v0-local-docker', '-t', 'xyuno-v0-web:local', '.']);
    }
    const images = { web: 'xyuno-v0-web:local', orders: 'xyuno-v0-orders:local', migrate: 'xyuno-v0-orders:local', 'legacy-api': 'xyuno-local-relay:local', 'legacy-control': 'xyuno-local-relay:local' };
    const locked = existsSync(lockFile) ? JSON.parse(readFileSync(lockFile, 'utf8')) : { services: {} };
    for (const [service, image] of Object.entries(images)) {
      const rebuild = args.has('--build') || (args.has('--build-web') && service === 'web');
      const selected = !rebuild && locked.services[service]?.image || image;
      locked.services[service] = { image: inspect('image', selected).Id };
    }
    writeFileSync(lockFile, JSON.stringify(locked, null, 2) + '\n');
    if (!postgres.State.Running) run('docker', ['start', pgName]);
    let ready = false;
    for (let attempt = 0; attempt < 60; attempt++) {
      if (spawnSync('docker', ['exec', pgName, 'pg_isready', '-U', 'xyuno_local_admin', '-d', 'postgres'], { stdio: 'ignore' }).status === 0) { ready = true; break; }
      await wait(1000);
    }
    if (!ready) throw new Error('既有 PostgreSQL 未就绪；检查容器日志，未执行 v0 迁移。');
    compose.push('-f', lockFile);
    run('docker', [...compose, 'run', '--rm', '--no-deps', 'migrate']);
    run('docker', [...compose, 'up', '-d', '--no-build', 'legacy-api', 'legacy-control', 'orders', 'web']);
  } else {
    run('docker', [...compose, 'ps']);
  }
  let failure;
  for (let attempt = 0; attempt < (args.has('--status') ? 1 : 30); attempt++) {
    try {
      const base = 'http://127.0.0.1:22800/business-targets/v0';
      const bootstrap = await request(base + '/auth/bootstrap', token);
      if (!bootstrap.principal?.id || bootstrap.local_fixture) throw new Error('Web 旧认证代理未就绪');
      await request(base + '/product/session', token);
      await request(base + '/product/reviewers', token);
      console.log('v0 已就绪：旧 API、真实旧认证、Web 代理及独立 orders 数据库链路检查通过。');
      output();
      return;
    } catch (error) { failure = error; await wait(1000); }
  }
  throw new Error(`v0 整体链路未就绪：${failure.message}。检查 compose 日志和旧 server.log。`);
}
main().catch(error => { console.error(`启动失败：${error.message}`); process.exitCode = 1; });
