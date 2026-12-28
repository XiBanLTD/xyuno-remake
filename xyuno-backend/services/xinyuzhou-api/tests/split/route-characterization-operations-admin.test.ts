import test from 'node:test';
import assert from 'node:assert/strict';
import {adminRequest, type LegacyAdminRequest} from '../../src/api/product/operations-admin.js';

/**
 * Characterization of `adminRequest`, the admission table in front of the product admin service, for what `route-characterization-modules.test.ts`
 * leaves open: the order of its special cases against the general read and write patterns, the invite policy record paths, the query each
 * branch hands on, and what is passed through untouched. The first matching special case decides; a refusal never falls through to a later one.
 */
const prefix = '/admin/v1/product';
const actor = {id: 'a', role: 'superadmin', tenant_id: null};
const make = (method: string, path: string, search = ''): LegacyAdminRequest =>
 ({actor, method, path, url: new URL(path + search, 'http://internal'), body: {x: 1}, requestId: 'key-12345678'} as never);
// Q13/D3 用户 2026-12-28 授权（T16-2、T13-5）：路径是读路径、写方法表中的路径或专用分支而方法不被接受时，入口表返回 405（带 Allow）；这里把它记为 {path: '405 <Allow>'}，路径都不命中仍是 undefined（404）。
const admitted = (method: string, path: string, search = '') => {
 try { return adminRequest(make(method, path, search)); }
 catch (error) {
  const failure = error as {status?: number; details?: {allow?: string[]}};
  if (failure.status !== 405) throw error;
  return {path: '405 ' + failure.details!.allow!.join(',')} as ReturnType<typeof adminRequest>;
 }
};

test('the invite policy record paths accept GET and POST only, in front of the general patterns', () => {
 assert.equal(admitted('GET', prefix + '/invite-policy/records')?.path, '/invite-policy/records');
 assert.equal(admitted('POST', prefix + '/invite-policy/records')?.path, '/invite-policy/records');
 assert.equal(admitted('POST', prefix + '/invite-policy/records/')?.path, '/invite-policy/records');
 // PATCH is a write pattern for `/invite-policy` itself, not for the record path.
 // Q13/D3 用户 2026-12-28 授权（T16-2）：邀请策略只接受 POST，PATCH /invite-policy 不再是创建；记录路径的其他方法返回 405。
 assert.equal(admitted('PATCH', prefix + '/invite-policy/records')?.path, '405 GET,POST');
 assert.equal(admitted('PATCH', prefix + '/invite-policy')?.path, '405 GET,POST');
 assert.equal(admitted('POST', prefix + '/invite-policy')?.path, '/invite-policy');
 assert.equal(admitted('PUT', prefix + '/invite-policy/records')?.path, '405 GET,POST');
 assert.equal(admitted('DELETE', prefix + '/invite-policy/records')?.path, '405 GET,POST');
 assert.equal(admitted('POST', prefix + '/invite-policy/other')?.path, '405 GET');
 assert.equal(admitted('POST', prefix + '/Invite-Policy/records'), undefined);
 assert.deepEqual(admitted('POST', prefix + '/invite-policy/records', '?a=1&b=2')?.query, {a: '1', b: '2'});
});

test('what each branch hands on: the query, the original body and key, and an empty query where the path carries everything', () => {
 const read = admitted('GET', prefix + '/reviews', '?status=pending&limit=5&status=late');
 assert.deepEqual(read?.query, {status: 'pending', limit: '5'}, 'a repeated key keeps its first value');
 assert.deepEqual(read?.body, {x: 1});
 assert.equal(read?.requestId, 'key-12345678');
 assert.deepEqual(admitted('GET', prefix + '/reviews')?.query, {});
 assert.deepEqual(adminRequest({...make('GET', prefix + '/reviews'), url: undefined})?.query, {}, 'without a URL there is no query');
 assert.deepEqual(admitted('GET', prefix + '/cdk', '?q=a')?.query, {q: 'a'});
 assert.deepEqual(admitted('POST', prefix + '/cdk', '?q=a')?.query, {q: 'a'});
 assert.deepEqual(admitted('POST', prefix + '/cdk/c1/revoke', '?q=a')?.query, {q: 'a'});
 assert.deepEqual(admitted('GET', prefix + '/accounts/a1/credit-grants/op1', '?check_reuse=1')?.query, {check_reuse: '1'});
 assert.deepEqual(admitted('DELETE', prefix + '/accounts/a1', '?q=a')?.query, {q: 'a'});
 // No query is read for the audit link lookup and the credit order endpoints.
 assert.deepEqual(admitted('POST', prefix + '/security-audit-links', '?q=a')?.query, {});
 assert.deepEqual(admitted('POST', '/internal/v1/credit-grant-orders/execute', '?q=a')?.query, {});
 assert.deepEqual(admitted('POST', '/internal/v1/credit-grant-orders/receipt', '?q=a')?.query, {});
 // The method and everything else of the request are passed on.
 const written = admitted('PATCH', prefix + '/reviews/r1/decision/');
 assert.equal(written?.method, 'PATCH');
 assert.equal(written?.path, '/reviews/r1/decision');
 assert.deepEqual(written?.actor, actor);
});

test('the special cases are judged before the general patterns, and their refusals are final', () => {
 // `/cdk` is its own table: the general read pattern would not match it anyway, and a refused CDK request never reaches the general patterns.
 assert.equal(admitted('PATCH', prefix + '/cdk/c1/revoke')?.path, '405 POST', 'Q13/D3：路径是 CDK 的写路径，其他方法 405');
 assert.equal(admitted('POST', prefix + '/cdk/export')?.path, '405 GET');
 assert.equal(admitted('GET', prefix + '/cdk/c1/revoke')?.path, '405 POST');
 assert.equal(admitted('POST', prefix + '/cdk/c1/revoke/x'), undefined);
 assert.equal(admitted('GET', prefix + '/cdk/c1/claims/x'), undefined);
 assert.equal(admitted('GET', prefix + '/cdkx'), undefined);
 assert.equal(admitted('GET', prefix + '/Cdk'), undefined);
 // The credit grant list path matches no pattern but is judged by the grant rule: only GET with an operation id.
 assert.equal(admitted('GET', prefix + '/accounts/a1/credit-grants/op1/')?.path, '/accounts/a1/credit-grants/op1');
 assert.equal(admitted('GET', prefix + '/accounts/a1/credit-grants/')?.path, undefined);
 assert.equal(admitted('PATCH', prefix + '/accounts/a1/credit-grants/op1')?.path, '405 GET');
 assert.equal(admitted('DELETE', prefix + '/accounts/a1/credit-grants/op1')?.path, '405 GET');
 assert.equal(admitted('GET', prefix + '/accounts/a1/credit-grants/a/b'), undefined);
 // The audit link lookup is POST only and exact; the credit order endpoints need the path as sent, without a trailing slash.
 assert.equal(admitted('PATCH', prefix + '/security-audit-links')?.path, '405 POST');
 assert.equal(admitted('POST', prefix + '/security-audit-links/')?.path, '/security-audit-links');
 assert.equal(admitted('POST', prefix + '/security-audit-links/x'), undefined);
 assert.equal(admitted('POST', '/internal/v1/credit-grant-orders/execute')?.path, '/internal/v1/credit-grant-orders/execute');
 assert.equal(admitted('POST', '/internal/v1/credit-grant-orders/receipt/'), undefined);
 assert.equal(admitted('POST', prefix + '/internal/v1/credit-grant-orders/execute'), undefined);
 assert.equal(admitted('PATCH', '/internal/v1/credit-grant-orders/execute'), undefined);
 // Account removal: one segment, and not the reserved account words; other methods keep the general write rules.
 assert.equal(admitted('DELETE', prefix + '/accounts/a1/sk')?.path, '405 GET');
 assert.equal(admitted('DELETE', prefix + '/accounts/batch-suspend/')?.path, '405 GET,POST', 'Q13/D3 用户 2026-12-28 授权：保留名的 DELETE 原为 404，现为 405');
 assert.equal(admitted('DELETE', prefix + '/accounts/Create')?.path, '/accounts/Create', 'the reserved words are case sensitive');
 assert.equal(admitted('PATCH', prefix + '/accounts/create')?.path, '/accounts/create');
 for (const method of ['PUT', 'HEAD', 'OPTIONS']) assert.equal(admitted(method, prefix + '/accounts/a1')?.path, '405 GET,PATCH,DELETE', method);
 assert.equal(admitted('POST', prefix + '/accounts/export')?.path, '405 GET,PATCH', 'Q13/D3 用户 2026-12-28 授权：账号写路径的错误方法在入口表 405');
 // The general gate: a GET must match a read pattern, anything else a POST or PATCH write pattern.
 assert.equal(admitted('GET', prefix + '/publications/p1/takedown')?.path, '/publications/p1/takedown', 'two extra segments are also a read pattern');
 assert.equal(admitted('GET', prefix + '/publications/p1/takedown/x'), undefined);
 assert.equal(admitted('POST', prefix + '/publications/p1/takedown')?.path, '/publications/p1/takedown');
 assert.equal(admitted('POST', prefix + '/publications/p1')?.path, '405 GET');
 assert.equal(admitted('POST', prefix + '/tickets/t1/receipt')?.path, '405 GET');
 assert.equal(admitted('GET', prefix + '/tickets/t1/receipt')?.path, '/tickets/t1/receipt');
 assert.equal(admitted('GET', prefix + '/tickets/events')?.path, '/tickets/events');
 assert.equal(admitted('POST', prefix + '/dashboard/push-weights')?.path, '/dashboard/push-weights');
});
