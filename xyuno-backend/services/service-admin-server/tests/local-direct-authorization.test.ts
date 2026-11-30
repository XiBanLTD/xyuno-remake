import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, mkdir, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { LocalDirectAuthorizationSync } from '../src/infrastructure/local-direct-authorization.js';
import { ConnectionAuthorizations } from '../src/business/connection-authorizations.js';
import type { ConnectionRepository, ConnectionTransaction, SavedAuthorization } from '../src/ports/service-connections.js';

function database() {
  let rows: SavedAuthorization[] = [];
  let tail = Promise.resolve();
  const db = {
    async transaction<T>(fn: (tx: ConnectionTransaction) => Promise<T>) {
      const previous = tail;
      let release!: () => void;
      tail = new Promise<void>(resolve => { release = resolve; });
      await previous;
      try {
        return await fn({
          authorizations: async (environment: string) => structuredClone(rows.filter(row => row.environment === environment)),
          environment: async () => [],
          saveAuthorization: async (environment: string, direction: SavedAuthorization['direction'], apis: string[], revision: number, actor: string) => {
            const old = rows.find(row => row.environment === environment && row.direction === direction);
            if ((old?.revision ?? 0) !== revision) return undefined;
            const saved = { environment, direction, apis, revision: revision + 1, updated_by: actor, updated_at: new Date().toISOString() };
            rows = [...rows.filter(row => row !== old), saved];
            return saved;
          }
        } as unknown as ConnectionTransaction);
      } finally { release(); }
    }
  } as ConnectionRepository;
  return db;
}

test('local projection uses committed database choices, keeps missing defaults, and serializes both directions', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'local-direct-sync-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'authorization.json');
  const db = database(), projection = new LocalDirectAuthorizationSync(db, file);
  const service = new ConnectionAuthorizations(db, 'default', projection);
  await projection.sync('default');
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {});
  await Promise.all([
    service.save('actor', 'business-to-client', { revision: 0, apis: ['b2c.announcements.list'] }),
    service.save('actor', 'client-to-business', { revision: 0, apis: [] })
  ]);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {
    'business-to-client': { allowed: ['b2c.announcements.list'], revision: 1 },
    'client-to-business': { allowed: [], revision: 1 }
  });
  await assert.rejects(service.save('actor', 'business-to-client', { revision: 0, apis: [] }), /其他管理员/);
  const before = await stat(file);
  assert.equal((await service.read()).local_direct_sync_status, 'synced');
  const after = await stat(file);
  assert.equal(after.ino, before.ino, 'unchanged snapshots are not replaced');
  assert.equal(after.mtimeMs, before.mtimeMs);
  assert.equal((await service.read()).directions['business-to-client'].state, 'pending', 'local projection does not claim node activation');
  assert.deepEqual(await readdir(dir), ['authorization.json']);
  // A new projector reconstructs exactly the latest committed state after restart.
  await rm(file); await new LocalDirectAuthorizationSync(db, file).sync('default');
  assert.equal(JSON.parse(await readFile(file, 'utf8'))['business-to-client'].revision, 1);
  const other = new ConnectionAuthorizations(db, 'other');
  await other.save('actor', 'business-to-client', { revision: 0, apis: [] });
  await projection.sync('default');
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8'))['business-to-client'].allowed, ['b2c.announcements.list']);
});

test('write failure preserves saved revisions, reports failure, and GET recovers without resubmitting', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'local-direct-failure-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'blocked'); await mkdir(file);
  const db = database(), projection = new LocalDirectAuthorizationSync(db, file);
  const service = new ConnectionAuthorizations(db, 'default', projection);
  await assert.rejects(service.save('actor', 'business-to-client', { revision: 0, apis: [] }), /数据库中已保存/);
  const failed = await service.read();
  assert.equal(failed.local_direct_sync_status, 'failed');
  assert.equal(failed.directions['business-to-client'].revision, 1);
  assert.deepEqual(await readdir(dir), ['blocked'], 'failed atomic writes clean up temporary files');
  await rm(file, { recursive: true });
  assert.equal((await service.read()).local_direct_sync_status, 'synced');
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { 'business-to-client': { allowed: [], revision: 1 } });
});

test('normal node authorization has no local flags or file effects', async () => {
  const state = await new ConnectionAuthorizations(database()).read();
  assert.equal('local_direct_sync' in state, false);
  assert.equal(state.directions['business-to-client'].state, 'default');
});


test('GET reports the exact projected revision when a concurrent save commits before its connection read', async () => {
  const db = database();
  const normal = new ConnectionAuthorizations(db);
  await normal.save('actor', 'business-to-client', { revision: 0, apis: [] });
  const service = new ConnectionAuthorizations(db, 'default', {
    async sync(environment) {
      const projected = await db.transaction(tx => tx.authorizations(environment));
      await normal.save('other', 'business-to-client', { revision: 1, apis: ['b2c.announcements.list'] });
      return projected;
    }
  });
  const state = await service.read();
  assert.equal(state.local_direct_sync_status, 'synced');
  assert.equal(state.directions['business-to-client'].revision, 1);
  assert.deepEqual(state.directions['business-to-client'].allowed, []);
  assert.equal((await normal.read()).directions['business-to-client'].revision, 2);
});
