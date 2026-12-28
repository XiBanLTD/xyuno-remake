import test from 'node:test';
import assert from 'node:assert/strict';
import {adminRequest, type LegacyAdminRequest} from '../../src/api/product/operations-admin.js';
/**
 * Q13/D3（用户 2026-12-28 授权）T16-2：运营入口表按路径限定写方法。方法依据 v1 前端（shared/forms/model.ts 缺省 POST、domains/commerce/forms.ts、
 * domains/accounts/forms.ts、analytics/dashboard-settings.tsx、billing/price-form.ts）、v0 白名单（live/compat/v0/legacy-routes.ts）以及 1212 对照点
 * fddef8b7 的旧前端（webapp2/src/views/ProductAdmin.vue、components/admin/*），三处一致。路径命中但方法不在表中时返回 405 并带 Allow，
 * 不进入业务层，因此也不写幂等记录。决定类路径保留 POST 与 PATCH（案卷命令可能带原方法重放）。
 */
const prefix = '/admin/v1/product';
const actor = {id: 'a', role: 'superadmin', tenant_id: null};
const make = (method: string, path: string): LegacyAdminRequest =>
 ({actor, method, path, url: new URL(path, 'http://internal'), body: {x: 1}, requestId: 'key-12345678'} as never);
/** What the entry table does with a request: the admitted path, `undefined` for 404, or the 405 with its Allow list. */
const entry = (method: string, path: string) => {
 try { return adminRequest(make(method, prefix + path))?.path ?? 'undefined'; }
 catch (error) {
  const failure = error as {status?: number; code?: string; details?: {allow?: string[]}};
  return failure.status === 405 ? `405 ${failure.code} ${(failure.details?.allow ?? []).join(',')}` : String(error);
 }
};
const methods = ['GET', 'POST', 'PATCH', 'DELETE', 'PUT', 'HEAD', 'OPTIONS'];
// path to probe, the write methods the table allows, and whether the path is also a read (GET) path.
const table: [string, string[], boolean][] = [
 ['/catalog', ['POST'], true], ['/catalog/c1', ['PATCH'], true],
 ['/activities', ['POST'], true], ['/activities/a1', ['PATCH'], true],
 ['/prices', ['POST'], true], ['/invite-policy', ['POST'], true], ['/invite-policy/records', ['POST'], true],
 ['/dashboard/push-weights', ['POST'], true], ['/dashboard/settings', ['PATCH'], true],
 ['/publications/p1/takedown', ['POST'], true], ['/earnings/e1/settle', ['POST'], true],
 ['/tickets/t1/messages', ['POST'], true], ['/tickets/t1/ensure-review', ['POST'], true],
 ['/accounts/batch-suspend', ['POST'], true], ['/accounts/a1', ['PATCH', 'DELETE'], true],
 ['/cdk', ['POST'], true], ['/cdk/c1/revoke', ['POST'], false],
 // Decision paths keep POST and PATCH: archived case commands may replay with the original method.
 ['/reviews/r1/decision', ['POST', 'PATCH'], true], ['/creators/c1/decision', ['POST', 'PATCH'], true], ['/participations/p1/decision', ['POST', 'PATCH'], true],
 ['/withdrawals/w1/decision', ['POST', 'PATCH'], true], ['/tickets/t1/decision', ['POST', 'PATCH'], true], ['/reports/r1/resolve', ['POST', 'PATCH'], true],
];
test('每个写路径只接受表中的方法，其余方法在入口表返回 405 并带 Allow', () => {
 for (const [path, allowed, readable] of table) {
  const allow = [...(readable ? ['GET'] : []), ...allowed];
  for (const method of methods) {
   if (method === 'GET' && readable) { assert.equal(entry(method, path), path, method + ' ' + path); continue; }
   if (allowed.includes(method)) { assert.equal(entry(method, path), path, method + ' ' + path); continue; }
   // A GET on a path that is not readable and the methods outside the table.
   if (['POST', 'PATCH', 'DELETE'].includes(method)) assert.equal(entry(method, path), `405 method_not_allowed ${allow.join(',')}`, method + ' ' + path);
  }
 }
});
test('原来由业务层拒绝的错误方法现在在入口表被拒绝（PATCH /cdk、POST /accounts/{id}、PATCH /accounts/batch-suspend 等）', () => {
 assert.equal(entry('PATCH', '/cdk'), '405 method_not_allowed GET,POST');
 assert.equal(entry('POST', '/accounts/a1'), '405 method_not_allowed GET,PATCH,DELETE');
 assert.equal(entry('PATCH', '/accounts/batch-suspend'), '405 method_not_allowed GET,POST');
 assert.equal(entry('POST', '/dashboard/settings'), '405 method_not_allowed GET,PATCH');
 assert.equal(entry('PATCH', '/publications/p1/takedown'), '405 method_not_allowed GET,POST');
 assert.equal(entry('PATCH', '/catalog'), '405 method_not_allowed GET,POST');
 assert.equal(entry('POST', '/catalog/c1'), '405 method_not_allowed GET,PATCH');
 assert.equal(entry('PATCH', '/invite-policy/records'), '405 method_not_allowed GET,POST');
 assert.equal(entry('PATCH', '/earnings/e1/settle'), '405 method_not_allowed GET,POST');
 assert.equal(entry('PATCH', '/tickets/t1/messages'), '405 method_not_allowed GET,POST');
});
test('保留的行为：保留名账号的 DELETE、不在表中的路径与精确的专用分支', () => {
 // `create` and `export` stay reserved: removal refuses them (405 now, it was 404), PATCH is still admitted as before.
 assert.equal(entry('DELETE', '/accounts/create'), '405 method_not_allowed GET,PATCH');
 assert.equal(entry('PATCH', '/accounts/create'), '/accounts/create');
 assert.equal(entry('DELETE', '/accounts/a1/sk'), '405 method_not_allowed GET', 'the sk path is a read path of this table; the router answers it before');
 assert.equal(entry('POST', '/publications/p1'), '405 method_not_allowed GET', 'a read-only path (T13-5)');
 assert.equal(entry('POST', '/unknown'), 'undefined');
 assert.equal(entry('POST', '/security-audit-links'), '/security-audit-links');
});
test('T13-5：路径命中读模式或专用分支但方法不被接受时 405 并带 Allow，路径都不命中仍是 404', () => {
 // 只读路径：除 GET 以外的方法（含 HEAD、OPTIONS、PUT、DELETE）。
 for (const path of ['/overview', '/reviews', '/reviews/r1', '/publications/p1', '/tickets/t1/receipt', '/data-statistics/users', '/model-usage', '/model-usage/summary', '/tickets/t1/assets/a1', '/billing', '/billing/request'])
  for (const method of ['POST', 'PATCH', 'DELETE', 'PUT', 'HEAD', 'OPTIONS'])
   assert.equal(entry(method, path), '405 method_not_allowed GET', method + ' ' + path);
 // 只用于写的路径（不能 GET 读取）：GET 返回 405，Allow 是写方法。
 assert.equal(entry('GET', '/cdk/c1/revoke'), '405 method_not_allowed POST');
 // 专用分支：审计链接只接受 POST，积分回执只接受 GET，CDK 导出与领取记录只接受 GET。
 assert.equal(entry('POST', '/security-audit-links'), '/security-audit-links');
 for (const method of ['GET', 'PATCH', 'DELETE', 'PUT']) assert.equal(entry(method, '/security-audit-links'), '405 method_not_allowed POST', method);
 for (const method of ['POST', 'PATCH', 'DELETE', 'PUT']) assert.equal(entry(method, '/accounts/a1/credit-grants/op1'), '405 method_not_allowed GET', method);
 assert.equal(entry('GET', '/accounts/a1/credit-grants/op1'), '/accounts/a1/credit-grants/op1');
 assert.equal(entry('POST', '/cdk/export'), '405 method_not_allowed GET');
 // 路径都不命中：仍然是 404（undefined），包括大小写、多余路径段与前缀不符。
 for (const path of ['/unknown', '/Overview', '/overview/a/b/c', '/', '/cdk/c1', '/security-audit-links/x', '/accounts/a1/sk/x'])
  for (const method of ['GET', 'POST', 'PATCH', 'DELETE', 'HEAD'])
   assert.equal(entry(method, path), 'undefined', method + ' ' + path);
});
