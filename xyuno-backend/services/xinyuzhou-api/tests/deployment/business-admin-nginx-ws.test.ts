// 用真实 nginx 加载 scripts/deploy/business-admin-server/business-admin-server.nginx.conf.example（仅替换监听与上游端口），
// 验证工单事件 WebSocket 经 /admin/v1/ 与 /api/v1/ 两个入口都能完成升级握手（101），普通 HTTP 请求不带 Upgrade。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import WebSocket, { WebSocketServer } from 'ws';
import { freePort } from './helpers/nginx.ts';
const example = resolve(import.meta.dirname, '../../../../../scripts/deploy/business-admin-server/business-admin-server.nginx.conf.example');
interface Seen { url?: string; upgrade?: string; connection?: string }
async function businessAdminEdge() {
  const executable = process.env.XYUNO_TEST_NGINX;
  if (!executable) throw Error('XYUNO_TEST_NGINX must name an explicit real nginx binary');
  const seen: Seen[] = [];
  const business = http.createServer((req, res) => {
    seen.push({ url: req.url, upgrade: req.headers.upgrade, connection: req.headers.connection });
    res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}');
  });
  const sockets = new WebSocketServer({ server: business });
  sockets.on('connection', (socket, req) => {
    seen.push({ url: req.url, upgrade: req.headers.upgrade, connection: req.headers.connection });
    socket.on('message', raw => socket.send(JSON.stringify({ type: 'ready', echo: JSON.parse(raw.toString()) })));
  });
  business.listen(0, '127.0.0.1'); await once(business, 'listening');
  const businessPort = (business.address() as { port: number }).port;
  const port = await freePort(), authPort = await freePort();
  const directory = mkdtempSync(join(tmpdir(), 'xyuno-admin-ws-nginx-')); mkdirSync(join(directory, 'logs'));
  const conf = readFileSync(example, 'utf8')
    .replace('127.0.0.1:8087;', `127.0.0.1:${port};`)
    .replaceAll('127.0.0.1:18087', `127.0.0.1:${businessPort}`)
    .replaceAll('127.0.0.1:18086', `127.0.0.1:${authPort}`);
  writeFileSync(join(directory, 'admin.conf'), conf);
  const main = join(directory, 'nginx.conf');
  writeFileSync(main, `daemon off; master_process off; pid "${directory}/nginx.pid";
error_log "${directory}/logs/error.log" info;
events { worker_connections 64; }
http { access_log off; client_body_temp_path "${directory}/body"; proxy_temp_path "${directory}/proxy";
  fastcgi_temp_path "${directory}/fcgi"; uwsgi_temp_path "${directory}/uwsgi"; scgi_temp_path "${directory}/scgi";
  include "${directory}/admin.conf"; }`);
  execFileSync(executable, ['-t', '-p', directory, '-c', main], { encoding: 'utf8', stdio: 'pipe' });
  const child = spawn(executable, ['-p', directory, '-c', main], { stdio: ['ignore', 'pipe', 'pipe'] });
  for (let n = 0; ; n++) {
    try { await new Promise<void>((ok, fail) => http.get({ host: '127.0.0.1', port, path: '/' }, res => { res.resume(); res.on('end', ok); }).on('error', fail)); break; }
    catch (error) { if (n > 100 || child.exitCode !== null) throw error; await new Promise(r => setTimeout(r, 30)); }
  }
  const close = async () => {
    if (child.exitCode === null) { child.kill('SIGTERM'); await once(child, 'exit'); }
    sockets.close(); business.closeAllConnections(); await new Promise(r => business.close(r));
    rmSync(directory, { recursive: true, force: true });
  };
  return { port, seen, close };
}
async function handshake(url: string) {
  const socket = new WebSocket(url);
  const upgraded = new Promise<number>(resolveStatus => socket.on('upgrade', res => resolveStatus(res.statusCode!)));
  socket.on('error', () => {});
  const outcome = await Promise.race([upgraded, once(socket, 'unexpected-response').then(([, res]) => res.statusCode as number)]);
  return { socket, outcome };
}
test('工单事件 WebSocket 经 business-admin nginx 示例两个入口均升级成功（101）', async () => {
  const edge = await businessAdminEdge();
  try {
    for (const [path, upstream] of [
      ['/admin/v1/product/tickets/events/ws', '/admin/v1/product/tickets/events/ws'],
      ['/api/v1/product/tickets/events/ws?after_seq=3', '/admin/v1/product/tickets/events/ws?after_seq=3'],
    ] as const) {
      edge.seen.length = 0;
      const { socket, outcome } = await handshake(`ws://127.0.0.1:${edge.port}${path}`);
      assert.equal(outcome, 101, path);
      const reply = new Promise<any>(resolveFrame => socket.once('message', raw => resolveFrame(JSON.parse(raw.toString()))));
      socket.send(JSON.stringify({ type: 'auth', token: 'x'.repeat(8) }));
      assert.deepEqual(await reply, { type: 'ready', echo: { type: 'auth', token: 'x'.repeat(8) } });
      assert.equal(edge.seen.length, 1);
      assert.equal(edge.seen[0].url, upstream);
      assert.equal(edge.seen[0].upgrade?.toLowerCase(), 'websocket');
      assert.equal(edge.seen[0].connection?.toLowerCase(), 'upgrade');
      socket.close(); await once(socket, 'close');
    }
  } finally { await edge.close(); }
});
test('business-admin nginx 示例的普通 HTTP 请求不带 Upgrade，Connection 为 close', async () => {
  const edge = await businessAdminEdge();
  try {
    for (const path of ['/admin/v1/product/overview', '/api/v1/product/overview']) {
      edge.seen.length = 0;
      const status = await new Promise<number>((ok, fail) => http.get({ host: '127.0.0.1', port: edge.port, path }, res => { res.resume(); res.on('end', () => ok(res.statusCode!)); }).on('error', fail));
      assert.equal(status, 200, path);
      assert.equal(edge.seen.length, 1);
      assert.equal(edge.seen[0].upgrade, undefined);
      assert.equal(edge.seen[0].connection, 'close');
    }
  } finally { await edge.close(); }
});
