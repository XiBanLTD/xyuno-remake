import test from 'node:test';
import assert from 'node:assert/strict';
import {adminFixture} from '../helpers/admin-operations-fixture.mjs';
/**
 * Model prices, the billing view of an account, model usage and the invite policy of the product admin. They share the billing service
 * and the invite rules, and each is chosen by the first segment or the whole path, so these tests pin the choice, the permission and the
 * order of the checks on both sides of the list validation.
 */
async function seed(f) {
 await f.db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('acct','tenant','device-1','{}'),('unbound','tenant',NULL,'{}'),('foreign','other','device-2','{}')");
}
test('the price paths read the price list for a superadmin and set a price by the body, never for a tenant operator', async t => {
 const f = await adminFixture(t);
 // Q13/D3 用户 2026-12-28 授权（T16-1、T16-4）：价格列表只读 /prices 自身；多余路径段不再回落为列表，而是 404（在超级管理员检查之后）。
 for (const path of ['/prices/anything', '/prices/a/b']) await assert.rejects(f.call(path, {who: f.root}), {code: 'not_found', status: 404, message: '运营接口不存在。'}, path);
 for (const path of ['/prices']) {
  const result = await f.call(path, {who: f.root});
  assert.equal(result.default_mode, 'free', path);
  assert.deepEqual(result.items, [], path);
  assert.deepEqual(result.routes.map(r => r.model), ['qwen3.7-plus'], path);
  assert.equal(result.distribution, undefined, 'no model target in this host');
  assert.equal(result.model_signals, undefined);
 }
 assert.equal(await f.count('SELECT count(*) n FROM product_admin_requests'), 0);
 const price = (body, options = {}) => f.call('/prices', {method: 'POST', who: f.root, body, ...options});
 await assert.rejects(price({}), {code: 'invalid_field'});
 await assert.rejects(price({model: 'm1'}), {code: 'invalid_price_mode'});
 await assert.rejects(price({model: 'm1', mode: 'free', extra: 1, revision: 0}), {code: 'unknown_field'});
 await assert.rejects(price({model: 'm1', mode: 'free'}), {code: 'revision_required'});
 await assert.rejects(price({model: 'm1', mode: 'per_success', revision: 0, unit_price: 5}), {code: 'invalid_price'});
 await assert.rejects(price({model: 'm1', mode: 'free', revision: 3}), {code: 'revision_conflict'});
 assert.equal(await f.count('SELECT count(*) n FROM product_operations'), 0, 'a failed write leaves no audit');
 const saved = await price({model: 'm1', mode: 'per_success', revision: 0, unit_price: 5, max_charge: 9}, {key: 'price-key-1'});
 assert.equal(saved.model, 'm1');
 assert.equal(saved.unit_price, 5);
 assert.equal((await f.call('/prices', {who: f.root})).items.map(i => i.model).join(), 'm1');
 const again = await price({model: 'm1', mode: 'per_success', revision: 0, unit_price: 5, max_charge: 9}, {key: 'price-key-1'});
 assert.deepEqual(again, JSON.parse(JSON.stringify(saved)), 'a replayed key does not set the price twice');
 assert.equal((await f.one("SELECT action,tenant_id,actor_id FROM product_operations WHERE action='POST /prices'")).tenant_id, '*');
 // Q13/D3 用户 2026-12-28 授权（T16-2）：设置价格只接受 POST，PATCH 在入口表被拒绝（原来与 POST 等价）。
 await assert.rejects(f.call('/prices', {method: 'PATCH', who: f.root, body: {model: 'm1', mode: 'free', revision: 1}}), {code: 'method_not_allowed', status: 405});
 assert.equal((await price({model: 'm1', mode: 'free', revision: 1})).mode, 'free');
 for (const who of [f.admin, f.dealer]) {
  await assert.rejects(f.call('/prices', {who}), {code: 'permission_denied'});
  await assert.rejects(price({model: 'm2', mode: 'free', revision: 0}, {who}), {code: 'permission_denied'});
 }
});
test('the billing view reads one account of the tenant with its wallet, ledger and executions', async t => {
 const f = await adminFixture(t);
 await seed(f);
 const view = (query, who = f.admin) => f.call('/billing', {query, who});
 await assert.rejects(view(''), {code: 'invalid_field'});
 await assert.rejects(view('account_id=missing'), {code: 'not_found'});
 await assert.rejects(view('account_id=foreign'), {code: 'not_found'});
 await assert.rejects(view('account_id=unbound'), {code: 'billing_unavailable'});
 const result = await view('account_id=acct');
 assert.deepEqual(Object.keys(result).sort(), ['account', 'can_grant', 'executions', 'ledger', 'wallet']);
 assert.deepEqual(result.account, {id: 'acct', tenant_id: 'tenant', upstream_user_id: 'device-1', display: {}});
 assert.equal(result.can_grant, false);
 assert.deepEqual(result.executions, {items: [], next_cursor: null});
 assert.equal((await view('account_id=acct', {...f.admin, permissions: ['product.account.credit.grant']})).can_grant, true);
 assert.equal((await view('account_id=acct', f.root)).account.id, 'acct');
 assert.equal((await view('account_id=foreign', f.root)).account.id, 'foreign');
 await assert.rejects(view('account_id=acct&execution_sort=bad:asc'), {code: 'invalid_sort'});
 await assert.rejects(view('account_id=acct&execution_status=bogus'), {code: 'invalid_field'});
 await assert.rejects(view('account_id=acct&limit=0'), {code: 'invalid_pagination'});
 // The account is looked up first, the sort is checked before the account's billing identity.
 await assert.rejects(view('account_id=unbound&execution_sort=bad:asc'), {code: 'invalid_sort'});
 assert.equal(f.snapshots.at(-1).readOnlySnapshot, false);
});
test('model usage lists executions and reads one by usage id after its own checks, in order', async t => {
 const f = await adminFixture(t);
 const list = (query, who = f.admin, path = '/model-usage') => f.call(path, {query, who});
 assert.deepEqual(await list(''), {items: [], next_cursor: null});
 assert.deepEqual((await list('', f.root)).items, []);
 await assert.rejects(list('model_version=1'), {code: 'unsupported_filter'});
 await assert.rejects(list('model_version=1&tenant_id=other'), {code: 'unsupported_filter'}, 'the version filter is checked before the tenant');
 await assert.rejects(list('tenant_id=other'), {code: 'permission_denied'});
 assert.deepEqual((await list('tenant_id=tenant')).items, []);
 assert.deepEqual((await list('tenant_id=other', f.root)).items, []);
 await assert.rejects(list('sort=bad:asc'), {code: 'invalid_sort'});
 await assert.rejects(list('cursor=0'), {code: 'invalid_pagination'});
 await assert.rejects(list('cursor=9223372036854775808'), {code: 'invalid_pagination'});
 await assert.rejects(list('date_from=2026-02-30'), {code: 'invalid_date'});
 await assert.rejects(list('date_from=2026-02-02&date_to=2026-02-01'), {code: 'invalid_date'});
 await assert.rejects(list('status=bogus'), {code: 'invalid_field'});
 await assert.rejects(list('channel=bogus'), {code: 'invalid_field'});
 // The detail path needs a usage id and then finds nothing for it.
 await assert.rejects(list('', f.admin, '/billing/request'), {code: 'invalid_field'});
 await assert.rejects(list('usage_id=abc', f.admin, '/billing/request'), {code: 'invalid_pagination'});
 await assert.rejects(list('usage_id=1', f.admin, '/billing/request'), {code: 'not_found'});
 await assert.rejects(list('usage_id=1&model_version=1', f.admin, '/billing/request'), {code: 'unsupported_filter'});
 await assert.rejects(list('usage_id=1&tenant_id=other', f.admin, '/billing/request'), {code: 'permission_denied'});
 // /billing/request is not the account billing view, which needs an account id.
 await assert.rejects(list('usage_id=1', f.admin, '/billing/request'), {code: 'not_found'});
 await assert.rejects(f.call('/billing', {query: 'usage_id=1'}), {code: 'invalid_field'});
});
test('the invite policy is read for the operator tenant or the requested scope, and the record list is its own path', async t => {
 const f = await adminFixture(t);
 const read = (path, query = '', who = f.admin) => f.call(path, {query, who});
 const own = await read('/invite-policy');
 assert.equal(own.tenant_id, 'tenant');
 assert.deepEqual((await read('/invite-policy', '', f.root)).tenant_id, '*');
 assert.equal((await read('/invite-policy', 'tenant_id=other', f.root)).tenant_id, 'other');
 assert.equal((await read('/invite-policy', 'tenant_id=tenant')).tenant_id, 'tenant');
 await assert.rejects(read('/invite-policy', 'tenant_id=other'), {code: 'permission_denied', message: '只能查看本租户邀请规则。'});
 const post = (path, body, who = f.admin, key) => f.call(path, {method: 'POST', body, who, ...(key ? {key} : {})});
 await assert.rejects(post('/invite-policy', {enabled: true, extra: 1}), {code: 'unknown_field'});
 await assert.rejects(post('/invite-policy', {tenant_id: 'other'}), {code: 'permission_denied', message: '只能配置本租户邀请规则。'});
 await assert.rejects(post('/invite-policy', {bind_reward: -1}), {code: 'invalid_amount'});
 await assert.rejects(post('/invite-policy', {conversation_reward: 'x'}), {code: 'invalid_amount'});
 await assert.rejects(post('/invite-policy', {enabled: 'yes'}), {code: 'invalid_field'});
 const saved = await post('/invite-policy', {bind_reward: 4, conversation_reward: 2, enabled: true});
 assert.deepEqual([saved.tenant_id, saved.bind_reward, saved.conversation_reward, saved.enabled], ['tenant', '4', '2', true]);
 assert.equal((await read('/invite-policy')).bind_reward, '4');
 assert.equal((await post('/invite-policy', {tenant_id: 'other', enabled: true}, f.root)).tenant_id, 'other');
 assert.equal((await post('/invite-policy', {enabled: true}, f.root)).tenant_id, '*');
 // The same body to the records path creates only once.
 await assert.rejects(post('/invite-policy/records', {enabled: true}, f.admin), {code: 'invite_policy_exists'});
 await assert.rejects(post('/invite-policy/records', {enabled: true}, f.root), {code: 'invalid_field'});
 await assert.rejects(post('/invite-policy/records', {tenant_id: '  ', enabled: true}, f.root), {code: 'invalid_field'});
 assert.equal((await post('/invite-policy/records', {tenant_id: 'fresh', enabled: false}, f.root)).tenant_id, 'fresh');
 const records = await read('/invite-policy/records', '', f.root);
 assert.deepEqual(records.items.map(r => r.tenant_id).sort(), ['*', 'fresh', 'other', 'tenant']);
 assert.equal(records.total, 4);
 assert.equal(records.managed_tenant, null);
 assert.deepEqual((await read('/invite-policy/records')).items.map(r => r.tenant_id).sort(), ['tenant']);
 assert.equal((await read('/invite-policy/records')).managed_tenant, 'tenant');
 assert.deepEqual((await read('/invite-policy/records', 'enabled=false', f.root)).items.map(r => r.tenant_id), ['fresh']);
 await assert.rejects(read('/invite-policy/records', 'enabled=maybe'), {code: 'invalid_filter'});
 await assert.rejects(read('/invite-policy/records', 'tenant_id=other'), {code: 'permission_denied', message: '只能查看本租户邀请规则。'});
 assert.deepEqual((await read('/invite-policy/records', 'tenant_id=other', f.root)).items.map(r => r.tenant_id), ['other']);
 const sorted = await read('/invite-policy/records', 'sort=bind_reward:desc&limit=1', f.root);
 assert.equal(sorted.items[0].tenant_id, 'tenant');
 assert.match(sorted.next_cursor, /^s\./);
 // /invite-policy/records is not the policy of a tenant named "records".
 assert.equal((await read('/invite-policy/records', '', f.root)).items === undefined, false);
});
