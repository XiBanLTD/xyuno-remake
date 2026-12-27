import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {chmodSync, mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {createBusinessAdmin} from '../../src/runtime/business-admin.js';
import {createHttpApp} from '../../src/api/http-app.js';
import {BusinessError} from '../../src/api/errors.js';
import {Database} from '../../src/data/database.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {listen, send, jsonHeaders, adminCode} from './helpers/route-characterization.js';

/**
 * Characterization of the Business Admin path table while the audit source is the local rehearsal database (SECURITY_AUDIT_LOCAL_DATABASE_URL):
 * security audit, moderation operations and metrics read from it, writes are refused with 409, results carry the data source, and the metrics
 * table must exist. The rehearsal database is a Unix-socket cluster under /private/tmp, the only place the runtime accepts.
 */
const tokens: Record<string, Record<string, unknown>> = {
 'Bearer root-operator': {id: 'root', role: 'superadmin'},
 'Bearer dealer-operator': {id: 'dealer', role: 'dealer', tenant_id: 'tenant-d'},
};
const forwarded: string[] = [];
const resources: (() => Promise<void> | void)[] = [];
let port = 0;
let audit: Database;
const base = '/admin/v1/product';
const sa = base + '/security-audit';
const root = {Authorization: 'Bearer root-operator'};
const dealer = {Authorization: 'Bearer dealer-operator'};
const key = {'Idempotency-Key': 'key-12345678'};
const write = (body = '{}') => ({headers: {...root, ...jsonHeaders, ...key}, body});

before(async () => {
 const bin = process.env.XINYUZHOU_TEST_PG_BIN;
 assert.ok(bin, 'XINYUZHOU_TEST_PG_BIN must name a local PostgreSQL bin directory');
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
   forwarded.push(req.method + ' ' + new URL(req.url!, 'http://peer').pathname);
   res.writeHead(200, {'Content-Type': 'application/json'});
   res.end(JSON.stringify({code: 'ok', data: {peer: true}, message: '成功'}));
  });
 }));
 resources.push(peer.close);
 const fixture = await localCaseDatabase();
 resources.push(() => fixture.close());
 const prepare = new Database(fixture.config);
 await migrateCaseSchema(prepare);
 await prepare.close();

 const cluster = mkdtempSync('/private/tmp/xyuno-admin-pg-');
 chmodSync(cluster, 0o700);
 const run = (name: string, args: string[]) => execFileSync(join(bin, name), args, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']});
 mkdirSync(join(cluster, 'data'));
 try {
  run('initdb', ['-D', join(cluster, 'data'), '-A', 'trust', '-U', 'postgres', '--no-locale', '-E', 'UTF8']);
  run('pg_ctl', ['-D', join(cluster, 'data'), '-l', join(cluster, 'postgres.log'), '-o', `-h '' -k ${cluster} -p 5432 -c fsync=off`, '-w', 'start']);
 } catch (error) { rmSync(cluster, {recursive: true, force: true}); throw error; }
 resources.push(() => {
  try { run('pg_ctl', ['-D', join(cluster, 'data'), '-w', '-m', 'immediate', 'stop']); } finally { rmSync(cluster, {recursive: true, force: true}); }
 });
 run('createdb', ['--host', cluster, '--username', 'postgres', 'xyuno_security_audit_local']);
 const url = `postgresql://postgres@localhost/xyuno_security_audit_local?host=${cluster}`;
 audit = new Database(url, 'public');
 resources.push(() => audit.close());
 await migrateCaseSchema(audit);

 const identify = (error: unknown) => error instanceof BusinessError ? {status: error.status, code: error.code, message: error.message, details: error.extra || error.details} : undefined;
 process.env.SECURITY_AUDIT_LOCAL_DATABASE_URL = url;
 let runtime: ReturnType<typeof createBusinessAdmin>;
 try { runtime = createBusinessAdmin(fixture.config, management.origin, {origin: peer.origin, token: 'peer-token-peer-token-peer-token-12'}, undefined, 'case-archive-token-case-archive-token-12'); }
 finally { delete process.env.SECURITY_AUDIT_LOCAL_DATABASE_URL; }
 resources.push(runtime.close);
 const server = await listen(http.createServer(createHttpApp(runtime, identify, 'business-admin')));
 resources.push(server.close);
 port = server.port;
});
after(async () => { for (const close of resources.reverse()) await Promise.resolve(close()).catch(() => {}); });

type Row = {title: string; method: string; target: string; headers?: Record<string, string>; body?: string; status: number; code?: string; peer?: string[]; source?: boolean};
async function check(row: Row) {
 forwarded.length = 0;
 const observed = await send(port, row.method, row.target, {headers: row.headers, body: row.body});
 const label = row.title + ' [' + row.method + ' ' + row.target + ']';
 assert.equal(observed.status, row.status, label + ' status; body=' + observed.text);
 if (row.code !== undefined) assert.equal(adminCode(observed), row.code, label + ' code');
 if (row.peer !== undefined) assert.deepEqual(forwarded, row.peer, label + ' forwarded');
 if (row.source !== undefined) assert.equal(observed.json?.data?.data_source?.kind, row.source ? 'local_rehearsal' : undefined, label + ' data source');
 return observed;
}

test('security audit: reads carry the rehearsal data source, every other method is refused before the service sees it', async () => {
 await check({title: 'settings', method: 'GET', target: sa + '/settings', headers: root, status: 200, source: true, peer: []});
 await check({title: 'settings trailing slash', method: 'GET', target: sa + '/settings/', headers: root, status: 200, source: true, peer: []});
 for (const method of ['POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'])
  await check({title: 'write', method, target: sa + '/settings', ...write(), status: 409, code: 'local_audit_read_only', peer: []});
 await check({title: 'HEAD', method: 'HEAD', target: sa + '/settings', headers: root, status: 409, peer: []});
 // The refusal applies to the whole prefix, known routes or not, and comes before authorization of the route.
 await check({title: 'unknown sub path', method: 'POST', target: sa + '/nowhere', ...write(), status: 409, code: 'local_audit_read_only'});
 await check({title: 'dealer write', method: 'POST', target: sa + '/settings', headers: {...dealer, ...jsonHeaders, ...key}, body: '{}', status: 409, code: 'local_audit_read_only'});
 await check({title: 'unknown GET sub path', method: 'GET', target: sa + '/nowhere', headers: root, status: 404, code: 'not_found'});
 // Prefixes matched ahead of the audit service keep their own rules.
 await check({title: 'risk reviews GET', method: 'GET', target: sa + '/risk-reviews', headers: root, status: 200, peer: []});
 await check({title: 'guardrail policies need a scope', method: 'GET', target: sa + '/guardrail-policies', headers: root, status: 400, code: 'invalid_field'});
 await check({title: 'prefix without a boundary is forwarded', method: 'GET', target: base + '/security-auditx', headers: root, status: 200, peer: ['GET /internal/v1/business-admin/product/security-auditx']});
});

test('moderation operations: reads work, writes are refused with 409 after the case archive check', async () => {
 await check({title: 'alerts', method: 'GET', target: sa + '/alerts', headers: root, status: 200, peer: []});
 await check({title: 'review quality trailing slash', method: 'GET', target: sa + '/review-quality/', headers: root, status: 200, peer: []});
 for (const method of ['POST', 'PATCH', 'PUT', 'DELETE'])
  await check({title: 'write', method, target: sa + '/alert-subscription', ...write(), status: 409, code: 'local_audit_read_only', peer: []});
 await check({title: 'HEAD is not GET', method: 'HEAD', target: sa + '/alerts', headers: root, status: 409, peer: []});
 await check({title: 'OPTIONS is not GET', method: 'OPTIONS', target: sa + '/alerts', ...write(), status: 409, code: 'local_audit_read_only', peer: []});
 // The monitor and the other prefixes are not subject to the refusal.
 await check({title: 'monitor', method: 'GET', target: sa + '/monitor', headers: root, status: 200, peer: []});
});

test('metrics: the metrics table must exist in the rehearsal database, then the same rules as the live source apply', async () => {
 const metrics = sa + '/dashboard/metrics';
 await check({title: 'summary', method: 'GET', target: metrics, headers: root, status: 200, peer: []});
 await check({title: 'records', method: 'GET', target: metrics + '/records', headers: root, status: 200, peer: []});
 await check({title: 'export is gated by the export permission', method: 'GET', target: metrics + '/records/export', headers: dealer, status: 403, code: 'permission_denied'});
 await check({title: 'export', method: 'GET', target: metrics + '/records/export', headers: root, status: 200});
 await check({title: 'POST is not a metric', method: 'POST', target: metrics, ...write(), status: 404, code: 'not_found'});
 await check({title: 'HEAD is not a metric', method: 'HEAD', target: metrics, headers: root, status: 404});
 await audit.query('ALTER TABLE business_archive.moderation_metric_facts RENAME TO moderation_metric_facts_hidden');
 try {
  for (const target of [metrics, metrics + '/records', metrics + '/records/export', metrics + '/other'])
   await check({title: 'table missing, before the method and the path are judged', method: 'GET', target, headers: root, status: 503, code: 'audit_metrics_unavailable'});
  await check({title: 'table missing, POST', method: 'POST', target: metrics, ...write(), status: 503, code: 'audit_metrics_unavailable'});
  await check({title: 'table missing, dealer export', method: 'GET', target: metrics + '/records/export', headers: dealer, status: 503, code: 'audit_metrics_unavailable'});
  // Other security audit routes do not depend on it.
  await check({title: 'settings', method: 'GET', target: sa + '/settings', headers: root, status: 200});
 } finally { await audit.query('ALTER TABLE business_archive.moderation_metric_facts_hidden RENAME TO moderation_metric_facts'); }
 await check({title: 'restored', method: 'GET', target: metrics, headers: root, status: 200});
});

test('content provenance: verifications and inspect read the rehearsal source and carry its data source; other paths are forwarded', async () => {
 await check({title: 'verifications', method: 'GET', target: base + '/content-provenance/verifications', headers: root, status: 200, source: true, peer: []});
 await check({title: 'verifications trailing slash', method: 'GET', target: base + '/content-provenance/verifications/', headers: root, status: 200, source: true, peer: []});
 await check({title: 'inspect without a request id fails before the source is attached', method: 'POST', target: base + '/content-provenance/inspect', ...write(), status: 400, code: 'request_id_required', peer: []});
 await check({title: 'verifications POST', method: 'POST', target: base + '/content-provenance/verifications', ...write(), status: 404, code: 'not_found', peer: []});
 await check({title: 'other paths are forwarded', method: 'GET', target: base + '/content-provenance/list', headers: root, status: 200, peer: ['GET /internal/v1/business-admin/product/content-provenance/list']});
});
