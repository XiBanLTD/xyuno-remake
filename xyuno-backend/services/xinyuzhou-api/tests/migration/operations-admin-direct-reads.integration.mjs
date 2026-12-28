import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {adminFixture} from '../helpers/admin-operations-fixture.mjs';
/**
 * The reads that answer before the list checks: ticket events, ticket receipts, the cdk paths and the statistics views.
 * Each is named by its path alone and must keep its own result shape, scoping and validation order.
 */
const sha = text => createHash('sha256').update(text).digest('hex');
async function seed(f) {
 await f.db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('author','tenant','author','{}'),('stranger','other','stranger','{}')");
 await f.db.query("INSERT INTO product_tickets(id,account_id,subject) VALUES('ticket','author','主题'),('foreign','stranger','别家')");
}
test('ticket events list the visible support events with a cursor, scoped to the operator tenant', async t => {
 const f = await adminFixture(t);
 await seed(f);
 await f.db.query("INSERT INTO product_events(account_id,kind,resource_id) VALUES('author','support_ticket_changed','ticket'),('stranger','support_reply','foreign'),('author','work_reviewed','x')");
 const first = await f.call('/tickets/events');
 assert.deepEqual(first.items, [], 'without a cursor only the newest position is returned');
 assert.deepEqual(first.scope, {tenant_id: 'tenant', access: 'tickets'});
 const all = await f.call('/tickets/events', {query: 'after_seq=0'});
 assert.deepEqual(all.items.map(i => i.ticket_id), ['ticket']);
 assert.equal(all.reset, false);
 assert.deepEqual((await f.call('/tickets/events', {who: f.root, query: 'after_seq=0'})).items.map(i => i.ticket_id), ['ticket', 'foreign']);
 assert.deepEqual((await f.call('/tickets/events', {who: f.root, query: 'after_seq=0'})).scope, {tenant_id: null, access: 'tickets'});
 assert.equal((await f.call('/tickets/events', {query: 'after_seq=99999'})).reset, true);
 for (const bad of ['-1', '1.5', 'x', '9007199254740993']) await assert.rejects(f.call('/tickets/events', {query: 'after_seq=' + bad}), {code: 'invalid_pagination'}, bad);
 await assert.rejects(f.call('/tickets/events', {who: {id: 'u', role: 'user'}}), {code: 'permission_denied'});
 await assert.rejects(f.call('/tickets/events', {who: {id: 'u', role: 'admin'}}), {code: 'tenant_required'});
 assert.equal(await f.count('SELECT count(*) n FROM product_admin_requests'), 0);
});
test('a ticket receipt checks the key and the fingerprint, then the ticket scope, then the stored reply', async t => {
 const f = await adminFixture(t);
 await seed(f);
 const receipt = (id, query, who = f.admin) => f.call('/tickets/' + id + '/receipt', {query, who});
 const key = 'receipt-key-1', text = '答复内容', hash = sha(text);
 await assert.rejects(receipt('missing', ''), {code: 'idempotency_key_required', message: '查询回执需要原请求ID。'});
 await assert.rejects(receipt('missing', 'request_id=short&text_sha256=' + hash), {code: 'idempotency_key_required'});
 await assert.rejects(receipt('missing', 'request_id=' + key), {code: 'invalid_field', message: '查询回执需要原回复内容的SHA256指纹。'});
 await assert.rejects(receipt('missing', 'request_id=' + key + '&text_sha256=' + hash.toUpperCase()), {code: 'invalid_field'});
 await assert.rejects(receipt('missing', 'request_id=' + key + '&text_sha256=' + hash), {code: 'not_found'});
 await assert.rejects(receipt('foreign', 'request_id=' + key + '&text_sha256=' + hash), {code: 'not_found'}, 'another tenant ticket');
 assert.deepEqual(await receipt('ticket', 'request_id=' + key + '&text_sha256=' + hash), {found: false});
 const reply = await f.call('/tickets/ticket/messages', {method: 'POST', body: {text}, key});
 assert.deepEqual(await receipt('ticket', 'request_id=' + key + '&text_sha256=' + hash), {found: true, result: JSON.parse(JSON.stringify(reply))});
 await assert.rejects(receipt('ticket', 'request_id=' + key + '&text_sha256=' + sha('别的内容')), {code: 'idempotency_conflict'});
 // The fingerprint is rebuilt for a reply to this ticket, so a stored request for another ticket does not match.
 await f.db.query("INSERT INTO product_tickets(id,account_id,subject) VALUES('second','author','第二')");
 await assert.rejects(receipt('second', 'request_id=' + key + '&text_sha256=' + hash), {code: 'idempotency_conflict'});
 assert.deepEqual(await receipt('ticket', 'request_id=other-key-1&text_sha256=' + hash), {found: false});
 assert.deepEqual(await receipt('ticket', 'request_id=' + key + '&text_sha256=' + hash, f.root), {found: false}, 'receipts are per actor');
});
test('statistics views each keep their own result, scope and validation', async t => {
 const f = await adminFixture(t);
 await f.db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('a1','tenant','a1','{}'),('b1','other','b1','{}')");
 const window = 'date_from=2026-01-01&date_to=2026-01-07';
 const view = (path, query = '', who = f.admin) => f.call(path, {query: window + '&' + query, who});
 const keys = result => Object.keys(result).sort().join(',');
 const overview = await view('/data-statistics/overview');
 assert.ok(overview.model && overview.content && overview.window && overview.scope);
 assert.deepEqual(overview.scope, {tenant_id: 'tenant', account_id: null});
 assert.deepEqual(overview.window, {date_from: '2026-01-01', date_to: '2026-01-07', timezone: 'Asia/Shanghai'});
 const users = await view('/data-statistics/users');
 assert.ok(Array.isArray(users.items) && 'ready' in users && 'total' in users && 'next_cursor' in users);
 assert.equal(users.model, undefined);
 const trends = await view('/data-statistics/trends');
 assert.ok(trends.trend && !trends.model && !trends.content, keys(trends));
 const summary = await view('/model-usage/summary');
 assert.ok(summary.model || summary.trend || summary.daily_pricing, keys(summary));
 assert.equal(summary.content, undefined);
 const account = await view('/accounts/a1/data-statistics');
 assert.deepEqual(account.scope, {tenant_id: 'tenant', account_id: 'a1'});
 assert.ok(account.model && account.content);
 // The path account wins over the account_id query of the other views.
 assert.deepEqual((await view('/accounts/a1/data-statistics', 'account_id=b1')).scope.account_id, 'a1');
 assert.deepEqual((await view('/data-statistics/overview', 'account_id=a1')).scope.account_id, 'a1');
 await assert.rejects(view('/accounts/b1/data-statistics'), {code: 'not_found'});
 await assert.rejects(view('/data-statistics/overview', 'account_id=b1'), {code: 'not_found'});
 assert.equal((await view('/accounts/b1/data-statistics', '', f.root)).scope.account_id, 'b1');
 assert.deepEqual((await view('/data-statistics/overview', 'tenant_id=other', f.root)).scope, {tenant_id: 'other', account_id: null});
 await assert.rejects(view('/data-statistics/overview', 'tenant_id=other'), {code: 'permission_denied'});
 await assert.rejects(view('/data-statistics/overview', 'model_version=1'), {code: 'unsupported_filter'});
 await assert.rejects(f.call('/data-statistics/overview', {query: 'date_from=2026-02-01&date_to=2026-01-01'}), {code: 'invalid_date'});
 await assert.rejects(f.call('/data-statistics/overview', {query: 'date_from=2026-01-01&date_to=2026-05-01'}), {code: 'invalid_date'});
 // include is only for the overview and the account view.
 assert.deepEqual(keys(await view('/data-statistics/overview', 'include=content')), 'as_of,content,measurement_version,scope,window');
 assert.ok((await view('/accounts/a1/data-statistics', 'include=content')).content);
 for (const path of ['/data-statistics/users', '/data-statistics/trends', '/model-usage/summary'])
  await assert.rejects(view(path, 'include=content'), {code: 'invalid_field'}, path);
 await assert.rejects(view('/data-statistics/overview', 'include=model'), {code: 'invalid_field'});
 // Ranking checks run for the users view only; trends checks only for the trends view.
 await assert.rejects(view('/data-statistics/users', 'sort=bogus'), {code: 'invalid_field'});
 await assert.rejects(view('/data-statistics/users', 'sort=total_tokens:up'), {code: 'invalid_sort'});
 await assert.rejects(view('/data-statistics/users', 'limit=101'), {code: 'invalid_pagination'});
 await assert.rejects(view('/data-statistics/users', 'cursor=bad'), {code: 'invalid_pagination'});
 assert.ok((await view('/data-statistics/overview', 'sort=bogus&limit=101&cursor=bad')).model);
 await assert.rejects(view('/data-statistics/trends', 'metric=bogus'), {code: 'invalid_field'});
 await assert.rejects(view('/data-statistics/trends', 'grain=hour'), {code: 'invalid_field'});
 assert.ok((await view('/data-statistics/overview', 'metric=bogus&grain=hour')).model);
 assert.ok((await view('/model-usage/summary', 'metric=bogus&grain=hour')));
 // Who may read: an operator without a tenant or a plain user never reaches the view.
 await assert.rejects(view('/data-statistics/overview', '', {id: 'x', role: 'admin'}), {code: 'tenant_required'});
 await assert.rejects(view('/data-statistics/overview', '', {id: 'x', role: 'user'}), {code: 'permission_denied'});
});
test('the cdk paths read the list, the export as the same list, and the claims of a code in scope', async t => {
 const f = await adminFixture(t);
 const created = await f.call('/cdk', {method: 'POST', body: {amount: 3}});
 assert.deepEqual((await f.call('/cdk')).items.map(i => i.id), [created.id]);
 assert.deepEqual((await f.call('/cdk/export')).items.map(i => i.id), [created.id]);
 assert.deepEqual((await f.call('/cdk/' + created.id + '/claims')).items, []);
 await assert.rejects(f.call('/cdk/missing/claims'), {code: 'not_found'});
 await assert.rejects(f.call('/cdk/' + created.id + '/claims', {who: f.other}), {code: 'not_found'});
 assert.deepEqual((await f.call('/cdk', {who: f.other})).items, []);
 // Q13/D3 用户 2026-12-28 授权（T16-2）：PATCH /cdk 不再等同创建，两个写路径只接受 POST，其他方法 405；未知兑换码仍是 404。
 await assert.rejects(f.call('/cdk', {method: 'PATCH', body: {amount: 1}}), {code: 'method_not_allowed', status: 405});
 assert.equal((await f.call('/cdk', {method: 'POST', body: {amount: 1}})).mode, 'sandbox');
 await assert.rejects(f.call('/cdk/missing/revoke', {method: 'POST'}), {code: 'not_found'});
 await assert.rejects(f.call('/cdk/' + created.id + '/revoke', {method: 'PATCH'}), {code: 'method_not_allowed', status: 405});
 assert.equal((await f.call('/cdk/' + created.id + '/revoke', {method: 'POST'})).status, 'revoked');
 await assert.rejects(f.call('/cdk/' + created.id + '/revoke', {method: 'POST', who: f.other}), {code: 'not_found'});
 assert.equal(await f.call('/cdk/' + created.id), undefined, 'not an admitted path');
});
