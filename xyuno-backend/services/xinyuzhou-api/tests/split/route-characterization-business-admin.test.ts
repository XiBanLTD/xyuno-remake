import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createBusinessAdmin} from '../../src/runtime/business-admin.js';
import {createHttpApp} from '../../src/api/http-app.js';
import {BusinessError} from '../../src/api/errors.js';
import {Database} from '../../src/data/database.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {listen, send, jsonHeaders, adminCode, assertJsonFailureHeaders, assertFraming} from './helpers/route-characterization.js';

/**
 * Characterization of the Business Admin entry: `createBusinessAdmin(...).route` (readiness gate, prompt integration, operator ingress,
 * the local-versus-forwarded path table) behind `createHttpApp(..., 'business-admin')`.
 * The management service and the Client peer are local stubs; the peer log shows what is forwarded and how.
 * The database is a disposable local one with the case schema; no assertion depends on its contents.
 */
type Forwarded = {method: string; path: string; search: string; authorization?: string; actor?: Record<string, unknown>; key?: string; parent?: string; body: string};
const tokens: Record<string, Record<string, unknown>> = {
 'Bearer root-operator': {id: 'root', role: 'superadmin'},
 'Bearer dealer-operator': {id: 'dealer', role: 'dealer', tenant_id: 'tenant-d'},
 'Bearer plain-dealer-b': {id: 'dealer-b', role: 'dealer', tenant_id: 'tenant-b'},
};
const forwarded: Forwarded[] = [];
let peerReply: (request: Forwarded) => {status: number; headers?: Record<string, string>; body?: unknown} = () => ({status: 200});
let managementCalls: string[] = [];

const resources: (() => Promise<void>)[] = [];
let port = 0, bare = 0, down = 0;
const base = '/admin/v1/product';

before(async () => {
 const management = await listen(http.createServer((req, res) => {
  managementCalls.push(req.method + ' ' + req.url!.split('?')[0]);
  res.setHeader('Content-Type', 'application/json');
  const principal = tokens[String(req.headers.authorization)];
  if (!principal) { res.statusCode = 401; res.end('{}'); return; }
  if (req.url!.startsWith('/api/bootstrap')) res.end(JSON.stringify({principal}));
  else res.end(JSON.stringify({applications: [{id: 'app-1', dealer_id: 'tenant-d', disabled: 0}]}));
 }));
 resources.push(management.close);
 const peer = await listen(http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', chunk => chunks.push(chunk));
  req.on('end', () => {
   const url = new URL(req.url!, 'http://peer');
   const actor = req.headers['x-review-actor'] ? JSON.parse(Buffer.from(String(req.headers['x-review-actor']), 'base64url').toString()) : undefined;
   const record: Forwarded = {method: req.method!, path: url.pathname, search: url.search, authorization: req.headers.authorization, actor,
    key: req.headers['idempotency-key'] as string | undefined, parent: req.headers['x-parent-request-id'] as string | undefined, body: Buffer.concat(chunks).toString()};
   forwarded.push(record);
   const reply = peerReply(record);
   res.writeHead(reply.status, {'Content-Type': 'application/json', ...reply.headers});
   if (req.method !== 'HEAD') res.end(JSON.stringify(reply.body ?? (reply.status < 400 ? {code: 'ok', data: {peer: record.path}, message: '成功'} : {code: 'peer_failure', data: null, message: '对端失败'})));
   else res.end();
  });
 }));
 resources.push(peer.close);

 const fixture = await localCaseDatabase();
 resources.push(() => fixture.close());
 const prepare = new Database(fixture.config);
 await migrateCaseSchema(prepare);
 await prepare.close();
 const identify = (error: unknown) => error instanceof BusinessError ? {status: error.status, code: error.code, message: error.message, details: error.extra || error.details} : undefined;
 const serve = async (runtime: ReturnType<typeof createBusinessAdmin>) => {
  resources.push(runtime.close);
  const server = await listen(http.createServer(createHttpApp(runtime, identify, 'business-admin')));
  resources.push(server.close);
  return server.port;
 };
 port = await serve(createBusinessAdmin(fixture.config, management.origin, {origin: peer.origin, token: 'peer-token-peer-token-peer-token-12'}, 'app-1'));
 bare = await serve(createBusinessAdmin(fixture.config, management.origin, undefined, undefined));
 // An unreachable database: the runtime never becomes ready.
 down = await serve(createBusinessAdmin({host: '127.0.0.1', port: 1, database: 'missing', connectionTimeoutMillis: 300}, management.origin, undefined, undefined));
});
after(async () => { for (const close of resources.reverse()) await close().catch(() => {}); });

const root = {Authorization: 'Bearer root-operator'};
const dealer = {Authorization: 'Bearer dealer-operator'};
const key = {'Idempotency-Key': 'key-12345678'};

type Row = {title: string; at?: number; method: string; target: string; headers?: Record<string, string>; body?: string; status: number; code?: string; peer?: string[]};
async function check(row: Row) {
 forwarded.length = 0;
 const observed = await send(row.at ?? port, row.method, row.target, {headers: row.headers, body: row.body});
 const label = row.title + ' [' + row.method + ' ' + row.target + ']';
 assert.equal(observed.status, row.status, label + ' status; body=' + observed.text);
 if (row.code !== undefined) assert.equal(adminCode(observed), row.code, label + ' code');
 if (row.peer !== undefined) assert.deepEqual(forwarded.map(f => f.method + ' ' + f.path + f.search), row.peer, label + ' forwarded');
 return observed;
}
const internal = '/internal/v1/business-admin/product';
const write = (extra: Record<string, string> = {}) => ({headers: {...root, ...jsonHeaders, ...extra}, body: '{}'});

test('unowned admin paths 404 in the transport layer, before readiness and authentication; the envelope is {code,data,message}', async () => {
 for (const target of ['/admin/v1/providers', '/admin/v1/models', '/admin/v1', '/Admin/v1/product/overview', '/admin/v1//product/overview', '/admin/V1/product/overview',
  '/admin/v1/Capabilities', '/admin/v1/capabilitiesx', '/admin/v1/tasks-x', '/api/v1/me', '/v1/models', '/internal/v1/business-admin/product/overview', '/integrations/v1/Prompts/p1/versions/1', '/integrations/v1', '/']) {
  for (const at of [port, bare, down]) {
   const observed = await check({title: 'unowned', at, method: 'GET', target, headers: root, status: 404, code: 'not_found', peer: []});
   assert.equal(observed.json.message, '业务接口不存在。');
   assertJsonFailureHeaders(observed);
   assertFraming(observed);
  }
 }
 // The ownership prefix `/admin/v1/product` has no segment boundary, and capabilities/tasks/actions need one.
 await check({title: 'no boundary after product', method: 'GET', target: '/admin/v1/productivity', headers: root, status: 200, peer: ['/internal/v1/business-admin/productivity'].map(path => 'GET ' + path)});
 await check({title: 'capabilities boundary', method: 'GET', target: '/admin/v1/capabilities/x', headers: root, status: 200, peer: ['GET /internal/v1/business-admin/capabilities/x']});
});

test('readiness gate: an unavailable database answers 503 for owned paths before authentication, but not for unowned paths or probes', async () => {
 const first = await check({title: 'no credential', at: down, method: 'GET', target: base + '/overview', status: 503, code: 'database_unavailable'});
 assertJsonFailureHeaders(first);
 await check({title: 'valid credential', at: down, method: 'GET', target: base + '/overview', headers: root, status: 503, code: 'database_unavailable'});
 await check({title: 'session short-circuit is behind the gate', at: down, method: 'GET', target: base + '/session', headers: root, status: 503, code: 'database_unavailable'});
 await check({title: 'prompt integration is behind the gate', at: down, method: 'GET', target: '/integrations/v1/prompts/p1/versions/1', status: 503, code: 'database_unavailable'});
 // A body that fails to parse is rejected before the gate.
 await check({title: 'invalid JSON precedes the gate', at: down, method: 'POST', target: base + '/overview', headers: {...root, ...jsonHeaders}, body: '{', status: 400, code: 'invalid_json'});
 await check({title: 'content type precedes the gate', at: down, method: 'POST', target: base + '/overview', headers: root, body: '{}', status: 415, code: 'invalid_content_type'});
 assert.equal((await send(down, 'GET', '/healthz')).status, 200);
 assert.equal((await send(down, 'GET', '/readyz')).status, 503);
 assert.equal((await send(port, 'GET', '/readyz')).status, 200);
 assert.equal((await send(down, 'HEAD', '/readyz')).status, 404);
 assert.deepEqual(forwarded, []);
});

test('operator ingress: authentication, session short-circuit and the checks that follow it, in order', async () => {
 const unauthenticated = await check({title: 'no credential', method: 'GET', target: base + '/overview', status: 401, code: 'unauthorized'});
 assertJsonFailureHeaders(unauthenticated);
 assertFraming(unauthenticated);
 assert.equal(unauthenticated.headers.allow, undefined);
 // A rejected token is reported by the management check with its own code.
 await check({title: 'unknown token', method: 'GET', target: base + '/overview', headers: {Authorization: 'Bearer nobody-nobody'}, status: 401, code: 'permission_denied', peer: []});
 await check({title: 'malformed credential', method: 'GET', target: base + '/overview', headers: {Authorization: 'Basic abcdefghijk'}, status: 401, code: 'unauthorized', peer: []});
 await check({title: 'too short', method: 'GET', target: base + '/overview', headers: {Authorization: 'Bearer short'}, status: 401, code: 'unauthorized', peer: []});
 // Authentication comes first for every later check.
 await check({title: 'prompt origin check needs a credential first', method: 'POST', target: base + '/prompts', headers: {...jsonHeaders, Origin: 'http://evil.test'}, body: '{}', status: 401, code: 'unauthorized'});
 await check({title: 'credit grant permission needs a credential first', method: 'POST', target: base + '/accounts/a1/credit-grants', headers: {...jsonHeaders, Origin: 'http://evil.test'}, body: '{}', status: 401, code: 'unauthorized'});
 await check({title: 'invite check needs a credential first', at: bare, method: 'GET', target: base + '/registration-invites', status: 401, code: 'unauthorized'});

 // The session read answers locally, for GET on the exact path only.
 const session = await check({title: 'session', method: 'GET', target: base + '/session', headers: root, status: 200, peer: []});
 assert.deepEqual(session.json, {code: 'ok', data: {principal: {id: 'root', role: 'superadmin', tenant_id: null}}, message: '成功'});
 await check({title: 'session with a query string', method: 'GET', target: base + '/session?x=1', headers: root, status: 200, peer: []});
 await check({title: 'session trailing slash is forwarded', method: 'GET', target: base + '/session/', headers: root, status: 200, peer: ['GET ' + internal + '/session/']});
 await check({title: 'session case is forwarded', method: 'GET', target: base + '/Session', headers: root, status: 200, peer: ['GET ' + internal + '/Session']});
 await check({title: 'session HEAD is forwarded', method: 'HEAD', target: base + '/session', headers: root, status: 200, peer: ['HEAD ' + internal + '/session']});
 await check({title: 'session POST is forwarded', method: 'POST', target: base + '/session', ...write(), status: 200, peer: ['POST ' + internal + '/session']});

 // Prompt writes: the same-origin check applies to every method except GET, on the exact lower-case prefix only.
 const evil = {Origin: 'http://evil.test'};
 for (const method of ['POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS']) {
  const observed = await check({title: 'cross-site prompt write', method, target: base + '/prompts/p1', ...write(evil), status: 403, code: 'origin_not_allowed', peer: []});
  assert.equal(observed.json.message, '拒绝跨站提示词管理请求。');
 }
 await check({title: 'sec-fetch-site cross-site', method: 'POST', target: base + '/prompts', ...write({'Sec-Fetch-Site': 'cross-site'}), status: 403, code: 'origin_not_allowed'});
 await check({title: 'prompt read ignores origin', method: 'GET', target: base + '/prompts', headers: {...root, ...evil}, status: 200, peer: []});
 await check({title: 'same-origin write passes the check', method: 'POST', target: base + '/prompts', ...write({Origin: 'http://127.0.0.1:' + port, Host: '127.0.0.1:' + port, 'Sec-Fetch-Site': 'same-origin'}), status: 400, code: 'invalid', peer: []});
 await check({title: 'a request without Origin passes the check', method: 'POST', target: base + '/prompts', ...write(), status: 400, code: 'invalid', peer: []});
 await check({title: 'prefix case skips the check and is forwarded', method: 'POST', target: base + '/Prompts', ...write(evil), status: 200, peer: ['POST ' + internal + '/Prompts']});
 await check({title: 'prefix is not a segment', method: 'POST', target: base + '/promptsx', ...write(evil), status: 200, peer: ['POST ' + internal + '/promptsx']});

 // Credit grants: operator permission first, then the origin check for POST only.
 const grants = base + '/accounts/a1/credit-grants';
 for (const target of [grants, grants + '/', grants + '/op1', grants + '/op1/']) {
  await check({title: 'dealer without the permission', method: 'GET', target, headers: dealer, status: 403, code: 'permission_denied', peer: []});
  await check({title: 'dealer POST: permission before origin', method: 'POST', target, ...{headers: {...dealer, ...jsonHeaders, ...evil}, body: '{}'}, status: 403, code: 'permission_denied', peer: []});
 }
 await check({title: 'root POST cross-site', method: 'POST', target: grants, ...write(evil), status: 403, code: 'origin_not_allowed', peer: []});
 await check({title: 'root GET ignores origin', method: 'GET', target: grants + '/op1', headers: {...root, ...evil}, status: 400, code: 'invalid_operation_id', peer: []});
 await check({title: 'root PATCH is not origin-checked, it is a wrong method', method: 'PATCH', target: grants, ...write(evil), status: 405, code: 'method_not_allowed', peer: []});
 await check({title: 'case skips both checks', method: 'POST', target: base + '/accounts/a1/Credit-Grants', headers: {...dealer, ...jsonHeaders, ...evil}, body: '{}', status: 200, peer: ['POST ' + internal + '/accounts/a1/Credit-Grants']});
 await check({title: 'extra segment skips both checks', method: 'POST', target: grants + '/a/b', headers: {...dealer, ...jsonHeaders, ...evil}, body: '{}', status: 200, peer: ['POST ' + internal + '/accounts/a1/credit-grants/a/b']});
});

test('registration invites: application id, then access, are resolved in the ingress and sent in the delegated principal for invite paths only', async () => {
 const invites = base + '/registration-invites';
 // Not configured: 422 after authentication, nothing forwarded.
 await check({title: 'no application configured', at: bare, method: 'GET', target: invites, headers: root, status: 422, code: 'registration_invites_disabled', peer: []});
 await check({title: 'no application configured, sub path', at: bare, method: 'DELETE', target: invites + '/12', ...write(), status: 422, code: 'registration_invites_disabled'});
 await check({title: 'dealer that does not own the application', method: 'GET', target: invites, headers: {Authorization: 'Bearer plain-dealer-b'}, status: 403, code: 'permission_denied', peer: []});
 // Allowed: forwarded, with the application id in the principal.
 for (const target of [invites, invites + '/', invites + '/12', invites + '/12/']) {
  await check({title: 'root', method: 'GET', target, headers: root, status: 200, peer: ['GET ' + internal + target.slice(base.length)]});
  assert.equal(forwarded[0].actor?.registration_app_id, 'app-1');
 }
 await check({title: 'owning dealer', method: 'POST', target: invites, ...{headers: {...dealer, ...jsonHeaders}, body: '{}'}, status: 200});
 assert.equal(forwarded[0].actor?.registration_app_id, 'app-1');
 assert.equal(forwarded[0].actor?.role, 'dealer');
 // Other paths never carry it.
 await check({title: 'other path', method: 'GET', target: base + '/overview', headers: dealer, status: 200});
 assert.equal(forwarded[0].actor?.registration_app_id, undefined);
 // The prefix has a segment boundary and a case: near misses are plain forwarded paths without the checks.
 for (const target of [invites + 'x', base + '/Registration-Invites', base + '//registration-invites']) {
  const bareResult = await check({title: 'near miss on an unconfigured runtime', at: bare, method: 'GET', target, headers: root, status: 503, code: 'admin_service_unavailable', peer: []});
  assert.equal(bareResult.json.message, '运营服务尚未配置。');
 }
});

test('forwarding to the Client: delegated principal, reviews mapped to their own prefix, bodies and keys, and every method is passed through', async () => {
 await check({title: 'plain read', method: 'GET', target: base + '/overview?a=1&b=2', headers: root, status: 200, peer: ['GET ' + internal + '/overview?a=1&b=2']});
 const first = forwarded[0];
 assert.equal(first.authorization, 'Bearer peer-token-peer-token-peer-token-12');
 assert.deepEqual(first.actor, {id: 'root', role: 'superadmin', tenant_id: null});
 assert.equal(first.body, '', 'a GET has no body');
 assert.equal(first.key, undefined);

 const written = await check({title: 'write with key and body', method: 'POST', target: base + '/overview', headers: {...root, ...jsonHeaders, ...key}, body: '{"a":1}', status: 200, peer: ['POST ' + internal + '/overview']});
 assert.equal(forwarded[0].key, 'key-12345678');
 assert.equal(forwarded[0].body, '{"a":1}');
 assert.match(String(forwarded[0].parent), /^[0-9a-f-]{36}$/i);
 assert.equal(forwarded[0].parent, written.headers['x-request-id'], 'the response request id is the parent id sent to the peer');

 // Every method, including those the framework would answer itself, is sent on; bodies are re-serialized for all but GET and HEAD.
 for (const method of ['HEAD', 'OPTIONS', 'PUT', 'PATCH', 'DELETE']) {
  const withPayload = method === 'HEAD' ? {headers: root} : {headers: {...root, ...jsonHeaders}, body: '{"x":2}'};
  const observed = await check({title: 'method pass-through', method, target: base + '/overview', ...withPayload, status: 200, peer: [method + ' ' + internal + '/overview']});
  assert.equal(forwarded[0].body, method === 'HEAD' ? '' : '{"x":2}', method);
  if (method === 'HEAD') { assert.equal(observed.text, ''); assertFraming(observed, true); }
 }
 // The idempotency key is only forwarded as a string; arrays of keys are not.
 await check({title: 'no key', method: 'POST', target: base + '/overview', ...write(), status: 200});
 assert.equal(forwarded[0].key, undefined);

 // Reviews have their own internal prefix, chosen by method and exact shape.
 const reviews = '/internal/v1/publication-reviews';
 await check({title: 'review list', method: 'GET', target: base + '/reviews?x=1', headers: root, status: 200, peer: ['GET ' + reviews + '?x=1']});
 await check({title: 'review detail', method: 'GET', target: base + '/reviews/r_1-a', headers: root, status: 200, peer: ['GET ' + reviews + '/r_1-a']});
 await check({title: 'review trailing slash', method: 'GET', target: base + '/reviews/', headers: root, status: 200, peer: ['GET ' + reviews + '/']});
 await check({title: 'review detail by HEAD goes to the operations prefix', method: 'HEAD', target: base + '/reviews/r1', headers: root, status: 200, peer: ['HEAD ' + internal + '/reviews/r1']});
 await check({title: 'review write goes to the operations prefix', method: 'PUT', target: base + '/reviews/r1', ...write(), status: 200, peer: ['PUT ' + internal + '/reviews/r1']});
 await check({title: 'review with a dot is not a review id', method: 'GET', target: base + '/reviews/r.1', headers: root, status: 200, peer: ['GET ' + internal + '/reviews/r.1']});
 await check({title: 'review case', method: 'GET', target: base + '/Reviews', headers: root, status: 200, peer: ['GET ' + internal + '/Reviews']});
 await check({title: 'review decision needs the case archive', method: 'POST', target: base + '/reviews/r1/decision', ...write(key), status: 503, code: 'case_archive_required', peer: []});
 await check({title: 'review decision by PATCH needs the case archive', method: 'PATCH', target: base + '/reviews/r1/decision/', ...write(key), status: 503, code: 'case_archive_required', peer: []});
 await check({title: 'creator decision needs the case archive', method: 'POST', target: base + '/creators/c1/decision', ...write(key), status: 503, code: 'case_archive_required', peer: []});
 await check({title: 'report resolve needs the case archive', method: 'PATCH', target: base + '/reports/r1/resolve', ...write(key), status: 503, code: 'case_archive_required', peer: []});
 await check({title: 'a GET on a decision path is forwarded', method: 'GET', target: base + '/creators/c1/decision', headers: root, status: 200, peer: ['GET ' + internal + '/creators/c1/decision']});
 await check({title: 'tickets decision is a workflow command', method: 'GET', target: base + '/tickets/t1/decision', headers: root, status: 409, code: 'workflow_decision_required', peer: []});
 await check({title: 'a decision is refused for every method', method: 'POST', target: base + '/tickets/t1/decision', ...write(key), status: 409, code: 'workflow_decision_required', peer: []});
 await check({title: 'ensure-review is a different support route and needs the case archive', method: 'OPTIONS', target: base + '/tickets/t1/ensure-review', ...write(), status: 503, code: 'case_archive_required', peer: []});
 await check({title: 'ticket list is forwarded', method: 'GET', target: base + '/tickets', headers: root, status: 200, peer: ['GET ' + internal + '/tickets']});

 // Capabilities, tasks and actions are owned by this role as well and are forwarded.
 for (const word of ['capabilities', 'tasks', 'actions']) {
  await check({title: word, method: 'GET', target: '/admin/v1/' + word, headers: root, status: 200, peer: ['GET /internal/v1/business-admin/' + word]});
  await check({title: word + ' slash', method: 'GET', target: '/admin/v1/' + word + '/', headers: root, status: 200, peer: ['GET /internal/v1/business-admin/' + word + '/']});
 }
 // A peer is required for every forwarded path.
 await check({title: 'no peer', at: bare, method: 'GET', target: base + '/overview', headers: root, status: 503, code: 'admin_service_unavailable', peer: []});
 await check({title: 'no peer, review path', at: bare, method: 'GET', target: base + '/reviews', headers: root, status: 503, code: 'review_service_unavailable', peer: []});
});

test('peer failures: status and code are relayed, Retry-After and X-Current-Revision become response headers, malformed replies are 502', async () => {
 const reply = (status: number, headers: Record<string, string> = {}, body?: unknown) => { peerReply = () => ({status, headers, body}); };
 try {
  reply(409, {'X-Current-Revision': '5'}, {code: 'revision_conflict', data: null, message: '已被修改'});
  let observed = await check({title: 'conflict', method: 'PATCH', target: base + '/overview', ...write(), status: 409, code: 'revision_conflict'});
  assert.equal(observed.headers['x-current-revision'], '5');
  assert.equal(observed.headers['retry-after'], undefined);
  reply(429, {'Retry-After': '7'}, {code: 'busy', data: null, message: '繁忙'});
  observed = await check({title: 'busy', method: 'GET', target: base + '/overview', headers: root, status: 429, code: 'busy'});
  assert.equal(observed.headers['retry-after'], '7');
  assert.equal(observed.headers['x-current-revision'], undefined);
  reply(409, {'X-Current-Revision': 'abc'}, {code: 'revision_conflict', data: null, message: '已被修改'});
  observed = await check({title: 'non-numeric revision is dropped', method: 'PATCH', target: base + '/overview', ...write(), status: 409});
  assert.equal(observed.headers['x-current-revision'], undefined);
  reply(404, {}, {code: 'not_found', data: null, message: '没有'});
  await check({title: 'HEAD failure keeps the peer status', method: 'HEAD', target: base + '/overview', headers: root, status: 404});
  // A success whose envelope is wrong, a failure with non-null data, or a non-JSON body are 502.
  for (const bad of [{code: 'ok', message: '成功'}, {code: 'other', data: {}, message: '成功'}, {code: 5, data: null, message: 'x'}, 'text']) {
   reply(200, {}, bad);
   await check({title: 'invalid success envelope', method: 'GET', target: base + '/overview', headers: root, status: 502, code: 'invalid_admin_response'});
  }
  reply(500, {}, {code: 'boom', data: {oops: true}, message: 'x'});
  await check({title: 'invalid failure envelope', method: 'GET', target: base + '/overview', headers: root, status: 502, code: 'invalid_admin_response'});
  reply(200, {}, 'text');
  await check({title: 'review path has its own code', method: 'GET', target: base + '/reviews', headers: root, status: 502, code: 'invalid_review_response'});
 } finally { peerReply = () => ({status: 200}); }
});

test('paths served locally: a representative route per module, with the method gate and the first error each one raises', async () => {
 const sa = base + '/security-audit';
 const rows: Row[] = [
  // Without the case archive these answer 503 before the method is looked at (alerts, history, work orders) ...
  ...['GET', 'HEAD', 'OPTIONS', 'POST'].flatMap(method => [
   {title: 'moderation operations', method, target: sa + '/alerts', status: 503, code: method === 'HEAD' ? undefined : 'case_archive_required'},
   {title: 'moderation operations trailing path', method, target: sa + '/review-quality/', status: 503, code: method === 'HEAD' ? undefined : 'case_archive_required'},
   {title: 'account history', method, target: base + '/accounts/a1/history', status: 503, code: method === 'HEAD' ? undefined : 'case_archive_required'},
   {title: 'work orders', method, target: base + '/work-orders', status: 503, code: method === 'HEAD' ? undefined : 'case_archive_required'},
   {title: 'workflows', method, target: base + '/workflows/w1/', status: 503, code: method === 'HEAD' ? undefined : 'case_archive_required'},
  ].map(row => ({...row, ...(method === 'GET' || method === 'HEAD' ? {headers: root} : write())}))),
  // ... while the monitor judges the method first, and 404s every method but GET.
  {title: 'monitor', method: 'GET', target: sa + '/monitor', headers: root, status: 503, code: 'case_archive_required'},
  {title: 'monitor trailing slash', method: 'GET', target: sa + '/monitor/', headers: root, status: 503, code: 'case_archive_required'},
  {title: 'monitor HEAD', method: 'HEAD', target: sa + '/monitor', headers: root, status: 404},
  {title: 'monitor POST', method: 'POST', target: sa + '/monitor', ...write(), status: 404, code: 'not_found'},
  {title: 'monitor sub path is another route', method: 'GET', target: sa + '/monitor/x', headers: root, status: 404, code: 'not_found'},
  // Security audit family: metrics are matched first and are GET only; the rest of the prefix is the audit service.
  {title: 'metrics', method: 'GET', target: sa + '/dashboard/metrics', headers: root, status: 200, peer: []},
  {title: 'metrics HEAD', method: 'HEAD', target: sa + '/dashboard/metrics', headers: root, status: 404},
  {title: 'metrics POST', method: 'POST', target: sa + '/dashboard/metrics', ...write(), status: 404, code: 'not_found'},
  {title: 'metrics unknown child', method: 'GET', target: sa + '/dashboard/metrics/other', headers: root, status: 404, code: 'not_found'},
  {title: 'guardrail policies need a scope', method: 'GET', target: sa + '/guardrail-policies', headers: root, status: 400, code: 'invalid_field'},
  {title: 'guardrail policies HEAD', method: 'HEAD', target: sa + '/guardrail-policies', headers: root, status: 404},
  {title: 'guardrail policies POST', method: 'POST', target: sa + '/guardrail-policies', ...write(), status: 404, code: 'not_found'},
  {title: 'risk reviews', method: 'GET', target: sa + '/risk-reviews', headers: root, status: 200, peer: []},
  {title: 'risk reviews OPTIONS', method: 'OPTIONS', target: sa + '/risk-reviews', ...write(), status: 404, code: 'not_found'},
  {title: 'audit root is not a route', method: 'GET', target: sa, headers: root, status: 404, code: 'not_found'},
  {title: 'audit unknown', method: 'GET', target: sa + '/other', headers: root, status: 404, code: 'not_found'},
  {title: 'audit prefix case is forwarded', method: 'GET', target: base + '/Security-Audit', headers: root, status: 200, peer: ['GET ' + internal + '/Security-Audit']},
  // Content provenance: inspect and verifications are local, the rest of the prefix is forwarded.
  {title: 'inspect needs a request id', method: 'POST', target: base + '/content-provenance/inspect', ...write(), status: 400, code: 'request_id_required'},
  {title: 'inspect GET', method: 'GET', target: base + '/content-provenance/inspect', headers: root, status: 404, code: 'not_found'},
  {title: 'verifications', method: 'GET', target: base + '/content-provenance/verifications', headers: root, status: 200, peer: []},
  {title: 'verifications HEAD', method: 'HEAD', target: base + '/content-provenance/verifications', headers: root, status: 404},
  {title: 'verifications POST', method: 'POST', target: base + '/content-provenance/verifications', ...write(), status: 404, code: 'not_found'},
  {title: 'other provenance paths are forwarded', method: 'GET', target: base + '/content-provenance/list', headers: root, status: 200, peer: ['GET ' + internal + '/content-provenance/list']},
  // Taxonomy.
  {title: 'taxonomy', method: 'GET', target: base + '/taxonomy', headers: root, status: 200, peer: []},
  {title: 'taxonomy trailing slash', method: 'GET', target: base + '/taxonomy/', headers: root, status: 200, peer: []},
  {title: 'taxonomy HEAD', method: 'HEAD', target: base + '/taxonomy', headers: root, status: 405},
  {title: 'taxonomy OPTIONS', method: 'OPTIONS', target: base + '/taxonomy', ...write(), status: 405, code: 'method_not_allowed'},
  {title: 'taxonomy POST needs a key', method: 'POST', target: base + '/taxonomy', ...write(), status: 400, code: 'idempotency_key_required'},
  {title: 'taxonomy case is forwarded', method: 'GET', target: base + '/Taxonomy', headers: root, status: 200, peer: ['GET ' + internal + '/Taxonomy']},
  // Data access and user summaries: local reads, every other method is 405.
  {title: 'data access settings', method: 'GET', target: base + '/data-access/settings', headers: root, status: 200, peer: []},
  {title: 'data access settings HEAD', method: 'HEAD', target: base + '/data-access/settings', headers: root, status: 405},
  {title: 'data access status POST', method: 'POST', target: base + '/data-access/status/', ...write(), status: 405, code: 'method_not_allowed'},
  {title: 'data access other path is forwarded', method: 'GET', target: base + '/data-access/other', headers: root, status: 200, peer: ['GET ' + internal + '/data-access/other']},
  {title: 'user summaries', method: 'GET', target: base + '/user-summaries', headers: root, status: 200, peer: []},
  {title: 'user summaries POST', method: 'POST', target: base + '/user-summaries', ...write(), status: 405, code: 'method_not_allowed'},
  // Accounts: GET reads come from the local copy, anything else goes to the Client and then refreshes the account.
  {title: 'account list is local', method: 'GET', target: base + '/accounts', headers: root, status: 200, peer: []},
  {title: 'account export is local', method: 'GET', target: base + '/accounts/export', headers: root, status: 200, peer: []},
  {title: 'account detail is local', method: 'GET', target: base + '/accounts/a1', headers: root, status: 404, code: 'not_found', peer: []},
  {title: 'account list POST is forwarded', method: 'POST', target: base + '/accounts', ...write(), status: 200, peer: ['POST ' + internal + '/accounts']},
  {title: 'account list HEAD is forwarded', method: 'HEAD', target: base + '/accounts', headers: root, status: 200, peer: ['HEAD ' + internal + '/accounts']},
  {title: 'account detail HEAD is forwarded and then refreshed with a GET', method: 'HEAD', target: base + '/accounts/a1', headers: root, status: 200, peer: ['HEAD ' + internal + '/accounts/a1', 'GET ' + internal + '/accounts/a1']},
  {title: 'account detail PATCH is refreshed', method: 'PATCH', target: base + '/accounts/a1/', ...write(key), status: 200, peer: ['PATCH ' + internal + '/accounts/a1/', 'GET ' + internal + '/accounts/a1']},
  {title: 'account sk is refreshed', method: 'POST', target: base + '/accounts/a1/sk', ...write(key), status: 200, peer: ['POST ' + internal + '/accounts/a1/sk', 'GET ' + internal + '/accounts/a1']},
  {title: 'account detail case is local only for exact paths', method: 'GET', target: base + '/Accounts/a1', headers: root, status: 200, peer: ['GET ' + internal + '/Accounts/a1']},
  // Prices.
  {title: 'prices are forwarded through the guardrail view', method: 'GET', target: base + '/prices', headers: root, status: 200, peer: ['GET ' + internal + '/prices']},
  {title: 'prices trailing slash', method: 'GET', target: base + '/prices/', headers: root, status: 200, peer: ['GET ' + internal + '/prices/']},
  {title: 'prices write is a plain forward', method: 'PATCH', target: base + '/prices', ...write(key), status: 200, peer: ['PATCH ' + internal + '/prices']},
 ];
 for (const row of rows) await check(row);
});

test('a risk_source in any body is routed to the risk suspension handler, before the path table', async () => {
 await check({title: 'unrelated path', method: 'POST', target: base + '/overview', ...write(key), body: '{"risk_source":1}', status: 403, code: 'risk_source_invalid', peer: []});
 await check({title: 'account path', method: 'PATCH', target: base + '/accounts/a1', ...write(key), body: '{"risk_source":{}}', status: 403, code: 'risk_source_invalid', peer: []});
 await check({title: 'a GET has no body, so the path table is used', method: 'GET', target: base + '/overview?risk_source=1', headers: root, status: 200, peer: ['GET ' + internal + '/overview?risk_source=1']});
 await check({title: 'null body value still counts as present', method: 'POST', target: base + '/overview', ...write(key), body: '{"risk_source":null}', status: 403, code: 'risk_source_invalid', peer: []});
 await check({title: 'case of the key matters', method: 'POST', target: base + '/overview', ...write(key), body: '{"Risk_Source":1}', status: 200, peer: ['POST ' + internal + '/overview']});
});

test('prompt integration: its own prefix, outside operator authentication, GET only, with the database gate and path errors in this order', async () => {
 const ok = '/integrations/v1/prompts/p1/versions/1';
 const rows: Row[] = [
  {title: 'caller credential required', method: 'GET', target: ok, status: 401, code: 'invalid_caller_credential'},
  {title: 'operator credential is not a caller credential', method: 'GET', target: ok, headers: root, status: 401, code: 'invalid_caller_credential'},
  {title: 'format query', method: 'GET', target: ok + '?format=xml', status: 401, code: 'invalid_caller_credential'},
  {title: 'other query', method: 'GET', target: ok + '?x=1', status: 400, code: 'invalid_query'},
  {title: 'two formats', method: 'GET', target: ok + '?format=xml&format=markdown', status: 400, code: 'invalid_query'},
  {title: 'bad id encoding', method: 'GET', target: '/integrations/v1/prompts/%ZZ/versions/1', status: 400, code: 'invalid_prompt_id'},
  {title: 'file download', method: 'GET', target: ok + '/file', status: 401, code: 'invalid_caller_credential'},
  {title: 'version zero', method: 'GET', target: '/integrations/v1/prompts/p1/versions/0', status: 404, code: 'not_found'},
  {title: 'leading zero version', method: 'GET', target: '/integrations/v1/prompts/p1/versions/01', status: 404, code: 'not_found'},
  {title: 'trailing slash', method: 'GET', target: ok + '/', status: 404, code: 'not_found'},
  {title: 'bare prefix', method: 'GET', target: '/integrations/v1/prompts', status: 404, code: 'not_found'},
  {title: 'prefix with slash', method: 'GET', target: '/integrations/v1/prompts/', status: 404, code: 'not_found'},
  {title: 'method is judged before the path', method: 'POST', target: '/integrations/v1/prompts/anything', ...write(), status: 405, code: 'method_not_allowed'},
  {title: 'HEAD is 405', method: 'HEAD', target: ok, status: 405},
  {title: 'OPTIONS is 405', method: 'OPTIONS', target: ok, ...write(), status: 405, code: 'method_not_allowed'},
  {title: 'the method gate runs before the credential', method: 'DELETE', target: ok, ...write(), status: 405, code: 'method_not_allowed'},
  {title: 'the 404 for the path runs before the credential', method: 'GET', target: ok + 'x', status: 404, code: 'not_found'},
 ];
 for (const row of rows) await check({...row, peer: []});
 // Unlike the other prefixes, owned paths that the pattern rejects fall into the operator ingress and are forwarded under a garbled internal path.
 await check({title: 'prefix without a boundary needs the operator credential', method: 'GET', target: '/integrations/v1/promptsx', status: 401, code: 'unauthorized'});
 await check({title: 'prefix without a boundary is forwarded with a truncated path', method: 'GET', target: '/integrations/v1/promptsx', headers: root, status: 200, peer: ['GET /internal/v1/business-adminions/v1/promptsx']});
});
