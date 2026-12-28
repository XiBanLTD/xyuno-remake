import test from 'node:test';
import assert from 'node:assert/strict';
import {adminReadOperation, adminRoute, adminWriteOperation} from '../../src/api/product/admin-operation-routes.js';
/**
 * `adminRoute` names the operation a product admin request asks for. The business layer used to find it by matching the path in the
 * `if` chains of `adminRead` and `adminWrite`; the oracles below are those chains reduced to the name each branch ends in, in their
 * original order and with their original predicates. Every path made from a small alphabet of segments, including empty, repeated and
 * differently cased ones, must get the name the chain gave it.
 */
const adminResources = ['reviews', 'creators', 'reports', 'tickets', 'withdrawals', 'participations', 'earnings'];
const statisticsPath = (path: string) => ['/data-statistics/overview', '/data-statistics/users', '/data-statistics/trends', '/model-usage/summary'].includes(path)
 || /^\/accounts\/[^/]+\/data-statistics$/.test(path);
function oracleRead(path: string): string {
 const parts = path.split('/').filter(Boolean);
 if (path === '/cdk' || path.startsWith('/cdk/')) return 'cdk';
 if (path === '/tickets/events') return 'ticket-events';
 if (/^\/tickets\/[^/]+\/receipt$/.test(path)) return 'ticket-receipt';
 if (statisticsPath(path)) return 'statistics';
 if (path === '/dashboard/settings') return 'dashboard-settings';
 // Q13/D3 用户 2026-12-28 授权（T16-1、T16-4）：列表类读取不再忽略多余路径段，原来落入各自列表的路径现在是 unmatched。
 if (path === '/dashboard') return 'dashboard';
 if (parts[0] === 'publications' && parts[1] && parts[2] === 'stats') return 'publication-stats';
 if (parts[0] === 'publications') return 'publications';
 if (path === '/model-usage' || path === '/billing/request') return 'model-usage';
 if (path === '/billing') return 'billing';
 if (path === '/invite-policy/records') return 'invite-policy-records';
 if (path === '/invite-policy') return 'invite-policy';
 if (path === '/prices') return 'prices';
 if (parts[0] === 'tickets' && !parts[1]) return 'tickets';
 if (parts[0] === 'tickets' && parts[1] && parts[2] === 'assets') return 'ticket-asset';
 if (path === '/overview') return 'overview';
 if (adminResources.includes(parts[0])) return 'resource';
 if (parts[0] === 'accounts') return 'accounts';
 if (path === '/activities') return 'activities';
 return path === '/catalog' ? 'catalog' : 'unmatched';
}
function oracleWrite(path: string): string {
 const parts = path.split('/').filter(Boolean);
 if (path === '/cdk' || path.startsWith('/cdk/')) return 'cdk';
 if (path === '/dashboard/settings') return 'dashboard-settings';
 if (parts[0] === 'dashboard' && parts[1] === 'push-weights') return 'dashboard-push-weights';
 if (parts[0] === 'publications') return 'publication-takedown';
 if (parts[0] === 'invite-policy') return 'invite-policy';
 if (parts[0] === 'prices') return 'prices';
 if (parts[0] === 'reviews') return 'review-decision';
 if (parts[0] === 'participations') return 'participation-decision';
 if (parts[0] === 'earnings') return 'earning-settle';
 if (parts[0] === 'creators') return 'creator-decision';
 if (parts[0] === 'reports') return 'report-resolve';
 // Q13/D3 用户 2026-12-28 授权（T16-5）：工单写操作的第三段只认 messages、ensure-review、decision，其他值是 unmatched。
 if (parts[0] === 'tickets' && ['messages', 'ensure-review', 'decision'].includes(parts[2])) return 'ticket';
 if (parts[0] === 'withdrawals') return 'withdrawal-decision';
 if (parts[0] === 'accounts') return 'accounts';
 if (parts[0] === 'catalog') return 'catalog';
 if (parts[0] === 'activities') return 'activities';
 return 'unmatched';
}
const alphabet = ['', 'cdk', 'Cdk', 'tickets', 'events', 'receipt', 'assets', 'stats', 'data-statistics', 'overview', 'users', 'trends', 'model-usage', 'summary', 'billing', 'request',
 'dashboard', 'settings', 'push-weights', 'publications', 'invite-policy', 'records', 'prices', 'reviews', 'participations', 'earnings', 'creators', 'reports', 'withdrawals',
 'accounts', 'credit-grants', 'catalog', 'activities', 'x'];
function* paths() {
 yield '/'; yield ''; yield '/cdk/';
 for (const a of alphabet) {
  yield '/' + a;
  for (const b of alphabet) {
   yield `/${a}/${b}`;
   for (const c of alphabet) { yield `/${a}/${b}/${c}`; if (a && b === 'x') for (const d of ['', 'x', 'assets']) yield `/${a}/${b}/${c}/${d}`; }
  }
 }
}
test('every path gets the read and write operation the old if chains gave it', () => {
 let count = 0;
 for (const path of paths()) {
  assert.equal(adminReadOperation(path).name, oracleRead(path), 'read ' + path);
  assert.equal(adminWriteOperation(path).name, oracleWrite(path), 'write ' + path);
  count++;
 }
 assert.ok(count > 40000);
});
test('read operations carry the path parameters the chain took from the segments', () => {
 assert.deepEqual(adminReadOperation('/cdk/c1/claims'), {name: 'cdk', claims: 'c1'});
 assert.deepEqual(adminReadOperation('/cdk'), {name: 'cdk', claims: undefined});
 assert.deepEqual(adminReadOperation('/cdk/export'), {name: 'cdk', claims: undefined});
 assert.deepEqual(adminReadOperation('/cdk/a/b/claims'), {name: 'cdk', claims: undefined});
 assert.deepEqual(adminReadOperation('/tickets/t1/receipt'), {name: 'ticket-receipt', ticket: 't1'});
 assert.deepEqual(adminReadOperation('/tickets/t1/assets/a1'), {name: 'ticket-asset', ticket: 't1', asset: 'a1', resource: 'tickets', sortScope: ''});
 assert.deepEqual(adminReadOperation('/publications/p1/stats'), {name: 'publication-stats', publication: 'p1', resource: 'publications', sortScope: ''});
 assert.deepEqual(adminReadOperation('/publications'), {name: 'publications', publication: undefined, resource: 'publications', sortScope: 'publications'});
 assert.deepEqual(adminReadOperation('/reviews/r1'), {name: 'resource', kind: 'reviews', id: 'r1', resource: 'reviews', sortScope: ''});
 assert.deepEqual(adminReadOperation('/earnings'), {name: 'resource', kind: 'earnings', id: undefined, resource: 'earnings', sortScope: 'earnings'});
 assert.deepEqual(adminReadOperation('/accounts/a1/summary'), {name: 'accounts', parts: ['accounts', 'a1', 'summary'], resource: 'accounts', sortScope: ''});
 assert.deepEqual(adminReadOperation('/billing/request'), {name: 'model-usage', detail: true, resource: 'billing', sortScope: ''});
 assert.deepEqual(adminReadOperation('/model-usage'), {name: 'model-usage', detail: false, resource: 'model-usage', sortScope: 'model-usage'});
 assert.deepEqual(adminReadOperation('/prices'), {name: 'prices', root: true, resource: 'prices', sortScope: 'prices'});
 assert.deepEqual(adminReadOperation('//prices'), {name: 'unmatched', resource: 'prices', sortScope: 'prices'});
 assert.deepEqual(adminReadOperation('/prices/x'), {name: 'unmatched', resource: 'prices', sortScope: ''});
 assert.deepEqual(adminReadOperation('/invite-policy/records'), {name: 'invite-policy-records', resource: 'invite-policy', sortScope: 'invite-policy'});
 assert.deepEqual(adminReadOperation('/invite-policy'), {name: 'invite-policy', resource: 'invite-policy', sortScope: 'invite-policy'});
 assert.deepEqual(adminReadOperation('/catalog'), {name: 'catalog', resource: 'catalog', sortScope: 'catalog'});
 assert.deepEqual(adminReadOperation('/anything/else'), {name: 'unmatched', resource: 'anything', sortScope: ''});
 assert.deepEqual(adminReadOperation('/'), {name: 'unmatched', resource: undefined, sortScope: ''});
 assert.deepEqual(adminReadOperation('/activities'), {name: 'activities', resource: 'activities', sortScope: 'activities'});
 assert.deepEqual(adminReadOperation('/activities/a1'), {name: 'unmatched', resource: 'activities', sortScope: ''});
 assert.deepEqual(adminReadOperation('/catalog/c1'), {name: 'unmatched', resource: 'catalog', sortScope: ''});
 assert.deepEqual(adminReadOperation('/overview/x'), {name: 'unmatched', resource: 'overview', sortScope: ''});
 assert.deepEqual(adminReadOperation('/billing/x'), {name: 'unmatched', resource: 'billing', sortScope: ''});
 assert.deepEqual(adminReadOperation('/dashboard/x'), {name: 'unmatched', resource: 'dashboard', sortScope: ''});
 assert.deepEqual(adminReadOperation('/invite-policy/x'), {name: 'unmatched', resource: 'invite-policy', sortScope: ''});
 assert.deepEqual(adminReadOperation('/data-statistics/users'), {name: 'statistics', view: 'users', account: ''});
 assert.deepEqual(adminReadOperation('/model-usage/summary'), {name: 'statistics', view: 'model-summary', account: ''});
 assert.deepEqual(adminReadOperation('/accounts/a1/data-statistics'), {name: 'statistics', view: 'account', account: 'a1'});
 // Empty segments are dropped for the segment parameters and kept for the whole-path predicates.
 assert.deepEqual(adminReadOperation('//reviews//r1'), {name: 'resource', kind: 'reviews', id: 'r1', resource: 'reviews', sortScope: ''});
 assert.equal(adminReadOperation('//model-usage').name, 'unmatched');
 assert.equal(adminReadOperation('//prices').name, 'unmatched');
 assert.equal(adminReadOperation('/Reviews').name, 'unmatched');
});
test('write operations carry the path parameters and the ticket action', () => {
 assert.deepEqual(adminWriteOperation('/cdk/c1/revoke'), {name: 'cdk', revoke: 'c1'});
 assert.deepEqual(adminWriteOperation('/cdk'), {name: 'cdk', revoke: undefined});
 assert.deepEqual(adminWriteOperation('/cdk/c1/revoke/x'), {name: 'cdk', revoke: undefined});
 assert.deepEqual(adminWriteOperation('/publications/p1/takedown'), {name: 'publication-takedown', publication: 'p1'});
 assert.deepEqual(adminWriteOperation('/reviews/r1/decision'), {name: 'review-decision', review: 'r1'});
 assert.deepEqual(adminWriteOperation('/tickets/t1/ensure-review'), {name: 'ticket', ticket: 't1', action: 'ensure-review'});
 assert.deepEqual(adminWriteOperation('/tickets/t1/decision'), {name: 'ticket', ticket: 't1', action: 'decision'});
 assert.deepEqual(adminWriteOperation('/tickets/t1/messages'), {name: 'ticket', ticket: 't1', action: 'message'});
 assert.deepEqual(adminWriteOperation('/tickets/t1/other'), {name: 'unmatched'});
 assert.deepEqual(adminWriteOperation('/tickets/t1'), {name: 'unmatched'});
 assert.deepEqual(adminWriteOperation('/tickets'), {name: 'unmatched'});
 assert.deepEqual(adminWriteOperation('/tickets/t1/receipt'), {name: 'unmatched'});
 assert.deepEqual(adminWriteOperation('/invite-policy/records'), {name: 'invite-policy', create: true});
 assert.deepEqual(adminWriteOperation('/invite-policy'), {name: 'invite-policy', create: false});
 assert.deepEqual(adminWriteOperation('/invite-policy/other'), {name: 'invite-policy', create: false});
 assert.deepEqual(adminWriteOperation('//invite-policy//records'), {name: 'invite-policy', create: false});
 assert.deepEqual(adminWriteOperation('/catalog/c1'), {name: 'catalog', resource: 'c1'});
 assert.deepEqual(adminWriteOperation('/activities'), {name: 'activities', resource: undefined});
 assert.deepEqual(adminWriteOperation('/accounts/a1'), {name: 'accounts', parts: ['accounts', 'a1']});
 assert.deepEqual(adminWriteOperation('/dashboard/other'), {name: 'unmatched'});
 assert.deepEqual(adminWriteOperation('/overview'), {name: 'unmatched'});
 assert.deepEqual(adminWriteOperation('/data-statistics/users'), {name: 'unmatched'});
});
test('the request class is decided by method and path in the order of the old adminHandle', () => {
 assert.deepEqual(adminRoute('POST', '/security-audit-links'), {prices: false, action: {kind: 'audit-links'}});
 assert.equal(adminRoute('GET', '/security-audit-links').action.kind, 'read');
 assert.equal(adminRoute('PATCH', '/security-audit-links').action.kind, 'write');
 assert.deepEqual(adminRoute('GET', '/accounts/a1/credit-grants/op1').action, {kind: 'credit-receipt', account: 'a1', operation: 'op1'});
 // Without an operation id the grant path is an ordinary account read; other methods are ordinary account writes.
 assert.equal(adminRoute('GET', '/accounts/a1/credit-grants').action.kind, 'read');
 assert.equal(adminRoute('POST', '/accounts/a1/credit-grants/op1').action.kind, 'write');
 assert.deepEqual(adminRoute('POST', '/internal/v1/credit-grant-orders/execute').action, {kind: 'credit-order', receipt: false});
 assert.deepEqual(adminRoute('POST', '/internal/v1/credit-grant-orders/receipt').action, {kind: 'credit-order', receipt: true});
 assert.equal(adminRoute('GET', '/internal/v1/credit-grant-orders/receipt').action.kind, 'read');
 assert.equal(adminRoute('POST', '/internal/v1/credit-grant-orders/other').action.kind, 'write');
 assert.deepEqual(adminRoute('GET', '/dashboard/x').action, {kind: 'read', operation: adminReadOperation('/dashboard/x'), snapshot: null, dashboard: true});
 assert.equal((adminRoute('GET', '/dashboardx').action as {dashboard: boolean}).dashboard, true);
 assert.equal((adminRoute('POST', '/dashboard/settings').action as {dashboard?: boolean}).dashboard, undefined);
 assert.deepEqual(adminRoute('DELETE', '/accounts/a1').action, {kind: 'write', operation: {name: 'accounts', parts: ['accounts', 'a1']}, audited: false});
 assert.equal((adminRoute('POST', '/publications/p/takedown').action as {audited: boolean}).audited, false);
 assert.equal((adminRoute('POST', '/publications').action as {audited: boolean}).audited, true);
 assert.equal((adminRoute('POST', '/accounts').action as {audited: boolean}).audited, true);
 assert.equal((adminRoute('POST', '/reviews/r/decision').action as {audited: boolean}).audited, true);
});
test('the price guard covers /prices and its children for every method and nothing longer', () => {
 for (const method of ['GET', 'POST', 'PATCH', 'DELETE', 'PUT']) {
  assert.equal(adminRoute(method, '/prices').prices, true);
  assert.equal(adminRoute(method, '/prices/x').prices, true);
  assert.equal(adminRoute(method, '/pricesx').prices, false);
  assert.equal(adminRoute(method, '//prices').prices, false);
  assert.equal(adminRoute(method, '/Prices').prices, false);
 }
});
test('which reads run in a read-only snapshot is decided by the exact path', () => {
 const snapshot = (path: string) => (adminRoute('GET', path).action as {snapshot: unknown}).snapshot;
 for (const path of ['/data-statistics/overview', '/data-statistics/users', '/data-statistics/trends', '/model-usage/summary', '/accounts/a1/data-statistics']) assert.equal(snapshot(path), 'always', path);
 assert.equal(snapshot('/accounts'), 'paged-accounts');
 assert.equal(snapshot('/reviews'), 'sized-works');
 assert.equal(snapshot('/publications'), 'sized-works');
 for (const path of ['/accounts/a1', '/reviews/r1', '/publications/p1', '/data-statistics/other', '//accounts', '/model-usage', '/overview']) assert.equal(snapshot(path), null, path);
});
