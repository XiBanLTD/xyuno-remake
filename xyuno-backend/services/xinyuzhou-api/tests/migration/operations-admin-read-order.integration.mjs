import test from 'node:test';
import assert from 'node:assert/strict';
import {adminFixture} from '../helpers/admin-operations-fixture.mjs';
/**
 * The order of a product admin read: the reads that do not list (cdk, ticket events and receipts, statistics) answer before any
 * list validation; every other read first runs the filter, pagination and sort checks for its first path segment, so a 400 from
 * those wins over the 404 or 403 the operation itself would give; only then does the operation run.
 */
test('reads that do not list ignore the list parameters', async t => {
 const f = await adminFixture(t);
 const noisy = 'statuses=bogus&sort=bad:sideways&filter_age_rating=bogus&visibilities=bogus';
 assert.deepEqual((await f.call('/cdk', {query: noisy})).items, []);
 await assert.rejects(f.call('/cdk', {query: 'limit=0'}), {code: 'invalid_pagination'});
 assert.deepEqual((await f.call('/tickets/events', {query: noisy + '&limit=0'})).scope, {tenant_id: 'tenant', access: 'tickets'});
 await assert.rejects(f.call('/tickets/events', {query: 'after_seq=-1&limit=0'}), {code: 'invalid_pagination'});
 await assert.rejects(f.call('/tickets/t1/receipt', {query: noisy + '&limit=0'}), {code: 'idempotency_key_required'});
 assert.ok((await f.call('/data-statistics/trends', {query: noisy + '&limit=0&cursor=' + 'x'.repeat(200)})).trend);
});
test('every listing read validates filters, pagination and sort before it runs, by the first path segment', async t => {
 const f = await adminFixture(t);
 const code = async (path, query, who = f.root) => (await f.call(path, {query, who}).then(() => 'ok', error => error.code));
 const listed = ['/overview', '/reviews', '/reviews/missing', '/creators', '/reports/missing', '/tickets', '/tickets/missing', '/tickets/missing/assets/a1',
  '/withdrawals', '/participations', '/earnings/missing', '/publications', '/publications/missing', '/publications/missing/stats', '/catalog', '/activities',
  '/accounts', '/accounts/missing', '/billing', '/model-usage', '/billing/request', '/invite-policy', '/invite-policy/records', '/prices', '/dashboard', '/dashboard/settings'];
 for (const path of listed) {
  assert.equal(await code(path, 'limit=0'), 'invalid_pagination', path + ' limit=0');
  assert.equal(await code(path, 'limit=101'), 'invalid_pagination', path + ' limit=101');
  assert.equal(await code(path, 'cursor=' + 'c'.repeat(161)), 'invalid_pagination', path + ' long cursor');
 }
 // Filters belong to the resource named by the first segment, whatever the rest of the path.
 for (const path of ['/reviews', '/reviews/missing', '/publications', '/publications/missing/stats', '/tickets', '/tickets/missing/assets/a1', '/creators', '/reports/missing', '/withdrawals', '/participations', '/earnings'])
  assert.equal(await code(path, 'statuses=bogus'), 'invalid_filter', path + ' statuses');
 for (const path of ['/overview', '/catalog', '/activities', '/accounts', '/accounts/missing', '/billing', '/prices', '/invite-policy', '/dashboard', '/model-usage'])
  assert.equal(await code(path, 'statuses=pending'), 'invalid_filter', path + ' has no status list');
 assert.equal(await code('/reviews', 'visibilities=public'), 'ok');
 assert.equal(await code('/reviews/missing', 'visibilities=bogus'), 'invalid_filter');
 assert.equal(await code('/creators', 'visibilities=public'), 'invalid_filter');
 assert.equal(await code('/publications', 'filter_age_rating=bogus'), 'invalid_filter');
 assert.equal(await code('/tickets', 'filter_is_read=bogus'), 'invalid_filter');
 assert.equal(await code('/catalog', 'filter_kind=bogus'), 'invalid_filter');
 assert.equal(await code('/catalog', 'filter_age_rating=bogus'), 'ok', 'a filter of another resource is not read');
 assert.equal(await code('/reviews', 'statuses=pending&status=pending'), 'invalid_filter');
 // A cursor from a faceted list does not fit a list without facets and the other way round.
 assert.equal(await code('/reviews', 'cursor=f.' + 'a'.repeat(24) + '.x'), 'invalid_pagination');
 assert.equal(await code('/reviews/missing', 'cursor=f.' + 'a'.repeat(24) + '.x'), 'invalid_pagination');
 assert.equal(await code('/overview', 'cursor=f.' + 'a'.repeat(24) + '.x'), 'ok');
 // Sort is checked only where the whole path is one segment of a sortable list.
 for (const path of ['/reviews', '/creators', '/reports', '/withdrawals', '/participations', '/publications', '/tickets', '/catalog', '/activities', '/earnings', '/invite-policy', '/invite-policy/records'])
  assert.equal(await code(path, 'sort=bad:sideways'), 'invalid_sort', path + ' sort');
 assert.equal(await code('/reviews', 'sort=name'), 'invalid_sort');
 assert.equal(await code('/reviews', 'sort=name:asc:extra'), 'invalid_sort');
 assert.equal(await code('/reviews/missing', 'sort=bad:sideways'), 'not_found', 'a detail path has no sort scope');
 assert.equal(await code('/publications/missing/stats', 'sort=bad:sideways'), 'not_found');
 assert.equal(await code('/overview', 'sort=bad:sideways'), 'ok');
 assert.equal(await code('/dashboard', 'sort=bad:sideways'), 'ok');
 assert.equal(await code('/reviews', 'cursor=s.x'), 'invalid_pagination');
 assert.equal(await code('/reviews', 'sort=name:asc&cursor=s.x'), 'invalid_pagination');
 assert.equal(await code('/reviews', 'sort=name:asc&cursor=plain'), 'invalid_pagination');
 // The check passes before the operation's own refusal.
 assert.equal(await code('/reviews/missing', 'limit=5'), 'not_found');
 assert.equal(await code('/prices', 'limit=0', f.dealer), 'permission_denied', 'the price guard of adminHandle comes first');
 assert.equal(await code('/billing', 'account_id=missing'), 'not_found');
 assert.equal(await code('/billing', 'limit=0&account_id=missing'), 'invalid_pagination');
 assert.equal(await code('/tickets/missing/assets/a1', 'limit=0'), 'invalid_pagination');
 assert.equal(await code('/tickets/missing/assets/a1'), 'not_found');
 assert.equal(await code('/publications/missing/stats', 'limit=0'), 'invalid_pagination');
 assert.equal(await code('/publications/missing/stats'), 'not_found');
});
