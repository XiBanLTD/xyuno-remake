import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { temporaryPostgres } from '../../helpers/postgres.mjs';
import { Database } from '../../../src/data/database.ts';

export const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
export async function until(check: () => unknown | Promise<unknown>, timeout = 10000) {
    const end = Date.now() + timeout;
    while (!await check()) { if (Date.now() >= end) throw Error('condition timed out after ' + timeout + 'ms'); await delay(50); }
}
export async function availablePort() {
    const server = http.createServer();
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    await new Promise<void>(resolve => server.close(() => resolve())); return port;
}
export async function stop(child: ChildProcess, signal: NodeJS.Signals = 'SIGTERM') {
    if (child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => { child.kill('SIGKILL'); reject(Error('child shutdown timed out')); }, 15000);
        child.once('exit', () => { clearTimeout(timer); resolve(); });
        if (signal === 'SIGTERM') child.kill('SIGCONT');
        child.kill(signal);
    });
}
type Options = { name?: string; packageRoot?: string; publicOrigin?: string; holdInference?: boolean; caseBusinessOrigin?: string;
    upstreamHandler?: (req: http.IncomingMessage, res: http.ServerResponse) => unknown | Promise<unknown> };
export async function deploymentRuntime(t: { after: (fn: () => Promise<void>) => void }, options: Options = {}) {
    const packageRoot = options.packageRoot || process.env.XYUNO_RELEASE_CLIENT_DIR;
    assert(packageRoot && existsSync(join(packageRoot, 'release-manifest.json')), 'XYUNO_RELEASE_CLIENT_DIR must point at an extracted, installed independent client release');
    const pg = process.env.XYUNO_TEST_CASE_ARCHIVE==='1' ? await (await import('../../helpers/case-split-postgres.ts')).localCaseDatabase() : temporaryPostgres(), directory = mkdtempSync(join(tmpdir(), 'xyuno-release-runtime-'));
    const schema = 'deploy_' + randomUUID().replaceAll('-', '').slice(0, 20), db = new Database(pg.config, schema);
    const children: ChildProcess[] = [], calls: { method?: string; path?: string; requestId: string; body: any }[] = [];
    const pending = new Map<string, http.ServerResponse[]>(), results = new Map<string, string>(), transportClosed = new Set<string>();
    let holdInference = options.holdInference ?? false;
    const token = (actor = 'alice') => actor === 'root' ? 'mk-root-fixture' : 'sk-endpoint-' + actor + '.test';
    const upstreamServer = http.createServer(async (req, res) => {
        try {
            if (await options.upstreamHandler?.(req, res)) return;
            let raw = ''; for await (const chunk of req) raw += chunk;
            const body = raw ? JSON.parse(raw) : undefined, requestId = String(req.headers['idempotency-key'] || '');
            calls.push({ method: req.method, path: req.url, requestId, body });
            const reply = (value: unknown, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
            const credential = (req.headers.authorization || '').slice(7), actor = credential.replace('sk-endpoint-', '').replace(/\.test$/, '');
            if (req.url === '/api/bootstrap') return credential === token('root') ? reply({ principal: { id: 'root', role: 'superadmin' } }) : reply({}, 401);
            if (!['alice', 'bob', 'carol', 'reader'].includes(actor)) return reply({}, 401);
            if (req.url === '/gateway/v1/identity') return reply({ tenant_id: actor === 'carol' ? 'tenant-b' : 'tenant-a', user_id: actor, application_id: 'app-fixture', token_id: 'key-' + actor, scopes: ['history:read', 'history:write', 'chat:text', 'chat:voice'] });
            if (req.url === '/gateway/v1/configurations') return reply({ default: 'test', data: [{ id: 'test', available: true, application_characters: 0 }] });
            if (req.url === '/gateway/v1/capabilities') return reply({ text: true, audio_input: true, audio_output: true });
            if (req.url === '/gateway/v1/webapp/consent') return reply({ accepted: true, version: 'test' });
            if (req.url === '/internal/v1/execution-policy') return reply({ configuration_id: 'test', application_id: 'app-fixture', policy_hash: 'test', messages: [] });
            if (req.url === '/internal/v1/inference') {
                if (results.has(requestId)) return reply({ choices: [{ finish_reason: 'stop', message: { content: results.get(requestId) } }] });
                if (!holdInference) return reply({ choices: [{ finish_reason: 'stop', message: { content: '隔离测试回复。' } }] });
                pending.set(requestId, [...(pending.get(requestId) || []), res]);
                res.once('close', () => transportClosed.add(requestId)); return;
            }
            const match = req.url?.match(/^\/gateway\/v1\/requests\/([^/]+)(\/cancel)?$/);
            if (match) {
                if (match[2]) return reply({ status: 'cancelled' });
                if (results.has(match[1]!)) return reply({ status: 'completed', result: { assistant_text: results.get(match[1]!) } });
                return pending.has(match[1]!) ? reply({ status: 'running' }) : reply({ error: { code: 'request_not_found' } }, 404);
            }
            reply({ error: { code: 'fixture_route_missing', message: req.url } }, 404);
        } catch (error) { if (!res.headersSent) res.writeHead(500); res.end(JSON.stringify({ error: String(error) })); }
    });
    await new Promise<void>(resolve => upstreamServer.listen(0, '127.0.0.1', resolve));
    const upstream = 'http://127.0.0.1:' + (upstreamServer.address() as { port: number }).port;
    const credentialFile = join(directory, 'service.token'); writeFileSync(credentialFile, 'e'.repeat(64), { mode: 0o600 });
    const config = { postgres: pg.config, upstream, management: upstream, credentialFile, legacyMode: 'none' };
    const url = new URL('postgresql://postgres@localhost/'+pg.config.database); url.searchParams.set('host', pg.config.host); url.searchParams.set('port', String(pg.config.port));
    // Allowlist environment: never inherit production OSS, database, email or credentials.
    const baseEnv: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: directory, TMPDIR: tmpdir(), WEBAPP2_DATABASE_URL: url.href,
        WEBAPP2_SERVICE_TOKEN_FILE: credentialFile, WEBAPP2_UPSTREAM: upstream, WEBAPP2_MANAGEMENT_URL: upstream,
        XINYUZHOU_SCHEMA: schema, XINYUZHOU_LEGACY_MODE: 'none', WEBAPP2_PUBLIC_ORIGIN: options.publicOrigin || 'http://127.0.0.1' };
    const adminTokenFile=join(directory,'admin-peer.token');
    writeFileSync(adminTokenFile,randomUUID(),{mode:0o600});
    let sequence = 0, closed = false;
    const launch = (command: string, extra: NodeJS.ProcessEnv = {}) => {
        const appName = schema + '_' + (++sequence), ownUrl = new URL(url); ownUrl.searchParams.set('application_name', appName);
        const script = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')).scripts[command];
        assert(/^bun run [a-zA-Z0-9_./-]+$/.test(script), 'expected a portable Bun file entry');
        // Execute the file directly: killing a `bun run <script>` wrapper does not
        // reliably kill its runtime child, invalidating SIGKILL fault injection.
        const child = spawn(process.execPath, [script.slice('bun run '.length)], { cwd: packageRoot, env: { ...baseEnv, ...extra, WEBAPP2_DATABASE_URL: ownUrl.href }, stdio: ['ignore', 'pipe', 'pipe'] });
        children.push(child); let output = ''; child.stdout!.on('data', c => output += c); child.stderr!.on('data', c => output += c);
        return { child, appName, output: () => output };
    };
    const close = async () => {
        if (closed) return; closed = true;
        const outcomes = await Promise.allSettled(children.map(child => stop(child)));
        upstreamServer.closeAllConnections(); await new Promise<void>(resolve => upstreamServer.close(() => resolve()));
        await db.close(); await pg.close(); rmSync(directory, { recursive: true, force: true });
        const errors = outcomes.flatMap(outcome => outcome.status === 'rejected' ? [outcome.reason] : []);
        if (errors.length) throw new AggregateError(errors, 'runtime children did not close cleanly');
    };
    t.after(close);
    const migration = launch('migrate');
    await until(() => migration.child.exitCode !== null || migration.child.signalCode !== null, 20000);
    assert.equal(migration.child.exitCode, 0, migration.output());
    const archiveTokenFile=join(directory,'case-peer.token');
    const caseEnv:NodeJS.ProcessEnv={};
    if(options.caseBusinessOrigin) {
        writeFileSync(archiveTokenFile,randomUUID(),{mode:0o600});
        await db.query('UPDATE case_archive_settings SET enabled=true WHERE singleton');
        caseEnv.CASE_ARCHIVE_BUSINESS_ORIGIN=options.caseBusinessOrigin;
        caseEnv.CASE_ARCHIVE_TOKEN_FILE=archiveTokenFile;
    }
    const startClient = async () => {
        const port = await availablePort(), internalPort=await availablePort();
        const process = launch('start', { ...caseEnv,CLIENT_SERVER_PORT:String(port), ADMIN_INTERNAL_PORT:String(internalPort), ADMIN_SERVICE_TOKEN_FILE:adminTokenFile });
        const base = 'http://127.0.0.1:' + port;
        await until(async () => {
            assert.equal(process.child.exitCode, null, process.output());
            return fetch(base + '/readyz').then(r => r.ok, () => false);
        });
        return { ...process, base, internalOrigin:'http://127.0.0.1:'+internalPort };
    };
    const startWorker = async (expectReady = true) => {
        const process = launch('start:worker');
        if (expectReady) await until(async () => {
            assert.equal(process.child.exitCode, null, process.output());
            return (await db.query("SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid WHERE l.locktype='advisory' AND l.granted AND a.application_name=$1", [process.appName])).rowCount;
        });
        return process;
    };
    const request = async (base: string, method: string, path: string, body?: unknown, settings: { actor?: string; key?: string; headers?: Record<string, string> } = {}) => {
        const response = await fetch(base + path, { method, headers: { Authorization: 'Bearer ' + token(settings.actor), 'Content-Type': 'application/json', 'Idempotency-Key': settings.key || randomUUID(), ...settings.headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        const text = await response.text(); let value: any; try { value = JSON.parse(text); } catch { value = text; }
        return { status: response.status, body: value, headers: response.headers };
    };
    const clients = [await startClient(), await startClient()];
    return { directory, packageRoot, adminTokenFile, archiveTokenFile, db, schema, config, upstream, calls, transportClosed, token, clients, startClient, startWorker, stop, request, close, until,
        holdInference: (value: boolean) => { holdInference = value; },
        setInferenceResult: (id: string, text = '恢复后的同一请求。') => { results.set(id, text); for (const res of pending.get(id) || []) if (!res.destroyed) res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: text } }] })); } };
}
