// Disposable-test process only. No production entry imports this module.
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { Database } from '../../src/data/database.ts';
import { DurableSignals } from '../../src/data/repositories/durable-signals.ts';
import { PgBrowserSessionUnit } from '../../src/data/repositories/browser-sessions.ts';
import { BrowserSessionsService } from '../../src/business/auth/browser-sessions.ts';
import { BrowserSessionsController } from '../../src/api/auth/browser-sessions.ts';
import { createConversationSockets } from '../../src/api/conversations/socket.ts';
import { JobsService } from '../../src/business/jobs/service.ts';
import { PgJobsRepository } from '../../src/data/repositories/jobs.ts';
const db = new Database(JSON.parse(process.env.TEST_DATABASE!), 'distributed');
const signals = new DurableSignals(db, 'sessions'), jobSignals = new DurableSignals(db, 'jobs');
const identity = { authenticate: async (authorization: string) => ({ id: authorization.slice(7), product_status: 'active', grants: ['history:read'] }) };
const service = new BrowserSessionsService(new PgBrowserSessionUnit(db), { token: 'test-only', seal: x => x, open: x => x }, identity, { publicOrigin: 'http://test.invalid' }, signals);
const sessions = new BrowserSessionsController(service, async () => {});
const sockets = createConversationSockets({ identity: { authenticate: request => sessions.authenticate(request), browserSessions: sessions }, live: { authorize: async () => {} } as any, ready: Promise.resolve() });
let entry: any, unwatch: (() => void) | undefined, cancels = 0, progress = 0;
const jobs = Object.assign(Object.create(JobsService.prototype), { changes: new EventEmitter(), signals: jobSignals, unit: { jobs: new PgJobsRepository(db) }, inference: { cancel: async () => { cancels++; } } });
const context = (token = '', csrfToken: unknown = undefined) => ({ token, csrfToken, origin: 'http://test.invalid', fetchSite: undefined, write: true, websocket: false, supportPathAllowed: false });
const server = http.createServer(async (req, res) => {
  try {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    let result: any = {};
    if (req.url === '/issue') { let token = ''; const value = await service.issue(context(), { set: value => { token = value; } }, body.account); result = { token, ...value }; }
    if (req.url === '/logout') result = await service.logout(context(body.token, body.csrf), { set() {} });
    if (req.url === '/stop-signals') await signals.close();
    if (req.url === '/drop-listen') { await signals.client?.end(); }
    if (req.url === '/ready-listen') { await signals.connecting; result = { listening: !!signals.client }; }
    if (req.url === '/watch-progress') {
      jobs.watch(body.account, body.request, () => { progress++; });
      await jobSignals.connecting; progress = 0;
    }
    if (req.url === '/progress-notify') jobs.notify({ account_id: body.account, request_id: body.request });
    if (req.url === '/progress-state') result = { progress };
    if (req.url === '/watch-job') {
      unwatch?.(); cancels = 0; entry = { controller: new AbortController(), requestId: 'remote-request', account: { id: body.account }, accountId: body.account };
      unwatch = jobs.watchCancellation({ account_id: body.account, id: body.id }, entry); await jobSignals.connecting;
    }
    if (req.url === '/execute-wait') {
      unwatch?.(); await jobSignals.close();
      entry = { controller: new AbortController(), requestId: null, account: null, accountId: body.account };
      Object.assign(jobs, { owner: 'test-owner', stopped: false, syncAction: async () => {}, notify: () => {}, credential: { open: (value: string) => value }, identity: {
        authenticateCredential: () => new Promise((_resolve, reject) => entry.controller.signal.addEventListener('abort', () => reject(entry.controller.signal.reason), { once: true }))
      } });
      void jobs.execute({ id: body.id, account_id: body.account, credential: 'test', kind: 'turn', attempts: 1 }, entry);
    }
    if (req.url === '/job-hint') await jobSignals.publish(JSON.stringify([body.account, body.id]));
    if (req.url === '/job-state') result = { aborted: entry?.controller.signal.aborted, reason: entry?.controller.signal.reason?.code, cancels };
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(result));
  } catch (error) { res.statusCode = 500; res.end(JSON.stringify({ error: String(error) })); }
});
server.on('upgrade', (req, socket, head) => sockets.upgrade(req, socket, head));
server.listen(0, '127.0.0.1', () => console.log(JSON.stringify({ port: (server.address() as any).port })));
process.on('SIGTERM', async () => { sockets.close(); unwatch?.(); await service.close(); await jobSignals.close(); server.closeAllConnections(); server.close(); await db.close(); process.exit(0); });
