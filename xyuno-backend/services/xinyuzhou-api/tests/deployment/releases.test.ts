import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { lstatSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import {temporaryPostgres} from '../helpers/postgres.mjs';
import { availablePort, deploymentRuntime, stop, until } from './helpers/runtime.ts';

test('three portable releases preserve assets and start without repository siblings', { timeout: 60000 }, async t => {
    assert(process.env.XYUNO_RELEASE_CLIENT_DIR, 'provide extracted and installed release path');
    const releaseRoot = dirname(process.env.XYUNO_RELEASE_CLIENT_DIR);
    for (const name of ['client-server', 'business-admin-server', 'service-admin-server']) {
        const root = join(releaseRoot, name), manifest = JSON.parse(readFileSync(join(root, 'release-manifest.json'), 'utf8'));
        for (const [file, hash] of Object.entries(manifest.files)) {
            assert.equal(createHash('sha256').update(readFileSync(join(root, file))).digest('hex'), hash, name + '/' + file);
        }
        function checkLinks(dir: string) {
            for (const entry of readdirSync(dir)) {
                const path = join(dir, entry), stat = lstatSync(path);
                if (stat.isSymbolicLink()) assert(!relative(root, realpathSync(path)).startsWith('..'), 'symlink must remain inside release: ' + path);
                else if (stat.isDirectory()) checkLinks(path);
            }
        }
        checkLinks(root);
        execFileSync(process.execPath, ['-e', 'import sharp from "sharp"; import { strict as assert } from "node:assert"; const b=await sharp({create:{width:2,height:2,channels:3,background:"red"}}).png().toBuffer(); assert.equal((await sharp(b).metadata()).width,2); await import("@xinyuzhou/contracts");'], { cwd: root });
    }
    const f = await deploymentRuntime(t, { name: 'release-assets' });
    const worker = await f.startWorker();
    const duplicate = await f.startWorker(false);
    await until(() => duplicate.child.exitCode !== null);
    assert.equal(duplicate.child.exitCode, 1, duplicate.output());
    assert.equal((await f.request(f.clients[0]!.base, 'GET', '/api/v1/me')).status, 200);
    const children: ChildProcess[] = [];
    t.after(async () => { await Promise.all(children.map(child => stop(child))); });
    const databaseUrl = new URL('postgresql://postgres@localhost/postgres');
    databaseUrl.searchParams.set('host', f.config.postgres.host);
    databaseUrl.searchParams.set('port', String(f.config.postgres.port));
    const env = { PATH: process.env.PATH, WEBAPP2_DATABASE_URL: databaseUrl.href, WEBAPP2_SERVICE_TOKEN_FILE: f.config.credentialFile,
        WEBAPP2_UPSTREAM: f.upstream, WEBAPP2_MANAGEMENT_URL: f.upstream, XINYUZHOU_SCHEMA: f.schema, XINYUZHOU_LEGACY_MODE: 'none' };
    const adminPg=temporaryPostgres();
    t.after(()=>adminPg.close());
    const adminUrl=new URL('postgresql://postgres@localhost/postgres');
    adminUrl.searchParams.set('host',adminPg.config.host);
    const businessPort = await availablePort(), servicePort = await availablePort();
    const configPath = join(f.directory, 'service-admin.json');
    writeFileSync(configPath, JSON.stringify({ postgres: f.config.postgres, rootToken: 'release-root-fixture', secrets: [],
        bootstrap: { settings: {}, voices: [], clientUrl: 'https://client.invalid', promptVariable: 'test', configuredSnCount: 0 },
        technical: { config: { ...f.config, host: '127.0.0.1', port: servicePort }, schema: f.schema, assetStorage: null } }));
    for (const [name, port, extra, path, token] of [
        ['business-admin-server', businessPort, { BUSINESS_ADMIN_SERVER_PORT:String(businessPort), BUSINESS_ADMIN_DATABASE_URL:adminUrl.href, ADMIN_CLIENT_ORIGIN:f.clients[0]!.internalOrigin, ADMIN_SERVICE_TOKEN_FILE:f.adminTokenFile }, '/admin/v1/product/overview', f.token('root')],
        ['service-admin-server', servicePort, { SERVICE_ADMIN_CONFIG: configPath, SERVICE_ADMIN_READONLY_SLICE: '1', PORT: String(servicePort) }, '/api/bootstrap', 'release-root-fixture'],
    ] as const) {
        const child = spawn(process.execPath, ['run', 'start'], { cwd: join(releaseRoot, name), env: name==='business-admin-server'?{PATH:process.env.PATH,WEBAPP2_MANAGEMENT_URL:f.upstream,...extra}:{ ...env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
        children.push(child); let output = '';
        child.stdout!.on('data', bytes => output += bytes); child.stderr!.on('data', bytes => output += bytes);
        await until(async () => {
            assert.equal(child.exitCode, null, output);
            return fetch(`http://127.0.0.1:${port}${path}`, { headers: { Authorization: 'Bearer ' + token } }).then(r => r.ok, () => false);
        });
    }
    const technical = await fetch(`http://127.0.0.1:${servicePort}/admin/v1/providers`, { headers: { Authorization: 'Bearer ' + f.token('root') } });
    assert.equal(technical.status, 200, await technical.text());
    await Promise.all(children.map(child => stop(child)));
    await stop(worker.child);
});
