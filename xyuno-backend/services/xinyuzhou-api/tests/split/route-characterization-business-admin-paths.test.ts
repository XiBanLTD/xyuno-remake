import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createBusinessAdmin} from '../../src/runtime/business-admin.js';
import {createHttpApp} from '../../src/api/http-app.js';
import {BusinessError} from '../../src/api/errors.js';
import {Database} from '../../src/data/database.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {listen, send, jsonHeaders, adminCode} from './helpers/route-characterization.js';

/**
 * Second characterization of the Business Admin entry, for what `route-characterization-business-admin.test.ts` leaves open:
 * the refresh that follows an account command, the segment boundaries of the prefixes, the order in which overlapping prefixes are tried,
 * and the paths that exist only when the case archive is enabled.
 * Same fixtures as the first file: local management and Client stubs, a disposable database with the case schema.
 */
type Forwarded = {method: string; path: string; search: string};
const tokens: Record<string, Record<string, unknown>> = {
 'Bearer root-operator': {id: 'root', role: 'superadmin'},
 'Bearer dealer-operator': {id: 'dealer', role: 'dealer', tenant_id: 'tenant-d'},
};
const forwarded: Forwarded[] = [];
let peerReply: (request: Forwarded) => {status: number; body?: unknown} = () => ({status: 200});
const resources: (() => Promise<void>)[] = [];
let port = 0, archive = 0;
let database: Database;
const base = '/admin/v1/product';
const internal = '/internal/v1/business-admin/product';

before(async () => {
 const management = await listen(http.createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json');
  const principal = tokens[String(req.headers.authorization)];
  if (!principal) { res.statusCode = 401; res.end('{}'); return; }
  if (req.url!.startsWith('/api/bootstrap')) res.end(JSON.stringify({principal}));
  else res.end(JSON.stringify({applications: []}));
 }));
 resources.push(management.close);
 const peer = await listen(http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
   const url = new URL(req.url!, 'http://peer');
   const record: Forwarded = {method: req.method!, path: url.pathname, search: url.search};
   forwarded.push(record);
   const reply = peerReply(record);
   res.writeHead(reply.status, {'Content-Type': 'application/json'});
   if (req.method !== 'HEAD') res.end(JSON.stringify(reply.body ?? (reply.status < 400 ? {code: 'ok', data: {peer: record.path}, message: '成功'} : {code: 'peer_failure', data: null, message: '对端失败'})));
   else res.end();
  });
 }));
 resources.push(peer.close);
 const fixture = await localCaseDatabase();
 resources.push(() => fixture.close());
 const prepare = new Database(fixture.config);
 await migrateCaseSchema(prepare);
 await prepare.close();
 database = new Database(fixture.config);
 resources.push(() => database.close());
 const identify = (error: unknown) => error instanceof BusinessError ? {status: error.status, code: error.code, message: error.message, details: error.extra || error.details} : undefined;
 const serve = async (runtime: ReturnType<typeof createBusinessAdmin>) => {
  resources.push(runtime.close);
  const server = await listen(http.createServer(createHttpApp(runtime, identify, 'business-admin')));
  resources.push(server.close);
  return server.port;
 };
 const peerConfig = {origin: peer.origin, token: 'peer-token-peer-token-peer-token-12'};
 port = await serve(createBusinessAdmin(fixture.config, management.origin, peerConfig, undefined));
 archive = await serve(createBusinessAdmin(fixture.config, management.origin, peerConfig, undefined, 'case-archive-token-case-archive-token-12'));
});
after(async () => { for (const close of resources.reverse()) await close().catch(() => {}); });

const root = {Authorization: 'Bearer root-operator'};
const dealer = {Authorization: 'Bearer dealer-operator'};
const key = {'Idempotency-Key': 'key-12345678'};
const write = (extra: Record<string, string> = {}, body = '{}') => ({headers: {...root, ...jsonHeaders, ...extra}, body});

type Row = {title: string; at?: number; method: string; target: string; headers?: Record<string, string>; body?: string; status: number; code?: string; peer?: string[]};
async function check(row: Row) {
 forwarded.length = 0;
 const observed = await send(row.at ?? port, row.method, row.target, {headers: row.headers, body: row.body});
 const label = row.title + ' [' + row.method + ' ' + row.target + ']';
 assert.equal(observed.status, row.status, label + ' status; body=' + observed.text);
 if (row.code !== undefined) assert.equal(adminCode(observed), row.code, label + ' code');
 if (row.peer !== undefined) assert.deepEqual(forwarded.map(f => f.method + ' ' + f.path + f.search), row.peer, label + ' forwarded');
 return observed;
}
const known = async () => (await database.query<{account_id: string}>('SELECT account_id FROM business_archive.client_accounts ORDER BY account_id')).rows.map(row => row.account_id);

test('after an account command the account is requested again: which paths, which ids, and what a failed command does', async () => {
 const requestId = (id: string) => ({...write(key), body: JSON.stringify({id})});
 // POST /accounts/create names the new account in its result.
 peerReply = () => ({status: 200, body: {code: 'ok', data: {id: 'created 1'}, message: '成功'}});
 await check({title: 'create refreshes the account named in the result', method: 'POST', target: base + '/accounts/create', ...write(key), status: 200,
  peer: ['POST ' + internal + '/accounts/create', 'GET ' + internal + '/accounts/created%201']});
 assert.ok((await known()).includes('created 1'));
 peerReply = () => ({status: 200, body: {code: 'ok', data: {id: 7}, message: '成功'}});
 await check({title: 'create with a non-string id refreshes nothing', method: 'POST', target: base + '/accounts/create', ...write(key), status: 200, peer: ['POST ' + internal + '/accounts/create']});
 peerReply = () => ({status: 200, body: {code: 'ok', data: {}, message: '成功'}});
 await check({title: 'create without an id refreshes nothing', method: 'POST', target: base + '/accounts/create/', ...write(key), status: 200, peer: ['POST ' + internal + '/accounts/create/']});
 // The result's id is not used for any other path.
 peerReply = () => ({status: 200, body: {code: 'ok', data: {id: 'result-id'}, message: '成功'}});
 await check({title: 'a named account uses the path, not the result', method: 'PATCH', target: base + '/accounts/named-1', ...requestId('x'), status: 200,
  peer: ['PATCH ' + internal + '/accounts/named-1', 'GET ' + internal + '/accounts/named-1']});
 assert.ok(!(await known()).includes('result-id'));
 // The path segment is percent-decoded and encoded again for the read.
 await check({title: 'encoded id', method: 'PATCH', target: base + '/accounts/a%20b', ...write(key), status: 200,
  peer: ['PATCH ' + internal + '/accounts/a%20b', 'GET ' + internal + '/accounts/a%20b']});
 await check({title: 'encoded slash is one segment', method: 'DELETE', target: base + '/accounts/a%2Fb', ...write(key), status: 200,
  peer: ['DELETE ' + internal + '/accounts/a%2Fb', 'GET ' + internal + '/accounts/a%2Fb']});
 for (const method of ['PUT', 'DELETE', 'POST', 'OPTIONS']) {
  await check({title: 'every method but GET refreshes', method, target: base + '/accounts/m1/sk', ...write(key), status: 200,
   peer: [method + ' ' + internal + '/accounts/m1/sk', 'GET ' + internal + '/accounts/m1']});
 }
 await check({title: 'HEAD refreshes too', method: 'HEAD', target: base + '/accounts/h1/', headers: root, status: 200,
  peer: ['HEAD ' + internal + '/accounts/h1/', 'GET ' + internal + '/accounts/h1']});
 await check({title: 'sk with a trailing slash', method: 'POST', target: base + '/accounts/s1/sk/', ...write(key), status: 200,
  peer: ['POST ' + internal + '/accounts/s1/sk/', 'GET ' + internal + '/accounts/s1']});
 // Reserved words, other shapes and other prefixes refresh nothing.
 for (const target of [base + '/accounts/export', base + '/accounts/export/', base + '/accounts/batch-suspend/x', base + '/accounts/a1/other', base + '/accounts/a1/sk/x',
  base + '/accounts', base + '/accounts/', base + '/Accounts/a1', base + '/overview']) {
  await check({title: 'no refresh', method: 'POST', target, ...write(key), status: 200, peer: ['POST ' + internal + target.slice(base.length)]});
 }
 // Q13/D3 用户 2026-12-28 授权（T13-11）：含空段的路径在路由阶段返回 404，不再转发给 Client，也不刷新任何内容。
 await check({title: 'an empty segment is 404 before anything is forwarded', method: 'POST', target: base + '/accounts//a1', ...write(key), status: 404, code: 'not_found', peer: []});
 // A query string is not part of the path.
 await check({title: 'query string', method: 'PATCH', target: base + '/accounts/q1?x=1', ...write(key), status: 200,
  peer: ['PATCH ' + internal + '/accounts/q1?x=1', 'GET ' + internal + '/accounts/q1']});
 // GET never refreshes.
 await check({title: 'GET on the sk path', method: 'GET', target: base + '/accounts/g1/sk', headers: root, status: 200, peer: ['GET ' + internal + '/accounts/g1/sk']});
 // A failed command neither refreshes nor records anything.
 const before = await known();
 peerReply = () => ({status: 409, body: {code: 'revision_conflict', data: null, message: '已被修改'}});
 await check({title: 'peer failure', method: 'PATCH', target: base + '/accounts/failed-1', ...write(key), status: 409, code: 'revision_conflict', peer: ['PATCH ' + internal + '/accounts/failed-1']});
 assert.deepEqual(await known(), before);
 peerReply = () => ({status: 200});
 // D3 用户 2026-12-28 授权修复：无法解码的账号编号在转发前返回 400，命令不会执行（原先转发执行后在刷新阶段抛 URIError，返回 500）。
 for (const at of [port, archive]) {
  await check({title: 'undecodable id', at, method: 'PATCH', target: base + '/accounts/%ZZ', ...write(key), status: 400, code: 'invalid_account', peer: []});
  await check({title: 'undecodable id on the sk path', at, method: 'POST', target: base + '/accounts/%ZZ/sk', ...write(key), status: 400, code: 'invalid_account', peer: []});
  await check({title: 'undecodable id with a trailing slash', at, method: 'PATCH', target: base + '/accounts/%E0%A4%A/', ...write(key), status: 400, code: 'invalid_account', peer: []});
 }
 // A decodable escape is still forwarded as written and refreshes the decoded account.
 await check({title: 'decodable escape', method: 'PATCH', target: base + '/accounts/a%20b', ...write(key), status: 200, peer: ['PATCH ' + internal + '/accounts/a%20b', 'GET ' + internal + '/accounts/a%20b']});
});

test('batch suspend requests a sync for each succeeded account only, and does not read the Client again', async () => {
 const before = await known();
 peerReply = () => ({status: 200, body: {code: 'ok', data: {results: [{id: 'bs-ok-1', status: 'succeeded'}, {id: 'bs-failed', status: 'failed'}, {id: 'bs-ok-2', status: 'succeeded'}, {id: 5, status: 'succeeded'}, {status: 'succeeded'}]}, message: '成功'}, });
 await check({title: 'batch suspend', method: 'POST', target: base + '/accounts/batch-suspend', ...write(key), status: 200, peer: ['POST ' + internal + '/accounts/batch-suspend']});
 assert.deepEqual((await known()).filter(id => !before.includes(id)), ['bs-ok-1', 'bs-ok-2']);
 await check({title: 'trailing slash', method: 'POST', target: base + '/accounts/batch-suspend/', ...write(key, '{}'), status: 200, peer: ['POST ' + internal + '/accounts/batch-suspend/']});
 peerReply = () => ({status: 200, body: {code: 'ok', data: {results: [{id: 'bs-patch', status: 'succeeded'}]}, message: '成功'}});
 // Only POST is the batch command.
 await check({title: 'PATCH is the account named batch-suspend, which is reserved', method: 'PATCH', target: base + '/accounts/batch-suspend', ...write(key), status: 200, peer: ['PATCH ' + internal + '/accounts/batch-suspend']});
 await check({title: 'case', method: 'POST', target: base + '/accounts/Batch-Suspend', ...write(key), status: 200, peer: ['POST ' + internal + '/accounts/Batch-Suspend', 'GET ' + internal + '/accounts/Batch-Suspend']});
 assert.ok(!(await known()).includes('bs-patch'));
 peerReply = () => ({status: 200, body: {code: 'ok', data: {}, message: '成功'}});
 await check({title: 'no results', method: 'POST', target: base + '/accounts/batch-suspend', ...write(key), status: 200, peer: ['POST ' + internal + '/accounts/batch-suspend']});
 peerReply = () => ({status: 200});
});

test('segment boundaries of the prefixes: what is local, what is another local route, and what is forwarded', async () => {
 const sa = base + '/security-audit';
 const rows: Row[] = [
  // prices: only the exact GET path is handled by the guardrail view; HEAD and other cases are plain forwards.
  {title: 'prices HEAD', method: 'HEAD', target: base + '/prices', headers: root, status: 200, peer: ['HEAD ' + internal + '/prices']},
  {title: 'prices GET needs a superadmin before anything is forwarded', method: 'GET', target: base + '/prices', headers: dealer, status: 403, code: 'permission_denied', peer: []},
  {title: 'prices GET with a trailing slash needs a superadmin', method: 'GET', target: base + '/prices/', headers: dealer, status: 403, code: 'permission_denied', peer: []},
  {title: 'prices HEAD from a dealer is forwarded', method: 'HEAD', target: base + '/prices', headers: dealer, status: 200, peer: ['HEAD ' + internal + '/prices']},
  {title: 'prices write from a dealer is forwarded', method: 'PATCH', target: base + '/prices', headers: {...dealer, ...jsonHeaders, ...key}, body: '{}', status: 200, peer: ['PATCH ' + internal + '/prices']},
  {title: 'prices case', method: 'GET', target: base + '/Prices', headers: root, status: 200, peer: ['GET ' + internal + '/Prices']},
  // Q13/D3 用户 2026-12-28 授权（T13-11）：含空段的路径在路由阶段 404，不再转发。
  {title: 'prices double slash', method: 'GET', target: base + '/prices//', headers: root, status: 404, code: 'not_found', peer: []},
  {title: 'prices sub path', method: 'GET', target: base + '/prices/x', headers: root, status: 200, peer: ['GET ' + internal + '/prices/x']},
  {title: 'prices with a query', method: 'GET', target: base + '/prices?a=1', headers: root, status: 200, peer: ['GET ' + internal + '/prices?a=1']},
  // content provenance.
  {title: 'inspect with a trailing slash is local', method: 'POST', target: base + '/content-provenance/inspect/', ...write(), status: 400, code: 'request_id_required', peer: []},
  {title: 'inspect sub path is local and unknown', method: 'POST', target: base + '/content-provenance/inspect/x', ...write(), status: 404, code: 'not_found', peer: []},
  {title: 'inspect without a boundary is forwarded', method: 'GET', target: base + '/content-provenance/inspectx', headers: root, status: 200, peer: ['GET ' + internal + '/content-provenance/inspectx']},
  {title: 'inspect case is forwarded', method: 'POST', target: base + '/content-provenance/Inspect', ...write(), status: 200, peer: ['POST ' + internal + '/content-provenance/Inspect']},
  {title: 'verifications sub path is local', method: 'GET', target: base + '/content-provenance/verifications/v1', headers: root, status: 404, code: 'not_found', peer: []},
  {title: 'verifications without a boundary is forwarded', method: 'GET', target: base + '/content-provenance/verificationsx', headers: root, status: 200, peer: ['GET ' + internal + '/content-provenance/verificationsx']},
  {title: 'the bare prefix is forwarded', method: 'GET', target: base + '/content-provenance', headers: root, status: 200, peer: ['GET ' + internal + '/content-provenance']},
  {title: 'the prefix without a boundary is not provenance', method: 'GET', target: base + '/content-provenancex', headers: root, status: 200, peer: ['GET ' + internal + '/content-provenancex']},
  // security audit: guardrail policies, metrics and risk reviews are matched ahead of the audit service.
  {title: 'guardrail policies sub path is local and unknown', method: 'GET', target: sa + '/guardrail-policies/p1', headers: root, status: 404, code: 'not_found', peer: []},
  {title: 'guardrail policies without a boundary is the audit service', method: 'GET', target: sa + '/guardrail-policiesx', headers: root, status: 404, code: 'not_found', peer: []},
  {title: 'guardrail policies trailing slash', method: 'GET', target: sa + '/guardrail-policies/', headers: root, status: 400, code: 'invalid_field', peer: []},
  {title: 'guardrail policies case is the audit service', method: 'GET', target: sa + '/Guardrail-Policies', headers: root, status: 404, code: 'not_found', peer: []},
  {title: 'metrics without a boundary is the audit service', method: 'GET', target: sa + '/dashboard/metricsx', headers: root, status: 404, code: 'not_found', peer: []},
  {title: 'metrics records', method: 'GET', target: sa + '/dashboard/metrics/records', headers: root, status: 200, peer: []},
  {title: 'metrics records trailing slash', method: 'GET', target: sa + '/dashboard/metrics/records/', headers: root, status: 200, peer: []},
  {title: 'metrics export is gated by the export permission first', method: 'GET', target: sa + '/dashboard/metrics/records/export', headers: dealer, status: 403, code: 'permission_denied', peer: []},
  {title: 'metrics export reads once permitted', method: 'GET', target: sa + '/dashboard/metrics/records/export', headers: root, status: 200, peer: []},
  {title: 'metrics export HEAD is not an export', method: 'HEAD', target: sa + '/dashboard/metrics/records/export', headers: root, status: 404, peer: []},
  {title: 'metrics export POST is not an export', method: 'POST', target: sa + '/dashboard/metrics/records/export', ...write(), status: 404, code: 'not_found', peer: []},
  {title: 'metrics export with a double slash', method: 'GET', target: sa + '/dashboard/metrics/records/export//', headers: root, status: 404, code: 'not_found', peer: []},
  {title: 'metrics other sub path', method: 'GET', target: sa + '/dashboard/metrics/other', headers: root, status: 404, code: 'not_found', peer: []},
  {title: 'risk reviews without a boundary is the audit service', method: 'GET', target: sa + '/risk-reviewsx', headers: root, status: 404, code: 'not_found', peer: []},
  {title: 'risk reviews sub path', method: 'GET', target: sa + '/risk-reviews/r1', headers: root, status: 404, code: 'not_found', peer: []},
  {title: 'audit prefix without a boundary is forwarded', method: 'GET', target: base + '/security-auditx', headers: root, status: 200, peer: ['GET ' + internal + '/security-auditx']},
  {title: 'audit settings', method: 'GET', target: sa + '/settings', headers: root, status: 200, peer: []},
  {title: 'audit settings with a trailing slash', method: 'GET', target: sa + '/settings/', headers: root, status: 200, peer: []},
  // The remaining prefixes.
  {title: 'taxonomy sub path is not taxonomy', method: 'GET', target: base + '/taxonomy/a/b', headers: root, status: 200, peer: ['GET ' + internal + '/taxonomy/a/b']},
  {title: 'taxonomy one segment with a trailing slash is local', method: 'GET', target: base + '/taxonomy/kinds/', headers: root, status: 404, code: 'not_found', peer: []},
  {title: 'taxonomy without a boundary is forwarded', method: 'GET', target: base + '/taxonomyx', headers: root, status: 200, peer: ['GET ' + internal + '/taxonomyx']},
  {title: 'prompts sub path', method: 'GET', target: base + '/prompts/p1', headers: root, status: 404, peer: []},
  {title: 'prompts HEAD', method: 'HEAD', target: base + '/prompts', headers: root, status: 405, peer: []},
  {title: 'prompts case is forwarded', method: 'GET', target: base + '/Prompts', headers: root, status: 200, peer: ['GET ' + internal + '/Prompts']},
  {title: 'user summaries export', method: 'GET', target: base + '/user-summaries/export', headers: root, status: 200, peer: []},
  {title: 'user summaries detail', method: 'GET', target: base + '/user-summaries/a1/', headers: root, status: 404, peer: []},
  {title: 'user summaries two segments is forwarded', method: 'GET', target: base + '/user-summaries/a1/b', headers: root, status: 200, peer: ['GET ' + internal + '/user-summaries/a1/b']},
  {title: 'data access settings case is forwarded', method: 'GET', target: base + '/Data-Access/settings', headers: root, status: 200, peer: ['GET ' + internal + '/Data-Access/settings']},
  {title: 'data access status with a query', method: 'GET', target: base + '/data-access/status?x=1', headers: root, status: 200, peer: []},
  {title: 'data access double slash is 404 before it is forwarded', method: 'GET', target: base + '/data-access//status', headers: root, status: 404, code: 'not_found', peer: []},
  // Local account reads: list, export and exactly one id segment; the command words are forwarded.
  {title: 'account create GET is forwarded', method: 'GET', target: base + '/accounts/create', headers: root, status: 200, peer: ['GET ' + internal + '/accounts/create']},
  {title: 'account batch-suspend GET is forwarded', method: 'GET', target: base + '/accounts/batch-suspend/', headers: root, status: 200, peer: ['GET ' + internal + '/accounts/batch-suspend/']},
  {title: 'account export with a trailing slash is local', method: 'GET', target: base + '/accounts/export/', headers: root, status: 200, peer: []},
  {title: 'account panel is forwarded', method: 'GET', target: base + '/accounts/a1/sk', headers: root, status: 200, peer: ['GET ' + internal + '/accounts/a1/sk']},
  {title: 'account history without the case archive', method: 'GET', target: base + '/accounts/a1/history/', headers: root, status: 503, code: 'case_archive_required', peer: []},
  {title: 'credit grants are matched before the local account read', method: 'GET', target: base + '/accounts/a1/credit-grants', headers: root, status: 405, code: 'method_not_allowed', peer: []},
  {title: 'user summaries detail refuses a write', method: 'POST', target: base + '/user-summaries/a1', ...write(key), status: 405, code: 'method_not_allowed', peer: []},
  // Support, workflow and decision paths.
  {title: 'ticket detail is forwarded', method: 'GET', target: base + '/tickets/t1', headers: root, status: 200, peer: ['GET ' + internal + '/tickets/t1']},
  {title: 'ticket assets are forwarded', method: 'GET', target: base + '/tickets/t1/assets/a1', headers: root, status: 200, peer: ['GET ' + internal + '/tickets/t1/assets/a1']},
  {title: 'ticket messages without the case archive are forwarded', method: 'POST', target: base + '/tickets/t1/messages', ...write(key), status: 200, peer: ['POST ' + internal + '/tickets/t1/messages']},
  {title: 'ticket messages with a trailing slash', method: 'POST', target: base + '/tickets/t1/messages/', ...write(key), status: 200, peer: ['POST ' + internal + '/tickets/t1/messages/']},
  {title: 'ticket decision on GET with a trailing slash', method: 'GET', target: base + '/tickets/t1/decision/', headers: root, status: 409, code: 'workflow_decision_required', peer: []},
  {title: 'ticket decision HEAD', method: 'HEAD', target: base + '/tickets/t1/decision', headers: root, status: 409, peer: []},
  {title: 'ticket path with an extra segment is forwarded', method: 'GET', target: base + '/tickets/t1/messages/x', headers: root, status: 200, peer: ['GET ' + internal + '/tickets/t1/messages/x']},
  {title: 'workflows prefix without a boundary is forwarded', method: 'GET', target: base + '/workflowsx', headers: root, status: 200, peer: ['GET ' + internal + '/workflowsx']},
  {title: 'work orders prefix bare', method: 'GET', target: base + '/work-orders', headers: root, status: 503, code: 'case_archive_required', peer: []},
  {title: 'work orders case is forwarded', method: 'GET', target: base + '/Work-Orders', headers: root, status: 200, peer: ['GET ' + internal + '/Work-Orders']},
  {title: 'work orders double slash', method: 'GET', target: base + '/work-orders//', headers: root, status: 404, code: 'not_found', peer: []},
  {title: 'decision approval: the creators path needs a single id', method: 'POST', target: base + '/creators/a/b/decision', ...write(key), status: 200, peer: ['POST ' + internal + '/creators/a/b/decision']},
  {title: 'decision approval: DELETE is forwarded', method: 'DELETE', target: base + '/creators/c1/decision', ...write(key), status: 200, peer: ['DELETE ' + internal + '/creators/c1/decision']},
  {title: 'decision approval: reports resolve with a trailing slash', method: 'POST', target: base + '/reports/r1/resolve/', ...write(key), status: 503, code: 'case_archive_required', peer: []},
  {title: 'decision approval: reviews decision on a prefix of the path is forwarded', method: 'POST', target: base + '/reviews/r1/decisionx', ...write(key), status: 200, peer: ['POST ' + internal + '/reviews/r1/decisionx']},
 ];
 for (const row of rows) await check(row);
});

test('with the case archive enabled the same paths reach the local case, account history and workflow services', async () => {
 const sa = base + '/security-audit';
 const rows: Row[] = [
  {title: 'monitor', method: 'GET', target: sa + '/monitor', headers: root, status: 200, peer: []},
  {title: 'monitor HEAD', method: 'HEAD', target: sa + '/monitor', headers: root, status: 404, peer: []},
  {title: 'monitor sub path is the audit service', method: 'GET', target: sa + '/monitor/x', headers: root, status: 404, code: 'not_found', peer: []},
  {title: 'alerts', method: 'GET', target: sa + '/alerts', headers: root, status: 200, peer: []},
  {title: 'alerts without a boundary is the audit service', method: 'GET', target: sa + '/alertsx', headers: root, status: 404, code: 'not_found', peer: []},
  {title: 'review quality', method: 'GET', target: sa + '/review-quality/', headers: root, status: 200, peer: []},
  {title: 'alert notices case is the audit service', method: 'GET', target: sa + '/Alert-Notices', headers: root, status: 404, code: 'not_found', peer: []},
  {title: 'account history', method: 'GET', target: base + '/accounts/a1/history', headers: root, status: 404, code: 'not_found', peer: []},
  {title: 'account history POST is refused before the service', method: 'POST', target: base + '/accounts/a1/history', ...write(key), status: 405, code: 'method_not_allowed', peer: []},
  {title: 'account history HEAD', method: 'HEAD', target: base + '/accounts/a1/history/', headers: root, status: 405, peer: []},
  {title: 'account history with another segment is the account panel', method: 'GET', target: base + '/accounts/a1/historyx', headers: root, status: 200, peer: ['GET ' + internal + '/accounts/a1/historyx']},
  {title: 'work orders', method: 'GET', target: base + '/work-orders', headers: root, status: 200, peer: []},
  {title: 'work order summary', method: 'GET', target: base + '/work-orders/summary/', headers: root, status: 200, peer: []},
  {title: 'workflow detail', method: 'GET', target: base + '/workflows/w1', headers: root, status: 404, peer: []},
  {title: 'review decision is handled by the case service, which calls the review peer', method: 'POST', target: base + '/reviews/r1/decision', ...write(key), status: 502, code: 'invalid_admin_response', peer: ['POST /internal/v1/publication-reviews/r1/decision']},
  {title: 'creator decision', method: 'PATCH', target: base + '/creators/c1/decision/', ...write(key), status: 502, code: 'invalid_admin_response', peer: ['PATCH ' + internal + '/creators/c1/decision/']},
  {title: 'report resolve', method: 'POST', target: base + '/reports/r1/resolve', ...write(key), status: 502, code: 'invalid_admin_response', peer: ['POST ' + internal + '/reports/r1/resolve']},
  {title: 'review list is a case route', method: 'GET', target: base + '/reviews', headers: root, status: 200, peer: []},
  {title: 'a path nobody owns reaches the case service, which forwards it', method: 'GET', target: base + '/overview', headers: root, status: 200, peer: ['GET ' + internal + '/overview']},
  {title: 'ticket decision', method: 'POST', target: base + '/tickets/t1/decision', ...write(key), status: 409, code: 'workflow_decision_required', peer: []},
 ];
 for (const row of rows) await check({...row, at: archive});
});
