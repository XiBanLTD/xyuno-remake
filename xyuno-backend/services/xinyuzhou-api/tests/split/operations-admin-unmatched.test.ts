import test from 'node:test';
import assert from 'node:assert/strict';
import {ProductAdminOperations} from '../../src/business/product/operations-admin.js';
import {adminRoute} from '../../src/api/product/admin-operation-routes.js';
import type {AdminScope} from '../../src/business/ports/product-operations-admin.js';
/**
 * The admission table keeps unknown write paths out, so the business layer only meets one by a direct call. The old chain ended in
 * a 404 after the key check, the operator lock and the replay lookup, and stored nothing. A read of an unknown path is 404 since Q13/D3.
 */
const root = {id: 'root', role: 'superadmin'};
function service(calls: string[], catalogRows: unknown[] = []) {
 const repository = new Proxy({}, {get: (_, name: string) => async (...args: unknown[]) => {
  calls.push(name);
  if (name === 'replay') return {rows: []};
  if (name === 'activitiesOrCatalog') return {rows: catalogRows, args};
  return {rows: []};
 }});
 return new ProductAdminOperations({transaction: async run => run({repository} as unknown as AdminScope), fingerprint: () => 'fingerprint'});
}
const write = (operations: ProductAdminOperations, path: string, requestId: unknown = 'unmatched-key-1') =>
 operations.adminHandle({actor: root, method: 'POST', path, query: {}, body: {}, requestId, route: adminRoute('POST', path)});
test('a write path no operation owns answers 404 after the key check, the lock and the replay lookup, and stores nothing', async () => {
 for (const path of ['/overview', '/dashboard/other', '/data-statistics/users', '/', '/nothing/here', '/model-usage']) {
  const calls: string[] = [];
  await assert.rejects(write(service(calls), path), {code: 'not_found', kind: 'missing', message: '运营接口不存在。'}, path);
  assert.deepEqual(calls, ['lockOperator', 'replay'], path);
 }
 const calls: string[] = [];
 await assert.rejects(write(service(calls), '/overview', 'short'), {code: 'idempotency_key_required'});
 assert.deepEqual(calls, []);
});
// Q13/D3 用户 2026-12-28 授权（T16-1、T16-4）：原来未知读路径会回落为目录列表，现在与未匹配写操作一致，返回 404「运营接口不存在。」，
// 位置在列表校验之后（先做筛选、分页、排序校验），并且不访问仓储。
test('a read of a path no operation owns is 404 after the list validation and reads nothing', async () => {
 for (const path of ['/nothing/here', '/', '/Reviews', '/catalog/c1', '/activities/a1', '/overview/x', '/billing/x', '/dashboard/x', '/invite-policy/x', '/prices/x']) {
  const calls: string[] = [];
  await assert.rejects(service(calls, [{id: 'c1', sort_value: null}]).adminHandle({actor: root, method: 'GET', path, query: {}, route: adminRoute('GET', path)}),
   {code: 'not_found', kind: 'missing', message: '运营接口不存在。'}, path);
  assert.deepEqual(calls, [], path);
 }
 const calls: string[] = [];
 await assert.rejects(service(calls).adminHandle({actor: root, method: 'GET', path: '/catalog/c1', query: {limit: 'abc'}, route: adminRoute('GET', '/catalog/c1')}),
  {code: 'invalid_pagination'}, 'the list validation runs before the 404');
 assert.deepEqual(calls, []);
});
test('the catalog and activity lists still read their own path', async () => {
 for (const path of ['/catalog', '/activities']) {
  const calls: string[] = [];
  const result = await service(calls, [{id: 'c1', sort_value: null}]).adminHandle({actor: root, method: 'GET', path, query: {}, route: adminRoute('GET', path)});
  assert.deepEqual(calls, ['activitiesOrCatalog'], path);
  assert.deepEqual((result as {items: {id: string}[]}).items.map(item => item.id), ['c1'], path);
 }
});
