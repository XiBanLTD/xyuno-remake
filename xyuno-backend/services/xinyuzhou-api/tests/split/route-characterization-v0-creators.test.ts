import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createV0Creators} from '../../src/runtime/v0-creators.js';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {listen} from './helpers/route-characterization.js';

/**
 * Characterization of the v0 creators dispatcher (`createV0Creators(...).handle`), which serves the old deployment's operator workflow.
 * It has no HTTP wrapper in this package, so the requests are passed to `handle` directly.
 * The old deployment and the management service are one local stub that records its calls; the database is a disposable local one.
 */
type Session = {status: number; body: unknown};
let session: Session = {status: 200, body: {id: 'root', role: 'superadmin', tenant_id: null}};
const peerCalls: string[] = [];
const resources: (() => Promise<void>)[] = [];
let runtime: ReturnType<typeof createV0Creators>;

before(async () => {
 const peer = await listen(http.createServer((req, res) => {
  const url = new URL(req.url!, 'http://peer');
  peerCalls.push(req.method + ' ' + url.pathname + (req.headers.authorization ? '' : ' (no authorization)'));
  res.setHeader('Content-Type', 'application/json');
  if (url.pathname === '/admin/v1/product/session') { res.statusCode = session.status; res.end(JSON.stringify(session.body)); return; }
  if (url.pathname === '/api/access') { res.end(JSON.stringify({accounts: []})); return; }
  res.end(JSON.stringify({items: [], next_cursor: null}));
 }));
 resources.push(peer.close);
 const fixture = await localCaseDatabase();
 resources.push(() => fixture.close());
 runtime = createV0Creators({postgres: fixture.config, targetId: 'v0-target', origin: peer.origin, management: peer.origin});
 resources.push(runtime.close);
 await runtime.ready;
});
after(async () => { for (const close of resources.reverse()) await close().catch(() => {}); });

const bearer = 'Bearer old-operator-token';
const base = '/admin/v1/product';
type Row = {title: string; method: string; path: string; query?: string; body?: unknown; authorization?: string | null; session?: Session; status?: number; code?: string; calls?: string[]};
const restricted: Session = {status: 200, body: {id: 'x', role: 'admin', tenant_id: 't', access: 'review_tickets'}};
const sessionCall = 'GET ' + base + '/session';
const syncOf = (...kinds: string[]) => kinds.map(kind => 'GET ' + base + '/' + kind);

async function run(row: Row) {
 peerCalls.length = 0;
 session = row.session ?? {status: 200, body: {id: 'root', role: 'superadmin', tenant_id: null}};
 const url = new URL(row.path + (row.query ?? ''), 'http://internal');
 const input = {method: row.method, path: row.path, url, body: row.body ?? {}, requestId: undefined,
  operatorAuthorization: row.authorization === null ? undefined : row.authorization ?? bearer};
 let result: {value?: unknown; status?: number; code?: string; message?: string} = {};
 try { result = {value: await runtime.handle(input as never)}; }
 catch (error) { const {status, code, message} = error as {status?: number; code?: string; message?: string}; result = {status, code, message}; }
 const label = row.title + ' [' + row.method + ' ' + row.path + (row.query ?? '') + ']';
 assert.equal(result.status, row.status, label + ' status; ' + JSON.stringify(result.value ?? result.message));
 if (row.code !== undefined) assert.equal(result.code, row.code, label + ' code');
 if (row.calls !== undefined) assert.deepEqual(peerCalls, row.calls, label + ' calls to the old deployment');
 return {...result, url};
}

test('credential and operator identity are resolved before any path decision', async () => {
 const unauthenticated = {status: 401, code: 'unauthorized', calls: []};
 await run({title: 'no credential', method: 'GET', path: base + '/work-orders', authorization: null, ...unauthenticated});
 await run({title: 'no credential on an unknown path', method: 'GET', path: base + '/overview', authorization: null, ...unauthenticated});
 await run({title: 'not a bearer credential', method: 'GET', path: base + '/work-orders', authorization: 'Basic abc', ...unauthenticated});
 await run({title: 'lower-case scheme', method: 'GET', path: base + '/work-orders', authorization: 'bearer abc', ...unauthenticated});
 // The old deployment's own answer is relayed, then its identity is checked.
 await run({title: 'identity rejected by the old deployment', method: 'GET', path: base + '/overview', session: {status: 401, body: {error: {code: 'bad', message: 'no'}}}, status: 401, code: 'bad', calls: [sessionCall]});
 await run({title: 'unknown role', method: 'GET', path: base + '/overview', session: {status: 200, body: {id: 'x', role: 'owner'}}, status: 403, code: 'legacy_permission_denied', calls: [sessionCall]});
 await run({title: 'tenant required for a dealer', method: 'GET', path: base + '/overview', session: {status: 200, body: {id: 'x', role: 'dealer'}}, status: 403, code: 'tenant_required', calls: [sessionCall]});
});

test('unrecognized requests are 404 after the identity check, for every method and spelling; there is no 405', async () => {
 const missing = {status: 404, code: 'not_found', calls: [sessionCall]};
 for (const method of ['GET', 'POST', 'HEAD', 'OPTIONS', 'PUT', 'PATCH', 'DELETE']) {
  const result = await run({title: 'unknown path', method, path: base + '/overview', ...missing});
  assert.equal(result.message, '旧工单入口不存在。');
 }
 // Spelling: the prefix and each word are exact; empty segments and a missing boundary are not folded away.
 for (const path of ['/admin/v1/Product/work-orders', '/admin/v1/product//work-orders', base + '/work-ordersx', base + '/Work-Orders', base + '/workflowsx', base + '/work-orders-x',
  '/admin/v1/product', '/admin/v1/product/', '/']) {
  await run({title: 'spelling', method: 'GET', path, ...missing});
 }
 // Only one trailing slash is removed before matching.
 await run({title: 'one trailing slash is accepted', method: 'GET', path: base + '/work-orders/', calls: [sessionCall, ...syncOf('creators', 'reports', 'reviews')]});
 // The workflow prefix test is open-ended after the slash, so a second slash still selects the workflow routes: the old deployment is
 // synchronized, and then the workflow service itself answers 404 with its own message.
 const doubled = await run({title: 'two trailing slashes', method: 'GET', path: base + '/work-orders//', status: 404, code: 'not_found', calls: [sessionCall, ...syncOf('creators', 'reports', 'reviews')]});
 assert.equal(doubled.message, '接口不存在。');
 // Wrong method on a recognized path: the narrower routes simply do not match and the request falls through.
 await run({title: 'reviewers directory by POST', method: 'POST', path: base + '/reviewers/directory', ...missing});
 await run({title: 'reviewers by HEAD', method: 'HEAD', path: base + '/reviewers', ...missing});
 await run({title: 'creators sync by GET', method: 'GET', path: base + '/creators/sync', ...missing});
 await run({title: 'review links by POST', method: 'POST', path: base + '/review-links', ...missing});
});

test('direct routes: reviewers, taxonomy, sync commands and review links', async () => {
 const reviewers = [sessionCall, 'GET /api/access', 'GET ' + base + '/reviewers'];
 for (const path of ['/reviewers/directory', '/reviewers/directory/', '/reviewers', '/reviewers/']) {
  const result = await run({title: 'reviewers', method: 'GET', path: base + path, calls: reviewers});
  assert.deepEqual(result.value, {items: []});
 }
 const taxonomy = await run({title: 'taxonomy', method: 'GET', path: base + '/taxonomy', calls: [sessionCall]});
 assert.ok(Array.isArray((taxonomy.value as {items: unknown[]}).items));
 await run({title: 'taxonomy trailing slash', method: 'GET', path: base + '/taxonomy/', calls: [sessionCall]});
 await run({title: 'taxonomy HEAD is 405 from the taxonomy handler', method: 'HEAD', path: base + '/taxonomy', status: 405, code: 'method_not_allowed', calls: [sessionCall]});
 await run({title: 'taxonomy case is not a taxonomy path', method: 'GET', path: base + '/Taxonomy', status: 404, code: 'not_found', calls: [sessionCall]});
 // Sync commands: POST only, one trailing slash allowed; the id is checked right after the identity.
 for (const [path, kind] of [['/creators/sync', 'creators'], ['/creators/sync/', 'creators'], ['/reviews/sync', 'reviews']] as const) {
  const result = await run({title: 'sync', method: 'POST', path: base + path, calls: [sessionCall, ...syncOf(kind)]});
  assert.deepEqual(result.value, {synced: 0, target_id: 'v0-target'});
 }
 await run({title: 'sync id must be text', method: 'POST', path: base + '/creators/sync', body: {id: 5}, status: 400, code: 'invalid_id', calls: [sessionCall]});
 await run({title: 'sync id is checked for reports too', method: 'POST', path: base + '/reports/sync', body: {id: ['r']}, status: 400, code: 'invalid_id', calls: [sessionCall]});
 // Review links: GET only, at most 100 ids; the publication list is synchronized before the bound is checked.
 const links = await run({title: 'review links', method: 'GET', path: base + '/review-links', query: '?ids=a,b', calls: [sessionCall, ...syncOf('reviews', 'reviews/a', 'reviews/b')]});
 assert.equal((links.value as {items: unknown[]}).items.length, 2);
 await run({title: 'too many ids', method: 'GET', path: base + '/review-links', query: '?ids=' + Array.from({length: 101}, (_, index) => 'i' + index).join(','), status: 400, code: 'invalid_ids', calls: [sessionCall, ...syncOf('reviews')]});
 await run({title: 'no ids', method: 'GET', path: base + '/review-links', calls: [sessionCall, ...syncOf('reviews')]});
});

test('restricted review identity: the path allow-list is checked before routing and rewrites the work order query', async () => {
 const denied = {status: 403, code: 'legacy_permission_denied', calls: [sessionCall]};
 for (const [method, path] of [['GET', '/overview'], ['GET', '/taxonomy'], ['GET', '/reviewers'], ['POST', '/creators/sync'], ['GET', '/workflows'], ['GET', '/work-orders/summary'], ['GET', '/Work-Orders'], ['GET', '/work-orders//'],
  ['POST', '/reviews/sync/x'], ['GET', '/review-links/x'], ['HEAD', '/work-orders']] as const) {
  await run({title: 'outside the allow-list', method, path: base + path, session: restricted, ...denied});
 }
 // 'Outside the allow-list' wins over 'unknown path': the same path is 404 for a full operator.
 await run({title: 'full operator, same path', method: 'GET', path: base + '/overview', status: 404, code: 'not_found', calls: [sessionCall]});
 // The work order list is forced to the publication source and only publications are synchronized.
 const listed = await run({title: 'work order list', method: 'GET', path: base + '/work-orders', query: '?source=creator', session: restricted, calls: [sessionCall, ...syncOf('reviews')]});
 assert.equal(listed.url.searchParams.get('source'), 'publication');
 await run({title: 'review sync', method: 'POST', path: base + '/reviews/sync', session: restricted, calls: [sessionCall, ...syncOf('reviews')]});
 await run({title: 'review links', method: 'GET', path: base + '/review-links', session: restricted, calls: [sessionCall, ...syncOf('reviews')]});
 // A single work order is looked up first; an unknown one is 404 rather than a permission error.
 await run({title: 'single work order', method: 'GET', path: base + '/work-orders/123e4567-e89b-42d3-a456-426614174000', session: restricted, status: 404, code: 'not_found', calls: [sessionCall]});
 await run({title: 'receipt of a work order', method: 'POST', path: base + '/work-orders/123e4567-e89b-42d3-a456-426614174000/receipt', session: restricted, status: 404, code: 'not_found', calls: [sessionCall]});
 await run({title: 'a work order id must be a lower-case uuid', method: 'GET', path: base + '/work-orders/123E4567-E89B-42D3-A456-426614174000', session: restricted, ...denied});
});

test('work orders and workflows: validation order is workload source, domain, then synchronization, then actions', async () => {
 const synced = [sessionCall, ...syncOf('creators', 'reports', 'reviews')];
 await run({title: 'workload source outside the connected domains', method: 'GET', path: base + '/work-orders/workload', query: '?source=ticket', status: 403, code: 'legacy_source_unavailable', calls: [sessionCall]});
 await run({title: 'workload source accepted', method: 'GET', path: base + '/work-orders/workload', query: '?source=report', calls: synced});
 await run({title: 'workload source is case-sensitive', method: 'GET', path: base + '/work-orders/workload', query: '?source=Report', status: 403, code: 'legacy_source_unavailable', calls: [sessionCall]});
 await run({title: 'workload without a source', method: 'GET', path: base + '/work-orders/workload', calls: synced});
 await run({title: 'workflow creation needs a connected domain before any synchronization', method: 'POST', path: base + '/workflows', body: {domain: 'ticket'}, status: 400, code: 'invalid_domain', calls: [sessionCall]});
 await run({title: 'review workflows need the publication source', method: 'POST', path: base + '/workflows', body: {domain: 'review', source: 'creator'}, status: 400, code: 'invalid_domain', calls: [sessionCall]});
 await run({title: 'other domains need a matching source', method: 'POST', path: base + '/workflows', body: {domain: 'report', source: 'creator'}, status: 400, code: 'invalid_domain', calls: [sessionCall]});
 await run({title: 'a null body has no domain', method: 'POST', path: base + '/workflows', body: null, status: 400, code: 'invalid_domain', calls: [sessionCall]});
 await run({title: 'the domain is only checked on the exact collection path', method: 'POST', path: base + '/workflows/x', body: {domain: 'ticket'}, status: 404, code: 'not_found', calls: synced});
 await run({title: 'report action list is checked after synchronization', method: 'POST', path: base + '/workflows/x', body: {config: {actions: ['x']}}, status: 400, code: 'invalid_action', calls: synced});
 await run({title: 'receipt by GET is not a receipt lookup', method: 'GET', path: base + '/work-orders/123e4567-e89b-42d3-a456-426614174000/receipt', status: 404, code: 'not_found', calls: synced});
 await run({title: 'work order list', method: 'GET', path: base + '/work-orders', calls: synced});
 await run({title: 'work order summary', method: 'GET', path: base + '/work-orders/summary', calls: synced});
 await run({title: 'HEAD is judged by the workflow service', method: 'HEAD', path: base + '/work-orders', status: 405, code: 'method_not_allowed', calls: synced});
});
