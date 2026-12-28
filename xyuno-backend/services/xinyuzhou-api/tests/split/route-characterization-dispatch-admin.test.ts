import test from 'node:test';
import assert from 'node:assert/strict';
import {createAdminDispatcher, type AdminRequest} from '../../src/api/router.js';
import type {EmailController} from '../../src/api/auth/email.js';

/**
 * Characterization of the admin dispatcher `createAdminDispatcher` (the default `dispatchAdmin` of `createApiRouter`).
 * It runs after operator authorization, so the inputs here are already-authorized requests.
 */
type Target = 'product' | 'control' | 'sk' | 'create' | 'invite';
function fixture(options: {email?: 'none' | 'no-app' | 'app'; result?: (target: 'product' | 'control') => unknown} = {}) {
 const calls: {target: Target; input: AdminRequest | string}[] = [];
 const result = options.result ?? (target => ({handled_by: target}));
 const email = options.email === 'none' || options.email === undefined ? null : {
  config: {appId: options.email === 'app' ? 'app-1' : ''},
  accountSk: async (input: AdminRequest, accountId: string) => { calls.push({target: 'sk', input: accountId}); return {sk: accountId, method: input.method}; },
  createCustomer: async (input: AdminRequest) => { calls.push({target: 'create', input}); return {created: true}; },
  adminHandle: async (input: AdminRequest) => { calls.push({target: 'invite', input}); return {invites: true}; },
 } as unknown as EmailController;
 const handler = (target: 'product' | 'control') => ({adminHandle: async (input: AdminRequest) => { calls.push({target, input}); return result(target); }});
 return {calls, dispatch: createAdminDispatcher(handler('product'), handler('control'), email)};
}
const actor = {id: 'op', role: 'superadmin', tenant_id: null};
const input = (method: string, path: string, extra: Partial<AdminRequest> = {}): AdminRequest =>
 ({actor, method, path, url: new URL(path, 'http://internal'), body: {}, requestId: undefined, ...extra});
const failure = (status: number, code: string) => (error: unknown) => {
 const {status: s, code: c} = error as {status: number; code: string};
 assert.deepEqual({status: s, code: c}, {status, code});
 return true;
};
const targets = (calls: {target: Target}[]) => calls.map(call => call.target);

test('target selection is by raw prefix: the product service for /admin/v1/product… and credit-grant orders, control for everything else', async () => {
 const {calls, dispatch} = fixture();
 const routed: [string, 'product' | 'control'][] = [
  ['/admin/v1/product/overview', 'product'],
  ['/admin/v1/product', 'product'],
  // D3 用户 2026-12-28 授权修复：前缀要求分段边界，`productivity` 交给 control。
  ['/admin/v1/productivity', 'control'],
  ['/admin/v1/product/overview/', 'product'],
  ['/admin/v1/product//overview', 'product'],
  ['/internal/v1/credit-grant-orders/execute', 'product'],
  ['/internal/v1/credit-grant-orders/anything', 'product'],
  ['/admin/v1/capabilities', 'control'],
  ['/admin/v1/tasks/t1', 'control'],
  ['/admin/v1/actions', 'control'],
  // Anything that is not an exact lower-case prefix goes to control, which then decides.
  ['/admin/v1/Product/overview', 'control'],
  ['/ADMIN/V1/product/overview', 'control'],
  ['/admin/v1//product/overview', 'control'],
  ['/internal/v1/credit-grant-orders', 'control'],
  ['/internal/v1/Credit-Grant-Orders/execute', 'control'],
  ['/admin/v1/providers', 'control'],
 ];
 for (const [path, expected] of routed) {
  calls.length = 0;
  assert.deepEqual(await dispatch(input('GET', path)), {handled_by: expected}, path);
  assert.deepEqual(targets(calls), [expected], path);
 }
});

test('the request object is passed through untouched, and the method is never checked for product and control targets', async () => {
 const {calls, dispatch} = fixture();
 for (const method of ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE', 'TRACE', 'lowercase']) {
  calls.length = 0;
  const request = input(method, '/admin/v1/product/overview');
  assert.deepEqual(await dispatch(request), {handled_by: 'product'}, method);
  assert.equal(calls[0].input, request, 'the same object, not a copy');
 }
});

test('a missing handler result is 404 not_found; any other value, including falsy ones, is returned as is', async () => {
 for (const value of [null, 0, false, '', []]) {
  const {dispatch} = fixture({result: () => value});
  assert.deepEqual(await dispatch(input('GET', '/admin/v1/product/overview')), value);
 }
 const missing = fixture({result: () => undefined});
 for (const path of ['/admin/v1/product/overview', '/admin/v1/capabilities', '/admin/v1/unknown']) {
  await assert.rejects(missing.dispatch(input('GET', path)), failure(404, 'not_found'));
 }
 await assert.rejects(missing.dispatch(input('GET', '/admin/v1/product/overview')), error => (error as Error).message === '运营接口不存在。');
 // Errors from a handler are not translated.
 const broken = createAdminDispatcher({adminHandle: async () => { throw new RangeError('boom'); }}, {adminHandle: async () => undefined}, null);
 await assert.rejects(broken(input('GET', '/admin/v1/product/overview')), RangeError);
});

test('account SK path: matched before everything else, email service checked first, then the id is decoded and bounded', async () => {
 const none = fixture(), mail = fixture({email: 'app'});
 const sk = (id: string, tail = '/sk') => '/admin/v1/product/accounts/' + id + tail;
 // Without the account service the answer is 503 for every method, even for a malformed id.
 for (const method of ['GET', 'POST', 'HEAD', 'DELETE']) await assert.rejects(none.dispatch(input(method, sk('a1'))), failure(503, 'account_service_unavailable'));
 await assert.rejects(none.dispatch(input('GET', sk('%ZZ'))), failure(503, 'account_service_unavailable'));
 assert.deepEqual(none.calls, []);

 // The method is not checked here; the account service decides (see accountSk).
 for (const method of ['GET', 'POST', 'HEAD', 'DELETE', 'OPTIONS']) {
  mail.calls.length = 0;
  assert.deepEqual(await mail.dispatch(input(method, sk('a1'))), {sk: 'a1', method});
  assert.deepEqual(targets(mail.calls), ['sk']);
 }
 mail.calls.length = 0;
 assert.deepEqual(await mail.dispatch(input('GET', sk('a1', '/sk/'))), {sk: 'a1', method: 'GET'}, 'a trailing slash is accepted');
 assert.deepEqual(await mail.dispatch(input('GET', sk('a%20b'))), {sk: 'a b', method: 'GET'}, 'ids are percent-decoded');
 assert.deepEqual(await mail.dispatch(input('GET', sk('x'.repeat(200)))), {sk: 'x'.repeat(200), method: 'GET'}, '200 characters is the limit');
 mail.calls.length = 0;
 await assert.rejects(mail.dispatch(input('GET', sk('x'.repeat(201)))), failure(400, 'invalid_account'));
 await assert.rejects(mail.dispatch(input('GET', sk('%ZZ'))), failure(400, 'invalid_account'));
 await assert.rejects(mail.dispatch(input('GET', sk('a%2Fb'))), failure(400, 'invalid_account'), 'an encoded slash is refused after decoding');
 await assert.rejects(mail.dispatch(input('GET', sk('a%00b'))), failure(400, 'invalid_account'), 'an encoded NUL is refused after decoding');
 assert.deepEqual(mail.calls, []);

 // Anything that is not exactly '/accounts/<one segment>/sk' with an optional slash is another route.
 for (const path of ['/admin/v1/product/accounts/a1/SK', '/admin/v1/product/accounts//sk', '/admin/v1/product/accounts/a1/sk/x',
  '/admin/v1/product/Accounts/a1/sk', '/admin/v1/product/accounts/a/b/sk', '/admin/v1/product/accounts/a1/sk//']) {
  mail.calls.length = 0;
  assert.deepEqual(await mail.dispatch(input('GET', path)), {handled_by: 'product'}, path);
  assert.deepEqual(targets(mail.calls), ['product'], path);
 }
});

test('customer creation: exact path, POST required before the account service is checked', async () => {
 const none = fixture(), mail = fixture({email: 'app'});
 const create = '/admin/v1/product/accounts/create';
 // Method first: a wrong method is 405 even when the service is unavailable.
 for (const method of ['GET', 'HEAD', 'OPTIONS', 'PUT', 'PATCH', 'DELETE']) {
  await assert.rejects(none.dispatch(input(method, create)), failure(405, 'method_not_allowed'), method);
  await assert.rejects(mail.dispatch(input(method, create)), failure(405, 'method_not_allowed'), method);
 }
 await assert.rejects(none.dispatch(input('POST', create)), failure(503, 'account_service_unavailable'));
 assert.deepEqual(await mail.dispatch(input('POST', create)), {created: true});
 assert.deepEqual(targets(mail.calls), ['create']);
 // The path is compared exactly: slash and case go to the product service, which owns the 'accounts/<id>' routes.
 mail.calls.length = 0;
 for (const path of [create + '/', '/admin/v1/product/accounts/Create', '/admin/v1/product//accounts/create', create + '?x=1']) {
  assert.deepEqual(await mail.dispatch(input('GET', path)), {handled_by: 'product'}, path);
 }
 assert.deepEqual(targets(mail.calls), ['product', 'product', 'product', 'product']);
});

test('invitation paths: the application id is checked in the dispatcher (422 then 403) before the invitation handler, for every method', async () => {
 const none = fixture(), noApp = fixture({email: 'no-app'}), mail = fixture({email: 'app'});
 const root = '/admin/v1/product/registration-invites';
 const asDealer = (app?: string) => ({actor: {id: 'd', role: 'dealer', tenant_id: 'tenant-d', registration_app_id: app}});
 for (const path of [root, root + '/', root + '/12', root + '/12/', root + '/a/b']) {
  await assert.rejects(none.dispatch(input('GET', path)), failure(422, 'registration_invites_disabled'), path);
  await assert.rejects(noApp.dispatch(input('GET', path)), failure(422, 'registration_invites_disabled'), path);
  await assert.rejects(mail.dispatch(input('GET', path, asDealer())), failure(403, 'permission_denied'), path);
  await assert.rejects(mail.dispatch(input('GET', path, asDealer('other-app'))), failure(403, 'permission_denied'), path);
  mail.calls.length = 0;
  assert.deepEqual(await mail.dispatch(input('GET', path, asDealer('app-1'))), {invites: true}, path);
  assert.deepEqual(targets(mail.calls), ['invite']);
 }
 // A superadmin has no registration_app_id on the request here, so the dispatcher refuses it; the ingress is what adds the id.
 await assert.rejects(mail.dispatch(input('GET', root)), failure(403, 'permission_denied'));
 for (const method of ['HEAD', 'OPTIONS', 'PUT', 'DELETE']) {
  mail.calls.length = 0;
  assert.deepEqual(await mail.dispatch(input(method, root, asDealer('app-1'))), {invites: true}, method);
 }
 // The prefix needs a boundary and the exact lower-case spelling; anything else is another route.
 for (const [path, target] of [[root + 'x', 'product'], ['/admin/v1/product/Registration-Invites', 'product'], ['/admin/v1/product//registration-invites', 'product']] as const) {
  mail.calls.length = 0;
  assert.deepEqual(await mail.dispatch(input('GET', path, asDealer('app-1'))), {handled_by: target}, path);
  assert.deepEqual(targets(mail.calls), [target], path);
 }
});
