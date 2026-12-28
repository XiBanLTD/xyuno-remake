import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {adminListener} from '../../src/api/review-http.js';
import {BusinessError} from '../../src/api/errors.js';
import type {AdminRequest} from '../../src/api/router.js';
import {listen, send, jsonHeaders, adminCode} from './helpers/route-characterization.js';

/**
 * Characterization of the internal listener the Client runs for the Business Admin service (`adminListener`):
 * an Express app that authenticates the bearer first, maps `/internal/v1/...` paths back to `/admin/v1/...`,
 * and hands the request to one handler. Express keeps its defaults here (case-insensitive, non-strict routing),
 * unlike the HTTP app in front of the public routes.
 */
const token = 'internal-token-' + 'a'.repeat(32);
const secret = 'credit-order-secret-' + 'b'.repeat(32);
const bearer = {Authorization: 'Bearer ' + token};
const principal = (actor: object) => Buffer.from(JSON.stringify(actor)).toString('base64url');
const rootActor = {id: 'root', role: 'superadmin', tenant_id: null};
const asRoot = {...bearer, 'X-Review-Actor': principal(rootActor)};

const seen: AdminRequest[] = [];
let outcome: () => unknown = () => ({handled: true});
const generation: string[] = [], attached: string[] = [];
const resources: (() => Promise<void>)[] = [];
const supportReads: unknown[][] = [], priceReads: unknown[][] = [];

async function serve(archiveEnabled: boolean, withOptional: boolean) {
 const server = adminListener(token, async input => { seen.push(input); return outcome(); }, archiveEnabled,
  withOptional ? app => { app.get('/internal/v1/attached', (_req, res) => { attached.push('attached'); res.json({attached: true}); }); } : undefined,
  withOptional ? app => { app.get('/internal/v1/generation-probe', (_req, res) => { generation.push('generation'); res.json({generation: true}); }); } : undefined,
  withOptional ? secret : undefined,
  withOptional ? async (operator, after) => { supportReads.push([operator, after]); return {events: []}; } : undefined,
  withOptional ? async (model, reference) => { priceReads.push([model, reference]); return {model, reference}; } : undefined);
 const listener = await listen(server);
 resources.push(listener.close);
 return listener.port;
}
after(async () => { for (const close of resources.reverse()) await close(); });

type Row = {title: string; method: string; target: string; headers?: Record<string, string>; body?: string; status: number; code?: string; handled?: boolean};
async function check(port: number, row: Row) {
 seen.length = 0;
 const observed = await send(port, row.method, row.target, {headers: row.headers, body: row.body});
 const label = row.title + ' [' + row.method + ' ' + row.target + ']';
 assert.equal(observed.status, row.status, label + ' status; body=' + observed.text);
 if (row.code !== undefined) assert.equal(adminCode(observed), row.code, label + ' code');
 if (row.handled !== undefined) assert.equal(seen.length, row.handled ? 1 : 0, label + (row.handled ? ' must reach' : ' must not reach') + ' the handler');
 return observed;
}
const ops = '/internal/v1/business-admin';
const reviews = '/internal/v1/publication-reviews';
const body = (value: unknown = {}) => ({headers: {...asRoot, ...jsonHeaders}, body: JSON.stringify(value)});

test('the bearer is checked before everything else, for every method and path, and the body is not read', async () => {
 const port = await serve(false, true);
 const wrong = ['Bearer ' + token.slice(0, -1) + 'x', 'Bearer ' + token + 'x', 'bearer ' + token, token, 'Bearer  ' + token, ''];
 const targets = [ops + '/product/overview', '/nothing', '/internal/v1/communication-check', '/internal/v1/support-events', '/internal/v1/model-prices/m', '/internal/v1/attached', '/'];
 for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
  for (const target of targets) {
   for (const authorization of [undefined, ...wrong]) {
    const headers: Record<string, string> = {...(authorization === undefined ? {} : {Authorization: authorization}), ...(method === 'GET' || method === 'HEAD' ? {} : jsonHeaders)};
    const observed = await check(port, {title: 'wrong bearer ' + authorization, method, target, headers, body: method === 'GET' || method === 'HEAD' ? undefined : '{ not json', status: 401, handled: false});
    if (method !== 'HEAD') assert.deepEqual(observed.json, {code: 'unauthorized', data: null, message: '内部服务身份无效。'});
   }
  }
 }
 assert.deepEqual(attached, []); assert.deepEqual(supportReads, []); assert.deepEqual(priceReads, []);
 // Failure headers of this listener: Express JSON defaults plus Cache-Control: no-store and nosniff (D3 用户 2026-12-28 授权修复，Q8)。
 const observed = await send(port, 'GET', ops + '/product/overview');
 assert.equal(observed.headers['content-type'], 'application/json; charset=utf-8');
 assert.equal(observed.headers['content-length'], String(Buffer.byteLength(observed.text)));
 assert.equal(observed.headers['transfer-encoding'], undefined);
 assert.equal(observed.headers['cache-control'], 'no-store');
 assert.equal(observed.headers['x-content-type-options'], 'nosniff');
 assert.equal(observed.headers['x-powered-by'], undefined);
 assert.equal(observed.headers.etag, undefined);
 assert.equal(observed.headers.allow, undefined);
 // HEAD gets the same status and length, without a body.
 const head = await send(port, 'HEAD', ops + '/product/overview');
 assert.equal(head.status, 401); assert.equal(head.text, '');
 assert.equal(head.headers['content-length'], observed.headers['content-length']);
});

test('requests ahead of the bearer check: the generation ingress is registered first and does its own authentication', async () => {
 const port = await serve(false, true);
 generation.length = 0;
 assert.equal((await send(port, 'GET', '/internal/v1/generation-probe')).status, 200);
 assert.deepEqual(generation, ['generation']);
 // Q13/D3 用户 2026-12-28 授权（T13-9）：Express 路由区分大小写（原来不区分），仍容忍一个末尾斜杠；大小写不符的路径不是这条路由，继续走后面的凭据检查。
 assert.equal((await send(port, 'GET', '/internal/v1/generation-probe/')).status, 200);
 assert.equal((await send(port, 'GET', '/Internal/V1/Generation-Probe/')).status, 401);
 assert.equal((await send(port, 'POST', '/internal/v1/generation-probe', {headers: jsonHeaders, body: '{}'})).status, 401, 'only the method it registered');
 // The attached routes sit behind the bearer check and the JSON parser.
 assert.equal((await send(port, 'GET', '/internal/v1/attached')).status, 401);
 assert.equal((await send(port, 'GET', '/internal/v1/attached', {headers: bearer})).status, 200);
 assert.equal((await send(port, 'GET', '/internal/v1/attached/', {headers: bearer})).status, 200);
 assert.equal((await send(port, 'GET', '/INTERNAL/v1/attached/', {headers: bearer})).status, 404, 'Q13/D3 用户 2026-12-28 授权（T13-9）：大小写不符是 404（原来 200）');
 assert.equal((await send(port, 'GET', '/internal/v1/attached', {headers: {...bearer, ...jsonHeaders}, body: '{'})).status, 400, 'the JSON parser runs before attached routes');
 assert.deepEqual(seen, []);
});

test('communication probe: POST only, matched case-sensitively with an optional trailing slash, answered before the body parser', async () => {
 const port = await serve(false, false);
 for (const target of ['/internal/v1/communication-check', '/internal/v1/communication-check/', '/internal/v1/communication-check?x=1']) {
  const observed = await check(port, {title: 'probe', method: 'POST', target, headers: bearer, body: 'not json at all', status: 200, handled: false});
  assert.deepEqual(observed.json, {code: 'ok', data: {service: 'client', protocol: 'mtls-proxy-v1'}, message: '成功'});
  assert.equal(observed.headers['cache-control'], 'no-store');
 }
 // Q13/D3 用户 2026-12-28 授权（T13-9）：路由区分大小写，另一种大小写不是探针（原来也应答 200），落到路径映射后是 404。
 await check(port, {title: 'probe in another case', method: 'POST', target: '/Internal/V1/Communication-Check', headers: bearer, body: '{}', status: 404, code: 'not_found', handled: false});
 // Other methods are not answered by the probe and fall to the path mapping, which has no such route.
 for (const method of ['GET', 'HEAD', 'PUT', 'DELETE', 'OPTIONS']) {
  await check(port, {title: 'probe with another method', method, target: '/internal/v1/communication-check', headers: bearer, status: 404, code: method === 'HEAD' ? undefined : 'not_found', handled: false});
 }
});

test('path mapping: operations and review prefixes become /admin/v1 paths; everything else is 404 before the principal is read', async () => {
 const port = await serve(false, false);
 const mapped = async (title: string, method: string, target: string, expected: string | undefined, options: Partial<Row> = {}) => {
  const row: Row = {title, method, target, headers: asRoot, status: expected ? 200 : 404, code: expected ? 'ok' : 'not_found', handled: !!expected, ...options};
  await check(port, row);
  if (expected) {
   assert.equal(seen[0].path, expected.split('?')[0], title + ' path');
   assert.equal(seen[0].url.pathname, expected.split('?')[0], title + ' url pathname follows the path');
   assert.equal(seen[0].url.search, expected.includes('?') ? '?' + expected.split('?')[1] : '', title + ' query');
   assert.equal(seen[0].method, method);
  }
 };
 await mapped('product path', 'GET', ops + '/product/overview', '/admin/v1/product/overview');
 await mapped('query string is kept', 'GET', ops + '/product/overview?a=1&b=%20', '/admin/v1/product/overview?a=1&b=%20');
 await mapped('trailing slash is kept', 'GET', ops + '/product/overview/', '/admin/v1/product/overview/');
 await mapped('capabilities', 'GET', ops + '/capabilities', '/admin/v1/capabilities');
 await mapped('tasks with a child', 'GET', ops + '/tasks/t1', '/admin/v1/tasks/t1');
 await mapped('actions', 'GET', ops + '/actions/', '/admin/v1/actions/');
 // D3 用户 2026-12-28 授权修复：`product` 前缀要求分段边界，`productivity` 不再映射为 /admin/v1 路径。
 await mapped('product prefix needs a segment boundary', 'GET', ops + '/productivity', undefined);
 await mapped('the bare product root', 'GET', ops + '/product', '/admin/v1/product');
 // Reviews have a dedicated internal prefix: GET for the list and detail, POST or PATCH for a decision.
 await mapped('review list', 'GET', reviews, '/admin/v1/product/reviews');
 await mapped('review list trailing slash', 'GET', reviews + '/', '/admin/v1/product/reviews/');
 await mapped('review detail', 'GET', reviews + '/r_1-A', '/admin/v1/product/reviews/r_1-A');
 await mapped('review decision by POST', 'POST', reviews + '/r1/decision', '/admin/v1/product/reviews/r1/decision', body());
 await mapped('review decision by PATCH', 'PATCH', reviews + '/r1/decision/', '/admin/v1/product/reviews/r1/decision/', body());
 await mapped('review query', 'GET', reviews + '?limit=5', '/admin/v1/product/reviews?limit=5');
 for (const [method, target] of [
  ['GET', reviews + '/r1/decision'], ['PUT', reviews + '/r1/decision'], ['DELETE', reviews + '/r1'], ['POST', reviews], ['POST', reviews + '/r1'], ['HEAD', reviews],
  ['GET', reviews + '/r.1'], ['GET', reviews + '/r1/other'], ['GET', reviews + 'x'], ['GET', reviews + '//r1'],
 ]) {
  const observed = await check(port, {title: 'review shape is not accepted', method, target, headers: method === 'GET' || method === 'HEAD' ? asRoot : {...asRoot, ...jsonHeaders}, body: method === 'GET' || method === 'HEAD' ? undefined : '{}', status: 404, handled: false});
  if (method !== 'HEAD') assert.equal(observed.json.message, '接口不存在。');
 }
 // Anything else under the operations prefix has to be a path the Business Admin service owns.
 for (const target of [ops, ops + '/', ops + 'x/product/overview', ops + '//product/overview', ops + '/product//overview', ops + '/product/reviews//r1', ops + '/product/overview//', ops + '/Product/overview', ops + '/providers', ops + '/models/m1', ops + '/capabilitiesx', ops + '/api/v1/me',
  '/internal/v1/Business-Admin/product/overview', '/internal/v1/business-admin2/product/overview', '/admin/v1/product/overview', '/api/v1/me', '/internal/v1/unknown', '/internal/v1', '/']) {
  await check(port, {title: 'not a mapped path', method: 'GET', target, headers: asRoot, status: 404, code: 'not_found', handled: false});
 }
 // A leading double slash is parsed as an authority: the path that remains is not one of the prefixes.
 await check(port, {title: 'leading double slash', method: 'GET', target: '/' + ops + '/product/overview', headers: asRoot, status: 404, code: 'not_found', handled: false});
 // The path is judged before the delegated principal.
 await check(port, {title: 'bad principal on an unmapped path is 404', method: 'GET', target: '/nothing', headers: bearer, status: 404, code: 'not_found', handled: false});
 await check(port, {title: 'bad principal on a mapped path is 403', method: 'GET', target: ops + '/product/overview', headers: bearer, status: 403, code: 'invalid_principal', handled: false});
});

test('delegated principal: shape and role checks, registration application, and the restricted support identity', async () => {
 const port = await serve(false, false);
 const target = ops + '/product/overview';
 const as = (value: unknown) => ({...bearer, 'X-Review-Actor': typeof value === 'string' ? value : principal(value as object)});
 for (const [title, header] of [
  ['missing', undefined], ['not base64 JSON', '***'], ['not an object', principal('x' as never)], ['no id', {role: 'superadmin', tenant_id: null}], ['empty id', {id: '', role: 'superadmin', tenant_id: null}],
  ['unknown role', {id: 'a', role: 'owner', tenant_id: null}], ['superadmin with a tenant', {id: 'a', role: 'superadmin', tenant_id: 't'}], ['dealer without a tenant', {id: 'a', role: 'dealer', tenant_id: null}], ['admin with an empty tenant', {id: 'a', role: 'admin', tenant_id: ''}],
 ] as const) {
  await check(port, {title, method: 'GET', target, headers: header === undefined ? bearer : as(header), status: 403, code: 'invalid_principal', handled: false});
 }
 await check(port, {title: 'dealer', method: 'GET', target, headers: as({id: 'd', role: 'dealer', tenant_id: 't', extra: 'dropped'}), status: 200, handled: true});
 assert.deepEqual(seen[0].actor, {id: 'd', role: 'dealer', tenant_id: 't', access: undefined, permissions: undefined, capabilities: undefined, registration_app_id: undefined});
 // Only the grants the Client enforces are carried over.
 await check(port, {title: 'grants', method: 'GET', target, headers: as({id: 'd', role: 'dealer', tenant_id: 't', permissions: ['product.account.suspend', 'other'], capabilities: ['other']}), status: 200});
 assert.deepEqual([seen[0].actor.permissions, seen[0].actor.capabilities], [['product.account.suspend'], undefined]);
 // Invite paths need the registration application on non-superadmin principals, and pass it on.
 const invite = ops + '/product/registration-invites';
 await check(port, {title: 'dealer without an application', method: 'GET', target: invite, headers: as({id: 'd', role: 'dealer', tenant_id: 't'}), status: 403, code: 'permission_denied', handled: false});
 await check(port, {title: 'dealer with an application', method: 'GET', target: invite + '/12', headers: as({id: 'd', role: 'dealer', tenant_id: 't', registration_app_id: 'app-1'}), status: 200, handled: true});
 assert.equal(seen[0].actor.registration_app_id, 'app-1');
 await check(port, {title: 'superadmin needs none', method: 'GET', target: invite, headers: as(rootActor), status: 200, handled: true});
 await check(port, {title: 'the application id is dropped for other paths', method: 'GET', target, headers: as({id: 'd', role: 'dealer', tenant_id: 't', registration_app_id: 'app-1'}), status: 200});
 assert.equal(seen[0].actor.registration_app_id, undefined);
 // A restricted support identity may only read or answer reviews and tickets.
 const support = (path: string, method = 'GET') => ({title: 'support ' + method + ' ' + path, method, target: ops + path, headers: {...as({id: 's', role: 'admin', tenant_id: 't', access: 'review_tickets'}), ...(method === 'GET' ? {} : jsonHeaders)}, ...(method === 'GET' ? {} : {body: '{}'})});
 for (const [path, method, ok] of [
  ['/product/tickets', 'GET', true], ['/product/tickets/t1', 'GET', true], ['/product/tickets/events', 'GET', true], ['/product/session', 'GET', true], ['/product/reviews', 'GET', true],
  ['/product/tickets/t1/messages', 'POST', true], ['/product/reviews/r1/decision', 'POST', true],
  ['/product/overview', 'GET', false], ['/product/tickets', 'POST', false], ['/product/reviews/r1/decision', 'PATCH', false], ['/product/accounts/a1', 'GET', false], ['/capabilities', 'GET', false],
 ] as const) {
  await check(port, {...support(path, method), status: ok ? 200 : 403, code: ok ? 'ok' : 'permission_denied', handled: ok});
 }
});

test('handler results: undefined is 404, null is a success, business errors keep status code and headers, anything else is a generic 500', async () => {
 const port = await serve(false, false);
 const target = ops + '/product/overview';
 try {
  outcome = () => undefined;
  const missing = await check(port, {title: 'undefined', method: 'GET', target, headers: asRoot, status: 404, code: 'not_found', handled: true});
  assert.equal(missing.json.message, '运营接口不存在。');
  outcome = () => null;
  assert.deepEqual((await check(port, {title: 'null', method: 'GET', target, headers: asRoot, status: 200})).json, {code: 'ok', data: null, message: '成功'});
  outcome = () => ({a: 1});
  assert.deepEqual((await send(port, 'GET', target, {headers: asRoot})).json, {code: 'ok', data: {a: 1}, message: '成功'});
  outcome = () => { throw new BusinessError(409, 'revision_conflict', '冲突', {revision: 3, retry_after: 9}); };
  let observed = await check(port, {title: 'business error with details', method: 'GET', target, headers: asRoot, status: 409, code: 'revision_conflict'});
  assert.equal(observed.headers['retry-after'], '9'); assert.equal(observed.headers['x-current-revision'], '3');
  outcome = () => { throw new BusinessError(409, 'revision_conflict', '冲突'); };
  observed = await check(port, {title: 'business error without details', method: 'GET', target, headers: asRoot, status: 409});
  assert.equal(observed.headers['retry-after'], undefined); assert.equal(observed.headers['x-current-revision'], undefined);
  outcome = () => { throw new TypeError('secret detail'); };
  observed = await check(port, {title: 'unexpected error', method: 'GET', target, headers: asRoot, status: 500, code: 'internal_error'});
  assert.deepEqual(observed.json, {code: 'internal_error', data: null, message: '操作未完成，请稍后重试。'});
  outcome = () => Promise.reject(new BusinessError(503, 'unavailable', '不可用'));
  await check(port, {title: 'rejected promise', method: 'GET', target, headers: asRoot, status: 503, code: 'unavailable'});
 } finally { outcome = () => ({handled: true}); }
});

test('methods and bodies: GET and HEAD give an empty object, other methods the parsed JSON, or undefined when there is none', async () => {
 const port = await serve(false, false);
 const target = ops + '/product/overview';
 const bodyOf = async (method: string, headers: Record<string, string>, payload?: string) => {
  await check(port, {title: 'body of ' + method, method, target, headers: {...asRoot, ...headers}, body: payload, status: 200, handled: true});
  return seen[0].body;
 };
 assert.deepEqual(await bodyOf('GET', {}), {});
 assert.deepEqual(await bodyOf('HEAD', {}), {});
 assert.deepEqual(await bodyOf('GET', jsonHeaders, '{"ignored":true}'), {}, 'a GET body is discarded');
 for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
  assert.deepEqual(await bodyOf(method, jsonHeaders, '{"a":1}'), {a: 1}, method);
  assert.equal(await bodyOf(method, {}), undefined, method + ' without a body');
  assert.equal(await bodyOf(method, {'Content-Type': 'text/plain'}, '{"a":1}'), undefined, method + ' with another content type');
 }
 // The JSON parser is not strict: primitives and empty values are accepted as they are.
 assert.equal(await bodyOf('POST', jsonHeaders, '5'), 5);
 assert.equal(await bodyOf('POST', jsonHeaders, '"x"'), 'x');
 assert.equal(await bodyOf('POST', jsonHeaders, 'null'), null);
 assert.deepEqual(await bodyOf('POST', jsonHeaders, '[1]'), [1]);
 // The idempotency key and the method reach the handler as received.
 await check(port, {title: 'key', method: 'POST', target, headers: {...asRoot, ...jsonHeaders, 'Idempotency-Key': 'key-12345678'}, body: '{}', status: 200});
 assert.equal(seen[0].requestId, 'key-12345678');
 for (const method of ['HEAD', 'OPTIONS', 'PUT', 'DELETE']) {
  await check(port, {title: 'method', method, target, headers: {...asRoot, ...(method === 'HEAD' ? {} : jsonHeaders)}, body: method === 'HEAD' ? undefined : '{}', status: 200, handled: true});
  assert.equal(seen[0].method, method);
 }
 // HEAD is answered with the headers of a GET and no body.
 const head = await send(port, 'HEAD', target, {headers: asRoot});
 const get = await send(port, 'GET', target, {headers: asRoot});
 assert.equal(head.text, ''); assert.equal(head.headers['content-length'], get.headers['content-length']); assert.equal(head.headers['content-type'], get.headers['content-type']);
});

// Q13/D3 用户 2026-12-28 授权：解析失败的 code 与公开入口一致，400 invalid_json（原 invalid_request），超限 413 request_too_large（原 invalid_request，消息「请求内容超过大小限制。」）。
test('parse errors are 400 invalid_json and come after authentication but before the path decision; an oversized body is 413 request_too_large', async () => {
 const port = await serve(false, false);
 const bad = {...asRoot, ...jsonHeaders};
 for (const target of [ops + '/product/overview', '/nothing', '/internal/v1/communication-check/x']) {
  const observed = await check(port, {title: 'invalid JSON', method: 'POST', target, headers: bad, body: '{', status: 400, code: 'invalid_json', handled: false});
  assert.equal(observed.json.message, '请求内容无效。');
 }
 await check(port, {title: 'invalid JSON on the probe is not parsed', method: 'POST', target: '/internal/v1/communication-check', headers: bad, body: '{', status: 200, handled: false});
 const large = JSON.stringify({pad: 'x'.repeat(16 * 1024 * 1024)});
 await check(port, {title: 'above 15 MB', method: 'POST', target: ops + '/product/overview', headers: bad, body: large, status: 413, code: 'request_too_large', handled: false});
 await check(port, {title: 'invalid JSON wins over a bad principal', method: 'POST', target: ops + '/product/overview', headers: {...bearer, ...jsonHeaders}, body: '{', status: 400, code: 'invalid_json', handled: false});
});

test('checks after the principal, in order: risk source, restricted identity, case command shape, case intent, superseded attempt', async () => {
 const open = await serve(false, false), archive = await serve(true, false);
 const decision = ops + '/product/creators/c1/decision';
 const review = reviews + '/r1/decision';
 const post = (extra: Record<string, string>, payload: unknown = {}) => ({headers: {...asRoot, ...jsonHeaders, ...extra}, body: JSON.stringify(payload)});

 // A risk source needs a superadmin PATCH to an account with a suspend body, an idempotency key and a distinct secret, and a valid proof.
 const account = ops + '/product/accounts/a1';
 const suspend = {status: 'suspended', expected_status: 'active', risk_source: {risk_review_id: 'r', audit_record_id: 'a', tenant_id: 't'}};
 await check(open, {title: 'risk source on a POST', method: 'POST', target: account, ...post({}, suspend), status: 403, code: 'risk_source_invalid', handled: false});
 await check(open, {title: 'risk source without a key', method: 'PATCH', target: account, ...post({}, suspend), status: 403, code: 'risk_source_invalid', handled: false});
 await check(open, {title: 'risk source on an unrelated path', method: 'PATCH', target: ops + '/product/overview', ...post({'Idempotency-Key': 'key-12345678'}, suspend), status: 403, code: 'risk_source_invalid', handled: false});
 await check(open, {title: 'risk source without a configured secret', method: 'PATCH', target: account, ...post({'Idempotency-Key': 'key-12345678'}, suspend), status: 403, code: 'risk_source_invalid', handled: false});
 // The risk check comes before the case-command checks.
 await check(open, {title: 'risk source before case command', method: 'POST', target: decision, ...post({'X-Case-Replay-Only': '1'}, suspend), status: 403, code: 'risk_source_invalid', handled: false});

 // Case command headers are only valid on decision paths and POST or PATCH.
 await check(open, {title: 'replay header on a plain path', method: 'GET', target: ops + '/product/overview', headers: {...asRoot, 'X-Case-Replay-Only': '1'}, status: 400, code: 'invalid_case_command', handled: false});
 await check(open, {title: 'attempt header on a plain path', method: 'POST', target: ops + '/product/overview', ...post({'X-Case-Attempt': '2'}), status: 400, code: 'invalid_case_command', handled: false});
 await check(open, {title: 'attempt header on a decision path by GET', method: 'GET', target: decision, headers: {...asRoot, 'X-Case-Attempt': '2'}, status: 400, code: 'invalid_case_command', handled: false});
 await check(open, {title: 'replay header with another value is ignored', method: 'POST', target: ops + '/product/overview', ...post({'X-Case-Replay-Only': '0'}), status: 200, handled: true});
 assert.equal(seen[0].replayOnly, false);
 await check(open, {title: 'replay on a decision path', method: 'POST', target: decision, ...post({'X-Case-Replay-Only': '1'}), status: 200, handled: true});
 assert.equal(seen[0].replayOnly, true);
 await check(open, {title: 'decision path trailing slash', method: 'PATCH', target: decision + '/', ...post({'X-Case-Replay-Only': '1'}), status: 200, handled: true});
 await check(open, {title: 'decision path case', method: 'POST', target: ops + '/product/creators/c1/Decision', ...post({'X-Case-Replay-Only': '1'}), status: 400, code: 'invalid_case_command', handled: false});
 // The creators and tickets decision paths accept any attempt value; other domains must name the path's attempt.
 await check(open, {title: 'creator attempt', method: 'POST', target: decision, ...post({'X-Case-Attempt': 'anything'}), status: 200, handled: true});
 assert.equal(seen[0].expectedCaseAttempt, 'anything');
 await check(open, {title: 'review attempt must match the id', method: 'POST', target: review, ...post({'X-Case-Attempt': 'other'}), status: 409, code: 'case_superseded', handled: false});
 await check(open, {title: 'review attempt matches', method: 'POST', target: review, ...post({'X-Case-Attempt': 'r1'}), status: 200, handled: true});
 await check(open, {title: 'review attempt matches with a trailing slash', method: 'POST', target: review + '/', ...post({'X-Case-Attempt': 'r1'}), status: 200, handled: true});
 // With the case archive on, a decision without a replay or attempt header is refused before the attempt is compared.
 for (const [target, method] of [[decision, 'POST'], [decision, 'PATCH'], [review, 'POST'], [ops + '/product/reports/p1/resolve', 'POST'], [ops + '/product/tickets/t1/decision', 'PATCH'], [ops + '/product/withdrawals/w1/decision', 'POST']] as const) {
  await check(archive, {title: 'case intent', method, target, ...post({}), status: 409, code: 'case_intent_required', handled: false});
 }
 await check(archive, {title: 'reads are not decisions', method: 'GET', target: decision, headers: asRoot, status: 200, handled: true});
 await check(archive, {title: 'an unrelated write is not a decision', method: 'POST', target: ops + '/product/overview', ...post({}), status: 200, handled: true});
 await check(archive, {title: 'replay satisfies the intent', method: 'POST', target: review, ...post({'X-Case-Replay-Only': '1'}), status: 200, handled: true});
 await check(archive, {title: 'superseded attempt', method: 'POST', target: review, ...post({'X-Case-Attempt': 'old'}), status: 409, code: 'case_superseded', handled: false});
 await check(archive, {title: 'invalid case command wins over the intent', method: 'POST', target: ops + '/product/overview', ...post({'X-Case-Attempt': '1'}), status: 400, code: 'invalid_case_command', handled: false});
});

test('no-store for secret-bearing paths is set before the handler runs and survives a failure', async () => {
 const port = await serve(false, false);
 const noStore = async (target: string, method = 'GET') => (await send(port, method, target, {headers: method === 'GET' ? asRoot : {...asRoot, ...jsonHeaders}, body: method === 'GET' ? undefined : '{}'})).headers['cache-control'];
 assert.equal(await noStore(ops + '/product/accounts/a1/sk'), 'private, no-store');
 assert.equal(await noStore(ops + '/product/accounts/a1/sk/'), 'private, no-store');
 assert.equal(await noStore(ops + '/product/accounts/a1/sk', 'POST'), 'private, no-store');
 assert.equal(await noStore(ops + '/product/cdk'), 'private, no-store');
 assert.equal(await noStore(ops + '/product/cdk/'), 'private, no-store');
 assert.equal(await noStore(ops + '/product/cdk/export'), undefined);
 assert.equal(await noStore(ops + '/product/accounts/a1'), undefined);
 assert.equal(await noStore(ops + '/product/accounts/a1/SK'), undefined);
 assert.equal(await noStore(ops + '/product/accounts/a/b/sk'), undefined);
 try {
  outcome = () => { throw new BusinessError(500, 'boom', 'x'); };
  assert.equal(await noStore(ops + '/product/accounts/a1/sk'), 'private, no-store');
 } finally { outcome = () => ({handled: true}); }
});

test('model prices and support events: their own exact GET routes, enabled by their reader, ahead of the path mapping', async () => {
 const withReaders = await serve(false, true), without = await serve(false, false);
 priceReads.length = 0; supportReads.length = 0;
 const price = async (port: number, target: string, method = 'GET') => method === 'POST'
  ? send(port, method, target, {headers: {...bearer, ...jsonHeaders}, body: '{}'}) : send(port, method, target, {headers: bearer});
 let observed = await price(withReaders, '/internal/v1/model-prices/gpt%2Fx?pricing_ref=price%3A1');
 assert.deepEqual(observed.json, {code: 'ok', data: {model: 'gpt/x', reference: 'price:1'}, message: '成功'});
 assert.equal(observed.headers['cache-control'], 'no-store');
 assert.deepEqual(priceReads.at(-1), ['gpt/x', 'price:1']);
 await price(withReaders, '/internal/v1/model-prices/m');
 assert.deepEqual(priceReads.at(-1), ['m', null]);
 // Q13/D3 用户 2026-12-28 授权（T13-9）：模型名是前缀之后的部分，先去掉一个末尾斜杠（原来算进模型名）；去掉后为空时是 404，不再把空名交给读取方。
 await price(withReaders, '/internal/v1/model-prices/m/');
 assert.deepEqual(priceReads.at(-1), ['m', null]);
 await price(withReaders, '/internal/v1/model-prices/m//');
 assert.deepEqual(priceReads.at(-1), ['m/', null]);
 const emptyBefore = priceReads.length;
 for (const target of ['/internal/v1/model-prices/', '/internal/v1/model-prices//']) {
  observed = await price(withReaders, target);
  assert.deepEqual([observed.status, observed.json.code], [404, 'not_found'], target);
 }
 assert.equal(priceReads.length, emptyBefore, 'an empty model name never reaches the reader');
 // The prefix is matched on the raw path, so another case is not this route.
 const before = priceReads.length;
 assert.equal((await price(withReaders, '/internal/v1/Model-Prices/m')).status, 404);
 assert.equal((await price(withReaders, '/internal/v1/model-prices', 'GET')).status, 404);
 assert.equal((await price(withReaders, '/internal/v1/model-prices/m', 'HEAD')).status, 404);
 assert.equal((await price(withReaders, '/internal/v1/model-prices/m', 'POST')).status, 404);
 assert.equal((await price(without, '/internal/v1/model-prices/m')).status, 404);
 assert.equal(priceReads.length, before);
 // D3 用户 2026-12-28 授权修复：非法百分号编码是客户端错误，返回 400 invalid_model（原先是通用 500），不读取价格。
 observed = await price(withReaders, '/internal/v1/model-prices/%ZZ');
 assert.equal(observed.status, 400); assert.equal(adminCode(observed), 'invalid_model');
 assert.equal(priceReads.length, before);

 const events = async (port: number, target: string, method = 'GET', extra: Record<string, string> = {}) => send(port, method, target, {headers: {...bearer, ...extra}});
 observed = await events(withReaders, '/internal/v1/support-events?after_seq=7', 'GET', {'X-Support-Operator-Token': 'mk-ops-1'});
 assert.deepEqual(observed.json, {code: 'ok', data: {events: []}, message: '成功'});
 assert.deepEqual(supportReads.at(-1), ['mk-ops-1', 7]);
 assert.equal(observed.headers['cache-control'], undefined, 'unlike model prices, no Cache-Control here');
 await events(withReaders, '/internal/v1/support-events');
 assert.deepEqual(supportReads.at(-1), ['', null]);
 await events(withReaders, '/internal/v1/support-events?after_seq=abc');
 assert.deepEqual(supportReads.at(-1), ['', NaN]);
 const reads = supportReads.length;
 for (const [target, method] of [['/internal/v1/support-events/', 'GET'], ['/internal/v1/Support-Events', 'GET'], ['/internal/v1/support-events', 'HEAD'], ['/internal/v1/support-events', 'POST']] as const) {
  assert.equal((await events(withReaders, target, method)).status, 404, method + ' ' + target);
 }
 assert.equal((await events(without, '/internal/v1/support-events')).status, 404);
 assert.equal(supportReads.length, reads);
});

test('credit orders: exact POST paths with a signed proof, otherwise 403 credit_approval_required; the principal is checked after the proof', async () => {
 const port = await serve(false, true), noSecret = await serve(false, false);
 const execute = '/internal/v1/credit-grant-orders/execute';
 const order = {order_id: 'o1', amount: 10};
 const actorHeader = principal(rootActor);
 const proof = (path: string, header = actorHeader, payload: unknown = order, key = secret) =>
  createHmac('sha256', key).update(JSON.stringify(['xyuno:business-credit-order:v1', 'POST', path, header, payload])).digest('hex');
 const attempt = async (at: number, target: string, extra: Record<string, string>, expectedStatus: number, expectedCode: string | undefined, method = 'POST', payload: unknown = order) =>
  check(at, {title: 'credit order', method, target, headers: {...bearer, ...jsonHeaders, ...extra}, body: JSON.stringify(payload), status: expectedStatus, code: expectedCode, handled: expectedStatus === 200});

 await attempt(port, execute, {'X-Review-Actor': actorHeader, 'X-Credit-Order-Proof': proof(execute)}, 200, 'ok');
 assert.equal(seen[0].path, execute); assert.equal(seen[0].method, 'POST'); assert.deepEqual(seen[0].body, order);
 await attempt(port, '/internal/v1/credit-grant-orders/receipt', {'X-Review-Actor': actorHeader, 'X-Credit-Order-Proof': proof('/internal/v1/credit-grant-orders/receipt')}, 200, 'ok');
 // Method, secret and proof failures are all the same code.
 for (const method of ['GET', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) await attempt(port, execute, {'X-Review-Actor': actorHeader, 'X-Credit-Order-Proof': proof(execute)}, 403, 'credit_approval_required', method);
 await attempt(noSecret, execute, {'X-Review-Actor': actorHeader, 'X-Credit-Order-Proof': proof(execute)}, 403, 'credit_approval_required');
 await attempt(port, execute, {'X-Review-Actor': actorHeader}, 403, 'credit_approval_required');
 await attempt(port, execute, {'X-Review-Actor': actorHeader, 'X-Credit-Order-Proof': 'not-hex'}, 403, 'credit_approval_required');
 await attempt(port, execute, {'X-Review-Actor': actorHeader, 'X-Credit-Order-Proof': proof(execute, actorHeader, {...order, amount: 11})}, 403, 'credit_approval_required');
 await attempt(port, execute, {'X-Review-Actor': actorHeader, 'X-Credit-Order-Proof': proof(execute, actorHeader, order, token)}, 403, 'credit_approval_required');
 await attempt(port, execute, {'X-Review-Actor': actorHeader, 'X-Credit-Order-Proof': proof('/internal/v1/credit-grant-orders/receipt')}, 403, 'credit_approval_required');
 // The proof is judged before the principal: a valid proof over a bad principal is invalid_principal, a bad proof over a bad principal is not.
 await attempt(port, execute, {'X-Review-Actor': 'garbage', 'X-Credit-Order-Proof': proof(execute, 'garbage')}, 403, 'invalid_principal');
 await attempt(port, execute, {'X-Review-Actor': 'garbage', 'X-Credit-Order-Proof': 'bad'}, 403, 'credit_approval_required');
 // The paths are exact on this route; anything else under the prefix is an unmapped path.
 for (const target of [execute + '/', '/internal/v1/Credit-Grant-Orders/execute', '/internal/v1/credit-grant-orders/other', '/internal/v1/credit-grant-orders']) {
  await attempt(port, target, {'X-Review-Actor': actorHeader, 'X-Credit-Order-Proof': proof(execute)}, 404, 'not_found');
 }
});
