import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createApiRouter, type ApiDependencies, type AdminRequest} from '../../src/api/router.js';
import {createHttpApp} from '../../src/api/http-app.js';
import {BusinessError} from '../../src/api/errors.js';
import type {HttpRole} from '../../src/api/route-policy.js';
import {AdminAuthorization} from '../../src/business/auth/admin-authorization.js';
import {AdminAuthorizationController} from '../../src/api/auth/admin-authorization.js';
import {listen, send, jsonHeaders, clientError, assertJsonFailureHeaders, assertFraming} from './helpers/route-characterization.js';

/**
 * Characterization of the Client router (`createApiRouter`) behind `createHttpApp`.
 * Every dependency is a recording stub, so the assertions pin which handler a request reaches
 * (the `calls` log), which error wins when several apply, and the failure headers.
 * Expected values are today's behavior, including behavior that looks accidental; see the notes at each test.
 */
const account = (id: string, identityKind: string, grants: string[]) => ({id, tenant_id: 'tenant-a', identityKind, credential: 'cred', grants});
const accounts: Record<string, ReturnType<typeof account>> = {
 'Bearer full': account('acct-full', 'gateway', ['history:read', 'history:write', 'chat:text']),
 'Bearer readonly': account('acct-readonly', 'gateway', ['history:read']),
 'Bearer nogrant': account('acct-nogrant', 'gateway', []),
 'Bearer local': account('acct-local', 'local', []),
 'Bearer suspended': account('acct-suspended', 'gateway', ['history:read', 'history:write']),
};
const operators: Record<string, {id: string; role: string; tenant_id: string | null}> = {
 'Bearer root-operator': {id: 'root', role: 'superadmin', tenant_id: null},
 'Bearer dealer-operator': {id: 'dealer', role: 'dealer', tenant_id: 'tenant-d'},
};

function fixture(options: {email?: boolean; ready?: Promise<void>; taxonomy?: boolean; moderation?: boolean} = {}) {
 const calls: string[] = [];
 const log = (entry: string) => { calls.push(entry); };
 const usage: {feature: string; result: string; error_code: unknown; has_account: boolean}[] = [];
 const email = options.email ? {
  config: {appId: 'app-1', legalVersion: ''},
  rotateSk: async () => { log('email.rotateSk'); return {rotated: true}; },
  handle: async (req: http.IncomingMessage, url: URL) => { log('email.handle ' + req.method + ' ' + url.pathname); return {handled: true}; },
 } : null;
 const sessions = {
  read: async () => { log('sessions.read'); return {account_id: 'acct', digest: 'd', credential: 'c', support_only: false}; },
  handle: async (req: http.IncomingMessage, url: URL) => { log('sessions.handle ' + req.method + ' ' + url.pathname); return undefined; },
  revoke: () => {}, cookie: () => {}, issue: () => ({}),
 };
 const hit = (name: string) => async () => { log(name); return {ok: name}; };
 const gateway = {
  bootstrap: async (authorization: string) => operators[authorization] ? {kind: 'ok' as const, principal: operators[authorization]} : {kind: 'unauthorized' as const},
  access: async () => ({kind: 'ok' as const, applications: []}),
 };
 const adminAuthorization = new AdminAuthorizationController(new AdminAuthorization(gateway as never),
  async token => ({id: 'support-' + token, role: 'admin', tenant_id: 'tenant-d', access: 'review_tickets'}));
 const dependencies = {
  adminAuthorization,
  ready: options.ready ?? Promise.resolve(),
  management: undefined, upstream: 'http://127.0.0.1:1',
  application: {
   presence: hit('application.presence'), localConsent: hit('application.localConsent'),
   standardModels: hit('application.standardModels'), synchronousChat: hit('application.synchronousChat'),
   models: hit('application.models'), capabilities: hit('application.capabilities'),
   enqueue: hit('application.enqueue'), requestTask: hit('application.requestTask'),
   voicePresence: async () => {},
  },
  resources: {me: hit('resources.me'), route: async (_account: unknown, method: string, path: string) => { log('resources.route ' + method + ' ' + path); return {resource: path}; }},
  sessions, email,
  identity: {authenticate: async (req: http.IncomingMessage) => {
   log('identity.authenticate');
   const found = accounts[String(req.headers.authorization)];
   if (!found) throw new BusinessError(401, 'unauthorized', '缺少或无效的凭据。');
   return found;
  }},
  product: {
   routes: [{methods: ['GET'], pattern: /^\/library\/collections$/}],
   enforcesRequestAccess: (method: string, path: string) => { log('product.enforcesRequestAccess ' + method + ' ' + path); return false; },
   enforce: async (acct: {id: string}, opts?: {kind: string}) => {
    log('product.enforce ' + (opts?.kind ?? '-'));
    if (acct.id === 'acct-suspended') throw new BusinessError(403, 'account_disabled', '账号已停用。');
   },
   handle: async (input: {method: string; path: string}) => { log('product.handle ' + input.method + ' ' + input.path); return undefined; },
   adminHandle: async () => undefined,
  },
  control: {adminHandle: async () => undefined, require: async (_account: unknown, capability: string) => { log('control.require ' + capability); }},
  registry: {manage: async (_req: unknown, path: string) => { log('registry.manage ' + path); return {managed: path}; }},
  voices: {
   stream: async (_account: unknown, id: string, res: http.ServerResponse) => { log('voices.stream ' + id); res.writeHead(200, {'Content-Type': 'audio/ogg'}); res.end('stream'); },
   handle: async (input: {method: string; path: string}) => { log('voices.handle ' + input.method + ' ' + input.path); return undefined; },
  },
  works: {preview: async (_account: unknown, _body: unknown, id?: string) => { log('works.preview ' + (id ?? '-')); return {preview: id ?? null}; }},
  assets: {upload: hit('assets.upload'), resolve: async (_a: unknown, id: string) => { log('assets.resolve ' + id); return {}; }, content: async (_a: unknown, id: string) => { log('assets.content ' + id); return {}; }},
  jobs: {
   assist: async (_a: unknown, kind: string) => { log('jobs.assist ' + kind); return {}; },
   cancel: async (_a: unknown, id: string) => { log('jobs.cancel ' + id); return {}; },
   get: async (_a: unknown, id: string) => { log('jobs.get ' + id); return {}; },
  },
  announcements: async (_account: unknown, id: string | undefined, query: URLSearchParams) => { log('announcements ' + (id ?? '-') + ' ' + query.toString()); return {announcement: id ?? null}; },
  generationInbox: hit('generationInbox'),
  exportAccount: hit('exportAccount'),
  conversationExtraRoute: async (input: {method: string; path: string}) => { log('conversationExtraRoute ' + input.method + ' ' + input.path); return undefined; },
  recordRequestUsage: async (input: {account?: unknown; feature: string; result: string; error_code: unknown}) => { usage.push({feature: input.feature, result: input.result, error_code: input.error_code, has_account: input.account !== undefined}); },
  moderation: options.moderation ? {enabled: true, token: hit('moderation.token'), report: hit('moderation.report')} : undefined,
  taxonomy: options.taxonomy ? async (query: URLSearchParams) => { log('taxonomy ' + query.toString()); return {items: []}; } : undefined,
 };
 const dispatched: AdminRequest[] = [];
 const route = createApiRouter(dependencies as unknown as ApiDependencies, async input => { dispatched.push(input); log('dispatchAdmin ' + input.method + ' ' + input.path); return {dispatched: input.path}; });
 return {calls, usage, dispatched, route};
}

async function serve(role: HttpRole, state: ReturnType<typeof fixture>) {
 const app = createHttpApp({health: async () => true, route: state.route}, error => error instanceof BusinessError
  ? {status: error.status, code: error.code, message: error.message, details: error.extra || error.details} : undefined, role);
 return listen(http.createServer(app));
}

type Row = {
 title: string; method: string; target: string; auth?: string; headers?: Record<string, string>; body?: string;
 status: number; code?: string; calls?: string[];
};
const full = 'Bearer full';

async function check(port: number, state: ReturnType<typeof fixture>, row: Row) {
 state.calls.length = 0;
 const headers = {...(row.auth ? {Authorization: row.auth} : {}), ...row.headers};
 const observed = await send(port, row.method, row.target, {headers, body: row.body});
 const label = row.title + ' [' + row.method + ' ' + row.target + ']';
 assert.equal(observed.status, row.status, label + ' status; body=' + observed.text);
 if (row.code !== undefined) assert.equal(clientError(observed), row.code, label + ' code');
 if (row.calls !== undefined) assert.deepEqual(state.calls, row.calls, label + ' handler calls');
 return observed;
}
const withBody = (row: Row): Row => ({headers: jsonHeaders, body: '{}', ...row});

// The handler calls a request makes before and after the generic dispatch chain.
const entry = (method: string, pathname: string, kind = 'read') => ['identity.authenticate', 'product.enforcesRequestAccess ' + method + ' ' + pathname, 'product.enforce ' + kind];
const chain = (method: string, path: string) => ['product.handle ' + method + ' ' + path, 'voices.handle ' + method + ' ' + path, 'conversationExtraRoute ' + method + ' ' + path];
const fallback = (method: string, pathname: string, path: string, kind = 'read') => [...entry(method, pathname, kind), ...chain(method, path), 'resources.route ' + method + ' ' + path];

test('unowned paths stop in the transport layer with 404 before any handler runs', async t => {
 const state = fixture();
 const server = await serve('legacy', state);
 t.after(server.close);
 const notFound = (title: string, target: string, method = 'GET'): Row => ({title, method, target, auth: full, status: 404, code: 'not_found', calls: []});
 for (const row of [
  notFound('root', '/'), notFound('unknown prefix', '/foo'), notFound('prefix without slash', '/api/v1'),
  notFound('prefix case', '/API/v1/me'), notFound('prefix case v1', '/api/V1/me'),
  notFound('double slash inside prefix', '/api//v1/me'),
  // `//host/path` is an authority in WHATWG URL parsing, so the owned prefix is lost.
  notFound('leading double slash reads as authority', '//api/v1/me'),
  notFound('leading double slash before models', '//v1/models'),
  notFound('v1 models with slash', '/v1/models/'), notFound('v1 models case', '/V1/models'),
  notFound('chat completions with slash', '/v1/chat/completions/', 'POST'),
  notFound('chat completions case', '/V1/chat/completions', 'POST'),
  notFound('admin prefix without slash', '/admin/v1'), notFound('admin prefix case', '/Admin/v1/product/overview'),
  notFound('internal prefix on public listener', '/internal/v1/business-admin/product/overview'),
 ]) {
  const observed = await check(server.port, state, row);
  assertJsonFailureHeaders(observed);
  assertFraming(observed);
  assert.equal(observed.json.error.message, '业务接口不存在。');
  assert.equal(observed.headers.allow, undefined, 'a 404 carries no Allow header');
 }
});

test('the client listener owns only client paths; admin paths 404 there but reach the router on the legacy listener', async t => {
 const legacy = fixture(), client = fixture();
 const legacyServer = await serve('legacy', legacy), clientServer = await serve('client', client);
 t.after(legacyServer.close); t.after(clientServer.close);
 await check(clientServer.port, client, {title: 'admin on client listener', method: 'GET', target: '/admin/v1/providers', auth: full, status: 404, code: 'not_found', calls: []});
 await check(clientServer.port, client, {title: 'client path on client listener', method: 'GET', target: '/api/v1/me', auth: full, status: 200, calls: [...entry('GET', '/api/v1/me'), 'resources.me']});
 await check(legacyServer.port, legacy, {title: 'admin on legacy listener', method: 'GET', target: '/admin/v1/providers', auth: full, status: 200, calls: ['registry.manage /providers']});
});

test('health probes are exact and answered before any router handler', async t => {
 const state = fixture();
 const server = await serve('legacy', state);
 t.after(server.close);
 for (const target of ['/healthz', '/readyz', '/app2-api/health']) {
  const get = await send(server.port, 'GET', target);
  assert.equal(get.status, 200, target);
  assert.deepEqual(state.calls, []);
 }
 // Another method, a trailing slash and another case are unowned paths, not 405.
 assert.equal((await send(server.port, 'POST', '/healthz', {headers: jsonHeaders, body: '{}'})).status, 404);
 assert.equal((await send(server.port, 'HEAD', '/healthz')).status, 404);
 assert.equal((await send(server.port, 'GET', '/healthz/')).status, 404);
 assert.equal((await send(server.port, 'GET', '/Healthz')).status, 404);
 assert.deepEqual(state.calls, []);
});

test('transport checks run before the router: ownership 404, then content type 415, JSON 400, size 413, then authentication', async t => {
 const state = fixture();
 const server = await serve('legacy', state);
 t.after(server.close);
 const rows: Row[] = [
  // Everything except GET and HEAD needs a JSON content type, even OPTIONS and DELETE without a body.
  {title: 'OPTIONS without content type', method: 'OPTIONS', target: '/api/v1/me', auth: full, status: 415, code: 'invalid_content_type', calls: []},
  {title: 'DELETE without content type', method: 'DELETE', target: '/api/v1/me', auth: full, status: 415, code: 'invalid_content_type', calls: []},
  {title: 'POST with text/plain', method: 'POST', target: '/api/v1/works', auth: full, headers: {'Content-Type': 'text/plain'}, body: '{}', status: 415, code: 'invalid_content_type', calls: []},
  {title: 'content type is case-insensitive and may carry a charset', method: 'POST', target: '/api/v1/presence', headers: {'Content-Type': 'Application/JSON; charset=utf-8'}, body: '{}', status: 200, calls: ['application.presence']},
  {title: '415 wins over the missing credential', method: 'POST', target: '/api/v1/works', status: 415, code: 'invalid_content_type', calls: []},
  {title: 'invalid JSON wins over the missing credential', method: 'POST', target: '/api/v1/works', headers: jsonHeaders, body: '{', status: 400, code: 'invalid_json', calls: []},
  {title: 'empty body parses as an empty object', method: 'POST', target: '/api/v1/presence', headers: jsonHeaders, body: '', status: 200, calls: ['application.presence']},
  {title: 'unowned path wins over the missing content type', method: 'POST', target: '/foo', status: 404, code: 'not_found', calls: []},
  {title: 'GET ignores content type and body', method: 'GET', target: '/api/v1/me', auth: full, headers: {'Content-Type': 'text/plain'}, body: 'not json', status: 200, calls: [...entry('GET', '/api/v1/me'), 'resources.me']},
  {title: 'auth bodies are limited to 8192 bytes', method: 'POST', target: '/api/v1/auth/login', headers: jsonHeaders, body: JSON.stringify({pad: 'x'.repeat(8200)}), status: 413, code: 'request_too_large', calls: []},
  {title: 'the same body passes on a non-auth path', method: 'POST', target: '/api/v1/presence', headers: jsonHeaders, body: JSON.stringify({pad: 'x'.repeat(8200)}), status: 200, calls: ['application.presence']},
  {title: 'the auth limit follows the raw target, so a double slash escapes it', method: 'POST', target: '/api//v1/auth/login', headers: jsonHeaders, body: JSON.stringify({pad: 'x'.repeat(8200)}), status: 404, code: 'not_found', calls: []},
 ];
 for (const row of rows) await check(server.port, state, row);
});

test('failure responses are written with a fixed header set, chunked, without Content-Length; only a 405 carries Allow', async t => {
 const state = fixture();
 const server = await serve('legacy', state);
 t.after(server.close);
 for (const row of [
  {title: '401', method: 'GET', target: '/api/v1/me', status: 401, code: 'unauthorized'},
  {title: '405', method: 'PUT', target: '/api/v1/me', auth: full, headers: jsonHeaders, body: '{}', status: 405, code: 'method_not_allowed'},
  {title: '403', method: 'GET', target: '/api/v1/works', auth: 'Bearer nogrant', status: 403, code: 'permission_denied'},
 ] as Row[]) {
  const observed = await check(server.port, state, row);
  assertJsonFailureHeaders(observed);
  assertFraming(observed);
  // Q13/D3 用户 2026-12-28 授权：405 带 Allow 头，其余失败仍然没有。
  assert.equal(observed.headers.allow, row.status === 405 ? 'GET, POST, PATCH, DELETE' : undefined, row.title + ' Allow header');
  assert.equal(observed.headers['access-control-allow-origin'], undefined);
 }
 // A successful JSON response uses the same writer and therefore the same framing.
 const ok = await check(server.port, state, {title: '200', method: 'GET', target: '/api/v1/me', auth: full, status: 200});
 assertJsonFailureHeaders(ok);
 assertFraming(ok);
});

test('HEAD and OPTIONS are never answered by the framework: HEAD reaches the router and gets 405 with no body, OPTIONS needs a JSON body first', async t => {
 const state = fixture();
 const server = await serve('legacy', state);
 t.after(server.close);
 const head = await check(server.port, state, {title: 'HEAD authenticated', method: 'HEAD', target: '/api/v1/me', auth: full, status: 405, code: undefined, calls: entry('HEAD', '/api/v1/me')});
 assert.equal(head.text, '');
 assertFraming(head, true);
 // Q13/D3 用户 2026-12-28 授权：HEAD 的 405 也带 Allow 头。
 assert.equal(head.headers.allow, 'GET, POST, PATCH, DELETE');
 await check(server.port, state, {title: 'HEAD without credential', method: 'HEAD', target: '/api/v1/me', status: 401, calls: ['identity.authenticate']});
 await check(server.port, state, withBody({title: 'OPTIONS with JSON body', method: 'OPTIONS', target: '/api/v1/me', auth: full, status: 405, code: 'method_not_allowed', calls: entry('OPTIONS', '/api/v1/me')}));
 await check(server.port, state, withBody({title: 'OPTIONS without credential', method: 'OPTIONS', target: '/api/v1/me', status: 401, code: 'unauthorized', calls: ['identity.authenticate']}));
 await check(server.port, state, {title: 'preflight-style OPTIONS has no content type', method: 'OPTIONS', target: '/api/v1/me', headers: {Origin: 'http://example.test', 'Access-Control-Request-Method': 'GET'}, status: 415, code: 'invalid_content_type', calls: []});
 // The method check does not depend on the path: HEAD on the public legal route is also 405, without authentication.
 await check(server.port, state, {title: 'HEAD legal', method: 'HEAD', target: '/api/v1/legal', status: 405, calls: []});
 await check(server.port, state, {title: 'HEAD health is unowned', method: 'HEAD', target: '/healthz', status: 404, calls: []});
});

test('first error: credential, local-account gate, account status, method, then grants, for the same request', async t => {
 const state = fixture();
 const server = await serve('legacy', state);
 t.after(server.close);
 const put = (auth: string | undefined, target = '/api/v1/works'): Row => withBody({title: 'PUT ' + auth, method: 'PUT', target, auth, status: 0});
 const expectations: [string | undefined, number, string, string[]][] = [
  // PUT is not an allowed method. Each credential decides how far the request gets before 405 or another error is raised.
  [undefined, 401, 'unauthorized', ['identity.authenticate']],
  ['Bearer local', 403, 'resource_not_granted', ['identity.authenticate']],
  ['Bearer suspended', 403, 'account_disabled', entry('PUT', '/api/v1/works')],
  ['Bearer nogrant', 405, 'method_not_allowed', entry('PUT', '/api/v1/works')],
  [full, 405, 'method_not_allowed', entry('PUT', '/api/v1/works')],
 ];
 for (const [auth, status, code, calls] of expectations) await check(server.port, state, {...put(auth), status, code, calls});
 // For an allowed method the grant check comes after the product access check and before every product handler.
 await check(server.port, state, withBody({title: 'POST without write grant', method: 'POST', target: '/api/v1/works', auth: 'Bearer readonly', status: 403, code: 'permission_denied', calls: entry('POST', '/api/v1/works')}));
 await check(server.port, state, {title: 'GET without read grant', method: 'GET', target: '/api/v1/works', auth: 'Bearer nogrant', status: 403, code: 'permission_denied', calls: entry('GET', '/api/v1/works')});
 await check(server.port, state, {title: 'me, models, capabilities and export are answered before the grant check', method: 'GET', target: '/api/v1/me', auth: 'Bearer nogrant', status: 200, calls: [...entry('GET', '/api/v1/me'), 'resources.me']});
 await check(server.port, state, {title: 'generated results are behind the grant check', method: 'GET', target: '/api/v1/me/generated-results', auth: 'Bearer nogrant', status: 403, code: 'permission_denied', calls: entry('GET', '/api/v1/me/generated-results')});
 await check(server.port, state, {title: 'GET with read grant only', method: 'GET', target: '/api/v1/works', auth: 'Bearer readonly', status: 200, calls: fallback('GET', '/api/v1/works', '/works')});
 await check(server.port, state, withBody({title: 'DELETE passes the method check', method: 'DELETE', target: '/api/v1/works/w1', auth: full, status: 200, calls: fallback('DELETE', '/api/v1/works/w1', '/works/w1')}));
 await check(server.port, state, withBody({title: 'PATCH passes the method check', method: 'PATCH', target: '/api/v1/works/w1', auth: full, status: 200, calls: fallback('PATCH', '/api/v1/works/w1', '/works/w1')}));
 // Local accounts may only use an allow-list, and only GET or POST.
 await check(server.port, state, {title: 'local account GET on an allowed read', method: 'GET', target: '/api/v1/me', auth: 'Bearer local', status: 200, calls: [...entry('GET', '/api/v1/me'), 'resources.me']});
 await check(server.port, state, {title: 'local account GET on a gateway-only path', method: 'GET', target: '/api/v1/voices', auth: 'Bearer local', status: 403, code: 'resource_not_granted', calls: ['identity.authenticate']});
 await check(server.port, state, withBody({title: 'local account POST on an allowed write', method: 'POST', target: '/api/v1/account/activity', auth: 'Bearer local', status: 200, calls: fallback('POST', '/api/v1/account/activity', '/account/activity', 'read')}));
 await check(server.port, state, {title: 'local account allow-list is exact: trailing slash', method: 'GET', target: '/api/v1/me/', auth: 'Bearer local', status: 403, code: 'resource_not_granted', calls: ['identity.authenticate']});
 await check(server.port, state, {title: 'local account allow-list is exact: case', method: 'GET', target: '/api/v1/Me', auth: 'Bearer local', status: 403, code: 'resource_not_granted', calls: ['identity.authenticate']});
 await check(server.port, state, withBody({title: 'local account DELETE', method: 'DELETE', target: '/api/v1/me', auth: 'Bearer local', status: 403, code: 'resource_not_granted', calls: ['identity.authenticate']}));
});

test('trailing slash, case and double slash are not normalized: the route-specific checks are skipped and the generic resource route receives the raw path', async t => {
 const state = fixture();
 const server = await serve('legacy', state);
 t.after(server.close);
 const get = (title: string, target: string, calls: string[]): Row => ({title, method: 'GET', target, auth: full, status: 200, calls});
 for (const row of [
  get('exact', '/api/v1/me', [...entry('GET', '/api/v1/me'), 'resources.me']),
  get('trailing slash', '/api/v1/me/', fallback('GET', '/api/v1/me/', '/me/')),
  get('case', '/api/v1/ME', fallback('GET', '/api/v1/ME', '/ME')),
  get('double slash before the segment', '/api/v1//me', fallback('GET', '/api/v1//me', '//me')),
  get('query string stays out of the path', '/api/v1/me?view=directory', [...entry('GET', '/api/v1/me'), 'resources.me']),
  get('trailing slash with query', '/api/v1/me/?view=directory', fallback('GET', '/api/v1/me/', '/me/')),
  get('models exact', '/api/v1/models', [...entry('GET', '/api/v1/models'), 'application.models']),
  get('models trailing slash', '/api/v1/models/', fallback('GET', '/api/v1/models/', '/models/')),
  get('capabilities exact', '/api/v1/capabilities', [...entry('GET', '/api/v1/capabilities'), 'application.capabilities']),
  get('capabilities case', '/api/v1/Capabilities', fallback('GET', '/api/v1/Capabilities', '/Capabilities')),
  get('export exact', '/api/v1/me/export', [...entry('GET', '/api/v1/me/export'), 'exportAccount']),
  get('export trailing slash', '/api/v1/me/export/', fallback('GET', '/api/v1/me/export/', '/me/export/')),
  get('generated results exact', '/api/v1/me/generated-results', [...entry('GET', '/api/v1/me/generated-results'), 'generationInbox']),
  get('generated results trailing slash', '/api/v1/me/generated-results/', fallback('GET', '/api/v1/me/generated-results/', '/me/generated-results/')),
 ]) await check(server.port, state, row);
});

test('/v1/models and /v1/chat/completions: exact method gates, and the other methods are 404 instead of reaching the resource route with a truncated path', async t => {
 const state = fixture();
 const server = await serve('legacy', state);
 t.after(server.close);
 await check(server.port, state, {title: 'models GET', method: 'GET', target: '/v1/models', auth: full, status: 200, calls: [...entry('GET', '/v1/models'), 'application.standardModels']});
 await check(server.port, state, withBody({title: 'chat POST', method: 'POST', target: '/v1/chat/completions', auth: full, status: 200, calls: [...entry('POST', '/v1/chat/completions'), 'application.synchronousChat']}));
 // D3 用户 2026-12-28 授权修复：'/v1/...' 路径不再被截掉 '/api/v1'.length 个字符后当作 'els'、't/completions' 进入 resources；
 // 与未知的 /api/v1 路径一样返回 404「业务接口不存在。」，访问检查与权限门槛的顺序不变。
 const missing = async (row: Row) => assert.equal((await check(server.port, state, {...row, status: 404, code: 'not_found'})).text.includes('业务接口不存在。'), true, row.title + ' message');
 await missing(withBody({title: 'models POST', method: 'POST', target: '/v1/models', auth: full, calls: entry('POST', '/v1/models')}));
 await missing({title: 'chat GET', method: 'GET', target: '/v1/chat/completions', auth: full, calls: entry('GET', '/v1/chat/completions')});
 // The history permission gate still runs first, as it does for an unknown /api/v1 path.
 await check(server.port, state, withBody({title: 'models POST without the write grant', method: 'POST', target: '/v1/models', auth: 'Bearer nogrant', status: 403, code: 'permission_denied', calls: entry('POST', '/v1/models')}));
 await check(server.port, state, withBody({title: 'models PUT', method: 'PUT', target: '/v1/models', auth: full, status: 405, code: 'method_not_allowed', calls: entry('PUT', '/v1/models')}));
});
test('announcements: GET only, matched on the raw path; other forms fall through to the generic chain', async t => {
 const state = fixture();
 const server = await serve('legacy', state);
 t.after(server.close);
 const e = (method: string, pathname: string) => entry(method, pathname);
 for (const row of [
  {title: 'list', method: 'GET', target: '/api/v1/announcements', auth: full, status: 200, calls: [...e('GET', '/api/v1/announcements'), 'announcements - ']},
  {title: 'detail with query', method: 'GET', target: '/api/v1/announcements/a1?x=1', auth: full, status: 200, calls: [...e('GET', '/api/v1/announcements/a1'), 'announcements a1 x=1']},
  {title: 'trailing slash falls through', method: 'GET', target: '/api/v1/announcements/', auth: full, status: 200, calls: fallback('GET', '/api/v1/announcements/', '/announcements/')},
  {title: 'detail trailing slash falls through', method: 'GET', target: '/api/v1/announcements/a1/', auth: full, status: 200, calls: fallback('GET', '/api/v1/announcements/a1/', '/announcements/a1/')},
  {title: 'nested path falls through', method: 'GET', target: '/api/v1/announcements/a1/read', auth: full, status: 200, calls: fallback('GET', '/api/v1/announcements/a1/read', '/announcements/a1/read')},
  {title: 'case falls through', method: 'GET', target: '/api/v1/Announcements', auth: full, status: 200, calls: fallback('GET', '/api/v1/Announcements', '/Announcements')},
  {title: 'double slash falls through', method: 'GET', target: '/api/v1//announcements', auth: full, status: 200, calls: fallback('GET', '/api/v1//announcements', '//announcements')},
  {title: 'HEAD is 405 after the access check', method: 'HEAD', target: '/api/v1/announcements', auth: full, status: 405, calls: e('HEAD', '/api/v1/announcements')},
  {title: 'HEAD without credential is 401', method: 'HEAD', target: '/api/v1/announcements', status: 401, calls: ['identity.authenticate']},
  {title: 'local account may GET', method: 'GET', target: '/api/v1/announcements/a1', auth: 'Bearer local', status: 200, calls: [...e('GET', '/api/v1/announcements/a1'), 'announcements a1 ']},
  {title: 'local account HEAD is stopped by the local gate before 405', method: 'HEAD', target: '/api/v1/announcements', auth: 'Bearer local', status: 403, calls: ['identity.authenticate']},
  {title: 'read grant is not required for the announcement branch', method: 'GET', target: '/api/v1/announcements', auth: 'Bearer nogrant', status: 200, calls: [...e('GET', '/api/v1/announcements'), 'announcements - ']},
  {title: 'suspended account is stopped before the method check', method: 'GET', target: '/api/v1/announcements', auth: 'Bearer suspended', status: 403, code: 'account_disabled', calls: e('GET', '/api/v1/announcements')},
 ] as Row[]) await check(server.port, state, row);
 await check(server.port, state, withBody({title: 'POST is 405', method: 'POST', target: '/api/v1/announcements', auth: full, status: 405, code: 'method_not_allowed', calls: e('POST', '/api/v1/announcements')}));
 await check(server.port, state, withBody({title: 'POST by a local account is 403 (not on the write allow-list)', method: 'POST', target: '/api/v1/announcements', auth: 'Bearer local', status: 403, code: 'resource_not_granted', calls: ['identity.authenticate']}));
 await check(server.port, state, withBody({title: 'DELETE is 405', method: 'DELETE', target: '/api/v1/announcements/a1', auth: full, status: 405, code: 'method_not_allowed', calls: e('DELETE', '/api/v1/announcements/a1')}));
});

test('taxonomy and moderation: method gate, query validation and availability are checked in this order', async t => {
 const bare = fixture(), configured = fixture({taxonomy: true, moderation: true});
 const bareServer = await serve('legacy', bare), configuredServer = await serve('legacy', configured);
 t.after(bareServer.close); t.after(configuredServer.close);
 const q = '?scope=character&surface=create';
 const e = (method: string, pathname: string) => entry(method, pathname);
 for (const row of [
  {title: 'taxonomy unavailable', method: 'GET', target: '/api/v1/taxonomy' + q, auth: full, status: 503, code: 'taxonomy_unavailable', calls: e('GET', '/api/v1/taxonomy')},
  {title: 'invalid query is reported before unavailability', method: 'GET', target: '/api/v1/taxonomy', auth: full, status: 400, code: 'invalid_query', calls: e('GET', '/api/v1/taxonomy')},
  {title: 'bad kind', method: 'GET', target: '/api/v1/taxonomy' + q + '&kind=x', auth: full, status: 400, code: 'invalid_kind', calls: e('GET', '/api/v1/taxonomy')},
  {title: 'method is checked before the query', method: 'HEAD', target: '/api/v1/taxonomy', auth: full, status: 405, calls: e('HEAD', '/api/v1/taxonomy')},
  {title: 'trailing slash falls through', method: 'GET', target: '/api/v1/taxonomy/' + q, auth: full, status: 200, calls: fallback('GET', '/api/v1/taxonomy/', '/taxonomy/')},
  {title: 'case falls through', method: 'GET', target: '/api/v1/Taxonomy' + q, auth: full, status: 200, calls: fallback('GET', '/api/v1/Taxonomy', '/Taxonomy')},
 ] as Row[]) await check(bareServer.port, bare, row);
 await check(bareServer.port, bare, withBody({title: 'POST is 405 before validation', method: 'POST', target: '/api/v1/taxonomy', auth: full, status: 405, code: 'method_not_allowed', calls: e('POST', '/api/v1/taxonomy')}));
 await check(configuredServer.port, configured, {title: 'taxonomy served', method: 'GET', target: '/api/v1/taxonomy' + q, auth: full, status: 200, calls: [...e('GET', '/api/v1/taxonomy'), 'taxonomy scope=character&surface=create']});
 // Moderation: the capability gate returns a different code per method, and a wrong method on the same path is not a 405.
 await check(bareServer.port, bare, {title: 'moderation token while disabled', method: 'GET', target: '/api/v1/moderation/token', auth: full, status: 403, code: 'moderation_unavailable', calls: e('GET', '/api/v1/moderation/token')});
 await check(bareServer.port, bare, withBody({title: 'moderation report while disabled', method: 'POST', target: '/api/v1/moderation/report', auth: full, status: 403, code: 'permission_denied', calls: e('POST', '/api/v1/moderation/report')}));
 await check(configuredServer.port, configured, {title: 'moderation token', method: 'GET', target: '/api/v1/moderation/token', auth: full, status: 200, calls: [...e('GET', '/api/v1/moderation/token'), 'moderation.token']});
 await check(configuredServer.port, configured, {title: 'moderation token without chat grant', method: 'GET', target: '/api/v1/moderation/token', auth: 'Bearer readonly', status: 403, code: 'moderation_unavailable', calls: e('GET', '/api/v1/moderation/token')});
 await check(configuredServer.port, configured, withBody({title: 'wrong method on the report path falls through', method: 'DELETE', target: '/api/v1/moderation/report', auth: full, status: 200, calls: fallback('DELETE', '/api/v1/moderation/report', '/moderation/report')}));
 await check(configuredServer.port, configured, {title: 'trailing slash falls through', method: 'GET', target: '/api/v1/moderation/token/', auth: full, status: 200, calls: fallback('GET', '/api/v1/moderation/token/', '/moderation/token/')});
 await check(configuredServer.port, configured, {title: 'local account is stopped by the allow-list when the path differs', method: 'GET', target: '/api/v1/moderation/token/', auth: 'Bearer local', status: 403, code: 'resource_not_granted', calls: ['identity.authenticate']});
});

test('voices, jobs and assets: the dispatch chain order, and exact-match gates on the stripped path', async t => {
 const state = fixture();
 const server = await serve('legacy', state);
 t.after(server.close);
 const e = (method: string, pathname: string, kind = 'read') => entry(method, pathname, kind);
 const rows: Row[] = [
  {title: 'voice list reaches product, then voices', method: 'GET', target: '/api/v1/voices', auth: full, status: 200, calls: fallback('GET', '/api/v1/voices', '/voices')},
  {title: 'voice stream', method: 'GET', target: '/api/v1/voices/jobs/j1/stream', auth: full, status: 200, calls: [...e('GET', '/api/v1/voices/jobs/j1/stream'), ...chain('GET', '/voices/jobs/j1/stream').slice(0, 1), 'voices.stream j1']},
  {title: 'voice stream trailing slash is not a stream', method: 'GET', target: '/api/v1/voices/jobs/j1/stream/', auth: full, status: 200, calls: fallback('GET', '/api/v1/voices/jobs/j1/stream/', '/voices/jobs/j1/stream/')},
  {title: 'voice stream case', method: 'GET', target: '/api/v1/Voices/jobs/j1/stream', auth: full, status: 200, calls: fallback('GET', '/api/v1/Voices/jobs/j1/stream', '/Voices/jobs/j1/stream')},
  {title: 'voice stream HEAD', method: 'HEAD', target: '/api/v1/voices/jobs/j1/stream', auth: full, status: 405, calls: e('HEAD', '/api/v1/voices/jobs/j1/stream')},
  {title: 'voice stream POST goes to the voices handler', method: 'POST', target: '/api/v1/voices/jobs/j1/stream', auth: full, headers: jsonHeaders, body: '{}', status: 200, calls: fallback('POST', '/api/v1/voices/jobs/j1/stream', '/voices/jobs/j1/stream')},
  {title: 'task read', method: 'GET', target: '/api/v1/tasks/t1', auth: full, status: 200, calls: [...e('GET', '/api/v1/tasks/t1'), ...chain('GET', '/tasks/t1'), 'jobs.get t1']},
  // Routes matched on the segment list ignore empty segments, so a trailing or doubled slash still reaches the handler.
  {title: 'task read trailing slash', method: 'GET', target: '/api/v1/tasks/t1/', auth: full, status: 200, calls: [...e('GET', '/api/v1/tasks/t1/'), ...chain('GET', '/tasks/t1/'), 'jobs.get t1']},
  {title: 'task read double slash', method: 'GET', target: '/api/v1/tasks//t1', auth: full, status: 200, calls: [...e('GET', '/api/v1/tasks//t1'), ...chain('GET', '/tasks//t1'), 'jobs.get t1']},
  {title: 'task read case', method: 'GET', target: '/api/v1/Tasks/t1', auth: full, status: 200, calls: fallback('GET', '/api/v1/Tasks/t1', '/Tasks/t1')},
  {title: 'task cancel with trailing slash', method: 'POST', target: '/api/v1/tasks/t1/cancel/', auth: full, headers: jsonHeaders, body: '{}', status: 200, calls: [...e('POST', '/api/v1/tasks/t1/cancel/'), ...chain('POST', '/tasks/t1/cancel/'), 'jobs.cancel t1']},
  {title: 'request read', method: 'GET', target: '/api/v1/requests/r1', auth: full, status: 200, calls: [...e('GET', '/api/v1/requests/r1'), ...chain('GET', '/requests/r1'), 'application.requestTask']},
  {title: 'assist needs the capability first', method: 'POST', target: '/api/v1/assist/polish', auth: full, headers: jsonHeaders, body: '{}', status: 200, calls: [...e('POST', '/api/v1/assist/polish'), ...chain('POST', '/assist/polish'), 'control.require assist.polish', 'jobs.assist polish']},
  {title: 'assist with a trailing slash', method: 'POST', target: '/api/v1/assist/polish/', auth: full, headers: jsonHeaders, body: '{}', status: 200, calls: [...e('POST', '/api/v1/assist/polish/'), ...chain('POST', '/assist/polish/'), 'control.require assist.polish', 'jobs.assist polish']},
  {title: 'assist with an unknown kind', method: 'POST', target: '/api/v1/assist/rewrite', auth: full, headers: jsonHeaders, body: '{}', status: 200, calls: fallback('POST', '/api/v1/assist/rewrite', '/assist/rewrite')},
  {title: 'conversation turn is queued', method: 'POST', target: '/api/v1/conversations/c1/turns', auth: full, headers: jsonHeaders, body: '{}', status: 200, calls: [...e('POST', '/api/v1/conversations/c1/turns'), ...chain('POST', '/conversations/c1/turns'), 'application.enqueue']},
  {title: 'conversation turn trailing slash', method: 'POST', target: '/api/v1/conversations/c1/turns/', auth: full, headers: jsonHeaders, body: '{}', status: 200, calls: [...e('POST', '/api/v1/conversations/c1/turns/'), ...chain('POST', '/conversations/c1/turns/'), 'application.enqueue']},
  {title: 'conversation turn case', method: 'POST', target: '/api/v1/Conversations/c1/turns', auth: full, headers: jsonHeaders, body: '{}', status: 200, calls: fallback('POST', '/api/v1/Conversations/c1/turns', '/Conversations/c1/turns')},
  {title: 'conversation turn by GET', method: 'GET', target: '/api/v1/conversations/c1/turns', auth: full, status: 200, calls: fallback('GET', '/api/v1/conversations/c1/turns', '/conversations/c1/turns')},
  {title: 'asset content', method: 'GET', target: '/api/v1/assets/a1/content', auth: full, status: 200, calls: [...e('GET', '/api/v1/assets/a1/content'), ...chain('GET', '/assets/a1/content'), 'assets.content a1']},
  {title: 'asset content rejects any query parameter', method: 'GET', target: '/api/v1/assets/a1/content?w=1', auth: full, status: 400, code: 'invalid_field', calls: [...e('GET', '/api/v1/assets/a1/content'), ...chain('GET', '/assets/a1/content')]},
  {title: 'asset resolve', method: 'GET', target: '/api/v1/assets/a1', auth: full, status: 200, calls: [...e('GET', '/api/v1/assets/a1'), ...chain('GET', '/assets/a1'), 'assets.resolve a1']},
  {title: 'asset resolve trailing slash', method: 'GET', target: '/api/v1/assets/a1/', auth: full, status: 200, calls: [...e('GET', '/api/v1/assets/a1/'), ...chain('GET', '/assets/a1/'), 'assets.resolve a1']},
  {title: 'asset upload needs the exact path', method: 'POST', target: '/api/v1/assets/', auth: full, headers: jsonHeaders, body: '{}', status: 200, calls: fallback('POST', '/api/v1/assets/', '/assets/')},
  {title: 'asset upload', method: 'POST', target: '/api/v1/assets', auth: full, headers: jsonHeaders, body: '{}', status: 200, calls: [...e('POST', '/api/v1/assets'), ...chain('POST', '/assets'), 'assets.upload']},
 ];
 for (const row of rows) await check(server.port, state, row);
 // The stream handler writes its own response; the router returns nothing and http-app must not add a second one.
 const stream = await send(server.port, 'GET', '/api/v1/voices/jobs/j1/stream', {headers: {Authorization: full}});
 assert.equal(stream.headers['content-type'], 'audio/ogg');
 assert.equal(stream.text, 'stream');
});

test('presentation preview is a POST that needs only the read grant, and is matched after the product, voices and conversation handlers', async t => {
 const state = fixture();
 const server = await serve('legacy', state);
 t.after(server.close);
 const e = (method: string, pathname: string) => entry(method, pathname);
 for (const row of [
  withBody({title: 'preview with read grant', method: 'POST', target: '/api/v1/works/preview', auth: 'Bearer readonly', status: 200, calls: [...e('POST', '/api/v1/works/preview'), ...chain('POST', '/works/preview'), 'works.preview -']}),
  withBody({title: 'preview of a stored work', method: 'POST', target: '/api/v1/works/w1/preview', auth: 'Bearer readonly', status: 200, calls: [...e('POST', '/api/v1/works/w1/preview'), ...chain('POST', '/works/w1/preview'), 'works.preview w1']}),
  // The preview test uses the segment list, so a trailing slash is still a preview; the case is not.
  withBody({title: 'preview with a trailing slash', method: 'POST', target: '/api/v1/works/preview/', auth: 'Bearer readonly', status: 200, calls: [...e('POST', '/api/v1/works/preview/'), ...chain('POST', '/works/preview/'), 'works.preview -']}),
  withBody({title: 'preview case needs the write grant', method: 'POST', target: '/api/v1/Works/preview', auth: 'Bearer readonly', status: 403, code: 'permission_denied', calls: e('POST', '/api/v1/Works/preview')}),
  withBody({title: 'another write on works needs the write grant', method: 'POST', target: '/api/v1/works', auth: 'Bearer readonly', status: 403, code: 'permission_denied', calls: e('POST', '/api/v1/works')}),
  withBody({title: 'PATCH on the preview path needs the write grant', method: 'PATCH', target: '/api/v1/works/preview', auth: 'Bearer readonly', status: 403, code: 'permission_denied', calls: e('PATCH', '/api/v1/works/preview')}),
 ]) await check(server.port, state, row);
});

test('/api/v1/auth, presence and the readiness gate', async t => {
 const bare = fixture(), mail = fixture({email: true});
 const bareServer = await serve('legacy', bare), mailServer = await serve('legacy', mail);
 t.after(bareServer.close); t.after(mailServer.close);
 for (const row of [
  {title: 'rotate-sk with the wrong method is 405 before anything else', method: 'GET', target: '/api/v1/auth/rotate-sk', status: 405, code: 'method_not_allowed', calls: []},
  withBody({title: 'rotate-sk without the email service', method: 'POST', target: '/api/v1/auth/rotate-sk', status: 503, code: 'email_auth_unavailable', calls: []}),
  withBody({title: 'rotate-sk trailing slash is delegated to the session handler', method: 'POST', target: '/api/v1/auth/rotate-sk/', status: 503, code: 'email_auth_unavailable', calls: ['sessions.handle POST /api/v1/auth/rotate-sk/']}),
  {title: 'capabilities without email', method: 'GET', target: '/api/v1/auth/capabilities', status: 200, calls: ['sessions.handle GET /api/v1/auth/capabilities']},
  {title: 'capabilities trailing slash', method: 'GET', target: '/api/v1/auth/capabilities/', status: 503, code: 'email_auth_unavailable', calls: ['sessions.handle GET /api/v1/auth/capabilities/']},
  {title: 'capabilities HEAD', method: 'HEAD', target: '/api/v1/auth/capabilities', status: 503, calls: ['sessions.handle HEAD /api/v1/auth/capabilities']},
  {title: 'auth prefix case needs a credential instead', method: 'GET', target: '/api/v1/Auth/capabilities', status: 401, code: 'unauthorized', calls: ['identity.authenticate']},
  {title: 'presence is public', method: 'POST', target: '/api/v1/presence', headers: jsonHeaders, body: '{}', status: 200, calls: ['application.presence']},
  {title: 'presence by GET needs a credential', method: 'GET', target: '/api/v1/presence', status: 401, calls: ['identity.authenticate']},
  {title: 'presence trailing slash needs a credential', method: 'POST', target: '/api/v1/presence/', headers: jsonHeaders, body: '{}', status: 401, calls: ['identity.authenticate']},
 ] as Row[]) await check(bareServer.port, bare, row);
 await check(mailServer.port, mail, {title: 'email handler receives the raw path', method: 'GET', target: '/api/v1/auth/anything/', status: 200, calls: ['sessions.handle GET /api/v1/auth/anything/', 'email.handle GET /api/v1/auth/anything/']});
 await check(mailServer.port, mail, withBody({title: 'rotate-sk reads the session once the method and service pass', method: 'POST', target: '/api/v1/auth/rotate-sk', status: 400, code: 'idempotency_key_required', calls: ['sessions.read']}));
 await check(mailServer.port, mail, withBody({title: 'rotate-sk with a key', method: 'POST', target: '/api/v1/auth/rotate-sk', headers: {...jsonHeaders, 'Idempotency-Key': 'key-12345678'}, status: 200, calls: ['sessions.read', 'email.rotateSk']}));

 // The public legal route is answered before the readiness gate; every other route waits for it.
 const failed = Promise.reject(new Error('not ready')); failed.catch(() => {});
 const down = fixture({ready: failed});
 const downServer = await serve('legacy', down);
 t.after(downServer.close);
 await check(downServer.port, down, {title: 'legal ignores readiness', method: 'GET', target: '/api/v1/legal', status: 200, calls: []});
 for (const row of [
  {title: 'authenticated route', method: 'GET', target: '/api/v1/me', auth: full},
  {title: 'unauthenticated route', method: 'GET', target: '/api/v1/me'},
  {title: 'legal with a trailing slash', method: 'GET', target: '/api/v1/legal/'},
  {title: 'auth route', method: 'GET', target: '/api/v1/auth/capabilities'},
  {title: 'admin route', method: 'GET', target: '/admin/v1/product/overview', auth: 'Bearer root-operator'},
  {title: 'presence', method: 'POST', target: '/api/v1/presence', headers: jsonHeaders, body: '{}'},
 ] as Omit<Row, 'status'>[]) await check(downServer.port, down, {...row, status: 503, code: 'database_unavailable', calls: []});
});

test('platform routes: exact path and method pairs, no query string, otherwise 404 before the access check', async t => {
 const state = fixture();
 const server = await serve('legacy', state);
 t.after(server.close);
 const local = 'Bearer local';
 for (const row of [
  {title: 'capabilities', method: 'GET', target: '/api/v1/platform/capabilities', auth: local, status: 200, calls: ['identity.authenticate', 'product.enforce -']},
  {title: 'configurations', method: 'GET', target: '/api/v1/platform/configurations', auth: local, status: 200, calls: ['identity.authenticate', 'product.enforce -']},
  {title: 'consent read', method: 'GET', target: '/api/v1/platform/webapp/consent', auth: local, status: 200, calls: ['identity.authenticate', 'product.enforce -', 'application.localConsent']},
  withBody({title: 'consent write', method: 'POST', target: '/api/v1/platform/webapp/consent', auth: local, status: 200, calls: ['identity.authenticate', 'product.enforce -', 'application.localConsent']}),
  {title: 'query string', method: 'GET', target: '/api/v1/platform/capabilities?x=1', auth: local, status: 404, code: 'not_found', calls: ['identity.authenticate']},
  {title: 'trailing slash', method: 'GET', target: '/api/v1/platform/capabilities/', auth: local, status: 404, code: 'not_found', calls: ['identity.authenticate']},
  {title: 'case', method: 'GET', target: '/api/v1/platform/Capabilities', auth: local, status: 404, code: 'not_found', calls: ['identity.authenticate']},
  withBody({title: 'wrong method on a GET path is 404, not 405', method: 'POST', target: '/api/v1/platform/capabilities', auth: local, status: 404, code: 'not_found', calls: ['identity.authenticate']}),
  {title: 'HEAD is 404, not 405', method: 'HEAD', target: '/api/v1/platform/capabilities', auth: local, status: 404, calls: ['identity.authenticate']},
  {title: 'unknown platform path', method: 'GET', target: '/api/v1/platform/other', auth: local, status: 404, code: 'not_found', calls: ['identity.authenticate']},
  {title: 'platform prefix case falls to the local gate', method: 'GET', target: '/api/v1/Platform/capabilities', auth: local, status: 403, code: 'resource_not_granted', calls: ['identity.authenticate']},
  {title: 'credential is checked first', method: 'GET', target: '/api/v1/platform/other', status: 401, code: 'unauthorized', calls: ['identity.authenticate']},
 ] as Row[]) await check(server.port, state, row);
 await check(server.port, state, {title: 'suspended account passes the 404 gate first', method: 'GET', target: '/api/v1/platform/capabilities', auth: 'Bearer suspended', status: 403, code: 'account_disabled', calls: ['identity.authenticate', 'product.enforce -']});
});

test('admin namespace in the router: business-admin paths enter the operator ingress, the rest goes to the registry unchanged', async t => {
 const state = fixture({email: true});
 const server = await serve('legacy', state);
 t.after(server.close);
 const root = 'Bearer root-operator';
 const dispatched = (method: string, path: string) => ['dispatchAdmin ' + method + ' ' + path];
 for (const row of [
  {title: 'product path', method: 'GET', target: '/admin/v1/product/overview', auth: root, status: 200, calls: dispatched('GET', '/admin/v1/product/overview')},
  {title: 'product path without credential', method: 'GET', target: '/admin/v1/product/overview', status: 401, code: 'unauthorized', calls: []},
  {title: 'product root without slash', method: 'GET', target: '/admin/v1/product', auth: root, status: 200, calls: dispatched('GET', '/admin/v1/product')},
  // D3 用户 2026-12-28 授权修复：`product` 前缀要求分段边界，`productivity` 与 `capabilitiesx` 一样交给 registry。
  {title: 'product prefix needs a segment boundary', method: 'GET', target: '/admin/v1/productivity', auth: root, status: 200, calls: ['registry.manage /productivity']},
  {title: 'trailing slash is kept', method: 'GET', target: '/admin/v1/product/overview/', auth: root, status: 200, calls: dispatched('GET', '/admin/v1/product/overview/')},
  {title: 'capabilities', method: 'GET', target: '/admin/v1/capabilities', auth: root, status: 200, calls: dispatched('GET', '/admin/v1/capabilities')},
  {title: 'tasks with a child', method: 'GET', target: '/admin/v1/tasks/t1', auth: root, status: 200, calls: dispatched('GET', '/admin/v1/tasks/t1')},
  {title: 'actions', method: 'GET', target: '/admin/v1/actions', auth: root, status: 200, calls: dispatched('GET', '/admin/v1/actions')},
  {title: 'capabilities needs a segment boundary', method: 'GET', target: '/admin/v1/capabilitiesx', auth: root, status: 200, calls: ['registry.manage /capabilitiesx']},
  {title: 'case sends the path to the registry', method: 'GET', target: '/admin/v1/Product/overview', auth: root, status: 200, calls: ['registry.manage /Product/overview']},
  {title: 'double slash sends the path to the registry', method: 'GET', target: '/admin/v1//product/overview', auth: root, status: 200, calls: ['registry.manage //product/overview']},
  {title: 'technical path, query kept, no operator check in the router', method: 'GET', target: '/admin/v1/providers?page=2', status: 200, calls: ['registry.manage /providers?page=2']},
  {title: 'registry also receives HEAD', method: 'HEAD', target: '/admin/v1/providers', status: 200, calls: ['registry.manage /providers']},
  withBody({title: 'registry also receives PUT', method: 'PUT', target: '/admin/v1/providers/p1', status: 200, calls: ['registry.manage /providers/p1']}),
  {title: 'HEAD reaches the dispatcher', method: 'HEAD', target: '/admin/v1/product/overview', auth: root, status: 200, calls: dispatched('HEAD', '/admin/v1/product/overview')},
  withBody({title: 'OPTIONS reaches the dispatcher', method: 'OPTIONS', target: '/admin/v1/product/overview', auth: root, status: 200, calls: dispatched('OPTIONS', '/admin/v1/product/overview')}),
 ] as Row[]) await check(server.port, state, row);
 // The router passes the idempotency key, the raw bearer value and the client address through to the dispatcher.
 state.calls.length = 0; state.dispatched.length = 0;
 await send(server.port, 'POST', '/admin/v1/product/overview?a=1', {headers: {Authorization: root, 'Idempotency-Key': 'key-12345678', ...jsonHeaders}, body: '{"x":1}'});
 assert.equal(state.dispatched.length, 1);
 const input = state.dispatched[0];
 assert.equal(input.method, 'POST'); assert.equal(input.path, '/admin/v1/product/overview');
 assert.equal(input.url.search, '?a=1'); assert.deepEqual(input.body, {x: 1});
 assert.equal(input.requestId, 'key-12345678'); assert.equal(input.operatorAuthorization, root);
 assert.deepEqual(input.actor, {id: 'root', role: 'superadmin', tenant_id: null});
});

test('request usage is recorded for feature paths on stripped paths, including failures and a trailing slash, and not for other paths', async t => {
 const state = fixture();
 const server = await serve('legacy', state);
 t.after(server.close);
 const last = () => state.usage.splice(0);
 await send(server.port, 'GET', '/api/v1/personas', {headers: {Authorization: full}});
 assert.deepEqual(last(), [{feature: 'identity_mask', result: 'success', error_code: '', has_account: true}]);
 await send(server.port, 'GET', '/api/v1/personas/', {headers: {Authorization: full}});
 assert.deepEqual(last(), [{feature: 'identity_mask', result: 'success', error_code: '', has_account: true}], 'trailing slash is stripped for the feature lookup only');
 await send(server.port, 'GET', '/api/v1/personas', {headers: {Authorization: 'Bearer nogrant'}});
 assert.deepEqual(last(), [{feature: 'identity_mask', result: 'failure', error_code: 'permission_denied', has_account: true}]);
 await send(server.port, 'GET', '/api/v1/personas');
 assert.deepEqual(last(), [{feature: 'identity_mask', result: 'failure', error_code: 'unauthorized', has_account: false}], 'authentication failures are recorded without an account');
 // Some feature patterns end in `$`, so they only match once the trailing slash is gone.
 await send(server.port, 'POST', '/api/v1/conversations/c1/turns', {headers: {Authorization: full, ...jsonHeaders}, body: '{}'});
 assert.deepEqual(last().map(entry => entry.feature), ['conversation_turn']);
 await send(server.port, 'POST', '/api/v1/conversations/c1/turns/', {headers: {Authorization: full, ...jsonHeaders}, body: '{}'});
 assert.deepEqual(last().map(entry => entry.feature), ['conversation_turn'], 'a trailing slash still records the usage');
 await send(server.port, 'POST', '/api/v1/conversations/c1/turns//', {headers: {Authorization: full, ...jsonHeaders}, body: '{}'});
 assert.deepEqual(last(), [], 'only one slash is removed');
 await send(server.port, 'GET', '/api/v1/Personas', {headers: {Authorization: full}});
 assert.deepEqual(last(), [], 'feature lookup is case-sensitive');
 await send(server.port, 'GET', '/api/v1/me', {headers: {Authorization: full}});
 assert.deepEqual(last(), []);
 // Routes owned by the product service record their own usage, so the router skips them.
 await send(server.port, 'GET', '/api/v1/library/collections', {headers: {Authorization: full}});
 assert.deepEqual(last(), []);
 await send(server.port, 'POST', '/api/v1/library/collections', {headers: {Authorization: full, ...jsonHeaders}, body: '{}'});
 assert.deepEqual(last().map(entry => entry.feature), ['work_collection']);
 // Transport failures never reach the router, so nothing is recorded.
 await send(server.port, 'POST', '/api/v1/personas', {headers: {Authorization: full}});
 assert.deepEqual(last(), []);
});
