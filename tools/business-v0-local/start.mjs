import { legacyDependencyParent } from './legacy-dependencies.mjs';
import { localEmailAuthConfig } from './email-auth.mjs';
import { isLegacyReadPath } from '../../xyuno-business-admin/src/live/compat/v0/legacy-routes.ts';
import { prepareWorkflowBaseline } from './prepare-baseline.mjs';
// Local integration harness: executes the fixed exported legacy commit.
// Management uses the unchanged legacy Python Console/Handler, with isolated SQLite state.
import { registerHooks, createRequire } from 'node:module';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { localAssetStorage } from '../../xyuno-backend/services/xinyuzhou-api/backend/assets/local-storage.mjs';
import { fileURLToPath } from 'node:url';
import { supportSockets } from '../../xyuno-backend/services/xinyuzhou-api/src/api/product/support-socket.ts';
const root = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '');
const legacy = prepareWorkflowBaseline();
const runtime = `${root}/.runtime/business-v0-local`;
// Reject an existing listener before starting Python, migrations or workers.
for (const port of [18084, 19190]) {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', () => probe.close(resolve));
  });
}
const dependencies = createRequire(`${root}/xyuno-backend/services/xinyuzhou-api/package.json`);
const contractPackage = `${legacy}/packages/xinyuzhou-contracts`;
const contractExports = JSON.parse(readFileSync(`${contractPackage}/package.json`, 'utf8')).exports;
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === '@xinyuzhou/contracts' || specifier.startsWith('@xinyuzhou/contracts/')) {
    const key = specifier === '@xinyuzhou/contracts' ? '.' : `.${specifier.slice('@xinyuzhou/contracts'.length)}`;
    if (!contractExports[key]) throw new Error('Unknown legacy contract export');
    return { url: pathToFileURL(`${contractPackage}/${contractExports[key]}`).href, shortCircuit: true };
  }
  if (context.parentURL?.startsWith(pathToFileURL(`${legacy}/`).href) && !specifier.startsWith('.') && !specifier.startsWith('/') && !specifier.startsWith('node:')) {
    return nextResolve(specifier, { ...context, parentURL: legacyDependencyParent(legacy, context.parentURL) });
  }
  return nextResolve(specifier, context);
} });
const { default: pg } = await import(pathToFileURL(dependencies.resolve('pg')).href);
const local = JSON.parse(readFileSync(`${root}/.runtime/dev-admin/environment.json`, 'utf8'));
const postgres = new URL(local.WEBAPP2_DATABASE_URL);
if (postgres.hostname !== 'localhost' || !postgres.searchParams.get('host')?.startsWith('/private/tmp/xyuno-admin-pg-')) throw new Error('Expected verified isolated local PostgreSQL socket');
const metadataFile = `${runtime}/baseline-metadata.json`;
let metadata;
if (existsSync(metadataFile)) metadata = JSON.parse(readFileSync(metadataFile, 'utf8'));
else {
  metadata = { database: `xyuno_v0_readonly_${randomBytes(6).toString('hex')}`, api: 'http://127.0.0.1:18084', auth: 'http://127.0.0.1:19190', controlPlane: 'legacy-python', legacySource: `${legacy}/services/xinyuzhou-api/server.mjs` };
  const admin = new pg.Client({ connectionString: postgres.href });
  await admin.connect();
  try { await admin.query(`CREATE DATABASE "${metadata.database}"`); } finally { await admin.end(); }
  writeFileSync(metadataFile, JSON.stringify(metadata, null, 2) + '\n', { mode: 0o600 });
}
metadata.legacySource = `${legacy}/services/xinyuzhou-api/server.mjs`;
metadata.registration = { appId: 'pa_local_v0_registration', schema: 'webapp2', implementation: 'fixed legacy EmailAuth', mailDelivery: 'disabled', externalProvisioning: 'disabled' };
metadata.baselineCommit = '6b2807d962d1d7534dc5ed73b796aa715ab4e661';
if (metadata.api !== 'http://127.0.0.1:18084' || metadata.auth !== 'http://127.0.0.1:19190') throw new Error('Expected fixed loopback-only v0 targets');
if (!/^xyuno_v0_readonly_[0-9a-f]{12}$/.test(metadata.database)) throw new Error('Invalid isolated database identity');
writeFileSync(metadataFile, JSON.stringify(metadata, null, 2) + '\n', { mode: 0o600 });
postgres.pathname = `/${metadata.database}`;
const tokenFile = `${runtime}/admin.token`;
const credentialFile = `${runtime}/service.token`;
for (const file of [tokenFile, credentialFile]) if (!existsSync(file)) writeFileSync(file, `${file === tokenFile ? 'mk-local-v0-' : ''}${randomBytes(32).toString('hex')}\n`, { mode: 0o600 });
const token = readFileSync(tokenFile, 'utf8').trim();
const send = (res, status, payload) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(payload)); };
const control = spawn('python3', [`${root}/tools/business-v0-local/legacy-control-plane.py`], { cwd: root, env: { PATH: process.env.PATH, PYTHONDONTWRITEBYTECODE: '1' }, stdio: ['ignore', 'inherit', 'inherit'] });
let controlExited = false;
control.once('exit', () => { controlExited = true; });
process.once('exit', () => control.kill('SIGTERM'));
let ready = false;
for (let attempt = 0; attempt < 80; attempt++) {
  if (controlExited) throw new Error('Legacy Python control plane exited during startup');
  try {
    const response = await fetch(metadata.auth + '/api/bootstrap', { headers: { Authorization: `Bearer ${token}` } });
    const body = await response.json();
    if (response.ok && body.principal?.id === 'root' && !body.local_fixture) { ready = true; break; }
  } catch { /* Connection is not ready yet. Startup deadline below remains bounded. */ }
  await new Promise(resolve => setTimeout(resolve, 100));
}
if (!ready) throw new Error('Legacy Python control plane did not become ready');
metadata.controlPlane = 'legacy-python';
metadata.controlPlaneSource = `${legacy}/apps/webui/server.py`;
writeFileSync(metadataFile, JSON.stringify(metadata, null, 2) + '\n', { mode: 0o600 });
// No outbound gateway, payment, messaging, media, or model traffic is accepted.
const userHttp = process.env.SUPPORT_USER_HTTP === '1';
// Explicit contract double, never an authentication authority. Only test-created
// synthetic SKs in a private local fixture can resolve; all others are rejected.
const identityFixtures = `${runtime}/support-identity-fixtures.json`;
const actualFetch = globalThis.fetch;
globalThis.fetch = (input, options) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (userHttp && url.href === 'http://127.0.0.1:19998/gateway/v1/identity') {
    const authorization = new Headers(options?.headers).get('authorization') || '';
    const key = authorization.replace(/^Bearer /, '');
    const rows = existsSync(identityFixtures) ? JSON.parse(readFileSync(identityFixtures, 'utf8')) : {};
    const row = key.startsWith('sk-local-support-') ? rows[key] : undefined;
    const subject = row?.subject;
    const valid = /^sk-local-support-[a-f0-9]{64}$/.test(key) && row && !row.revoked && Number(row.expires_at) > Date.now()
      && /^support_http_[a-f0-9]+$/.test(subject?.tenant_id || '')
      && /^support_user_[a-f0-9]+$/.test(subject?.user_id || '')
      && /^support_token_[a-f0-9]+$/.test(subject?.token_id || '') && subject.application_id === ''
      && JSON.stringify(subject.scopes) === JSON.stringify(['history:read','history:write']);
    return Promise.resolve(Response.json(valid ? row.subject : {error:{code:'authorization_failed'}}, {status:valid ? 200 : 401}));
  }
  if (url.origin !== metadata.auth || url.pathname !== '/api/bootstrap') throw new Error('External requests disabled in legacy integration harness');
  return actualFetch(input, options);
};
const { createXinyuzhouServer } = await import(`${legacy}/services/xinyuzhou-api/server.mjs`);
const assets = localAssetStorage({directory:`${runtime}/private-assets`, origin:metadata.api, secret:readFileSync(credentialFile,'utf8').trim()});
const server = createXinyuzhouServer({ schema: 'webapp2', assetStorage: assets, config: { postgres: postgres.href, upstream: 'http://127.0.0.1:19998', management: metadata.auth, credentialFile, legacyMode: 'none', emailAuth: localEmailAuthConfig({ origin: metadata.api, management: metadata.auth }) } });
// Initialize the fixed schema before applying the separately versioned compatibility SQL.
await server.business.ready;
const migration = new pg.Client({ connectionString: postgres.href });
await migration.connect();
try {
  await migration.query('SET search_path TO webapp2, public');
  await migration.query(readFileSync(`${root}/xyuno-backend/legacy-v0/workflows.sql`, 'utf8'));
} finally { await migration.end(); }
const support = supportSockets(async (token, after) => {
  const request = { method: 'GET', headers: { authorization: `Bearer ${token}` } };
  const sessionUrl = new URL('/admin/v1/product/session', metadata.api);
  const actor = await server.business.route(request, sessionUrl, {});
  const eventUrl = new URL('/admin/v1/product/tickets/events', metadata.api);
  if (after !== null) eventUrl.searchParams.set('after_seq', String(after));
  const page = await server.business.route(request, eventUrl, {});
  const fresh = await server.business.route(request, sessionUrl, {});
  if (JSON.stringify(fresh) !== JSON.stringify(actor)) throw Object.assign(new Error('Permission scope changed'), { status: 403 });
  return { ...page, actor_id: actor.id };
}, 0);
const handler = server.listeners('request')[0];
server.removeAllListeners('request');
server.on('request', async (req, res) => {
  try { if (await assets.serve(req,res)) return; } catch { return send(res,503,{error:{code:'local_asset_read_failed'}}); }
  const url = new URL(req.url, metadata.api);
  const path = url.pathname;
  const legacyRead = req.method === 'GET' && path.startsWith('/admin/v1/') && (isLegacyReadPath((req.url || '').slice('/admin/v1/'.length)) || path === '/admin/v1/product/reviewers'
    || /^\/admin\/v1\/product\/(?:creators|reports|reviews)\/[A-Za-z0-9_-]+\/receipt$/.test(path));

  const userRoute = userHttp && (
    ((path === '/api/v1/support/tickets' && ['GET','POST'].includes(req.method)) ||
      (/^\/api\/v1\/support\/tickets\/[\w-]+$/.test(path) && ['GET','PATCH'].includes(req.method)) ||
      (/^\/api\/v1\/support\/tickets\/[\w-]+\/messages$/.test(path) && req.method === 'POST')) ||
    (path === '/api/v1/assets' && req.method === 'POST') ||
    (/^\/api\/v1\/assets\/[\w-]+(?:\/content)?$/.test(path) && req.method === 'GET') ||
    (/^\/api\/v1\/social\/(events|inbox)$/.test(path) && req.method === 'GET'));
  if (req.method === 'GET' && !legacyRead && !userRoute && !['/healthz', '/readyz'].includes(path)) return send(res, 403, { error: { code: 'legacy_target_route_unavailable' } });
  if (req.method !== 'GET' && url.search) return send(res, 403, { error: { code: 'legacy_target_query_write_forbidden' } });
  const accountWrite = (req.method === 'POST' && path === '/admin/v1/product/accounts/batch-suspend') || req.method === 'PATCH' && /^\/admin\/v1\/product\/accounts\/[A-Za-z0-9_-]+$/.test(path) && !['create', 'batch-suspend', 'export'].includes(path.split('/').at(-1));
  const reportWrite = req.method === 'POST' && /^\/admin\/v1\/product\/reports\/[A-Za-z0-9_-]+\/resolve$/.test(path);
  const creatorWrite = req.method === 'POST' && /^\/admin\/v1\/product\/creators\/[A-Za-z0-9_-]+\/decision$/.test(path);
  // Internal work-order peer executes decisions and reads receipts directly on this loopback upstream.
  // Browser entry proxies block direct review decisions; keep this route for authoritative execution.
  const reviewWrite = req.method === 'POST' && /^\/admin\/v1\/product\/reviews\/[A-Za-z0-9_-]+\/decision$/.test(path);
  const supportWrite = req.method === 'POST' && /^\/admin\/v1\/product\/tickets\/[A-Za-z0-9_-]+\/messages$/.test(path);
  const baselineOperationWrite = !url.search && ((req.method === 'POST' && /^\/admin\/v1\/product\/(?:catalog|activities|registration-invites|cdk|prices|invite-policy|dashboard\/push-weights)$/.test(path))
    || (['PATCH', 'DELETE'].includes(req.method) && /^\/admin\/v1\/product\/registration-invites\/[A-Za-z0-9_-]+$/.test(path)));
  const operationWrite = (req.method === 'PATCH' && /^\/admin\/v1\/product\/(catalog|activities)\/[A-Za-z0-9_-]+$/.test(path))
    || (req.method === 'POST' && (/^\/admin\/v1\/product\/(participations|withdrawals)\/[A-Za-z0-9_-]+\/decision$/.test(path)
      || /^\/admin\/v1\/product\/publications\/[A-Za-z0-9_-]+\/takedown$/.test(path)
      || /^\/admin\/v1\/product\/earnings\/[A-Za-z0-9_-]+\/settle$/.test(path)));
  if (req.method !== 'GET' && !baselineOperationWrite && !operationWrite && !userRoute && !supportWrite && !accountWrite && !reviewWrite && !creatorWrite && !reportWrite) return send(res, 405, { error: { code: 'legacy_target_write_unavailable', message: '本地目标仅开放已授权的账号、审核、举报与客服操作。' } });
  // Dashboard tenant audit and ticket read markers are authorized by the legacy handler.
  if (!(userRoute || path.startsWith('/admin/v1/') || ['/healthz', '/readyz'].includes(path))) return send(res, 404, { error: { code: 'legacy_target_route_unavailable' } });
  return handler(req, res);
});
server.removeAllListeners('upgrade');
server.on('upgrade', (req, socket, head) => {
  if(userHttp && new URL(req.url,metadata.api).pathname==='/api/v1/social/ws')return server.business.upgradeSocial(req,socket,head);
  if(new URL(req.url,metadata.api).pathname==='/admin/v1/product/tickets/events/ws')return support.upgrade(req,socket,head);
  socket.end('HTTP/1.1 405 Method Not Allowed\r\nConnection: close\r\n\r\n');
});
await new Promise(resolve => server.listen(18084, '127.0.0.1', resolve));
writeFileSync(`${runtime}/server.pid`, `${process.pid}\n`);
console.log(JSON.stringify({ ...metadata, userHttp, identityBoundary: userHttp ? 'local contract double; not real gateway' : 'disabled', allowedWrites: ['PATCH /admin/v1/product/catalog/:id', 'PATCH /admin/v1/product/activities/:id', 'POST /admin/v1/product/participations/:id/decision', 'POST /admin/v1/product/withdrawals/:id/decision', 'POST /admin/v1/product/earnings/:id/settle', 'POST /admin/v1/product/publications/:id/takedown', 'POST /admin/v1/product/accounts/batch-suspend', 'PATCH /admin/v1/product/accounts/:id', 'POST /admin/v1/product/reviews/:id/decision', 'POST /admin/v1/product/tickets/:id/messages'], credentialFile: tokenFile, dependencies: 'fixed legacy package-lock installation; fixed legacy contract sources' }));
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { support.close(); control.kill('SIGTERM'); server.close(); });
control.once('exit', () => { support.close(); server.close(); });
