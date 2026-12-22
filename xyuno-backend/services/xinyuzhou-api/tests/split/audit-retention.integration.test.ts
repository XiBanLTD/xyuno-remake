import assert from 'node:assert/strict';
import test from 'node:test';
import type {Database} from '../../src/data/database.js';
import {PgRetentionStore} from '../../src/data/security-audit/retention-store.js';
import {RetentionJob} from '../../src/business/security-audit/retention.js';
import type {AuditRetentionBatch, AuditRetentionCursor, RetentionStore} from '../../src/business/ports/security-audit-retention.js';
import {withCaseDatabase} from './helpers/property.js';
// Retention cleanup (design C11): expired audit rows go in batches, protected rows stay, hourly rollups are untouched.
const NOW = Date.parse('2026-06-01T00:00:00Z');
const OLD = '2026-04-01T10:30:00Z'; // older than 30 days
const NEW = '2026-05-20T10:30:00Z'; // inside 30 days
const A = 'business_archive.';
const job = (db: Database, extra: Partial<ConstructorParameters<typeof RetentionJob>[1]> = {}) => {
  const logs: Record<string, unknown>[] = [];
  const sleeps: number[] = [];
  const instance = new RetentionJob(new PgRetentionStore(db), {settings: async () => ({auditDays: 30, moderationRequestDays: 3}), now: () => NOW,
    sleep: async ms => { sleeps.push(ms); }, log: event => logs.push(event), ...extra});
  return {instance, logs, sleeps};
};
const record = (db: Database, id: string, time: string, reconciledTo: string | null = null) => db.query(
  `INSERT INTO ${A}security_audit_records(id,detection_request_id,service_code,request_time,tenant_id,account_id,raw,reconciled_to)
   VALUES($1,'req-'||$1,'svc',$2,'t1','acc','{"detector_called":true}'::jsonb,$3)`, [id, time, reconciledTo]);
// A reconciled_to link is added after both rows exist, so order of insertion never matters.
const link = (db: Database, id: string, to: string) => db.query(`UPDATE ${A}security_audit_records SET reconciled_to=$2 WHERE id=$1`, [id, to]);
const review = (db: Database, id: string, auditId: string, state: string) => db.query(
  `INSERT INTO ${A}risk_reviews(id,audit_record_id,tenant_id,account_id,direction,state) VALUES($1,$2,'t1','acc','input',$3)`, [id, auditId, state]);
const alert = (db: Database, key: string, reviewId: string, status: string) => db.query(
  `INSERT INTO ${A}moderation_alerts(tenant_id,kind,object_key,level,status,first_at,last_at,risk_review_id)
   VALUES('t1','r4_exposure',$1,'R4',$3,now(),now(),$2)`, [key, reviewId, status]);
const ids = async (db: Database) => (await db.query<{id: string}>(`SELECT id FROM ${A}security_audit_records ORDER BY id`)).rows.map(r => r.id);
const count = async (db: Database, table: string) => Number((await db.query<{n: string}>(`SELECT count(*) n FROM ${A}${table}`)).rows[0].n);
const hourly = async (db: Database) => (await db.query(
  `SELECT hour::text, scope, records, called FROM ${A}moderation_metric_hourly ORDER BY hour, scope::text`)).rows;
const child = (db: Database, id: string) => Promise.all([
  db.query(`INSERT INTO ${A}security_audit_dashboard_projection(record_id,revision,evidence) VALUES($1,1,'{}')`, [id]),
  db.query(`INSERT INTO ${A}late_audit_links(record_id,supplier_account_id) VALUES($1,'sup')`, [id]),
  db.query(`INSERT INTO ${A}security_audit_dashboard_index(record_id,revision,projector_version,request_time,visible,r4,source,manual,work,
      status_detected,match_model_id,match_model_version,match_policy_ref,match_policy_version,service_code,risk,technical,dims_present,dims_risk,
      labels,categories,dim_labels,dim_categories,invalid_scan_result,linked,card_context,conversation,with_content)
    VALUES($1,1,1,now(),true,false,'cloud',false,false,false,'','','','','svc',false,'ok','{}','{}','{}','{}','{}','{}',false,false,false,false,false)`, [id]),
]);
const kids = async (db: Database) => ({
  projection: (await db.query<{record_id: string}>(`SELECT record_id FROM ${A}security_audit_dashboard_projection ORDER BY 1`)).rows.map(r => r.record_id),
  late: (await db.query<{record_id: string}>(`SELECT record_id FROM ${A}late_audit_links ORDER BY 1`)).rows.map(r => r.record_id),
  index: (await db.query<{record_id: string}>(`SELECT record_id FROM ${A}security_audit_dashboard_index ORDER BY 1`)).rows.map(r => r.record_id),
  facts: (await db.query<{id: string}>(`SELECT id FROM ${A}moderation_metric_facts ORDER BY 1`)).rows.map(r => r.id),
});
test('expired moderation requests, bindings and audit records are deleted; recent ones stay; the run is logged', async () => {
  await withCaseDatabase(async db => {
    for (const [id, time] of [['r-old', '2026-05-20T00:00:00Z'], ['r-new', '2026-05-31T00:00:00Z']])
      await db.query(`INSERT INTO ${A}moderation_requests(id,content_digest,created_at) VALUES($1,'d',$2)`, [id, time]);
    for (const [id, time] of [['b-old', '2026-05-20T00:00:00Z'], ['b-new', '2026-05-31T00:00:00Z']])
      await db.query(`INSERT INTO ${A}moderation_request_bindings(tenant_id,account_id,request_id,binding,created_at) VALUES('t','a',$1,'x',$2)`, [id, time]);
    for (const [id, time] of [['a-old1', OLD], ['a-old2', OLD], ['a-new', NEW]]) await record(db, id, time);
    const {instance, logs} = job(db);
    const result = await instance.run();
    assert.deepEqual(result, {moderation_requests: 1, bindings: 1, audit_records: 2, linked_children: 0});
    assert.deepEqual((await db.query<{id: string}>(`SELECT id FROM ${A}moderation_requests`)).rows.map(r => r.id), ['r-new']);
    assert.deepEqual((await db.query<{request_id: string}>(`SELECT request_id FROM ${A}moderation_request_bindings`)).rows.map(r => r.request_id), ['b-new']);
    assert.deepEqual(await ids(db), ['a-new']);
    assert.equal(logs.length, 1);
    assert.deepEqual(Object.keys(logs[0]).sort(), ['audit_days', 'deleted', 'duration_ms', 'event', 'moderation_request_days']);
    assert.equal(logs[0].event, 'audit_retention');
    assert.deepEqual(logs[0].deleted, result);
    assert.equal(logs[0].duration_ms, 0);
  });
});
test('records held by pending reviews, open alerts or recent reconciled_to referencers stay', async () => {
  await withCaseDatabase(async db => {
    for (const id of ['pending', 'confirmed', 'alert-open', 'alert-claimed', 'alert-closed', 'by-recent', 'plain']) await record(db, id, OLD);
    await record(db, 'recent', NEW);
    await link(db, 'recent', 'by-recent');
    await review(db, 'v1', 'pending', 'pending');
    await review(db, 'v2', 'confirmed', 'confirmed');
    await review(db, 'v3', 'alert-open', 'dismissed');
    await review(db, 'v4', 'alert-claimed', 'confirmed');
    await review(db, 'v5', 'alert-closed', 'confirmed');
    await alert(db, 'k3', 'v3', 'open');
    await alert(db, 'k4', 'v4', 'claimed');
    await alert(db, 'k5', 'v5', 'closed');
    const {instance} = job(db);
    const result = await instance.run();
    assert.deepEqual(await ids(db), ['alert-claimed', 'alert-open', 'by-recent', 'pending', 'recent']);
    assert.deepEqual(result, {moderation_requests: 0, bindings: 0, audit_records: 3, linked_children: 0});
    // Reviews are not touched: they have no foreign key to the audit record.
    assert.equal(await count(db, 'risk_reviews'), 5);
  });
});
test('an expired referencer and its expired target are deleted in the same statement', async () => {
  await withCaseDatabase(async db => {
    for (const id of ['target', 'ref1', 'ref2', 'other']) await record(db, id, OLD);
    await link(db, 'ref1', 'target');
    await link(db, 'ref2', 'target');
    const {instance} = job(db);
    // All four are expired and unreferenced by live rows, so one batch deletes them together.
    assert.deepEqual(await instance.run(), {moderation_requests: 0, bindings: 0, audit_records: 4, linked_children: 0});
    assert.deepEqual(await ids(db), []);
  });
});
test('referencers outside the batch are deleted with their target and counted as linked children', async () => {
  await withCaseDatabase(async db => {
    await record(db, 'a-target', '2026-04-01T00:00:00Z');
    await record(db, 'b-ref', '2026-04-02T00:00:00Z');
    await record(db, 'c-other', '2026-04-03T00:00:00Z');
    await link(db, 'b-ref', 'a-target');
    const {instance} = job(db, {batchSize: 1});
    // Batch 1 selects a-target and removes b-ref with it; batch 2 selects c-other; batch 3 finds nothing.
    assert.deepEqual(await instance.run(), {moderation_requests: 0, bindings: 0, audit_records: 2, linked_children: 1});
    assert.deepEqual(await ids(db), []);
  });
});
test('a target stays when its expired referencer is held by a pending review', async () => {
  await withCaseDatabase(async db => {
    await record(db, 'target', OLD);
    await record(db, 'ref', OLD);
    await link(db, 'ref', 'target');
    await review(db, 'v1', 'ref', 'pending');
    const {instance} = job(db);
    assert.deepEqual(await instance.run(), {moderation_requests: 0, bindings: 0, audit_records: 0, linked_children: 0});
    assert.deepEqual(await ids(db), ['ref', 'target']);
    // Once the review is decided both go.
    await db.query(`UPDATE ${A}risk_reviews SET state='dismissed' WHERE id='v1'`);
    await instance.run();
    assert.deepEqual(await ids(db), []);
  });
});
test('deleting audit records removes their facts, projection, dashboard index and late links; kept records keep theirs', async () => {
  await withCaseDatabase(async db => {
    for (const id of ['old1', 'old2']) await record(db, id, OLD);
    await record(db, 'new1', NEW);
    for (const id of ['old1', 'old2', 'new1']) await child(db, id);
    assert.deepEqual((await kids(db)).facts, ['new1', 'old1', 'old2']);
    await job(db).instance.run();
    assert.deepEqual(await kids(db), {projection: ['new1'], late: ['new1'], index: ['new1'], facts: ['new1']});
  });
});
test('hourly rollups are unchanged by retention but still follow other deletes', async () => {
  await withCaseDatabase(async db => {
    for (const id of ['old1', 'old2']) await record(db, id, OLD);
    await record(db, 'new1', NEW);
    const before = await hourly(db);
    assert.equal(before.reduce((sum, row) => sum + Number(row.records), 0), 3);
    await job(db).instance.run();
    assert.deepEqual(await ids(db), ['new1']);
    assert.deepEqual(await hourly(db), before);
    await db.query(`DELETE FROM ${A}security_audit_records WHERE id='new1'`);
    assert.equal((await hourly(db)).reduce((sum, row) => sum + Number(row.records), 0), 2);
  });
});
test('batches of the configured size are separated by one pause each', async () => {
  await withCaseDatabase(async db => {
    for (let i = 0; i < 5; i++) await record(db, 'old' + i, OLD);
    await record(db, 'new1', NEW);
    const store = new PgRetentionStore(db);
    const batches: number[] = [];
    const counting: RetentionStore = {
      deleteModerationRequests: (c, l) => store.deleteModerationRequests(c, l),
      deleteBindings: (c, l) => store.deleteBindings(c, l),
      deleteAuditBatch: async (c, l, a) => { const b = await store.deleteAuditBatch(c, l, a); batches.push(b.records); return b; },
      firstAuditCandidate: (c, a) => store.firstAuditCandidate(c, a),
    };
    const sleeps: number[] = [];
    const counted = new RetentionJob(counting, {settings: async () => ({auditDays: 30, moderationRequestDays: 3}), batchSize: 2, now: () => NOW,
      sleep: async ms => { sleeps.push(ms); }, log: () => {}});
    assert.equal((await counted.run()).audit_records, 5);
    assert.deepEqual(batches, [2, 2, 1]);
    // One request batch, one binding batch and three audit batches: five batches, four pauses of 200 ms.
    assert.deepEqual(sleeps, [200, 200, 200, 200]);
    assert.deepEqual(await ids(db), ['new1']);
  });
});
test('a failed batch rolls back and is logged; the next run skips its first record; a later run retries it', async () => {
  await withCaseDatabase(async db => {
    // a <- b <- c (b reconciled to a, c reconciled to b), all expired. A batch of one picks a, drags b along,
    // and c still points at b, so the foreign key rejects the statement.
    await record(db, 'a', '2026-04-01T00:00:00Z');
    await record(db, 'b', '2026-04-02T00:00:00Z');
    await record(db, 'c', '2026-04-03T00:00:00Z');
    await link(db, 'b', 'a');
    await link(db, 'c', 'b');
    const before = await hourly(db);
    const {instance, logs} = job(db, {batchSize: 1});
    assert.deepEqual(await instance.run(), {moderation_requests: 0, bindings: 0, audit_records: 0, linked_children: 0});
    assert.deepEqual(await ids(db), ['a', 'b', 'c']);
    assert.deepEqual(logs.map(l => l.event), ['audit_retention_batch_failed', 'audit_retention']);
    assert.equal(logs[0].first_id, 'a');
    assert.equal(logs[0].error, '23503');
    assert.deepEqual(await hourly(db), before);
    // Run 2 starts after a: b is picked, c goes with it; a is behind the cursor, which is then dropped.
    assert.deepEqual(await instance.run(), {moderation_requests: 0, bindings: 0, audit_records: 1, linked_children: 1});
    assert.deepEqual(await ids(db), ['a']);
    assert.deepEqual(logs.slice(2).map(l => l.event), ['audit_retention']);
    // Run 3 retries a.
    assert.deepEqual(await instance.run(), {moderation_requests: 0, bindings: 0, audit_records: 1, linked_children: 0});
    assert.deepEqual(await ids(db), []);
  });
});
// Stub store: failure and cursor handling in the business layer without a database.
function stub(script: (after: AuditRetentionCursor | null, call: number) => AuditRetentionBatch | 'fail', first: AuditRetentionCursor | null) {
  const calls: (AuditRetentionCursor | null)[] = [];
  const store: RetentionStore = {
    deleteModerationRequests: async () => 0,
    deleteBindings: async () => 0,
    deleteAuditBatch: async (_c, _l, after) => {
      calls.push(after);
      const outcome = script(after, calls.length);
      if (outcome === 'fail') throw Object.assign(new Error('violates foreign key'), {code: '23503'});
      return outcome;
    },
    firstAuditCandidate: async () => first,
  };
  return {store, calls};
}
const options = {settings: async () => ({auditDays: 30, moderationRequestDays: 3}), batchSize: 2, now: () => NOW, sleep: async () => {}};
test('stub: failure ends the run, logs the first id, and the cursor skips it next run until a run completes', async () => {
  const first = {request_time: '2026-04-01 10:30:00+00', id: 'bad'};
  let failing = true;
  const {store, calls} = stub((after, call) => failing && call === 1 ? 'fail' : {selected: 0, records: 0, linked: 0}, first);
  const logs: Record<string, unknown>[] = [];
  const instance = new RetentionJob(store, {...options, log: e => logs.push(e)});
  await instance.run();
  assert.deepEqual(calls, [null]);
  assert.deepEqual(logs[0], {event: 'audit_retention_batch_failed', first_id: 'bad', error: '23503'});
  assert.equal(logs[1].event, 'audit_retention');
  failing = false;
  await instance.run();
  assert.deepEqual(calls, [null, first]);
  // That run reached the end of the eligible records, so the cursor is dropped.
  await instance.run();
  assert.deepEqual(calls, [null, first, null]);
});
test('stub: no new batch starts once the run time limit has passed', async () => {
  let clock = NOW;
  const {store, calls} = stub(() => ({selected: 2, records: 2, linked: 0}), null);
  const logs: Record<string, unknown>[] = [];
  const instance = new RetentionJob(store, {...options, maxRunMs: 1000, pauseMs: 400, now: () => clock,
    sleep: async ms => { clock += ms; }, log: e => logs.push(e)});
  await instance.run();
  // Every batch is full. The bindings batch pauses to 400 ms, the first audit batch to 800 ms, the second pause reaches 1200 ms.
  assert.equal(calls.length, 1);
  assert.equal(logs.at(-1)!.duration_ms, 1200);
});
test('configuration is validated', async () => {
  const store = stub(() => ({selected: 0, records: 0, linked: 0}), null).store;
  assert.throws(() => new RetentionJob(store, {...options, batchSize: 5001}), /batch size/);
  assert.throws(() => new RetentionJob(store, {...options, batchSize: 0}), /batch size/);
  await assert.rejects(new RetentionJob(store, {...options, settings: async () => ({auditDays: 0, moderationRequestDays: 3})}).run(), /days/);
  await assert.rejects(new RetentionJob(store, {...options, settings: async () => ({auditDays: 30, moderationRequestDays: 1.5})}).run(), /days/);
});
// Task 16.4: the job reads its settings at the start of every run.
test('stub: settings are read once per run; the cutoffs use the values read and the log names them', async () => {
  const cutoffs: Date[] = [];
  const store: RetentionStore = {
    deleteModerationRequests: async c => { cutoffs.push(c); return 0; },
    deleteBindings: async c => { cutoffs.push(c); return 0; },
    deleteAuditBatch: async c => { cutoffs.push(c); return {selected: 0, records: 0, linked: 0}; },
    firstAuditCandidate: async () => null,
  };
  const values = [{auditDays: 30, moderationRequestDays: 3}, {auditDays: 10, moderationRequestDays: 1}];
  let reads = 0;
  const logs: Record<string, unknown>[] = [];
  const instance = new RetentionJob(store, {...options, settings: async () => values[reads++], log: e => logs.push(e)});
  await instance.run();
  assert.equal(reads, 1);
  assert.deepEqual(cutoffs.map(c => (NOW - c.getTime()) / 86400000), [3, 3, 30]);
  await instance.run();
  assert.equal(reads, 2);
  assert.deepEqual(cutoffs.slice(3).map(c => (NOW - c.getTime()) / 86400000), [1, 1, 10]);
  assert.deepEqual(logs.map(l => [l.audit_days, l.moderation_request_days]), [[30, 3], [10, 1]]);
});
test('stub: a failed settings read ends the run without deleting or logging a run', async () => {
  const {store, calls} = stub(() => ({selected: 0, records: 0, linked: 0}), null);
  const logs: Record<string, unknown>[] = [];
  const instance = new RetentionJob(store, {...options, settings: async () => { throw new Error('settings unavailable'); }, log: e => logs.push(e)});
  await assert.rejects(instance.run(), /settings unavailable/);
  assert.deepEqual(calls, []);
  assert.deepEqual(logs, []);
});
test('stub: the failed-batch cursor is dropped when the audit retention days differ from the previous run', async () => {
  const first = {request_time: '2026-04-01 10:30:00+00', id: 'bad'};
  let failing = true, days = 30;
  const {store, calls} = stub((_after, call) => failing && call === 1 ? 'fail' : {selected: 0, records: 0, linked: 0}, first);
  const instance = new RetentionJob(store, {...options, settings: async () => ({auditDays: days, moderationRequestDays: 3}), log: () => {}});
  await instance.run();
  failing = false;
  days = 60;
  await instance.run();
  assert.deepEqual(calls, [null, null], 'a different cutoff starts from the beginning');
  // Only the audit days matter: a change of the moderation request days alone keeps the cursor.
  let requestDays = 3;
  calls.length = 0;
  failing = true;
  const third = new RetentionJob(store, {...options, settings: async () => ({auditDays: 30, moderationRequestDays: requestDays}), log: () => {}});
  await third.run();
  failing = false;
  requestDays = 5;
  await third.run();
  assert.deepEqual(calls, [null, first]);
});
