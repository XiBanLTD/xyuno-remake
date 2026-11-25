import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { join } from 'node:path';
import tls from 'node:tls';
import net from 'node:net';
import https from 'node:https';
import http from 'node:http';
import { X509Certificate } from 'node:crypto';
import pg from 'pg';
import { temporaryPostgres } from './helpers/postgres.js';
import { configuredConnections } from '../src/runtime/connection-control.js';
import { createManagementApp } from '../src/api/app.js';
import { BootstrapService } from '../src/business/bootstrap.js';
import { RootAndDigestCredentials, LegacyResponseCleaner } from '../src/infrastructure/credentials.js';

test('independent control listener pins each agent certificate and isolates platform sessions from node actions', async (t) => {
  const postgres = temporaryPostgres(),
    db = new pg.Pool(postgres.config);
  const root = mkdtempSync(join(tmpdir(), 'xyuno-control-cert-'));
  let stopControl: (() => Promise<void>) | undefined, stopApp: (() => Promise<void>) | undefined;
  t.after(async () => {
    try {
      await stopApp?.();
      await stopControl?.();
    } finally {
      await db.end();
      postgres.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
  const run = (args: string[]) => execFileSync('openssl', args, { cwd: root, stdio: 'ignore' });
  run([
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '2',
    '-subj',
    '/CN=test-ca',
    '-keyout',
    'ca.key',
    '-out',
    'ca.pem'
  ]);
  for (const name of ['localhost', 'registered', 'unregistered']) {
    run([
      'req',
      '-new',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-subj',
      '/CN=' + name,
      '-keyout',
      name + '.key',
      '-out',
      name + '.csr'
    ]);
    writeFileSync(
      join(root, 'ext'),
      name === 'localhost'
        ? 'subjectAltName=DNS:localhost\nextendedKeyUsage=serverAuth'
        : 'extendedKeyUsage=clientAuth'
    );
    run([
      'x509',
      '-req',
      '-in',
      name + '.csr',
      '-CA',
      'ca.pem',
      '-CAkey',
      'ca.key',
      '-CAcreateserial',
      '-days',
      '2',
      '-extfile',
      'ext',
      '-out',
      name + '.pem'
    ]);
  }
  const bytes = (file: string) => readFileSync(join(root, file));
  writeFileSync(
    join(root, 'catalog.json'),
    JSON.stringify({
      profiles: [],
      nodes: [
        {
          node_id: 'client',
          environment: 'test',
          fingerprint256: new X509Certificate(bytes('registered.pem')).fingerprint256
        }
      ]
    })
  );
  await db.query('CREATE SCHEMA platform');
  await db.query(readFileSync(new URL('../migrations/006-service-connections.sql', import.meta.url), 'utf8'));
  await db.query(readFileSync(new URL('../migrations/007-service-connection-assets.sql', import.meta.url), 'utf8'));
  await db.query(readFileSync(new URL('../migrations/008-service-connection-agent-identity.sql', import.meta.url), 'utf8'));
  const reserve = net.createServer();
  await new Promise<void>((r) => reserve.listen(0, '127.0.0.1', r));
  const port = (reserve.address() as net.AddressInfo).port;
  await new Promise<void>((r) => reserve.close(() => r()));
  const options = {
    catalogFile: join(root, 'catalog.json'),
    listener: {
      host: '127.0.0.1',
      port,
      certFile: join(root, 'localhost.pem'),
      keyFile: join(root, 'localhost.key'),
      agentCaFile: join(root, 'ca.pem')
    }
  };
  writeFileSync(
    join(root, 'control.json'),
    JSON.stringify({ postgres: postgres.config, serviceConnections: options })
  );
  const service = configuredConnections(db, options);
  execFileSync('bun', [
    'build',
    'src/runtime/connection-control-main.ts',
    '--target=node',
    '--packages=external',
    '--outfile=dist/connection-control.mjs'
  ]);
  const child = spawn('node', ['dist/connection-control.mjs'], {
    env: { ...process.env, SERVICE_ADMIN_CONFIG: join(root, 'control.json') },
    stdio: ['ignore', 'pipe', 'inherit']
  });
  const finished = new Promise<void>((r) => child.once('exit', () => r()));
  stopControl = async () => {
    child.kill('SIGTERM');
    await finished;
  };
  await new Promise<void>((resolve, reject) => {
    child.stdout.once('data', () => resolve());
    child.once('exit', (code) => reject(Error('Control exited ' + code)));
    child.once('error', reject);
  });
  function query(cert: string | null, path: string, servername = 'localhost') {
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = https.request(
        {
          host: '127.0.0.1',
          port,
          servername,
          checkServerIdentity: (_name, cert) => tls.checkServerIdentity(servername, cert),
          path,
          agent: false,
          ca: bytes('ca.pem'),
          ...(cert ? { cert: bytes(cert + '.pem'), key: bytes(cert + '.key') } : {})
        },
        (res) => {
          let body = '';
          res.on('data', (s) => (body += s));
          res.on('end', () => resolve({ status: res.statusCode!, body }));
        }
      );
      req.setTimeout(2000, () => req.destroy(Error('TLS test request timed out')));
      req.on('error', reject);
      req.end();
    });
  }
  const path = '/internal/v1/service-connection-agent/commands';
  assert.deepEqual(await query('registered', path), { status: 200, body: '{"commands":[],"admissions":[]}' });
  const observedIdentity=(await db.query('SELECT control_fingerprint256 FROM platform.service_connection_agents WHERE node_id=$1',['client'])).rows[0];
  assert.equal(observedIdentity.control_fingerprint256,new X509Certificate(bytes('registered.pem')).fingerprint256.replaceAll(':','').toLowerCase(),'heartbeat is bound to the certificate actually authenticated by mTLS');
  assert.equal((await query('unregistered', path)).status, 403);
  await assert.rejects(query(null, path));
  await assert.rejects(query('registered', path, 'wrong.example'));
  assert.equal((await query('registered', '/api/service-connections')).status, 404);
  const bootstrap = new BootstrapService(
    { findActiveManagementPrincipal: async () => undefined, listDealerApplications: async () => [] },
    new RootAndDigestCredentials('service-root'),
    { settings: {}, voices: [], clientUrl: '', configuredSnCount: 0, promptVariable: '' },
    undefined,
    async (header) => ({
      id: 'admin',
      name: 'test',
      role: header === 'Bearer ams-admin' ? 'superadmin' : 'dealer'
    })
  );
  const app = http.createServer(
    createManagementApp(bootstrap, new LegacyResponseCleaner([]), { serviceConnections: service })
  );
  await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
  stopApp = () =>
    new Promise<void>((r) => {
      app.close(() => r());
      app.closeAllConnections();
    });
  const url = 'http://127.0.0.1:' + (app.address() as net.AddressInfo).port;
  const catalog = url + '/api/service-connections/catalog';
  assert.equal((await fetch(catalog)).status, 401);
  assert.equal((await fetch(catalog, { headers: { Authorization: 'Bearer service-root' } })).status, 403);
  assert.equal((await fetch(catalog, { headers: { Authorization: 'Bearer ams-dealer' } })).status, 403);
  assert.equal(
    (
      await fetch(catalog, {
        headers: { Authorization: 'Bearer ams-admin', Origin: 'https://outside.invalid' }
      })
    ).status,
    403
  );
  assert.deepEqual(await (await fetch(catalog, { headers: { Authorization: 'Bearer ams-admin' } })).json(), {
    environments: ['test'],
    nodes: [{ node_id: 'client', environment: 'test', online: true }],
    assets: { endpoints: [], timeouts: [], bindings: [] },
    current_admin: null,
    profiles: []
  });
  assert.equal((await fetch(url + path, { headers: { Authorization: 'Bearer ams-admin' } })).status, 404);
});
