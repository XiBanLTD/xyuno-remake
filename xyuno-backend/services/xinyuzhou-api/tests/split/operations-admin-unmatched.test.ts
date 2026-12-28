import test from 'node:test';
import assert from 'node:assert/strict';
import {ProductAdminOperations} from '../../src/business/product/operations-admin.js';
import {adminRoute} from '../../src/api/product/admin-operation-routes.js';
import type {AdminScope} from '../../src/business/ports/product-operations-admin.js';
/**
 * The admission table keeps unknown write paths out, so the business layer only meets one by a direct call. The old chain ended in
 * a 404 after the key check, the operator lock and the replay lookup, and stored nothing. A read of an unknown path is the catalog list.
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
test('a read of a path no operation owns lists the catalog', async () => {
 for (const path of ['/nothing/here', '/', '/Reviews']) {
  const calls: string[] = [];
  const result = await service(calls, [{id: 'c1', sort_value: null}]).adminHandle({actor: root, method: 'GET', path, query: {}, route: adminRoute('GET', path)});
  assert.deepEqual(calls, ['activitiesOrCatalog'], path);
  assert.deepEqual((result as {items: {id: string}[]}).items.map(item => item.id), ['c1'], path);
 }
});
