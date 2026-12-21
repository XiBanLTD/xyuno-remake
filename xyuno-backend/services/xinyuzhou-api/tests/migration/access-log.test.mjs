import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import express from 'express';
import { accessLog, routeLabel } from '../../src/api/middleware/access-log.js';
import { createAdminIngress } from '../../src/api/router.js';
import { supportSockets } from '../../src/api/product/support-socket.js';

// One concrete request per Business admin dispatcher branch that previously fell
// through to "unmatched". Keep this table in step with new admin routes.
const businessRoutes = [
  ['/admin/v1/product/session', '/admin/v1/product/session'],
  ['/admin/v1/product/accounts/create', '/admin/v1/product/accounts/create'],
  ['/admin/v1/product/accounts/acct_1/history', '/admin/v1/product/accounts/:id/history'],
  ['/admin/v1/product/accounts/acct_1/summary', '/admin/v1/product/accounts/:id/summary'],
  ['/admin/v1/product/user-summaries/export', '/admin/v1/product/user-summaries/export'],
  ['/admin/v1/product/user-summaries/acct_1', '/admin/v1/product/user-summaries/:id'],
  ['/admin/v1/product/security-audit-links', '/admin/v1/product/security-audit-links'],
  ['/admin/v1/product/reviews/r1/archive', '/admin/v1/product/reviews/:id/archive'],
  ['/admin/v1/product/withdrawals/w1/archive', '/admin/v1/product/withdrawals/:id/archive'],
  ['/admin/v1/product/workflows', '/admin/v1/product/workflows'],
  ['/admin/v1/product/workflows/2f1c8a0e-1111-4222-8333-944445555666/publish', '/admin/v1/product/workflows/:id/publish'],
  ['/admin/v1/product/work-orders', '/admin/v1/product/work-orders'],
  ['/admin/v1/product/work-orders/summary', '/admin/v1/product/work-orders/summary'],
  ['/admin/v1/product/work-orders/notices/read', '/admin/v1/product/work-orders/notices/read'],
  ['/admin/v1/product/work-orders/counts', '/admin/v1/product/work-orders/counts'],
  ['/admin/v1/product/work-orders/workbench/trend', '/admin/v1/product/work-orders/workbench/trend'],
  ['/admin/v1/product/work-orders/workload/admin_1', '/admin/v1/product/work-orders/workload/:id'],
  ['/admin/v1/product/work-orders/2f1c8a0e-1111-4222-8333-944445555666', '/admin/v1/product/work-orders/:id'],
  ['/admin/v1/product/work-orders/2f1c8a0e-1111-4222-8333-944445555666/decide', '/admin/v1/product/work-orders/:id/decide'],
  ['/admin/v1/product/announcements/summary', '/admin/v1/product/announcements/summary'],
  ['/admin/v1/product/announcements/a1', '/admin/v1/product/announcements/:id'],
  ['/admin/v1/product/announcements/a1/unschedule', '/admin/v1/product/announcements/:id/unschedule'],
  ['/admin/v1/product/prompts', '/admin/v1/product/prompts'],
  ['/admin/v1/product/prompts/tags', '/admin/v1/product/prompts/tags'],
  ['/admin/v1/product/prompts/records/rec_1', '/admin/v1/product/prompts/records/:id'],
  ['/admin/v1/product/prompts/model-callers/prompts', '/admin/v1/product/prompts/model-callers/prompts'],
  ['/admin/v1/product/prompts/model-callers/requests/op_1', '/admin/v1/product/prompts/model-callers/requests/:id'],
  ['/admin/v1/product/prompts/model-callers/caller_1/rotate', '/admin/v1/product/prompts/model-callers/:id/rotate'],
  ['/admin/v1/product/prompts/model-connections/conn_1', '/admin/v1/product/prompts/model-connections/:id'],
  ['/admin/v1/product/prompts/deliveries/op_1', '/admin/v1/product/prompts/deliveries/:id'],
  ['/admin/v1/product/prompts/p1', '/admin/v1/product/prompts/:id'],
  ['/admin/v1/product/prompts/p1/restore-version', '/admin/v1/product/prompts/:id/restore-version'],
  ['/admin/v1/product/prompts/p1/versions/3/render', '/admin/v1/product/prompts/:id/versions/:id/render'],
  ['/admin/v1/product/prompts/p1/operations/op_1', '/admin/v1/product/prompts/:id/operations/:id'],
  ['/admin/v1/product/content-provenance/filing-settings', '/admin/v1/product/content-provenance/filing-settings'],
  ['/admin/v1/product/content-provenance/records/aigc_x/original', '/admin/v1/product/content-provenance/records/:id/original'],
  ['/admin/v1/product/content-provenance/verifications/verify_1', '/admin/v1/product/content-provenance/verifications/:id'],
  ['/admin/v1/product/security-audit/settings', '/admin/v1/product/security-audit/settings'],
  ['/admin/v1/product/security-audit/sync', '/admin/v1/product/security-audit/sync'],
  ['/admin/v1/product/security-audit/dashboard', '/admin/v1/product/security-audit/dashboard'],
  ['/admin/v1/product/security-audit/users/export', '/admin/v1/product/security-audit/users/export'],
  ['/admin/v1/product/security-audit/users/acct_1', '/admin/v1/product/security-audit/users/:id'],
  ['/admin/v1/product/security-audit/records/export', '/admin/v1/product/security-audit/records/export'],
  ['/admin/v1/product/security-audit/records/rec_1/content', '/admin/v1/product/security-audit/records/:id/content'],
  ['/admin/v1/product/security-audit/alerts/2f1c8a0e-1111-4222-8333-944445555666/claim', '/admin/v1/product/security-audit/alerts/:id/claim'],
  ['/admin/v1/product/security-audit/alert-notices/read', '/admin/v1/product/security-audit/alert-notices/read'],
  ['/admin/v1/product/security-audit/review-quality/spotchecks', '/admin/v1/product/security-audit/review-quality/spotchecks'],
  ['/admin/v1/product/security-audit/risk-reviews/rr_1/appeal', '/admin/v1/product/security-audit/risk-reviews/:id/appeal'],
  ['/admin/v1/product/tickets/events/ws', '/admin/v1/product/tickets/events/ws'],
  ['/integrations/v1/prompts/p1/versions/2/file', '/integrations/v1/prompts/:id/versions/:id/file'],
  ['/internal/v1/case-events', '/internal/v1/case-events'],
  ['/internal/v1/guardrail-policies/ref_1', '/internal/v1/guardrail-policies/:id'],
  ['/internal/v1/ingest/entities', '/internal/v1/ingest/entities'],
  ['/internal/v1/generation-reviews', '/internal/v1/generation-reviews'],
  ['/internal/v1/business-admin/product/work-orders/counts', '/internal/v1/business-admin/product/work-orders/counts'],
];

test('access log labels every Business admin route with its template, never the raw path', () => {
  for (const [path, label] of businessRoutes) assert.equal(routeLabel(path), label, path);
});

test('access log treats one trailing slash as the same operation', () => {
  assert.equal(routeLabel('/admin/v1/product/work-orders/'), '/admin/v1/product/work-orders');
  assert.equal(routeLabel('/admin/v1/product/accounts/acct_1/history/'), '/admin/v1/product/accounts/:id/history');
  assert.equal(routeLabel('/'), 'unmatched');
});

test('unknown paths stay unmatched instead of exposing identifiers', () => {
  assert.equal(routeLabel('/admin/v1/product/unknown/13800000000'), 'unmatched');
  assert.equal(routeLabel('/admin/v1/product/prompts/p1/unknown-action'), 'unmatched');
});

test('support event socket logs one access record with the admin per connection', async t => {
  const lines = [];
  const original = console.log;
  console.log = line => { lines.push(line); };
  t.after(() => { console.log = original; });
  const channel = supportSockets(async () => ({ items: [], cursor: 0, reset: false, scope: { tenant_id: 't1', access: 'all' }, actor_id: 'admin_1' }), 1);
  const server = http.createServer();
  server.on('upgrade', (req, socket, head) => channel.upgrade(req, socket, head));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { channel.close(); server.close(); });
  const ws = new WebSocket('ws://127.0.0.1:' + server.address().port + '/admin/v1/product/tickets/events/ws');
  await once(ws, 'open');
  ws.send(JSON.stringify({ type: 'auth', token: 'secret-token-value' }));
  const [ready] = await once(ws, 'message');
  assert.equal(JSON.parse(ready.toString()).type, 'ready');
  ws.close(1000);
  await once(ws, 'close');
  while (!lines.length) await new Promise(resolve => setTimeout(resolve, 5));
  const record = JSON.parse(lines[0]);
  assert.equal(record.event, 'api_access');
  assert.equal(record.api_id, 'GET /admin/v1/product/tickets/events/ws');
  assert.equal(record.status, 101);
  assert.equal(record.outcome, 'completed');
  assert.equal(record.close_code, 1000);
  assert.equal(record.authorized, true);
  assert.match(record.request_id, /^[0-9a-f-]{36}$/);
  assert.equal(record.admin_id, 'admin_1');
  assert.equal(record.tenant_id, 't1');
  assert.doesNotMatch(lines[0], /secret-token-value/);
});

test('Business access log records the authorized admin and tenant', async t => {
  const lines = [];
  const original = console.log;
  console.log = line => { lines.push(line); };
  t.after(() => { console.log = original; });
  const authorization = { scoped: async req => {
    if (req.headers.authorization !== 'Bearer ok') throw Object.assign(new Error('unauthorized'), { status: 401 });
    return { id: 'admin_7', role: 'tenant_admin', tenant_id: 'tenant_9' };
  } };
  const ingress = createAdminIngress(authorization, undefined, async () => ({ ok: true }));
  const app = express();
  app.use(accessLog('business-admin'));
  app.use(async (req, res) => {
    try { res.json(await ingress(req, new URL(req.url, 'http://127.0.0.1'), {}, res)); }
    catch { res.status(401).end(); }
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  await (await fetch(base + '/admin/v1/product/work-orders/counts', { headers: { authorization: 'Bearer ok' } })).text();
  await (await fetch(base + '/admin/v1/product/work-orders/counts')).text();
  while (lines.length < 2) await new Promise(resolve => setTimeout(resolve, 5));
  const [authorized, anonymous] = lines.map(line => JSON.parse(line));
  assert.equal(authorized.api_id, 'GET /admin/v1/product/work-orders/counts');
  assert.equal(authorized.status, 200);
  assert.equal(authorized.admin_id, 'admin_7');
  assert.equal(authorized.admin_role, 'tenant_admin');
  assert.equal(authorized.tenant_id, 'tenant_9');
  assert.equal(anonymous.status, 401);
  assert.equal('admin_id' in anonymous, false);
});
