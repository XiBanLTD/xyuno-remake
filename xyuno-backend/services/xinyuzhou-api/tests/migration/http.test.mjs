import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHttpApp } from '../../src/api/http-app.js';

test('Express preserves exact transport parsing, status and headers without automatic method handling', async t => {
  const calls = [];
  const business = {
    health: async () => false,
    route: async (req, url, body, res) => {
      calls.push({ method: req.method, path: url.pathname, query: url.search, body });
      if (url.pathname.endsWith('/accepted')) return { task_id: 'task', status: 'pending' };
      if (url.pathname.endsWith('/image')) return Buffer.from('image');
      if (url.pathname.endsWith('/stream')) { res.writeHead(200, { 'Content-Type': 'application/x-ndjson' }); res.end('{"done":true}\n'); return; }
      if (url.pathname.endsWith('/error')) throw Object.assign(new Error('busy'), { status: 429, code: 'busy', details: { retry_after: 2 } });
      return { method: req.method, body };
    },
  };
  const server = http.createServer(createHttpApp(business, e => e.code === 'busy' ? e : undefined));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const root = `http://127.0.0.1:${server.address().port}`;
  const request = (path, method = 'GET', body, headers = {}) => fetch(root + path, { method, body, headers });
  let r = await request('/healthz'); assert.equal(r.status, 200); assert.equal(r.headers.has('x-powered-by'), false);
  r = await request('/readyz'); assert.equal(r.status, 503);
  r = await request('/missing', 'POST'); assert.equal(r.status, 404);
  r = await request('/api/v1/a', 'POST', '{}'); assert.equal(r.status, 415);
  r = await request('/api/v1/a', 'POST', '', { 'Content-Type': 'application/json' });
  assert.deepEqual((await r.json()).body, {});
  r = await request('/api/v1/a', 'POST', 'null', { 'Content-Type': 'application/json' });
  assert.equal((await r.json()).body, null);
  r = await request('/api/v1/a', 'POST', '{', { 'Content-Type': 'application/json' });
  assert.equal((await r.json()).error.code, 'invalid_json');
  r = await request('/api/v1/auth/login', 'POST', ' '.repeat(8193), { 'Content-Type': 'application/json' });
  assert.equal(r.status, 413);
  r = await request('/api/v1/a?x=1&x=2', 'HEAD'); assert.equal(r.status, 200);
  assert.deepEqual(calls.at(-1), { method: 'HEAD', path: '/api/v1/a', query: '?x=1&x=2', body: {} });
  r = await request('/api/v1/a', 'OPTIONS', '{}', { 'Content-Type': 'application/json' });
  assert.equal((await r.json()).method, 'OPTIONS'); assert.equal(r.headers.has('allow'), false);
  r = await request('/api/v1/accepted', 'POST', '{}', { 'Content-Type': 'application/json' }); assert.equal(r.status, 202);
  r = await request('/api/v1/image'); assert.equal(r.headers.get('content-type'), 'image/webp'); assert.equal(await r.text(), 'image');
  r = await request('/api/v1/stream'); assert.equal(await r.text(), '{"done":true}\n');
  r = await request('/api/v1/error'); assert.equal(r.status, 429); assert.equal(r.headers.get('retry-after'), '2');
  assert.equal(r.headers.get('cache-control'), 'no-store');
});

test('business admin wraps JSON success and failure while retaining status and retry headers', async t => {
  const business = { health: async () => true, route: async req => {
    if (req.method === 'POST') throw Object.assign(new Error('busy'), { code: 'busy', status: 429, details: { retry_after: 2 } });
    return { items: [] };
  }};
  const server = http.createServer(createHttpApp(business, error => error, 'business-admin'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const url = 'http://127.0.0.1:' + server.address().port + '/admin/v1/tasks';
  const success = await fetch(url);
  assert.deepEqual(await success.json(), { code: 'ok', data: { items: [] }, message: '成功' });
  const failure = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(failure.status, 429);
  assert.equal(failure.headers.get('retry-after'), '2');
  assert.deepEqual(await failure.json(), { code: 'busy', data: null, message: 'busy' });
});
