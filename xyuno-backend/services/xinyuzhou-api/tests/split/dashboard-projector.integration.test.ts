import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import * as fc from 'fast-check';
import type {PoolClient} from 'pg';
import type {Database} from '../../src/data/database.js';
import {DashboardProjector} from '../../src/business/security-audit/dashboard-projector.js';
import {PgDashboardIndexStore} from '../../src/data/security-audit/dashboard-index-store.js';
import {PROJECTOR_VERSION, projectAuditRecord, type DashboardIndexSource} from '../../src/data/security-audit/dashboard-index.js';
import {auditDataset, insertAuditRecords} from './generators/audit-records.js';
import {withCaseDatabase} from './helpers/property.js';

// Task 7.6: projector integration tests (requirements 1.3-1.6) and the rollback case left over from task 7.4.
const sourceColumns = `id,detection_request_id,service_code,bailian_request_id,data_id,provider_account_id,request_time::text,risk_level,labels,suggestion,content,scan_result,raw,account_id,tenant_id,card_id,conversation_id,link_evidence,dashboard_revision::text,reconciled_to`;
const indexColumns = `record_id,revision::text,projector_version,request_time::text,tenant_id,account_id,visible,r4,risk_level,source,manual,work,status_detected,stage,modality,model_id,model_version,policy_ref,policy_version,match_model_id,match_model_version,match_policy_ref,match_policy_version,service_code,risk,technical,dims_present,dims_risk,labels,categories,dim_labels,dim_categories,invalid_scan_result,linked,card_context,conversation,with_content`;
const sampleRows = async (length: number) =>
  (await fc.sample(auditDataset({minLength: length, maxLength: length}), {numRuns: 1, seed: 20261223}))[0].rows;
const queueIds = async (db: Database) => (await db.query<{record_id: string}>(
  'SELECT record_id FROM business_archive.security_audit_dashboard_queue ORDER BY enqueued_at,record_id')).rows.map(row => row.record_id);
const state = async (db: Database) => (await db.query<{projector_version: number; backfill_cursor: string | null}>(
  'SELECT projector_version,backfill_cursor FROM business_archive.security_audit_dashboard_state')).rows[0];
const indexRows = async (db: Database) => (await db.query(`SELECT ${indexColumns} FROM business_archive.security_audit_dashboard_index ORDER BY record_id`)).rows;
const indexCount = async (db: Database) => Number((await db.query<{n: string}>(
  'SELECT count(*) n FROM business_archive.security_audit_dashboard_index')).rows[0].n);
const versionCounts = async (db: Database) => Object.fromEntries((await db.query<{projector_version: number; n: string}>(
  'SELECT projector_version,count(*) n FROM business_archive.security_audit_dashboard_index GROUP BY 1 ORDER BY 1')).rows
  .map(row => [row.projector_version, Number(row.n)]));
const sources = async (db: Database) => (await db.query<DashboardIndexSource>(
  `SELECT ${sourceColumns} FROM business_archive.security_audit_records ORDER BY id`)).rows;
// pg returns timestamps as Date and text[] as arrays; compare through the same SQL text form the store writes.
const expected = async (db: Database) => (await db.query(
  `SELECT ${indexColumns} FROM jsonb_populate_recordset(NULL::business_archive.security_audit_dashboard_index,$1::jsonb) ORDER BY record_id`,
  [JSON.stringify((await sources(db)).map(projectAuditRecord))])).rows;
const projectorFor = (db: Database) => new DashboardProjector(new PgDashboardIndexStore(db));
const markCurrent = (db: Database) => db.query(
  'UPDATE business_archive.security_audit_dashboard_state SET projector_version=$1,backfill_cursor=NULL', [PROJECTOR_VERSION]);
// PROJECTOR_VERSION is a constant, so an older projector is simulated by stamping state and rows with version 0.
const downgrade = async (db: Database, where = 'true') => {
  await db.query('UPDATE business_archive.security_audit_dashboard_state SET projector_version=0,backfill_cursor=NULL');
  await db.query(`UPDATE business_archive.security_audit_dashboard_index SET projector_version=0,labels=ARRAY['stale'] WHERE ${where}`);
};
/** Waits until a backend running a statement that starts with `prefix` is blocked on a lock. */
async function blocked(db: Database, prefix: string) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const found = Number((await db.query<{n: string}>(
      `SELECT count(*) n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE $1`, [prefix + '%'])).rows[0].n);
    if (found) return;
    await delay(25);
  }
  throw new Error('statement never blocked: ' + prefix);
}

test('one trigger projects at most 2,000 records; the rest stay queued for the next trigger', {timeout: 120000}, async () => {
  await withCaseDatabase(async db => {
    await markCurrent(db);
    await insertAuditRecords(db, await sampleRows(2500));
    const queued = await queueIds(db);
    assert.equal(queued.length, 2500);
    const projector = projectorFor(db);
    assert.deepEqual(await projector.tick(), {batches: 2, claimed: 2000, written: 2000});
    // The oldest queue items go first.
    assert.deepEqual(await queueIds(db), queued.slice(2000));
    assert.equal(await indexCount(db), 2000);
    assert.deepEqual(await projector.tick(), {batches: 1, claimed: 500, written: 500});
    assert.deepEqual(await queueIds(db), []);
    assert.equal(await indexCount(db), 2500);
    assert.deepEqual(await versionCounts(db), {[PROJECTOR_VERSION]: 2500});
    assert.deepEqual(await indexRows(db), await expected(db));
    assert.deepEqual(await projector.tick(), {batches: 1, claimed: 0, written: 0});
  });
});

test('a bumped projector version recomputes every stale row', {timeout: 120000}, async () => {
  await withCaseDatabase(async db => {
    await insertAuditRecords(db, await sampleRows(30));
    const projector = projectorFor(db);
    await projector.tick();
    assert.deepEqual(await versionCounts(db), {[PROJECTOR_VERSION]: 30});
    await downgrade(db);
    assert.deepEqual(await versionCounts(db), {0: 30});
    assert.deepEqual(await projector.tick(), {batches: 1, claimed: 30, written: 30});
    assert.deepEqual(await state(db), {projector_version: PROJECTOR_VERSION, backfill_cursor: null});
    assert.deepEqual(await versionCounts(db), {[PROJECTOR_VERSION]: 30});
    assert.deepEqual(await queueIds(db), []);
    // The placeholder labels written by downgrade() are gone: every column was recomputed.
    assert.deepEqual(await indexRows(db), await expected(db));
  });
});

test('a bumped projector version recomputes only the rows stored with an older version', {timeout: 120000}, async () => {
  await withCaseDatabase(async db => {
    await insertAuditRecords(db, await sampleRows(30));
    const projector = projectorFor(db);
    await projector.tick();
    // Ids audit-0, audit-1 and audit-10..19 sort before audit-2: 12 rows carry an older projection.
    await downgrade(db, `record_id<'audit-2'`);
    await db.query(`UPDATE business_archive.security_audit_dashboard_index SET labels=ARRAY['current-marker'] WHERE record_id>='audit-2'`);
    assert.deepEqual(await projector.tick(), {batches: 1, claimed: 12, written: 12});
    const rows = await indexRows(db);
    assert.deepEqual(rows.filter(row => row.record_id < 'audit-2'), (await expected(db)).filter(row => row.record_id < 'audit-2'));
    assert.ok(rows.filter(row => row.record_id >= 'audit-2').every(row => row.labels.length === 1 && row.labels[0] === 'current-marker'));
    assert.deepEqual(await versionCounts(db), {[PROJECTOR_VERSION]: 30});
  });
});

test('a version upgrade over more than 2,000 rows is recomputed across triggers at 2,000 per trigger', {timeout: 120000}, async () => {
  await withCaseDatabase(async db => {
    await insertAuditRecords(db, await sampleRows(2100));
    const projector = projectorFor(db);
    await projector.tick();
    await projector.tick();
    assert.deepEqual(await versionCounts(db), {[PROJECTOR_VERSION]: 2100});
    await downgrade(db);
    assert.deepEqual(await projector.tick(), {batches: 2, claimed: 2000, written: 2000});
    assert.deepEqual(await versionCounts(db), {0: 100, [PROJECTOR_VERSION]: 2000});
    assert.deepEqual(await projector.tick(), {batches: 1, claimed: 100, written: 100});
    assert.deepEqual(await versionCounts(db), {[PROJECTOR_VERSION]: 2100});
    assert.deepEqual(await state(db), {projector_version: PROJECTOR_VERSION, backfill_cursor: null});
    assert.deepEqual(await indexRows(db), await expected(db));
  });
});

test('an update that arrives while the batch is being written waits for the commit and is projected by the next trigger', {timeout: 60000}, async () => {
  await withCaseDatabase(async db => {
    await markCurrent(db);
    await insertAuditRecords(db, (await sampleRows(30)).slice(0, 3));
    const before = (await sources(db)).find(row => row.id === 'audit-0')!;
    // Holding this lock stops the batch's index write after it has already read (and share-locked) the records.
    const gate = await db.pool.connect();
    let tick!: Promise<unknown>, update!: Promise<unknown>;
    try {
      await gate.query('BEGIN');
      await gate.query('LOCK TABLE business_archive.security_audit_dashboard_index IN SHARE ROW EXCLUSIVE MODE');
      tick = projectorFor(db).tick();
      tick.catch(() => undefined);
      await blocked(db, 'INSERT INTO business_archive.security_audit_dashboard_index');
      // The record is share-locked by the batch: this update must wait for it.
      update = db.query(`UPDATE business_archive.security_audit_records SET risk_level='changed-during-projection' WHERE id='audit-0'`);
      update.catch(() => undefined);
      await blocked(db, 'UPDATE business_archive.security_audit_records');
      assert.deepEqual((await sources(db)).find(row => row.id === 'audit-0')!.dashboard_revision, before.dashboard_revision, 'the update must not have been applied yet');
    } finally {
      await gate.query('ROLLBACK');
      gate.release();
    }
    // The batch wrote the revision it read, and nothing was lost.
    assert.deepEqual(await tick, {batches: 1, claimed: 3, written: 3});
    await update;
    const after = (await sources(db)).find(row => row.id === 'audit-0')!;
    assert.equal(after.dashboard_revision, String(Number(before.dashboard_revision) + 1));
    const stale = (await db.query<{revision: string}>(`SELECT revision::text FROM business_archive.security_audit_dashboard_index WHERE record_id='audit-0'`)).rows[0];
    assert.equal(stale.revision, before.dashboard_revision);
    // The update's trigger queued the new revision after the batch dequeued the old one.
    assert.deepEqual(await queueIds(db), ['audit-0']);
    assert.deepEqual(await projectorFor(db).tick(), {batches: 1, claimed: 1, written: 1});
    assert.deepEqual(await queueIds(db), []);
    assert.deepEqual(await indexRows(db), await expected(db));
    assert.equal((await db.query<{revision: string}>(`SELECT revision::text FROM business_archive.security_audit_dashboard_index WHERE record_id='audit-0'`)).rows[0].revision,
      after.dashboard_revision);
  });
});

test('the revision join drops a row whose record changed between the read and the write', {timeout: 60000}, async t => {
  await withCaseDatabase(async db => {
    await markCurrent(db);
    await insertAuditRecords(db, (await sampleRows(30)).slice(0, 3));
    const original = db.transaction.bind(db) as Database['transaction'];
    // The share lock keeps other connections from changing a record mid-batch, so the interleaving is forced inside the batch's own
    // transaction: the record's revision is bumped after the read and before the index INSERT. The write statement is the real one.
    // The dropped record has no index row of its current revision, so its queue item must stay (the dashboard reads depend on it).
    let injected = 0;
    t.mock.method(db, 'transaction', ((fn: (client: PoolClient) => Promise<unknown>, options?: unknown) =>
      (original as (fn: unknown, options?: unknown) => Promise<unknown>)((client: PoolClient) => fn(new Proxy(client, {
        get(target, property) {
          if (property !== 'query') {
            const value = Reflect.get(target, property);
            return typeof value === 'function' ? value.bind(target) : value;
          }
          return async (text: unknown, ...rest: unknown[]) => {
            if (typeof text === 'string' && text.startsWith('INSERT INTO business_archive.security_audit_dashboard_index')) {
              injected++;
              await target.query(`UPDATE business_archive.security_audit_records SET risk_level='changed-after-read' WHERE id='audit-0'`);
            }
            return (target.query as (...args: unknown[]) => Promise<unknown>)(text, ...rest);
          };
        },
      })), options)) as never);
    const run = await projectorFor(db).tick();
    t.mock.restoreAll();
    assert.equal(injected, 1);
    assert.deepEqual(run, {batches: 1, claimed: 3, written: 2});
    const ids = (await indexRows(db)).map(row => row.record_id);
    assert.deepEqual(ids, ['audit-1', 'audit-2']);
    assert.equal((await sources(db)).find(row => row.id === 'audit-0')!.dashboard_revision, '2');
    assert.deepEqual(await queueIds(db), ['audit-0']);
    // The next tick writes its current revision.
    assert.deepEqual(await projectorFor(db).tick(), {batches: 1, claimed: 1, written: 1});
    assert.deepEqual(await queueIds(db), []);
    assert.deepEqual(await indexRows(db), await expected(db));
  });
});

test('a projection error rolls the whole batch back and keeps every queue item', {timeout: 60000}, async t => {
  await withCaseDatabase(async db => {
    await markCurrent(db);
    await insertAuditRecords(db, (await sampleRows(30)).slice(0, 3));
    const queued = await queueIds(db);
    assert.equal(queued.length, 3);
    // raw_object (migration 0043) keeps a non-object raw out of the table, so the failure is injected between the read and the
    // projection: while `failing` is set, the batch's own source read returns audit-1 with a JSON null raw, which makes the real
    // projectAuditRecord throw a TypeError. The statements and the projection function are the production ones.
    let failing = true;
    const original = db.transaction.bind(db) as Database['transaction'];
    t.mock.method(db, 'transaction', ((fn: (client: PoolClient) => Promise<unknown>, options?: unknown) =>
      (original as (fn: unknown, options?: unknown) => Promise<unknown>)((client: PoolClient) => fn(new Proxy(client, {
        get(target, property) {
          if (property !== 'query') {
            const value = Reflect.get(target, property);
            return typeof value === 'function' ? value.bind(target) : value;
          }
          return async (text: unknown, ...rest: unknown[]) => {
            const result = await (target.query as (...args: unknown[]) => Promise<{rows: {id?: string; raw?: unknown}[]}>)(text, ...rest);
            if (failing && typeof text === 'string' && text.includes('FOR SHARE SKIP LOCKED'))
              for (const row of result.rows) if (row.id === 'audit-1') row.raw = null;
            return result;
          };
        },
      })), options)) as never);
    const projector = projectorFor(db);
    await assert.rejects(() => projector.tick(), TypeError);
    assert.equal(await indexCount(db), 0, 'no row of the batch may be written');
    assert.deepEqual(await queueIds(db), queued, 'every queue item stays for the next trigger');
    // The failure repeats until the cause is gone, and nothing is written with default values meanwhile.
    await assert.rejects(() => projector.tick(), TypeError);
    assert.equal(await indexCount(db), 0);
    assert.deepEqual(await queueIds(db), queued);
    failing = false;
    t.mock.restoreAll();
    assert.deepEqual(await projector.tick(), {batches: 1, claimed: 3, written: 3});
    assert.deepEqual(await queueIds(db), []);
    assert.deepEqual(await indexRows(db), await expected(db));
  });
});
