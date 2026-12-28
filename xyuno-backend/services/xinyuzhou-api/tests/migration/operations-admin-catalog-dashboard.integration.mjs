import test from 'node:test';
import assert from 'node:assert/strict';
import {adminFixture} from '../helpers/admin-operations-fixture.mjs';
/**
 * The catalog, activity, dashboard and account paths of the product admin. Catalog and activity writes, the dashboard views and the
 * account operations are handled by other modules, so the tests pin which module a path reaches, what it is handed (actor, tenant,
 * method, path parts) and the answers that show the choice.
 */
const post = (f, path, body, options = {}) => f.call(path, {method: 'POST', body, ...options});
// Q13/D3 用户 2026-12-28 授权（T16-2）：单个目录项、活动只接受 PATCH，其他方法在入口表被拒绝（不再「任意方法」更新）。
const patch = (f, path, body, options = {}) => f.call(path, {method: 'PATCH', body, ...options});
test('catalog writes create under the operator tenant or *, update by id with PATCH, and refuse foreign and immutable changes', async t => {
 const f = await adminFixture(t);
 const credits = {name: '积分包', kind: 'credits', price: 100, config: {credits: 500}};
 await assert.rejects(post(f, '/catalog', {...credits, extra: 1}), {code: 'unknown_field'});
 await assert.rejects(post(f, '/catalog', {...credits, kind: 'gift'}), {code: 'invalid_field'});
 await assert.rejects(post(f, '/catalog', {...credits, config: {credits: 0}}), {code: 'invalid_amount'});
 await assert.rejects(patch(f, '/catalog/missing', {name: '新名'}), {code: 'not_found'});
 const created = await post(f, '/catalog', credits);
 assert.deepEqual([created.tenant_id, created.name, created.kind, created.price], ['tenant', '积分包', 'credits', '100']);
 const global = await post(f, '/catalog', {...credits, name: '全局包'}, {who: f.root});
 assert.equal(global.tenant_id, '*');
 assert.equal((await post(f, '/catalog', {...credits, name: '他租户', tenant_id: 'other'}, {who: f.root})).tenant_id, 'other');
 assert.equal((await post(f, '/catalog', {...credits, name: '忽略租户', tenant_id: 'other'})).tenant_id, 'tenant', 'an operator tenant wins over the body');
 // Update by id, with POST or PATCH, only inside the tenant.
 assert.equal((await patch(f, '/catalog/' + created.id, {name: '改名'})).name, '改名');
 assert.equal((await f.call('/catalog/' + created.id, {method: 'PATCH', body: {enabled: false}})).enabled, false);
 await assert.rejects(patch(f, '/catalog/' + global.id, {name: '越权'}), {code: 'not_found'});
 await assert.rejects(patch(f, '/catalog/' + created.id, {kind: 'membership', config: {days: 3}}), {code: 'invalid_product_change'});
 assert.equal((await patch(f, '/catalog/' + global.id, {name: '超管改'}, {who: f.root})).name, '超管改');
 // The id segment is checked after the body fields.
 await assert.rejects(patch(f, '/catalog/missing', {bogus: 1}), {code: 'unknown_field'});
 // Reads list the tenant's products whatever follows the first segment.
 assert.deepEqual((await f.call('/catalog')).items.map(i => i.id).sort(), [created.id, ...(await f.call('/catalog')).items.map(i => i.id).filter(id => id !== created.id)].sort());
 assert.ok((await f.call('/catalog')).items.every(i => i.tenant_id === 'tenant' || i.tenant_id === '*'));
 // Q13/D3 用户 2026-12-28 授权（T16-1、T16-4）：列表读取不再忽略多余路径段，/catalog/{id} 是 404。
 await assert.rejects(f.call('/catalog/' + created.id), {code: 'not_found', status: 404, message: '运营接口不存在。'});
 assert.deepEqual((await f.call('/catalog', {query: 'filter_enabled=false'})).items.map(i => i.id), [created.id]);
 assert.deepEqual((await f.call('/catalog', {query: 'filter_kind=membership'})).items, []);
 assert.equal((await f.call('/catalog', {who: f.root})).items.length, 4);
 const page = await f.call('/catalog', {query: 'limit=1&sort=name:asc'});
 assert.equal(page.items.length, 1);
 assert.match(page.next_cursor, /^s\./);
 assert.equal(await f.count("SELECT count(*) n FROM product_operations WHERE action LIKE '% /catalog%'"), 7);
});
test('activity writes follow the same shape and refuse reward changes once someone has joined', async t => {
 const f = await adminFixture(t);
 await f.db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('joiner','tenant','joiner','{}')");
 await assert.rejects(post(f, '/activities', {title: '活动', extra: 1}), {code: 'unknown_field'});
 await assert.rejects(post(f, '/activities', {}), {code: 'invalid_field'});
 await assert.rejects(patch(f, '/activities/missing', {title: '改'}), {code: 'not_found'});
 await assert.rejects(post(f, '/activities', {title: '活动', starts_at: '2099-01-02T00:00:00Z', ends_at: '2099-01-01T00:00:00Z'}), {code: 'invalid_dates'});
 const created = await post(f, '/activities', {title: '活动', primary_reward: 5, secondary_reward: 2});
 assert.deepEqual([created.tenant_id, created.title, created.primary_reward], ['tenant', '活动', '5']);
 assert.equal((await post(f, '/activities', {title: '全局'}, {who: f.root})).tenant_id, '*');
 assert.equal((await f.call('/activities/' + created.id, {method: 'PATCH', body: {title: '改名'}})).title, '改名');
 await f.db.query("INSERT INTO product_participations(id,activity_id,account_id,review_status) VALUES('join',$1,'joiner','pending')", [created.id]);
 await assert.rejects(patch(f, '/activities/' + created.id, {primary_reward: 6}), {code: 'activity_started'});
 assert.equal((await patch(f, '/activities/' + created.id, {title: '仍可改名'})).title, '仍可改名');
 assert.deepEqual((await f.call('/activities')).items.map(i => i.id), [created.id]);
 await assert.rejects(f.call('/activities/anything'), {code: 'not_found', status: 404, message: '运营接口不存在。'}); // Q13/D3 用户 2026-12-28 授权（T16-1、T16-4）
 assert.deepEqual((await f.call('/activities', {who: f.other})).items, []);
 assert.equal((await f.call('/activities', {who: f.root})).items.length, 2);
 assert.deepEqual((await f.call('/activities', {query: 'filter_enabled=false'})).items, []);
 await assert.rejects(f.call('/activities', {query: 'filter_kind=credits'}).then(r => { if (r.items) throw Object.assign(new Error('no'), {code: 'list'}); }), {code: 'list'}, 'kind is a catalog filter and is ignored');
 await assert.rejects(patch(f, '/activities/' + created.id, {title: '他租户'}, {who: f.other}), {code: 'not_found'});
});
test('dashboard settings are read by anyone and changed by a superadmin with PATCH and a revision', async t => {
 const f = await adminFixture(t);
 const read = (who = f.admin) => f.call('/dashboard/settings', {who});
 const settings = await read();
 assert.equal(settings.can_edit, false);
 assert.equal((await read(f.root)).can_edit, true);
 const write = (body, options = {}) => f.call('/dashboard/settings', {method: 'PATCH', body, who: f.root, ...options});
 await assert.rejects(f.call('/dashboard/settings', {method: 'POST', body: {interval_minutes: 5, revision: settings.revision}, who: f.root}), {code: 'method_not_allowed', status: 405}); // Q13/D3 用户 2026-12-28 授权：入口表 405，code 为 method_not_allowed
 await assert.rejects(write({interval_minutes: 5, revision: 0, extra: 1}), {code: 'unknown_field'});
 await assert.rejects(f.call('/dashboard/settings', {method: 'PATCH', body: {interval_minutes: 5, revision: 0}, who: f.admin}), {code: 'permission_denied'});
 await assert.rejects(write({interval_minutes: 0, revision: 0}), {code: 'invalid_interval'});
 await assert.rejects(write({interval_minutes: 5}), {code: 'revision_required'});
 await assert.rejects(write({interval_minutes: 5, revision: settings.revision + 7}), {code: 'revision_conflict'});
 const changed = await write({interval_minutes: 7, revision: settings.revision});
 assert.equal(changed.interval_minutes, 7);
 assert.equal((await read()).interval_minutes, 7);
 assert.equal(await f.count("SELECT count(*) n FROM product_operations WHERE action='PATCH /dashboard/settings'"), 1);
});
test('dashboard views and push weights are chosen by the second segment', async t => {
 const f = await adminFixture(t);
 const overview = await f.call('/dashboard');
 assert.ok(overview.range && overview.refreshed_at !== undefined || Object.keys(overview).length > 0);
 await assert.rejects(f.call('/dashboard', {query: 'view=bogus'}), {code: 'not_found', status: 404});
 assert.ok(await f.call('/dashboard', {query: 'view=realtime'}));
 // Q13/D3 用户 2026-12-28 授权（T16-1、T16-4）：路径的其余部分不是视图，原来回落为总览，现在是 404。
 await assert.rejects(f.call('/dashboard/anything'), {code: 'not_found', status: 404, message: '运营接口不存在。'});
 await f.db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('author','tenant','author','{}'),('stranger','other','stranger','{}')");
 for (const [id, account] of [['pub', 'author'], ['fpub', 'stranger']])
  await f.db.query("INSERT INTO shared_works(id,account_id,kind,name,content,visibility,moderation_status) VALUES($1,$2,'character','作品','{}','public','approved')", [id, account]);
 const weigh = (body, who = f.dealer, key) => f.call('/dashboard/push-weights', {method: 'POST', body, who, ...(key ? {key} : {})});
 await assert.rejects(weigh({}, f.admin), {code: 'permission_denied'});
 await assert.rejects(weigh({publication_id: 'pub'}), {code: 'invalid_field'});
 await assert.rejects(weigh({publication_id: 'pub', reason: '理由', multiplier_bps: 12345}), {code: 'invalid_multiplier'});
 await assert.rejects(weigh({publication_id: 'missing', reason: '理由', multiplier_bps: 20000}), {code: 'not_found'});
 await assert.rejects(weigh({publication_id: 'fpub', reason: '理由', multiplier_bps: 20000}), {code: 'not_found'});
 const boosted = await weigh({publication_id: 'pub', reason: '推荐', multiplier_bps: 20000, expires_in: '7d'});
 assert.deepEqual([boosted.items[0].publication_id, boosted.items[0].old_multiplier_bps, boosted.items[0].new_multiplier_bps], ['pub', 10000, 20000]);
 await assert.rejects(weigh({publication_id: 'pub', reason: '再推', multiplier_bps: 25000}), {code: 'weight_cooldown'});
 assert.equal((await weigh({publication_id: 'pub', action: 'revoke', reason: '撤销'})).items[0].new_multiplier_bps, 10000);
 assert.equal((await weigh({publication_id: 'fpub', reason: '超管', multiplier_bps: 30000}, f.root)).items[0].publication_id, 'fpub');
 assert.equal(await f.count("SELECT count(*) n FROM product_operations WHERE action='POST /dashboard/push-weights'"), 3);
 assert.equal(await f.count('SELECT count(*) n FROM product_admin_requests'), 3);
});
test('account paths reach the account module with the path parts and the method', async t => {
 const f = await adminFixture(t);
 await f.db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('a1','tenant','a1','{\"name\":\"一号\"}'),('a2','tenant','a2','{}'),('b1','other','b1','{}')");
 assert.deepEqual((await f.call('/accounts')).items.map(i => i.id).sort(), ['a1', 'a2']);
 assert.deepEqual((await f.call('/accounts', {who: f.root})).items.map(i => i.id).sort(), ['a1', 'a2', 'b1']);
 assert.equal((await f.call('/accounts/a1')).id, 'a1');
 await assert.rejects(f.call('/accounts/b1'), {code: 'not_found'});
 assert.equal((await f.call('/accounts/b1', {who: f.root})).id, 'b1');
 assert.ok((await f.call('/accounts/export')).csv.startsWith('\uFEFF'));
 assert.ok((await f.call('/accounts/a1/summary')) && !(await f.call('/accounts/a1/summary')).items);
 await assert.rejects(f.call('/accounts/b1/summary'), {code: 'not_found'});
 // Writes: patch needs PATCH, batch-suspend needs POST, delete by DELETE with the expected status.
 // Q13/D3 用户 2026-12-28 授权（T16-2）：错误方法在入口表返回 405 method_not_allowed（原为业务层 400 invalid_method）。
 await assert.rejects(post(f, '/accounts/a1', {status: 'suspended', expected_status: 'active', reason: '测试'}), {code: 'method_not_allowed', status: 405});
 await assert.rejects(f.call('/accounts/batch-suspend', {method: 'PATCH', body: {ids: ['a1'], reason: '测试'}}), {code: 'method_not_allowed', status: 405});
 const batch = await post(f, '/accounts/batch-suspend', {ids: ['a1', 'b1', 'nobody'], reason: '批量'});
 assert.equal(batch.succeeded, 1);
 assert.equal(batch.skipped, 2);
 assert.equal((await f.one("SELECT product_status FROM accounts WHERE id='a1'")).product_status, 'suspended');
 assert.equal((await f.one("SELECT product_status FROM accounts WHERE id='b1'")).product_status, 'active');
 await assert.rejects(f.call('/accounts/a2', {method: 'DELETE', body: {}}), {code: 'invalid_status'});
 await assert.rejects(f.call('/accounts/a2', {method: 'DELETE', body: {expected_status: 'suspended'}}), {code: 'status_conflict'});
 await assert.rejects(f.call('/accounts/b1', {method: 'DELETE', body: {expected_status: 'active'}}), {code: 'not_found'});
 assert.deepEqual(await f.call('/accounts/a2', {method: 'DELETE', body: {expected_status: 'active'}}), {id: 'a2', product_status: 'deleted'});
 const patched = await f.call('/accounts/a1', {method: 'PATCH', body: {status: 'active', expected_status: 'suspended', reason: '恢复'}});
 assert.equal(patched.product_status ?? patched.status, 'active');
 assert.equal(await f.count("SELECT count(*) n FROM product_operations WHERE action LIKE '%/accounts%'"), 0, 'the envelope leaves account audit to the module');
 assert.ok(await f.count("SELECT count(*) n FROM product_operations WHERE action LIKE 'account_%'") >= 3);
});
