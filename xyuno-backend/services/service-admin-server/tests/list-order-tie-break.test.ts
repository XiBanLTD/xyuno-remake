import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { temporaryPostgres } from './helpers/postgres.js';
import { voicesSchema } from './helpers/voices-schema.js';
import { PgConnections } from '../src/data/service-connections.js';
import { PgAuthRepository } from '../src/data/admin-auth.js';
import { PgVoicesRepository } from '../src/data/voices-repository.js';
import { ConnectionClients } from '../src/business/connection-clients.js';
import { ConnectionOnboarding } from '../src/business/connection-onboarding.js';
import { ServiceConnections } from '../src/business/service-connections.js';
import { validateCatalog } from '../src/business/connection-profiles.js';
import type { ConnectionOnboardingAdapter } from '../src/ports/connection-onboarding.js';
import type { Principal } from '../src/ports/bootstrap.js';

// PG7: the lists of service-connection assets (the clients and assets pages), admin sessions and voice deletions are ordered by created_at DESC, and rows that
// share a created_at come out by id DESC, so the order does not depend on where PostgreSQL happens to keep the rows. The old Python control plane orders its
// voice deletions by created_at DESC alone; the other three lists have no Python counterpart. Each test makes every row share one created_at, writes the rows
// in ascending id order (the order a sort that ignores the tie would leave them in), and checks the order, that it survives an UPDATE of a row (which
// moves the row to the end of the table) and, where the list is paged, that the pages neither repeat nor skip a row.

const tied = '2026-01-01T00:00:00.000Z';
const uuids = (count: number) => Array.from({ length: count }, () => randomUUID()).sort();
const descending = (ids: string[]) => [...ids].sort().reverse();

test('service-connection assets: rows with one created_at come out by id DESC, before and after a row is rewritten', async (t) => {
  const postgres = temporaryPostgres(), pool = new pg.Pool(postgres.config);
  t.after(async () => { await pool.end(); postgres.close(); });
  await pool.query("CREATE SCHEMA platform;CREATE TABLE platform.accounts(id text,role text,disabled integer);INSERT INTO platform.accounts VALUES('op','superadmin',0)");
  for (const file of ['006-service-connections.sql', '007-service-connection-assets.sql', '008-service-connection-agent-identity.sql', '009-service-connection-authorizations.sql'])
    await pool.query(readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8'));
  const repository = new PgConnections(pool);
  const clients = uuids(12), certificates = uuids(5);
  const asset = (id: string, kind: 'client' | 'certificate') => ({ id, kind, environment: 'default', node_id: 'n-' + id.slice(0, 4), actor: 'op', created_at: tied, state: { revision: 0 } as never });
  for (const id of clients) await repository.transaction(tx => tx.saveAsset(asset(id, 'client')));
  for (const id of certificates) await repository.transaction(tx => tx.saveAsset(asset(id, 'certificate')));
  const read = (kind?: 'client' | 'certificate') => repository.transaction(tx => tx.assets(kind)).then(rows => rows.map(row => row.id));
  assert.deepEqual(await read('client'), descending(clients));
  assert.deepEqual(await read('certificate'), descending(certificates));
  assert.deepEqual(await read(), descending([...clients, ...certificates]));
  // A newer row goes first whatever its id, and ties keep the id order behind it.
  const newest = '00000000-0000-4000-8000-000000000000';
  await repository.transaction(tx => tx.saveAsset({ ...asset(newest, 'client'), created_at: '2026-01-02T00:00:00.000Z' }));
  assert.deepEqual(await read('client'), [newest, ...descending(clients)]);
  // Rewriting the state of the smallest and the largest id moves their tuples; the order stays.
  for (const id of [clients[0]!, clients.at(-1)!]) await repository.transaction(tx => tx.saveAsset({ ...asset(id, 'client'), state: { revision: 1 } as never }));
  assert.deepEqual(await read('client'), [newest, ...descending(clients)]);
  assert.deepEqual(await read('client'), await read('client'));
});

test('clients list: pages of rows with one created_at do not repeat or skip a client and follow id DESC', async (t) => {
  const postgres = temporaryPostgres(), pool = new pg.Pool(postgres.config);
  t.after(async () => { await pool.end(); postgres.close(); });
  await pool.query("CREATE SCHEMA platform;CREATE TABLE platform.accounts(id text,role text,disabled integer);INSERT INTO platform.accounts VALUES('op','superadmin',0)");
  for (const file of ['006-service-connections.sql', '007-service-connection-assets.sql', '008-service-connection-agent-identity.sql', '009-service-connection-authorizations.sql'])
    await pool.query(readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8'));
  const repository = new PgConnections(pool);
  const adapter = (character: string): ConnectionOnboardingAdapter => ({
    capabilities: () => ({ diagnostics: true, certificate_issuing: true, certificate_import: true, allow_loopback: false }), validateTarget: v => v,
    diagnose: async () => { throw Error('unexpected diagnostic'); },
    certificate: async () => ({ certificate_pem: 'PUBLIC', chain_pem: 'CHAIN', ca_pem: 'CA', certificate_ref: 'certificate-' + character, trust_ref: 'trust-' + character,
      public_key_fingerprint: character.repeat(64), certificate: { issuer: 'test', serial: character, fingerprint256: character.repeat(64),
      not_before: '2026-01-01T00:00:00Z', not_after: '2028-01-01T00:00:00Z', revoked: false } }),
  });
  const service = new ServiceConnections(validateCatalog({ nodes: [], profiles: [] }), repository, { environment: 'remake50' });
  const clients = new ConnectionClients(repository, service, new ConnectionOnboarding(repository, adapter('a')), new ConnectionOnboarding(repository, adapter('b')), 'remake50', 'formal-ref');
  const ids: string[] = [];
  for (let n = 0; n < 11; n++) ids.push(((await clients.write('op', [], { address: '192.0.2.' + (10 + n) }, randomUUID())) as { id: string }).id);
  await pool.query("UPDATE platform.service_connection_assets SET created_at=$1 WHERE kind='client'", [tied]);
  const expected = descending(ids);
  type Page = { items: { id: string }[]; total: number };
  const pages = async (size: number) => {
    const seen: string[] = [];
    for (let page = 1; page <= Math.ceil(ids.length / size) + 1; page++) seen.push(...((await clients.read('op', [], new URLSearchParams(`page=${page}&page_size=${size}`), undefined)) as Page).items.map(item => item.id));
    return seen;
  };
  for (const size of [1, 2, 3, 4, 20]) assert.deepEqual(await pages(size), expected, 'page_size ' + size);
  // A client rewritten between two page reads does not move to another page.
  const first = ((await clients.read('op', [], new URLSearchParams('page=1&page_size=4'), undefined)) as Page).items.map(item => item.id);
  await pool.query("UPDATE platform.service_connection_assets SET state=state || '{\"description\":\"changed\"}'::jsonb WHERE id=$1", [expected[0]]);
  await pool.query("UPDATE platform.service_connection_assets SET state=state || '{\"description\":\"changed\"}'::jsonb WHERE id=$1", [expected[5]]);
  const second = ((await clients.read('op', [], new URLSearchParams('page=2&page_size=4'), undefined)) as Page).items.map(item => item.id);
  assert.deepEqual([...first, ...second], expected.slice(0, 8));
});

test('admin sessions: sessions with one created_at come out by id DESC and a limit of 100 keeps the same rows', async (t) => {
  const postgres = temporaryPostgres(), pool = new pg.Pool(postgres.config);
  t.after(async () => { await pool.end(); postgres.close(); });
  await pool.query("CREATE SCHEMA platform;CREATE TABLE platform.accounts(id text primary key,name text,role text,disabled integer NOT NULL DEFAULT 0);INSERT INTO platform.accounts(id,name,role) VALUES('dealer','d','dealer'),('other','o','dealer')");
  await pool.query(readFileSync(new URL('../migrations/001-admin-auth.sql', import.meta.url), 'utf8'));
  const repository = new PgAuthRepository(pool);
  const insert = (id: string, account: string, createdAt: string) => pool.query(
    "INSERT INTO platform.admin_sessions(id,digest,account_id,login_method,root_source,created_at,expires_at) VALUES($1,$2,$3,'password',false,$4,now()+interval '1 day')", [id, 'digest-' + id, account, createdAt]);
  // 105 ties plus one newer and one older session, in ascending id order, and a session of another account that must not appear.
  const ids = uuids(105);
  for (const id of ids) await insert(id, 'dealer', tied);
  const newer = 'ffffffff-ffff-4fff-8fff-ffffffffffff', older = 'ffffffff-ffff-4fff-8fff-fffffffffffe';
  await insert(newer, 'dealer', '2026-01-02T00:00:00.000Z');
  await insert(older, 'dealer', '2025-12-31T00:00:00.000Z');
  await insert(randomUUID(), 'other', tied);
  const read = async () => (await repository.sessions('dealer')).map(row => row.id);
  const expected = [newer, ...descending(ids).slice(0, 99)];
  assert.deepEqual(await read(), expected);
  // Revoking sessions rewrites their rows; the order and the 100 rows that are kept do not change.
  await pool.query('UPDATE platform.admin_sessions SET revoked_at=now() WHERE id=ANY($1)', [[ids[0], ids[50], ids.at(-1)]]);
  assert.deepEqual(await read(), expected);
  assert.deepEqual(await read(), await read());
});

test('voice deletions: rows with one created_at come out by id DESC, the first 50 are the same after any rewrite, and each owner sees only its own', async (t) => {
  const postgres = temporaryPostgres(), pool = new pg.Pool(postgres.config);
  t.after(async () => { await pool.end(); postgres.close(); });
  await pool.query(voicesSchema);
  const repository = new PgVoicesRepository(pool);
  const superadmin = { id: 'root', name: 'root', role: 'superadmin' } as Principal, dealer = { id: 'dealer', name: 'dealer', role: 'dealer' } as Principal;
  await pool.query("INSERT INTO platform.voice_registrations(id,creator_id,name,model,fingerprint,state) VALUES('r','dealer','n','m','f','completed')");
  const ids = Array.from({ length: 60 }, (_, n) => 'vd-' + String(n).padStart(3, '0'));
  // Ascending ids; the dealer owns the even ones and root the odd ones. One older row is the last in every list.
  for (const [n, id] of ids.entries())
    await pool.query("INSERT INTO platform.voice_deletions(id,creator_id,registration_id,voice_code,state,created_at) VALUES($1,$2,'r','vc','completed','2026-01-01T00:00:00Z')", [id, n % 2 ? 'root' : 'dealer']);
  await pool.query("INSERT INTO platform.voice_deletions(id,creator_id,registration_id,voice_code,state,created_at) VALUES('vd-old','dealer','r','vc','completed','2025-01-01T00:00:00Z')");
  const read = (actor: Principal) => repository.transaction(session => session.deletions(actor)).then(rows => rows.map(row => String(row.id)));
  const everyone = descending(ids).slice(0, 50), mine = descending(ids.filter((_, n) => n % 2 === 0));
  assert.deepEqual(await read(superadmin), everyone);
  assert.deepEqual(await read(dealer), [...mine, 'vd-old']);
  // The operation flow rewrites deletion rows (running -> completed/uncertain): the lowest id and a middle one move, the first 50 stay.
  await repository.transaction(session => session.updateDeletion('vd-000', { state: 'uncertain', message: 'x' }));
  await repository.transaction(session => session.updateDeletion('vd-031', { state: 'failed', message: 'y' }));
  assert.deepEqual(await read(superadmin), everyone);
  assert.deepEqual(await read(dealer), [...mine, 'vd-old']);
  assert.deepEqual(await read(superadmin), await read(superadmin));
});
