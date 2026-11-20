import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { endpointFixture } from '../helpers/endpoint-fixture.mjs';

async function availablePort() {
    const server = http.createServer();
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address(); assert(address && typeof address === 'object');
    await new Promise<void>(resolve => server.close(() => resolve()));
    return address.port;
}
async function launch(cwd: string, entry: string, env: NodeJS.ProcessEnv, oneshot = false) {
    const child = spawn(process.execPath, ['run', entry], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    await new Promise<void>((resolve, reject) => {
        let output = '';
        const timer = setTimeout(() => { child.kill('SIGTERM'); reject(Error('package startup timed out')); }, 10000);
        child.stdout!.on('data', chunk => {
            output += chunk;
            if (!oneshot && /listening on|slice on/.test(output)) { clearTimeout(timer); resolve(); }
        });
        child.stderr!.on('data', chunk => { output += chunk; });
        child.once('exit', code => { clearTimeout(timer); if (oneshot && code === 0) resolve(); else if (code !== 0) reject(Error('package exited ' + code + ': ' + output)); });
        child.once('error', error => { clearTimeout(timer); reject(error); });
    });
    return child;
}
async function stop(child: ChildProcess) {
    if (child.exitCode !== null) return;
    await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => { child.kill('SIGKILL'); reject(Error('package did not drain after SIGTERM')); }, 5000);
        child.once('exit', (code, signal) => { clearTimeout(timer); code === 0 || signal === 'SIGTERM' ? resolve() : reject(Error('package exit ' + code)); });
        child.kill('SIGTERM');
    });
}

test('installed Bun packages start independently with bundled contracts/SQL and exit on SIGTERM', { timeout: 30000 }, async t => {
    const f = await endpointFixture(t, 'split-packages');
    const services = fileURLToPath(new URL('../../../', import.meta.url));
    const databaseUrl = new URL('postgresql://postgres@localhost/postgres');
    databaseUrl.searchParams.set('host', f.config.postgres.host);
    databaseUrl.searchParams.set('port', String(f.config.postgres.port));
    const env = { ...process.env, WEBAPP2_DATABASE_URL: databaseUrl.href, WEBAPP2_SERVICE_TOKEN_FILE: f.config.credentialFile,
        WEBAPP2_UPSTREAM: f.upstream, WEBAPP2_MANAGEMENT_URL: f.upstream, XINYUZHOU_SCHEMA: 'packaged_schema', XINYUZHOU_LEGACY_MODE: 'none' };
    delete env.XINYUZHOU_LEGACY_DATABASE;
    // Run the installed shared package's migration, so missing SQL/contracts in
    // a file dependency cannot hide behind an already-created schema.
    await launch(join(services, 'client-server'), 'node_modules/xinyuzhou-api/src/runtime/migration-main.ts', env, true);
    const children: ChildProcess[] = [];
    t.after(async () => { await Promise.all(children.map(stop)); });
    for (const [name, role, path, token] of [
        ['client-server', 'CLIENT', '/api/v1/me', f.token('alice')],
        ['business-admin-server', 'BUSINESS_ADMIN', '/admin/v1/product/overview', f.token('root')],
    ]) {
        const port = await availablePort();
        children.push(await launch(join(services, name!), 'src/main.ts', { ...env, [role + '_SERVER_PORT']: String(port) }));
        const response = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { Authorization: 'Bearer ' + token } });
        assert.equal(response.status, 200, await response.text());
    }
    const port = await availablePort(), configPath = join(f.directory, 'management.json');
    writeFileSync(configPath, JSON.stringify({ postgres: f.config.postgres, rootToken: 'package-root-fixture', secrets: [],
        bootstrap: { settings: {}, voices: [], clientUrl: 'https://client.invalid', promptVariable: 'test', configuredSnCount: 0 },
        technical: { config: { ...f.config, host: '127.0.0.1', port }, schema: 'packaged_schema', assetStorage: null } }));
    children.push(await launch(join(services, 'service-admin-server'), 'src/runtime/main.ts', { ...env, SERVICE_ADMIN_READONLY_SLICE: '1', SERVICE_ADMIN_CONFIG: configPath, PORT: String(port) }));
    for (const [path, token] of [['/api/bootstrap', 'package-root-fixture'], ['/admin/v1/providers', f.token('root')]]) {
        const response = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { Authorization: 'Bearer ' + token } });
        assert.equal(response.status, 200, await response.text());
    }
    await Promise.all(children.map(stop));
});
