import assert from 'node:assert/strict';
import test from 'node:test';
import type {Database} from '../../src/data/database.js';
import {auditRecordTables, insertAuditRecords, type AuditRecordRow} from './generators/audit-records.js';
import {dashboardTables, markProjectorCurrent, projectAll} from './helpers/dashboard-projection.js';
import {truncate, withCaseDatabase} from './helpers/property.js';
// Migration 0048: dashboard_revision also covers link_evidence (PG9 design, U2). A change of link_evidence changes the revision, queues the record and,
// once projected, leaves a change-log row for its hour; every condition of 0039 stays, and a rewrite of the same value changes nothing.
const hour = '2026-03-01T10:00:00Z';
const row = (id: string, fields: Partial<AuditRecordRow> = {}): AuditRecordRow => ({
  id, detection_request_id: 'det-' + id, service_code: 'svc', bailian_request_id: null, data_id: null, provider_account_id: null, request_time: '2026-03-01T10:20:00Z',
  risk_level: 'R1', labels: 'x', suggestion: 'block', content: 'c', scan_result: '{}', raw: {source: 'realtime_guardrail'}, account_id: 'a', tenant_id: 't', card_id: 'k',
  conversation_id: 'conv', link_evidence: {direction: 'input', message_id: 'm1'}, reconciled_to: null, ...fields,
});
const revision = async (db: Database, id: string) => Number((await db.query<{r: string}>('SELECT dashboard_revision r FROM business_archive.security_audit_records WHERE id=$1', [id])).rows[0].r);
const queued = async (db: Database) => (await db.query<{record_id: string}>('SELECT record_id FROM business_archive.security_audit_dashboard_queue ORDER BY record_id')).rows.map(r => r.record_id);
const dirtyHours = async (db: Database) => (await db.query<{h: string}>(
  `SELECT to_char(hour AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') h FROM business_archive.security_audit_dashboard_rollup_dirty ORDER BY id`)).rows.map(r => r.h);
async function fresh(db: Database, ...rows: AuditRecordRow[]) {
  await truncate(db, [...dashboardTables, ...auditRecordTables, 'security_audit_dashboard_rollup_dirty']);
  await insertAuditRecords(db, rows);
  await db.query('DELETE FROM business_archive.security_audit_dashboard_queue');
}
test('migration 0048 is registered and the function keeps the conditions of 0039 and adds link_evidence', async () => {
  await withCaseDatabase(async db => {
    assert.equal((await db.query('SELECT 1 FROM business_archive.migrations WHERE version=48')).rowCount, 1);
    const {rows: [{def}]} = await db.query<{def: string}>(`SELECT pg_get_functiondef('business_archive.bump_audit_dashboard_revision()'::regprocedure) def`);
    for (const column of ['raw', 'labels', 'scan_result', 'risk_level', 'reconciled_to', 'tenant_id', 'account_id', 'card_id', 'conversation_id', 'content', 'link_evidence'])
      assert.match(def, new RegExp(`NEW\\.${column} IS DISTINCT FROM OLD\\.${column}`), column);
    assert.equal((await db.query(`SELECT 1 FROM pg_trigger WHERE tgname='bump_audit_dashboard_revision' AND tgrelid='business_archive.security_audit_records'::regclass`)).rowCount, 1);
  });
});
test('a change of link_evidence raises the revision and queues the record, a rewrite of the same value does not', async () => {
  await withCaseDatabase(async db => {
    await fresh(db, row('a'), row('nolink', {link_evidence: null}));
    const update = (id: string, value: unknown) => db.query('UPDATE business_archive.security_audit_records SET link_evidence=$2::jsonb WHERE id=$1', [id, value === null ? null : JSON.stringify(value)]);
    // The value changes: a key, the value of a key, a key added, the value removed.
    for (const [index, value] of [{direction: 'input', message_id: 'm2'}, {direction: 'output', message_id: 'm2'}, {direction: 'output', message_id: 'm2', case_id: 'c1'}, null].entries()) {
      const before = await revision(db, 'a');
      await db.query('DELETE FROM business_archive.security_audit_dashboard_queue');
      await update('a', value);
      assert.equal(await revision(db, 'a'), before + 1, 'change ' + index);
      assert.deepEqual(await queued(db), ['a'], 'queued by change ' + index);
    }
    // A value appears where there was none.
    const before = await revision(db, 'nolink');
    await db.query('DELETE FROM business_archive.security_audit_dashboard_queue');
    await update('nolink', {direction: 'input'});
    assert.equal(await revision(db, 'nolink'), before + 1);
    assert.deepEqual(await queued(db), ['nolink']);
    // The same document written again, with its keys in another order: jsonb compares equal, nothing changes.
    await db.query('DELETE FROM business_archive.security_audit_dashboard_queue');
    await db.query(`UPDATE business_archive.security_audit_records SET link_evidence='{"direction":"input"}'::jsonb WHERE id='nolink'`);
    await db.query(`UPDATE business_archive.security_audit_records SET link_evidence='{"message_id":"m1","direction":"input"}'::jsonb WHERE id='a'`);
    const first = await revision(db, 'a');
    await db.query('DELETE FROM business_archive.security_audit_dashboard_queue');
    await db.query(`UPDATE business_archive.security_audit_records SET link_evidence='{"direction":"input","message_id":"m1"}'::jsonb WHERE id='a'`);
    assert.equal(await revision(db, 'a'), first);
    assert.deepEqual(await queued(db), []);
  });
});
test('every other input of the projection still raises the revision, and a column nobody reads does not', async () => {
  await withCaseDatabase(async db => {
    await fresh(db, row('a'), row('target'));
    const changes: [string, string, unknown][] = [
      ['raw', 'raw=$2::jsonb', JSON.stringify({source: 'other'})], ['labels', 'labels=$2', 'y'], ['scan_result', 'scan_result=$2', '{"a":1}'], ['risk_level', 'risk_level=$2', 'R2'],
      ['reconciled_to', 'reconciled_to=$2', 'target'], ['tenant_id', 'tenant_id=$2', 't2'], ['account_id', 'account_id=$2', 'a2'], ['card_id', 'card_id=$2', 'k2'],
      ['conversation_id', 'conversation_id=$2', 'conv2'], ['content', 'content=$2', 'c2'],
    ];
    for (const [column, set, value] of changes) {
      const before = await revision(db, 'a');
      await db.query('DELETE FROM business_archive.security_audit_dashboard_queue');
      await db.query(`UPDATE business_archive.security_audit_records SET ${set} WHERE id=$1`, ['a', value]);
      assert.equal(await revision(db, 'a'), before + 1, column);
      assert.deepEqual(await queued(db), ['a'], column);
    }
    const before = await revision(db, 'a');
    await db.query('DELETE FROM business_archive.security_audit_dashboard_queue');
    await db.query(`UPDATE business_archive.security_audit_records SET suggestion='pass',last_synced_at=now() WHERE id='a'`);
    assert.equal(await revision(db, 'a'), before);
    assert.deepEqual(await queued(db), []);
  });
});
test('a link_evidence change that reaches the index leaves a change-log row for the hour of the record', async () => {
  await withCaseDatabase(async db => {
    await fresh(db, row('a'), row('b', {request_time: '2026-03-01T11:20:00Z'}));
    await markProjectorCurrent(db);
    // The helper emptied the queue after the inserts: queue both records again and project them, which marks both hours.
    await db.query(`INSERT INTO business_archive.security_audit_dashboard_queue(record_id) VALUES('a'),('b')`);
    await projectAll(db);
    assert.deepEqual((await dirtyHours(db)).sort(), [hour, '2026-03-01T11:00:00Z']);
    await db.query('DELETE FROM business_archive.security_audit_dashboard_rollup_dirty');
    await db.query(`UPDATE business_archive.security_audit_records SET link_evidence='{"direction":"output"}'::jsonb WHERE id='a'`);
    // The change-log is written by the index: nothing until the record is projected again.
    assert.deepEqual(await dirtyHours(db), []);
    assert.deepEqual(await queued(db), ['a']);
    await projectAll(db);
    const marked = await dirtyHours(db);
    assert.ok(marked.length >= 1 && marked.every(h => h === hour), 'only the hour of the record: ' + JSON.stringify(marked));
    const projected = (await db.query<{revision: string}>(`SELECT revision FROM business_archive.security_audit_dashboard_index WHERE record_id='a'`)).rows[0];
    assert.equal(Number(projected.revision), await revision(db, 'a'));
  });
});
