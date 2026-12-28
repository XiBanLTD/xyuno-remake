import { createHash } from 'node:crypto';
import { cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
const names = ['client-server', 'business-admin-server', 'service-admin-server'];
const name = process.argv[2];
if (!names.includes(name)) throw Error('Usage: bun run scripts/package-server.ts <client-server|business-admin-server|service-admin-server> [output-directory]');
if (Bun.version !== '1.4.4') throw Error('Release packaging requires Bun 1.4.4');
const output = resolve(process.argv[3] || join(root, 'releases'));
const source = join(root, 'services', name);
const stage = mkdtempSync(join(tmpdir(), 'xyuno-package-'));
const target = join(stage, name);
const digest = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const save = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
function copyTree(from: string, to: string, accept: (filename: string) => boolean) {
    mkdirSync(to, { recursive: true });
    for (const entry of readdirSync(from, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) throw Error('Source symlink rejected: ' + join(from, entry.name));
        if (entry.isDirectory()) copyTree(join(from, entry.name), join(to, entry.name), accept);
        else if (entry.isFile() && accept(entry.name)) cpSync(join(from, entry.name), join(to, entry.name));
    }
}
function files(dir: string): string[] {
    return readdirSync(dir).sort().flatMap(entry => {
        const path = join(dir, entry), stat = lstatSync(path);
        if (stat.isSymbolicLink()) throw Error('Release symlink rejected: ' + path);
        return stat.isDirectory() ? files(path) : [path];
    });
}
try {
    mkdirSync(target, { recursive: true });
    copyTree(join(source, 'src'), join(target, 'src'), f => /\.tsx?$/.test(f));
    const api = join(root, 'services/xinyuzhou-api');
    const contracts = join(root, 'packages/xinyuzhou-contracts');
    const rules = join(root, 'packages/xinyuzhou-service-rules');
    const vendorApi = join(target, 'vendor/xinyuzhou-api');
    const vendorContracts = join(target, 'vendor/xinyuzhou-contracts');
    const vendorRules = join(target, 'vendor/xinyuzhou-service-rules');
    copyTree(join(api, 'src'), join(vendorApi, 'src'), f => /\.tsx?$/.test(f));
    for (const path of ['backend/db/schema.sql', 'backend/auth/email-schema.sql', 'backend/billing/002_billing.sql', 'backend/product/schema.sql', 'backend/assets/local-storage.mjs', 'backend/assets/local-storage.d.mts']) {
        const destination = join(vendorApi, path);
        mkdirSync(resolve(destination, '..'), { recursive: true });
        cpSync(join(api, path), destination);
    }
    copyTree(join(api, 'backend/migrations'), join(vendorApi, 'backend/migrations'), f => /\.(sql|json)$/.test(f));
    copyTree(join(contracts, 'runtime'), join(vendorContracts, 'runtime'), f => /\.(mjs|mts)$/.test(f));
    cpSync(join(contracts, 'index.mjs'), join(vendorContracts, 'index.mjs'));
    cpSync(join(contracts, 'package.json'), join(vendorContracts, 'package.json'));
    // service-rules is TypeScript only: the entries in `exports` point at src/*.ts, which Bun loads directly.
    copyTree(join(rules, 'src'), join(vendorRules, 'src'), f => /\.ts$/.test(f));
    const rulesManifest = json(join(rules, 'package.json'));
    delete rulesManifest.scripts;
    delete rulesManifest.devDependencies;
    save(join(vendorRules, 'package.json'), rulesManifest);
    for (const [from, to] of [[source, target], [api, vendorApi], [contracts, vendorContracts], [rules, vendorRules]]) {
        for (const f of readdirSync(from)) if (/^(LICENSE|NOTICE|COPYING)(\..*)?$/i.test(f) && lstatSync(join(from, f)).isFile()) cpSync(join(from, f), join(to, f));
    }
    const manifest = json(join(source, 'package.json'));
    manifest.dependencies['xinyuzhou-api'] = 'file:vendor/xinyuzhou-api';
    manifest.dependencies['@xinyuzhou/contracts'] = 'file:vendor/xinyuzhou-contracts';
    manifest.dependencies['@xinyuzhou/service-rules'] = 'file:vendor/xinyuzhou-service-rules';
    manifest.scripts = { start: manifest.scripts.start };
    if (name === 'service-admin-server') {
        copyTree(join(source,'migrations'),join(target,'migrations'), filename => filename.endsWith('.sql'));
        // Shared workspace exports point at TypeScript. Bundle them into the
        // native Node entry; Node cannot strip TypeScript inside node_modules.
        execFileSync(process.execPath,['build',join(source,'src/runtime/connection-control-main.ts'),'--target=node','--packages=bundle','--external=pg','--outfile='+join(target,'connection-control.mjs')]);
        manifest.scripts['connection-control']='node connection-control.mjs';
        manifest.scripts['migrate:service-connections']='bun run src/runtime/connection-migration.ts';
        manifest.scripts['admin-auth']='bun run src/runtime/admin-auth-main.ts';
    }
    if (name === 'business-admin-server') Object.assign(manifest.scripts, {
        migrate: 'bun run vendor/xinyuzhou-api/src/runtime/business-case-migration.ts',
        'audit-dashboard': 'bun run vendor/xinyuzhou-api/src/runtime/audit-dashboard-maintenance.ts',
    });
    if (name === 'client-server') Object.assign(manifest.scripts, {
        migrate: 'bun run vendor/xinyuzhou-api/src/runtime/migration-main.ts',
        'case-archive': 'bun run vendor/xinyuzhou-api/src/runtime/case-archive-maintenance.ts',
        'start:worker': 'bun run vendor/xinyuzhou-api/src/runtime/worker-main.ts',
    });
    save(join(target, 'package.json'), manifest);
    const apiManifest = json(join(api, 'package.json'));
    apiManifest.dependencies['@xinyuzhou/contracts'] = 'file:../xinyuzhou-contracts';
    apiManifest.dependencies['@xinyuzhou/service-rules'] = 'file:../xinyuzhou-service-rules';
    delete apiManifest.scripts;
    save(join(vendorApi, 'package.json'), apiManifest);

    // Bun text locks are JSON with trailing commas. Change only local package
    // addresses (`file:` and `link:`); keep every registry tuple (including
    // integrity) byte-equivalent. A `link:` entry has no dependency metadata, so
    // the release (which installs the vendored copy as `file:`) takes it from the
    // top-level contracts entry. service-rules has no dependencies, so its entry is `{}`.
    const originalLock = readFileSync(join(source, 'bun.lock'), 'utf8');
    const lock = JSON.parse(originalLock.replace(/,\s*([}\]])/g, '$1'));
    const isLocal = (value: any[]) => /@(file|link):/.test(value[0]);
    const registryOf = () => JSON.stringify(Object.entries(lock.packages).filter(([, value]: any) => !isLocal(value)));
    const registryBefore = registryOf();
    const contractsMeta = lock.packages['@xinyuzhou/contracts']?.[1];
    if (!contractsMeta?.dependencies) throw Error('Missing top-level @xinyuzhou/contracts lock entry');
    lock.workspaces[''].dependencies = manifest.dependencies;
    for (const [key, value] of Object.entries(lock.packages) as [string, any[]][]) {
        if (!isLocal(value)) continue;
        if (key === 'xinyuzhou-api') {
            value[0] = 'xinyuzhou-api@file:vendor/xinyuzhou-api';
            value[1].dependencies['@xinyuzhou/contracts'] = 'file:../xinyuzhou-contracts';
            value[1].dependencies['@xinyuzhou/service-rules'] = 'file:../xinyuzhou-service-rules';
        } else if (key.endsWith('@xinyuzhou/service-rules')) {
            value[0] = '@xinyuzhou/service-rules@file:vendor/xinyuzhou-service-rules';
            value[1] = {};
        } else if (key.endsWith('@xinyuzhou/contracts')) {
            value[0] = '@xinyuzhou/contracts@file:vendor/xinyuzhou-contracts';
            value[1] = structuredClone(contractsMeta);
        } else throw Error('Unexpected local dependency: ' + key);
    }
    const registryAfter = registryOf();
    if (registryBefore !== registryAfter) throw Error('Registry dependency drift');
    save(join(target, 'bun.lock'), lock);
    writeFileSync(join(target, 'README.txt'), `Portable ${name} release. Requires Bun 1.4.4.\nIn this directory: bun install --production --frozen-lockfile --ignore-scripts\nThen configure external database/credentials and run: bun run start\n${name === 'client-server' ? 'Migration: bun run migrate\nSingleton background worker (separate process): bun run start:worker\nArchive cutover (freeze source writes first): bun run case-archive stage\nInspect delivery: bun run case-archive status\n' : name === 'business-admin-server' ? 'Case schema migration: bun run migrate\nAudit dashboard offline backfill (after the migration): bun run audit-dashboard backfill | status\n' : ''}Install on the target OS/CPU/libc; sharp native dependencies are platform-specific.\nNo credentials, database, node_modules or production configuration are included.\n`);
    save(join(target, 'release-manifest.json'), {
        service: name, version: manifest.version, bun: Bun.version, format: 'portable-source-v1',
        sourceLockSha256: digest(originalLock), registryDependenciesSha256: digest(registryBefore),
        files: Object.fromEntries(files(target).map(path => [relative(target, path), digest(readFileSync(path))])),
    });
    mkdirSync(output, { recursive: true });
    const tarball = join(output, name + '.tgz');
    execFileSync('tar', ['-czf', tarball, '-C', stage, name], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
    writeFileSync(tarball + '.sha256', digest(readFileSync(tarball)) + '  ' + name + '.tgz\n');
    console.log(tarball);
} finally { rmSync(stage, { recursive: true, force: true }); }
