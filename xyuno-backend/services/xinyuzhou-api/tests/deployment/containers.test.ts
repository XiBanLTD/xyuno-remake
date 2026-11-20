import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { until } from './helpers/runtime.ts';

// This opt-in file never enumerates/removes existing containers or runs prune.
// Every mutation is scoped to an unpredictable name owned by this invocation.
test('Linux containers: independent images and Admin database, A/B idempotency, singleton worker, route/auth isolation and native sharp', async () => {
    const prefix = 'xyuno-acceptance-' + randomUUID().slice(0, 8), network = prefix + '-net';
    const directory = mkdtempSync(join(tmpdir(), prefix + '-')), owned: string[] = [];
    const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const logs = (name: string) => { const result = spawnSync('docker', ['logs', name], { encoding: 'utf8' }); return result.stdout + result.stderr; };
    const images = { client: 'xyuno-client-server:acceptance', business: 'xyuno-business-admin-server:acceptance', service: 'xyuno-service-admin-server:acceptance' };
    let createdNetwork = false;
    const keyPath = join(directory, 'service.token'), configPath = join(directory, 'service-admin.json');
    const user = `${process.getuid!()}:${process.getgid!()}`;
    chmodSync(directory, 0o755); writeFileSync(keyPath, 'e'.repeat(64), { mode: 0o600 });
    const peerKey=join(directory,'admin-peer.token');
    writeFileSync(peerKey,randomUUID(),{mode:0o600});
    const peerMount=['-v',peerKey+':/run/test/admin-peer:ro','-e','ADMIN_SERVICE_TOKEN_FILE=/run/test/admin-peer'];
    const keyMount = ['-v', `${keyPath}:/run/test/service.token:ro`];
    const databaseUrl = 'postgresql://postgres:fixture-only@pg:5432/postgres';
    const environment = [
        '-e', `WEBAPP2_DATABASE_URL=${databaseUrl}`, '-e', 'WEBAPP2_SERVICE_TOKEN_FILE=/run/test/service.token',
        '-e', 'WEBAPP2_UPSTREAM=http://upstream:8080', '-e', 'WEBAPP2_MANAGEMENT_URL=http://127.0.0.1:19090',
        '-e', 'WEBAPP2_PUBLIC_ORIGIN=http://127.0.0.1', '-e', 'XINYUZHOU_SCHEMA=container_acceptance', '-e', 'XINYUZHOU_LEGACY_MODE=none',
    ];
    const run = (suffix: string, image: string, args: string[] = [], command: string[] = []) => {
        const name = prefix + '-' + suffix;
        docker('run', '-d', '--name', name, '--network', network, ...args, image, ...command); owned.push(name); return name;
    };
    const state = (name: string) => JSON.parse(docker('inspect', '--format', '{{json .State}}', name));
    const base = (name: string, port: number) => 'http://' + docker('port', name, `${port}/tcp`);
    const waitReady = async (name: string, port: number) => {
        const address = base(name, port);
        await until(async () => {
            const current = state(name); assert(current.Running, logs(name));
            return fetch(address + '/readyz').then(r => r.ok, () => false);
        }, 20000); return address;
    };
    const request = async (address: string, method: string, path: string, body?: unknown, key = randomUUID(), token = 'sk-container-alice.test') => {
        const response = await fetch(address + path, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        return { status: response.status, body: await response.json() as any };
    };
    try {
        for (const image of Object.values(images)) docker('image', 'inspect', image);
        docker('network', 'create', network); createdNetwork = true;
        const pg = run('pg', 'postgres:17', ['--network-alias', 'pg', '--tmpfs', '/var/lib/postgresql/data', '-e', 'POSTGRES_PASSWORD=fixture-only']);
        await until(() => { try { return docker('exec', pg, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres').includes('accepting connections'); } catch { return false; } }, 30000);
        const upstreamPath = join(directory, 'upstream.ts');
        writeFileSync(upstreamPath, `import http from 'node:http';
http.createServer((req,res)=>{const token=(req.headers.authorization||'').slice(7);const reply=(x,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(x));};
if(req.url==='/api/bootstrap')return token==='mk-container-root'?reply({principal:{id:'root',role:'superadmin'}}):reply({},401);
if(token!=='sk-container-alice.test'&&token!=='sk-container-carol.test')return reply({},401);
const actor=token.includes('carol')?'carol':'alice';
if(req.url==='/gateway/v1/identity')return reply({tenant_id:actor==='carol'?'tenant-b':'tenant-a',user_id:actor,application_id:'app-fixture',token_id:'key-'+actor,scopes:['history:read','history:write','chat:text','chat:voice']});
if(req.url==='/gateway/v1/configurations')return reply({default:'test',data:[{id:'test',available:true,application_characters:0}]});
if(req.url==='/gateway/v1/capabilities')return reply({text:true,audio_input:true,audio_output:true});
if(req.url==='/gateway/v1/webapp/consent')return reply({accepted:true,version:'test'});
reply({error:{code:'fixture_missing'}},404);}).listen(8080,'0.0.0.0');\n`);
        run('upstream', 'oven/bun:1.4.4', ['--network-alias', 'upstream', '--user', user, '-v', `${upstreamPath}:/test/upstream.ts:ro`], ['bun', '/test/upstream.ts']);
        const relayPath = join(directory, 'loopback-relay.ts');
        writeFileSync(relayPath, `import http from 'node:http'; http.createServer((req,res)=>{const upstream=http.request('http://upstream:8080'+req.url,{method:req.method,headers:req.headers},r=>{res.writeHead(r.statusCode,r.headers);r.pipe(res);});upstream.on('error',()=>{res.writeHead(502);res.end();});req.pipe(upstream);}).listen(19090,'127.0.0.1');\n`);
        const relay = (target: string) => {
            const name = target + '-bridge';
            docker('run', '-d', '--name', name, '--network', 'container:' + target, '--user', user, '-v', `${relayPath}:/test/relay.ts:ro`, 'oven/bun:1.4.4', 'bun', '/test/relay.ts'); owned.push(name);
        };
        const migration = run('migration', images.client, ['--user', user, ...environment, ...keyMount], ['bun', 'vendor/xinyuzhou-api/src/runtime/migration-main.ts']);
        await until(() => !state(migration).Running, 30000); assert.equal(state(migration).ExitCode, 0, logs(migration));
        const a = run('a', images.client, ['--user', user, ...environment, ...keyMount, ...peerMount, '--network-alias','ops-client','-e','ADMIN_INTERNAL_HOST=0.0.0.0', '-p', '127.0.0.1::18085']);
        const b = run('b', images.client, ['--user', user, ...environment, ...keyMount, '-p', '127.0.0.1::18085']);
        docker('exec',pg,'createdb','-U','postgres','admin_only');
        const business = run('business', images.business, ['--user',user,...peerMount,'-e','BUSINESS_ADMIN_DATABASE_URL=postgresql://postgres:fixture-only@pg:5432/admin_only','-e','ADMIN_CLIENT_ORIGIN=http://127.0.0.1:19091','-e','WEBAPP2_MANAGEMENT_URL=http://127.0.0.1:19090','-p','127.0.0.1::18087']);
        // In this disposable Docker network the Admin sidecar forwards its loopback internal origin.
        const peerRelay=join(directory,'peer-relay.ts');
        writeFileSync(peerRelay,readFileSync(relayPath,'utf8').replace('upstream:8080','ops-client:18089').replace('19090','19091'));
        const peerRelayName=business+'-peer';
        docker('run','-d','--name',peerRelayName,'--network','container:'+business,'--user',user,'-v',peerRelay+':/test/peer.ts:ro','oven/bun:1.4.4','bun','/test/peer.ts');owned.push(peerRelayName);
        for (const target of [a, b, business]) relay(target);
        writeFileSync(configPath, JSON.stringify({ postgres: { connectionString: databaseUrl }, rootToken: 'python-container-root', secrets: [],
            bootstrap: { settings: {}, voices: [], clientUrl: 'https://client.invalid', promptVariable: 'fixture', configuredSnCount: 0 },
            technical: { config: { postgres: databaseUrl, upstream: 'http://upstream:8080', management: 'http://127.0.0.1:19090', credentialFile: '/run/test/service.token', legacyMode: 'none', host: '0.0.0.0', port: 18086 }, schema: 'container_acceptance', assetStorage: null } }), { mode: 0o600 });
        const service = run('service', images.service, ['--user', user, ...keyMount, '-v', `${configPath}:/run/test/config.json:ro`, '-e', 'SERVICE_ADMIN_READONLY_SLICE=1', '-e', 'SERVICE_ADMIN_CONFIG=/run/test/config.json', '-p', '127.0.0.1::18086']);
        relay(service);
        const [aa, bb, ba, sa] = await Promise.all([waitReady(a, 18085), waitReady(b, 18085), waitReady(business, 18087), waitReady(service, 18086)]);
        const key = randomUUID(), body = { kind: 'character', name: 'container-work', content: { identity: 'fixture', opening: 'hello' } };
        const writes = await Promise.all(Array.from({ length: 16 }, (_, i) => request(i % 2 ? aa : bb, 'POST', '/api/v1/works', body, key)));
        assert(writes.every(r => r.status === 200), JSON.stringify(writes));
        assert.equal(new Set(writes.map(r => r.body.id)).size, 1);
        const read = await request(bb, 'GET', '/api/v1/works/' + writes[0]!.body.id); assert.equal(read.status, 200);
        const sql = (statement: string) => docker('exec', pg, 'psql', '-U', 'postgres', '-Atc', statement);
        assert.equal(sql("SELECT count(*) FROM container_acceptance.personal_works WHERE name='container-work'"), '1');
        assert.equal((await request(aa, 'GET', '/admin/v1/providers')).status, 404);
        assert.equal((await request(aa, 'GET', '/admin/v1/product/overview')).status, 404);
        assert.equal((await request(ba, 'GET', '/api/v1/me')).status, 404);
        assert.equal((await request(sa, 'GET', '/api/v1/me')).status, 404);
        assert.equal((await request(ba, 'GET', '/admin/v1/product/overview', undefined, randomUUID(), 'mk-container-root')).status, 200);
        assert.equal((await request(sa, 'GET', '/admin/v1/providers', undefined, randomUUID(), 'mk-container-root')).status, 200);
        assert.equal((await request(sa, 'GET', '/api/bootstrap', undefined, randomUUID(), 'python-container-root')).status, 200);
        assert.equal((await request(sa, 'GET', '/admin/v1/providers', undefined, randomUUID(), 'python-container-root')).status, 401);
        const worker = run('worker', images.client, ['--user', user, ...environment, ...keyMount], ['bun', 'vendor/xinyuzhou-api/src/runtime/worker-main.ts']);
        await until(() => sql("SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND granted") === '1');
        assert(state(worker).Running);
        const duplicate = run('duplicate', images.client, ['--user', user, ...environment, ...keyMount], ['bun', 'vendor/xinyuzhou-api/src/runtime/worker-main.ts']);
        await until(() => !state(duplicate).Running); assert.notEqual(state(duplicate).ExitCode, 0);
        assert.equal(sql("SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND granted"), '1');
        for (const name of [a, business, service]) {
            const native = docker('exec', name, 'bun', '-e', `import sharp from 'sharp'; const b=await sharp({create:{width:3,height:2,channels:3,background:'red'}}).png().toBuffer(); if((await sharp(b).metadata()).width!==3)throw Error('sharp'); console.log(process.platform,process.arch)`);
            assert.match(native, /^linux (arm64|x64)$/);
            const mounts = JSON.parse(docker('inspect', '--format', '{{json .Mounts}}', name));
            assert(mounts.every((mount: any) => mount.Source.startsWith(directory) && mount.Destination.startsWith('/run/test/')), 'no source repository/node_modules mounts');
        }
        console.log(JSON.stringify({ containerAcceptance: 'passed', prefix, images, concurrentWrites: 16, durableWorkRows: 1, workers: 1, native: 'linux sharp encode/decode in all three images', hostSourceMounts: false }));
    } finally {
        const failures: unknown[] = [];
        for (const name of owned.reverse()) { try { docker('rm', '-f', name); } catch (error) { failures.push(error); } }
        if (createdNetwork) { try { docker('network', 'rm', network); } catch (error) { failures.push(error); } }
        rmSync(directory, { recursive: true, force: true });
        if (failures.length) throw new AggregateError(failures, 'container acceptance cleanup failed');
    }
}, 180000);
