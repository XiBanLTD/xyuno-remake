import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import WebSocket from 'ws';
import { deploymentRuntime, until } from './helpers/runtime.ts';
import { freePort, nginxProxy, tlsRequest } from './helpers/nginx.ts';

async function socketSession(base: string, ca: Buffer, path: string, protocol: string, cookie: string) {
  const socket = new WebSocket(base.replace('https:', 'wss:') + '/webapp2' + path, protocol,
    { ca, headers: { Origin: base, Cookie: cookie } });
  socket.on('error', () => {});
  await once(socket, 'open');
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { socket.terminate(); reject(Error('WS session timeout')); }, 5000);
    socket.on('message', raw => {
      const frame = JSON.parse(raw.toString());
      if (frame.type === 'session.ready') { clearTimeout(timer); resolve(); }
      else if (frame.type === 'error') { clearTimeout(timer); reject(Error(JSON.stringify(frame))); }
    });
    socket.send(JSON.stringify({ type: 'authenticate' }));
  });
  return socket;
}
async function subscribeTask(socket: WebSocket, requestId: string, after = 0, command?: Record<string, unknown>) {
  return new Promise<{ done: any; events: any[] }>((resolve, reject) => {
    const events: any[] = [];
    const timer = setTimeout(() => { socket.off('message', message); reject(Error('persistent task subscription timeout')); }, 5000);
    const message = (raw: WebSocket.RawData) => {
      const frame = JSON.parse(raw.toString());
      if (frame.request_id !== requestId) return;
      if (frame.seq !== undefined) events.push(frame);
      if (frame.type === 'task.done') { clearTimeout(timer); socket.off('message', message); resolve({ done: frame, events }); }
    };
    socket.on('message', message); socket.send(JSON.stringify(command || { type: 'task.subscribe', request_id: requestId, after_seq: after }));
  });
}

test('real nginx TLS routes independent Bun clients, shares browser sessions and revokes both websocket channels', { timeout: 60000 }, async t => {
  const port = await freePort(), origin = `https://127.0.0.1:${port}`;
  const f = await deploymentRuntime(t, { name: 'nginx', publicOrigin: origin });
  const proxy = await nginxProxy(f.clients.map(x => x.base), port); t.after(proxy.close);
  const call = (path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) => tlsRequest(origin, '/webapp2' + path, proxy.ca, method, body, { Origin: origin, ...headers });
  assert.equal((await tlsRequest(origin, '/admin/v1/providers', proxy.ca)).status, 404);
  assert.equal((await call('/api/v1/auth/exchange', 'POST', { sk: f.token() }, { Origin: 'https://evil.invalid' })).status, 403);
  const login = await call('/api/v1/auth/exchange', 'POST', { sk: f.token() }); assert.equal(login.status, 200, login.text);
  const setCookie = login.headers['set-cookie']![0]!;
  for (const attribute of ['Path=/webapp2/', 'HttpOnly', 'Secure', 'SameSite=Lax']) assert(setCookie.includes(attribute));
  const cookie = setCookie.split(';')[0]!, csrf = login.body.csrf_token;
  for (let i = 0; i < 8; i++) {
    const restored = await call('/api/v1/auth/session', 'GET', undefined, { Cookie: cookie });
    assert.equal(restored.status, 200, restored.text); assert.equal(restored.body.account_id, login.body.account_id);
  }
  const logs = proxy.logs(); for (const client of f.clients) assert(logs.includes(new URL(client.base).host), logs);
  assert.equal((await call('/api/v1/auth/logout', 'POST', {}, { Cookie: cookie })).status, 403);
  const key = randomUUID(), work = { kind: 'character', name: 'nginx lost response', content: { identity: 'test character', opening: 'hello' } };
  const writeHeaders = { Cookie: cookie, Origin: origin, 'x-csrf-token': csrf, 'idempotency-key': key, 'content-type': 'application/json' };
  await new Promise<void>((resolve, reject) => {
    const req = https.request(origin + '/webapp2/api/v1/works', { ca: proxy.ca, method: 'POST', headers: writeHeaders, agent: false }, res => {
      // Headers prove the business completed; deliberately discard the response body.
      // Retry must use the same identity/key, not assume a disconnected response rolled back.
      if (res.statusCode !== 200) { res.resume(); reject(Error('write status ' + res.statusCode)); return; }
      res.destroy(); resolve();
    }); req.on('error', reject); req.end(JSON.stringify(work));
  });
  const replay = await call('/api/v1/works', 'POST', work, writeHeaders); assert.equal(replay.status, 200, replay.text);
  const replayAgain = await call('/api/v1/works', 'POST', work, writeHeaders); assert.equal(replayAgain.body.id, replay.body.id);
  assert.equal((await f.db.query('SELECT count(*)::int AS n FROM personal_works WHERE id=$1', [replay.body.id])).rows[0].n, 1);
  const channels = [['/api/v1/ws', 'xinban.business.v1'], ['/api/v1/social/ws', 'xinban.social.v1']];
  const sockets: WebSocket[] = [];
  t.after(async () => { for (const socket of sockets) socket.terminate(); });
  for (const [path, protocol] of channels) sockets.push(await socketSession(origin, proxy.ca, path!, protocol!, cookie));
  for (const socket of sockets) {
    const pong = once(socket, 'pong'); socket.ping(); await pong;
  }
  const closes = sockets.map(socket => once(socket, 'close'));
  const loggedOut = await call('/api/v1/auth/logout', 'POST', {}, { Cookie: cookie, 'x-csrf-token': csrf }); assert.equal(loggedOut.status, 200, loggedOut.text);
  const closeResults = await Promise.race([Promise.all(closes), new Promise<never>((_, reject) => { const timer = setTimeout(() => reject(Error('cross-process revocation timeout')), 5000); timer.unref(); })]);
  for (const result of closeResults) assert.equal(result[0], 1008);
  assert.equal((await call('/api/v1/auth/session', 'GET', undefined, { Cookie: cookie })).status, 401);
  const secondLogin = await call('/api/v1/auth/exchange', 'POST', { sk: f.token() }); assert.equal(secondLogin.status, 200);
  const newCookie = secondLogin.headers['set-cookie']![0]!.split(';')[0]!;
  await f.startWorker();
  const durableKey = randomUUID();
  const conversation = await call('/api/v1/conversations', 'POST', { work_id: replay.body.id, configuration_id: 'test' }, { Cookie: newCookie, 'x-csrf-token': secondLogin.body.csrf_token, 'idempotency-key': randomUUID() });
  assert.equal(conversation.status, 200, conversation.text);
  const submittingSocket = await socketSession(origin, proxy.ca, '/api/v1/ws', 'xinban.business.v1', newCookie); sockets.push(submittingSocket);
  const generated = await subscribeTask(submittingSocket, durableKey, 0, { type: 'text.submit', request_id: durableKey, conversation_id: conversation.body.id, expected_revision: conversation.body.revision, text: 'PERSISTED_ACROSS_NGINX_CLIENT_FAILURE' });
  assert.equal(generated.done.status, 'completed', JSON.stringify(generated.done));
  const submitted = { body: { id: generated.done.task_id } };
  const submittingClosed = once(submittingSocket, 'close'); submittingSocket.close(); await submittingClosed;
  let durable: any;
  await f.until(async () => { durable = (await f.db.query('SELECT * FROM generation_jobs WHERE id=$1', [submitted.body.id])).rows[0]; return durable.status === 'completed'; });
  const beforeFailure: WebSocket[] = [];
  // Consecutive upgrades rotate the same channel over A and B without an intervening HTTP request.
  for (let n = 0; n < 2; n++) { const socket = await socketSession(origin, proxy.ca, '/api/v1/ws', 'xinban.business.v1', newCookie); beforeFailure.push(socket); sockets.push(socket); }
  const subscriptions = await Promise.all(beforeFailure.map(socket => subscribeTask(socket, durableKey)));
  for (const subscription of subscriptions) { assert.equal(subscription.done.status, 'completed'); assert.deepEqual(subscription.done.result, durable.result); }
  const closedByFailure = Promise.race(beforeFailure.map((socket, index) => once(socket, 'close').then(result => ({ index, code: result[0] }))));
  // Kill one real client. First failed attempt is visible (automatic retry is disabled),
  // and passive failure detection subsequently directs fresh connections to the survivor.
  await f.stop(f.clients[0]!.child, 'SIGKILL');
  const broken = await Promise.race([closedByFailure, new Promise<never>((_, reject) => { const timer = setTimeout(() => reject(Error('client kill did not interrupt established websocket')), 5000); timer.unref(); })]);
  assert.equal(broken.code, 1006);
  const survivorSocket = beforeFailure[1 - broken.index]!; assert.equal(survivorSocket.readyState, WebSocket.OPEN);
  const survivorPong = once(survivorSocket, 'pong'); survivorSocket.ping(); await survivorPong;
  let failed = 0, succeeded = 0;
  for (let i = 0; i < 8; i++) { const response = await call('/api/v1/auth/session', 'GET', undefined, { Cookie: newCookie }); if (response.status === 502) failed++; else { assert.equal(response.status, 200, response.text); succeeded++; } }
  assert(failed >= 1); assert(succeeded >= 1);
  const survivor = new URL(f.clients[1]!.base).host;
  assert(proxy.logs().trim().split('\n').at(-1)!.endsWith('200 ' + survivor));
  const restoredTaskSocket = await socketSession(origin, proxy.ca, '/api/v1/ws', 'xinban.business.v1', newCookie); sockets.push(restoredTaskSocket);
  const priorEvents = subscriptions[broken.index]!.events;
  // The real JSON gateway uses stream:false and may have no delta events.
  // Reconnect must still recover the persisted task result at cursor zero.
  const cursor = priorEvents.length > 1 ? priorEvents[priorEvents.length - 2]!.seq : 0;
  const restoredTask = await subscribeTask(restoredTaskSocket, durableKey, cursor);
  assert.equal(restoredTask.done.task_id, submitted.body.id); assert.equal(restoredTask.done.request_id, durableKey); assert.equal(restoredTask.done.status, 'completed'); assert.deepEqual(restoredTask.done.result, durable.result);
  assert.deepEqual(restoredTask.events, priorEvents.filter(event => event.seq > cursor));
  for (const socket of [survivorSocket, restoredTaskSocket]) { const closed = once(socket, 'close'); socket.close(); await closed; }
  for (const [path, protocol] of channels) { const reconnected = await socketSession(origin, proxy.ca, path!, protocol!, newCookie); sockets.push(reconnected); const closed = once(reconnected, 'close'); reconnected.close(); await closed; }
  if (process.env.XYUNO_NGINX_REPORT_DIR) writeFileSync(join(process.env.XYUNO_NGINX_REPORT_DIR, 'NGINX_CLIENT_RESULT.json'), JSON.stringify({ clientPids: f.clients.map(x => x.child.pid), failedAfterKill: failed, succeededAfterKill: succeeded, survivor, accessLog: proxy.logs(), revokedCodes: closeResults.map(x => x[0]), sameKeyWorkCount: 1, interruptedSocketCode: broken.code, persistentTask: { id: submitted.body.id, requestId: durableKey, status: restoredTask.done.status, afterSeq: cursor, originalEventSeqs: priorEvents.map(event => event.seq), replayedEventSeqs: restoredTask.events.map(event => event.seq) } }, null, 2) + '\n');
});

test('real nginx preserves streaming timing, overwrites forged XFF, and never retries an ambiguous committed write', { timeout: 30000 }, async t => {
  let commits = 0, firstSent = false, finish!: () => void;
  const probe = http.createServer((req, res) => {
    if (req.url === '/ip') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ forwarded: req.headers['x-forwarded-for'], proto: req.headers['x-forwarded-proto'], peer: req.socket.remoteAddress })); return; }
    if (req.url === '/stream') {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' }); res.write('{"first":true}\n'); firstSent = true;
      finish = () => res.end('{"last":true}\n'); return;
    }
    if (req.url === '/commit' && req.method === 'POST') { commits++; req.socket.destroy(); return; }
    res.writeHead(404); res.end();
  });
  probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
  t.after(async () => { probe.closeAllConnections(); await new Promise<void>(resolve => probe.close(() => resolve())); });
  const upstream = `http://127.0.0.1:${(probe.address() as any).port}`;
  const proxy = await nginxProxy([upstream], await freePort(), upstream); t.after(proxy.close);
  const address = await tlsRequest(proxy.base, '/probe/ip', proxy.ca, 'GET', undefined, { 'X-Forwarded-For': '203.0.113.99, 198.51.100.8' });
  assert.equal(address.body.forwarded, '127.0.0.1'); assert.equal(address.body.proto, 'https');
  await new Promise<void>((resolve, reject) => {
    const req = https.get(proxy.base + '/probe/stream', { ca: proxy.ca, agent: false }, res => {
      let text = '', sawFirst = false;
      res.on('data', chunk => { text += chunk; if (!sawFirst && text.includes('first')) { sawFirst = true; assert(firstSent); assert(!text.includes('last')); finish(); } });
      res.on('end', () => { try { assert(sawFirst); assert(text.includes('last')); resolve(); } catch (error) { reject(error); } }); res.on('error', reject);
    }); req.on('error', reject); req.setTimeout(5000, () => req.destroy(Error('proxy buffered first stream chunk')));
  });
  const ambiguous = await tlsRequest(proxy.base, '/probe/commit', proxy.ca, 'POST', { operation: 'test-only' });
  assert.equal(ambiguous.status, 502); assert.equal(commits, 1);
  // nginx writes the access line after it has sent the 502, so the line may appear a moment later.
  await until(() => proxy.logs().includes('/probe/commit'), 5000);
  const line = proxy.logs().split('\n').find(line => line.includes('/probe/commit'))!;
  assert(line); assert(!line.includes(','), 'nginx tried more than one upstream: ' + line);
  if (process.env.XYUNO_NGINX_REPORT_DIR) writeFileSync(join(process.env.XYUNO_NGINX_REPORT_DIR, 'NGINX_TRANSPORT_RESULT.json'), JSON.stringify({ forwarded: address.body, committedRequests: commits, streaming: 'first chunk received before finishing upstream response', accessLog: proxy.logs() }, null, 2) + '\n');
});
