import { test, expect } from 'bun:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import WebSocket from 'ws';
import { Database } from '../../src/data/database.ts';
import { PgBrowserSessionUnit } from '../../src/data/repositories/browser-sessions.ts';
import { temporaryPostgres } from '../helpers/postgres.mjs';
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
test('independent processes: PG session hints, idle WS fallback, listener reconnect and owner-only cancel', async () => {
  const pg = temporaryPostgres(), db = new Database(pg.config, 'distributed');
  const children: ReturnType<typeof spawn>[] = [], sockets: WebSocket[] = [];
  const start = async () => {
    const child = spawn(process.execPath, [new URL('./process-fixture.ts', import.meta.url).pathname], { env: { ...process.env, TEST_DATABASE: JSON.stringify(pg.config) }, stdio: ['ignore', 'pipe', 'inherit'] });
    children.push(child);
    const lines = createInterface({ input: child.stdout! });
    const [line] = await once(lines, 'line'); lines.close();
    return 'http://127.0.0.1:' + JSON.parse(line).port;
  };
  const call = async (base: string, path: string, body = {}) => {
    const response = await fetch(base + path, { method: 'POST', body: JSON.stringify(body) });
    const value = await response.json(); expect(response.status).toBe(200); return value as any;
  };
  const open = async (base: string, token: string) => {
    const socket = new WebSocket(base.replace('http:', 'ws:'), 'xinban.business.v1', { headers: { Origin: 'http://test.invalid', Cookie: '__Secure-xyuno_session=' + token } });
    sockets.push(socket); await once(socket, 'open');
    const ready = once(socket, 'message'); socket.send(JSON.stringify({ type: 'authenticate' }));
    expect(JSON.parse(String((await ready)[0])).type).toBe('session.ready');
    await call(base, '/ready-listen'); return socket;
  };
  const until = async (predicate: () => Promise<boolean>, ms = 3000) => {
    const deadline = Date.now() + ms; while (!await predicate()) { if (Date.now() > deadline) throw Error('deadline exceeded'); await wait(25); }
  };
  try {
    await db.query('CREATE SCHEMA distributed');
    await db.query("CREATE TABLE accounts(id text PRIMARY KEY, product_status text NOT NULL); INSERT INTO accounts VALUES('tenant-a','active'),('tenant-b','active')");
    await new PgBrowserSessionUnit(db).migrate();
    await db.query("CREATE TABLE generation_jobs(id text PRIMARY KEY,status text,result jsonb,error jsonb,lease_owner text,lease_until timestamptz); INSERT INTO generation_jobs VALUES('job-a','running',null,null,'test-owner',now()+interval '45 seconds')");
    const a = await start(), b = await start();
    const login = await call(a, '/issue', { account: 'tenant-a' });
    const other = await call(a, '/issue', { account: 'tenant-b' });
    const idle = await open(b, login.token), untouched = await open(b, other.token);
    const closed = once(idle, 'close'), started = Date.now();
    await call(a, '/logout', { token: login.token, csrf: login.csrf_token });
    expect((await closed)[0]).toBe(1008); expect(Date.now() - started).toBeLessThan(3000);
    expect(untouched.readyState).toBe(WebSocket.OPEN);
    // Drop the LISTEN transport; reconnect performs a durable sweep of watchers.
    const rotation = await call(a, '/issue', { account: 'tenant-a' }), reconnect = await open(b, rotation.token);
    await call(b, '/drop-listen');
    const reclosed = once(reconnect, 'close');
    await call(a, '/logout', { token: rotation.token, csrf: rotation.csrf_token });
    expect((await reclosed)[0]).toBe(1008);
    await until(async () => (await call(b, '/ready-listen')).listening);
    // Permanently disable notifications, proving idle sockets have persistent fallback.
    const fallback = await call(a, '/issue', { account: 'tenant-a' }), lost = await open(b, fallback.token);
    await call(b, '/stop-signals'); const lostClosed = once(lost, 'close'), fallbackStart = Date.now();
    await call(a, '/logout', { token: fallback.token, csrf: fallback.csrf_token });
    expect((await lostClosed)[0]).toBe(1008); expect(Date.now() - fallbackStart).toBeLessThan(6500);
    expect(untouched.readyState).toBe(WebSocket.OPEN);
    await call(b, '/watch-progress', { account: 'tenant-a', request: 'progress-request' });
    await call(a, '/progress-notify', { account: 'tenant-b', request: 'progress-request' }); await wait(100);
    expect((await call(b, '/progress-state')).progress).toBe(0);
    await call(a, '/progress-notify', { account: 'tenant-a', request: 'progress-request' });
    await until(async () => (await call(b, '/progress-state')).progress > 0);
    await call(b, '/watch-job', { account: 'tenant-a', id: 'job-a' });
    await call(a, '/job-hint', { account: 'tenant-a', id: 'job-a' }); await wait(100);
    expect((await call(b, '/job-state')).aborted).toBe(false); // hints cannot cancel durable running work
    await db.query("UPDATE generation_jobs SET status='cancelled' WHERE id='job-a'");
    await call(a, '/job-hint', { account: 'tenant-b', id: 'job-a' }); await wait(100);
    expect((await call(b, '/job-state')).aborted).toBe(false); // account key isolation
    await call(a, '/job-hint', { account: 'tenant-a', id: 'job-a' });
    await until(async () => (await call(b, '/job-state')).aborted);
    expect((await call(b, '/job-state')).cancels).toBe(0); // owner hint must not repeat the API's upstream cancel
    // Lost owner hints still stop actual execute() through the original SQL heartbeat.
    await db.query("UPDATE generation_jobs SET status='running' WHERE id='job-a'");
    await call(b, '/execute-wait', { account: 'tenant-a', id: 'job-a' });
    await db.query("UPDATE generation_jobs SET status='cancelled' WHERE id='job-a'");
    await until(async () => (await call(b, '/job-state')).aborted, 11500);
    expect((await call(b, '/job-state')).reason).toBe('lease_lost');
    expect((await db.query("SELECT status FROM generation_jobs WHERE id='job-a'")).rows[0].status).toBe('cancelled');
  } finally {
    for (const socket of sockets) socket.terminate();
    await Promise.all(children.map(async child => { const done = once(child, 'exit'); child.kill('SIGTERM'); await done; }));
    await db.close(); pg.close();
  }
}, 30000);
