import assert from 'node:assert/strict';
import test from 'node:test';
import type {Database} from '../../src/data/database.js';
import {PgRetentionStore} from '../../src/data/security-audit/retention-store.js';
import {RetentionJob} from '../../src/business/security-audit/retention.js';
import type {AuditRetentionBatch, RetentionStore} from '../../src/business/ports/security-audit-retention.js';
import {withCaseDatabase} from './helpers/property.js';

// Task 10.6, example tests for the retention job (design C11, requirements 7.5, 7.8, 7.9, 7.10).
// Complements audit-retention.integration.test.ts (batch 2/2/1 and four pauses, cursor, 10 minute stub, hourly rollups),
// metric-rollup-retention.test.ts (session variable), config.test.mjs (AUDIT_RETENTION_DAYS and MODERATION_REQUEST_RETENTION_DAYS validation).
// What is added here: default batch, pause and run limit; the dedup and binding tables on their own; each log field; logging when a run throws.
const NOW = Date.parse('2026-06-01T00:00:00Z');
const A = 'business_archive.';
const DEFAULT_BATCH = 5000;
const DEFAULT_PAUSE_MS = 200;
const DEFAULT_MAX_RUN_MS = 10 * 60 * 1000;
const fixed = (auditDays: number, moderationRequestDays: number) => ({settings: async () => ({auditDays, moderationRequestDays})});
const base = fixed(30, 3);
const empty: AuditRetentionBatch = {selected: 0, records: 0, linked: 0};

type Step = string;
/** A stub store that records every call (with its limit) in one timeline shared with the sleeps, and advances an injected clock per call. */
function scripted(script: {
  requests?: number[]; bindings?: number[]; audit?: AuditRetentionBatch[]; callMs?: number;
  throwOn?: 'requests' | 'bindings' | 'candidate'; failAuditAfter?: number; clockAfterRequests?: number;
}) {
  const clock = {now: NOW};
  const timeline: Step[] = [];
  const limits: Record<'requests' | 'bindings' | 'audit', number[]> = {requests: [], bindings: [], audit: []};
  const queue = {requests: [...(script.requests ?? [])], bindings: [...(script.bindings ?? [])], audit: [...(script.audit ?? [])]};
  let auditCalls = 0;
  const logs: Record<string, unknown>[] = [];
  const fail = (what: string) => Object.assign(new Error('boom ' + what), {code: 'XX000'});
  const store: RetentionStore = {
    deleteModerationRequests: async (_cutoff, limit) => {
      timeline.push('requests'); limits.requests.push(limit); clock.now += script.callMs ?? 0;
      if (script.throwOn === 'requests') throw fail('requests');
      if (script.clockAfterRequests !== undefined) clock.now = NOW + script.clockAfterRequests;
      return queue.requests.shift() ?? 0;
    },
    deleteBindings: async (_cutoff, limit) => {
      timeline.push('bindings'); limits.bindings.push(limit); clock.now += script.callMs ?? 0;
      if (script.throwOn === 'bindings') throw fail('bindings');
      return queue.bindings.shift() ?? 0;
    },
    deleteAuditBatch: async (_cutoff, limit) => {
      timeline.push('audit'); limits.audit.push(limit); clock.now += script.callMs ?? 0;
      if (script.failAuditAfter !== undefined && auditCalls++ >= script.failAuditAfter) throw fail('audit');
      return queue.audit.shift() ?? empty;
    },
    firstAuditCandidate: async () => {
      if (script.throwOn === 'candidate') throw fail('candidate');
      return {request_time: '2026-04-01 10:30:00+00', id: 'first'};
    },
  };
  const sleeps: number[] = [];
  const options = {...base, now: () => clock.now, sleep: async (ms: number) => { sleeps.push(ms); timeline.push('sleep'); clock.now += ms; },
    log: (event: Record<string, unknown>) => logs.push(event)};
  return {store, clock, timeline, limits, sleeps, logs, options};
}

// ---- Defaults: 5,000 rows per batch, 200 ms pause, 10 minute run limit (requirement 7.5) ----

test('without options the job uses batches of 5000, a 200 ms pause between batches and passes the limit to every store call', async () => {
  const s = scripted({requests: [5000, 1], bindings: [5000, 0], audit: [{selected: 5000, records: 5000, linked: 0}, {selected: 1, records: 1, linked: 0}]});
  const job = new RetentionJob(s.store, s.options);
  assert.deepEqual(await job.run(), {moderation_requests: 5001, bindings: 5000, audit_records: 5001, linked_children: 0});
  assert.deepEqual(s.limits, {requests: [DEFAULT_BATCH, DEFAULT_BATCH], bindings: [DEFAULT_BATCH, DEFAULT_BATCH], audit: [DEFAULT_BATCH, DEFAULT_BATCH]});
  // A full batch is followed by another call, so exactly 5000 rows cost one extra (empty) batch; 6 batches, 5 pauses.
  assert.deepEqual(s.sleeps, Array(5).fill(DEFAULT_PAUSE_MS));
  assert.deepEqual(s.timeline, ['requests', 'sleep', 'requests', 'sleep', 'bindings', 'sleep', 'bindings', 'sleep', 'audit', 'sleep', 'audit']);
});

test('the default 10 minute run limit is checked before and after each pause, to the millisecond', async () => {
  const run = async (elapsedAfterFirstBatch: number) => {
    const s = scripted({requests: [0], clockAfterRequests: elapsedAfterFirstBatch});
    await new RetentionJob(s.store, s.options).run();
    return s;
  };
  // 1 ms before the pause would cross the limit: pause 200 ms ends at 599,999 ms, the bindings batch still starts.
  const inside = await run(DEFAULT_MAX_RUN_MS - DEFAULT_PAUSE_MS - 1);
  assert.deepEqual(inside.timeline.slice(0, 3), ['requests', 'sleep', 'bindings']);
  // The pause ends exactly at 600,000 ms: no further batch starts.
  const pauseReachesLimit = await run(DEFAULT_MAX_RUN_MS - DEFAULT_PAUSE_MS);
  assert.deepEqual(pauseReachesLimit.timeline, ['requests', 'sleep']);
  assert.equal(pauseReachesLimit.logs[0].duration_ms, DEFAULT_MAX_RUN_MS);
  // Already at the limit when the first batch ends: not even a pause.
  const atLimit = await run(DEFAULT_MAX_RUN_MS);
  assert.deepEqual(atLimit.timeline, ['requests']);
  assert.equal(atLimit.logs[0].duration_ms, DEFAULT_MAX_RUN_MS);
});

test('with the default batch size 5001 expired rows of each table take two batches: 5000, then 1', async () => {
  await withCaseDatabase(async db => {
    const old = '2026-05-01T00:00:00Z';
    await db.query(`INSERT INTO ${A}moderation_requests(id,content_digest,created_at)
      SELECT 'r' || i, 'd', $1::timestamptz FROM generate_series(1, 5001) i`, [old]);
    await db.query(`INSERT INTO ${A}moderation_request_bindings(tenant_id,account_id,request_id,binding,created_at)
      SELECT 't', 'a', 'b' || i, 'x', $1::timestamptz FROM generate_series(1, 5001) i`, [old]);
    await db.query(`INSERT INTO ${A}security_audit_records(id,detection_request_id,service_code,request_time,tenant_id,account_id,raw)
      SELECT 'old' || i, 'req-' || i, 'svc', '2026-04-01T10:30:00Z'::timestamptz + i * interval '1 second', 't1', 'acc', '{"detector_called":true}'::jsonb
      FROM generate_series(1, 5001) i`);
    await db.query(`INSERT INTO ${A}moderation_requests(id,content_digest,created_at) VALUES('r-keep','d','2026-05-31T00:00:00Z')`);
    await db.query(`INSERT INTO ${A}security_audit_records(id,detection_request_id,service_code,request_time,tenant_id,account_id,raw)
      VALUES('new','req-new','svc','2026-05-20T10:30:00Z','t1','acc','{}'::jsonb)`);

    const real = new PgRetentionStore(db);
    const timeline: string[] = [];
    const store: RetentionStore = {
      deleteModerationRequests: async (c, l) => { const n = await real.deleteModerationRequests(c, l); timeline.push('requests:' + n); return n; },
      deleteBindings: async (c, l) => { const n = await real.deleteBindings(c, l); timeline.push('bindings:' + n); return n; },
      deleteAuditBatch: async (c, l, a) => { const b = await real.deleteAuditBatch(c, l, a); timeline.push('audit:' + b.records); return b; },
      firstAuditCandidate: (c, a) => real.firstAuditCandidate(c, a),
    };
    const sleeps: number[] = [];
    const logs: Record<string, unknown>[] = [];
    const job = new RetentionJob(store, {...base, now: () => NOW, sleep: async ms => { sleeps.push(ms); timeline.push('sleep'); }, log: e => logs.push(e)});
    assert.deepEqual(await job.run(), {moderation_requests: 5001, bindings: 5001, audit_records: 5001, linked_children: 0});
    assert.deepEqual(timeline, ['requests:5000', 'sleep', 'requests:1', 'sleep', 'bindings:5000', 'sleep', 'bindings:1', 'sleep', 'audit:5000', 'sleep', 'audit:1']);
    assert.deepEqual(sleeps, Array(5).fill(DEFAULT_PAUSE_MS));
    assert.deepEqual((await db.query<{id: string}>(`SELECT id FROM ${A}moderation_requests`)).rows.map(r => r.id), ['r-keep']);
    assert.deepEqual((await db.query<{id: string}>(`SELECT id FROM ${A}security_audit_records`)).rows.map(r => r.id), ['new']);
    assert.deepEqual(logs[0].deleted, {moderation_requests: 5001, bindings: 5001, audit_records: 5001, linked_children: 0});
  });
});

// ---- Dedup and binding tables: their own batches and pauses ----

test('moderation requests and bindings each run their own batches, with one pause before every batch except the first', async () => {
  await withCaseDatabase(async db => {
    const old = '2026-05-01T00:00:00Z';
    await db.query(`INSERT INTO ${A}moderation_requests(id,content_digest,created_at)
      SELECT 'r' || i, 'd', $1::timestamptz FROM generate_series(1, 5) i`, [old]);
    await db.query(`INSERT INTO ${A}moderation_requests(id,content_digest,created_at) VALUES('r-new','d','2026-05-31T00:00:00Z')`);
    await db.query(`INSERT INTO ${A}moderation_request_bindings(tenant_id,account_id,request_id,binding,created_at)
      SELECT 't', 'a', 'b' || i, 'x', $1::timestamptz FROM generate_series(1, 3) i`, [old]);
    await db.query(`INSERT INTO ${A}moderation_request_bindings(tenant_id,account_id,request_id,binding,created_at) VALUES('t','a','b-new','x','2026-05-31T00:00:00Z')`);

    const real = new PgRetentionStore(db);
    const timeline: string[] = [];
    const store: RetentionStore = {
      deleteModerationRequests: async (c, l) => { const n = await real.deleteModerationRequests(c, l); timeline.push(`requests:${n}/${l}`); return n; },
      deleteBindings: async (c, l) => { const n = await real.deleteBindings(c, l); timeline.push(`bindings:${n}/${l}`); return n; },
      deleteAuditBatch: async (c, l, a) => { const b = await real.deleteAuditBatch(c, l, a); timeline.push(`audit:${b.records}/${l}`); return b; },
      firstAuditCandidate: (c, a) => real.firstAuditCandidate(c, a),
    };
    const job = new RetentionJob(store, {...base, batchSize: 2, now: () => NOW, sleep: async ms => { timeline.push('sleep:' + ms); }, log: () => {}});
    assert.deepEqual(await job.run(), {moderation_requests: 5, bindings: 3, audit_records: 0, linked_children: 0});
    // 5 requests: 2, 2, 1. 3 bindings: 2, 1. No audit rows: one empty batch. Six batches, five pauses of 200 ms.
    assert.deepEqual(timeline, [
      'requests:2/2', 'sleep:200', 'requests:2/2', 'sleep:200', 'requests:1/2', 'sleep:200',
      'bindings:2/2', 'sleep:200', 'bindings:1/2', 'sleep:200', 'audit:0/2']);
    assert.deepEqual((await db.query<{id: string}>(`SELECT id FROM ${A}moderation_requests`)).rows.map(r => r.id), ['r-new']);
    assert.deepEqual((await db.query<{request_id: string}>(`SELECT request_id FROM ${A}moderation_request_bindings`)).rows.map(r => r.request_id), ['b-new']);
  });
});

test('stub: a count that is an exact multiple of the batch size costs one extra empty batch and pause, per table', async () => {
  const s = scripted({requests: [2, 2], bindings: [2]});
  const job = new RetentionJob(s.store, {...s.options, batchSize: 2});
  assert.deepEqual(await job.run(), {moderation_requests: 4, bindings: 2, audit_records: 0, linked_children: 0});
  assert.deepEqual(s.timeline, ['requests', 'sleep', 'requests', 'sleep', 'requests', 'sleep', 'bindings', 'sleep', 'bindings', 'sleep', 'audit']);
});

// ---- Log (requirement 7.10) ----

test('the log has the four deleted counts and duration_ms measured with the injected clock', async () => {
  // Five batches (1 request, 2 binding, 2 audit), each store call takes 10 ms, four pauses of 200 ms.
  const s = scripted({callMs: 10, requests: [3], bindings: [5, 0], audit: [{selected: 5, records: 5, linked: 4}, {selected: 2, records: 2, linked: 7}]});
  const result = await new RetentionJob(s.store, {...s.options, batchSize: 5}).run();
  assert.deepEqual(result, {moderation_requests: 3, bindings: 5, audit_records: 7, linked_children: 11});
  assert.equal(s.logs.length, 1);
  assert.deepEqual(s.logs[0], {
    event: 'audit_retention',
    audit_days: 30,
    moderation_request_days: 3,
    deleted: {moderation_requests: 3, bindings: 5, audit_records: 7, linked_children: 11},
    duration_ms: 5 * 10 + 4 * 200,
  });
  assert.deepEqual(Object.keys(s.logs[0]), ['event', 'audit_days', 'moderation_request_days', 'deleted', 'duration_ms']);
  assert.deepEqual(Object.keys(s.logs[0].deleted as object), ['moderation_requests', 'bindings', 'audit_records', 'linked_children']);
});

test('a run with nothing to delete still logs zero counts and its duration', async () => {
  const s = scripted({callMs: 7});
  await new RetentionJob(s.store, s.options).run();
  assert.deepEqual(s.logs, [{event: 'audit_retention', audit_days: 30, moderation_request_days: 3, deleted: {moderation_requests: 0, bindings: 0, audit_records: 0, linked_children: 0}, duration_ms: 3 * 7 + 2 * 200}]);
});

test('without a log option the summary goes to console.log as one JSON line', async t => {
  const lines: unknown[][] = [];
  t.mock.method(console, 'log', (...args: unknown[]) => { lines.push(args); });
  const s = scripted({requests: [1], callMs: 5});
  await new RetentionJob(s.store, {...base, now: s.options.now, sleep: s.options.sleep}).run();
  assert.equal(lines.length, 1);
  assert.equal(lines[0].length, 1);
  assert.equal(typeof lines[0][0], 'string');
  assert.deepEqual(JSON.parse(lines[0][0] as string), {
    event: 'audit_retention',
    audit_days: 30,
    moderation_request_days: 3,
    deleted: {moderation_requests: 1, bindings: 0, audit_records: 0, linked_children: 0},
    duration_ms: 3 * 5 + 2 * 200,
  });
  assert.ok(!(lines[0][0] as string).includes('\n'));
});

test('a store error in the middle of a run is rethrown after the summary of what was already deleted is logged', async () => {
  const s = scripted({callMs: 10, requests: [3], throwOn: 'bindings'});
  await assert.rejects(new RetentionJob(s.store, s.options).run(), /boom bindings/);
  assert.deepEqual(s.logs, [{
    event: 'audit_retention',
    audit_days: 30,
    moderation_request_days: 3,
    deleted: {moderation_requests: 3, bindings: 0, audit_records: 0, linked_children: 0},
    duration_ms: 10 + 200 + 10,
  }]);
});

test('a first-batch error is logged with zero counts and the time spent', async () => {
  const s = scripted({callMs: 4, throwOn: 'requests'});
  await assert.rejects(new RetentionJob(s.store, s.options).run(), /boom requests/);
  assert.deepEqual(s.logs, [{event: 'audit_retention', audit_days: 30, moderation_request_days: 3, deleted: {moderation_requests: 0, bindings: 0, audit_records: 0, linked_children: 0}, duration_ms: 4}]);
});

test('an audit batch failure keeps the counts of earlier batches in the summary, after the batch_failed event', async () => {
  const s = scripted({callMs: 10, audit: [{selected: 2, records: 2, linked: 1}], failAuditAfter: 1});
  await new RetentionJob(s.store, {...s.options, batchSize: 2}).run();
  assert.deepEqual(s.logs, [
    {event: 'audit_retention_batch_failed', first_id: 'first', error: 'XX000'},
    {event: 'audit_retention', audit_days: 30, moderation_request_days: 3, deleted: {moderation_requests: 0, bindings: 0, audit_records: 2, linked_children: 1}, duration_ms: 4 * 10 + 3 * 200},
  ]);
});

test('an error while locating the failed audit batch is rethrown and the summary is still logged', async () => {
  const s = scripted({callMs: 10, failAuditAfter: 0, throwOn: 'candidate'});
  await assert.rejects(new RetentionJob(s.store, s.options).run(), /boom candidate/);
  assert.deepEqual(s.logs, [{event: 'audit_retention', audit_days: 30, moderation_request_days: 3, deleted: {moderation_requests: 0, bindings: 0, audit_records: 0, linked_children: 0}, duration_ms: 3 * 10 + 2 * 200}]);
});

// ---- Validation inside the job (requirement 7.9 configuration is covered by tests/config.test.mjs) ----

test('the job rejects days that are not positive integers and batch sizes outside 1 to 5000', async () => {
  const store = scripted({}).store;
  for (const days of [0, -1, 1.5, NaN, Infinity]) {
    await assert.rejects(new RetentionJob(store, fixed(days, 3)).run(), /days must be a positive integer/, `auditDays ${days}`);
    await assert.rejects(new RetentionJob(store, fixed(30, days)).run(), /days must be a positive integer/, `moderationRequestDays ${days}`);
  }
  for (const size of [0, -1, 1.5, NaN, 5001]) assert.throws(() => new RetentionJob(store, {...base, batchSize: size}), /batch size/, `batchSize ${size}`);
  for (const size of [1, 5000]) assert.doesNotThrow(() => new RetentionJob(store, {...base, batchSize: size}));
  assert.doesNotThrow(() => new RetentionJob(store, fixed(3650, 3650)));
});

// ---- Requirement 7.8: operations other than retention keep adjusting the hourly rollup ----

test('after a retention run, deleting or updating the surviving records still adjusts the hourly rollup', async () => {
  await withCaseDatabase(async db => {
    const insert = (id: string, time: string) => db.query(
      `INSERT INTO ${A}security_audit_records(id,detection_request_id,service_code,request_time,tenant_id,account_id,raw)
       VALUES($1,'req-'||$1,'svc',$2,'t1','acc','{"detector_called":true}'::jsonb)`, [id, time]);
    await insert('old', '2026-04-01T10:30:00Z');
    await insert('keep1', '2026-05-20T10:30:00Z');
    await insert('keep2', '2026-05-20T10:45:00Z');
    const totals = async () => {
      const {rows: [row]} = await db.query<{records: string; called: string}>(
        `SELECT coalesce(sum(records),0) records, coalesce(sum(called),0) called FROM ${A}moderation_metric_hourly`);
      return {records: Number(row.records), called: Number(row.called)};
    };
    assert.deepEqual(await totals(), {records: 3, called: 3});
    await new RetentionJob(new PgRetentionStore(db), {...base, now: () => NOW, sleep: async () => {}, log: () => {}}).run();
    // The expired record is gone but its hour keeps the count.
    assert.deepEqual(await totals(), {records: 3, called: 3});
    // Updating a survivor so the detector was not called moves the rollup: records unchanged, called down by one.
    await db.query(`UPDATE ${A}security_audit_records SET raw = '{"detector_called":false}'::jsonb WHERE id='keep1'`);
    assert.deepEqual(await totals(), {records: 3, called: 2});
    await db.query(`DELETE FROM ${A}security_audit_records WHERE id='keep2'`);
    assert.deepEqual(await totals(), {records: 2, called: 1});
    // A second retention run (nothing expired) leaves it alone.
    await new RetentionJob(new PgRetentionStore(db), {...base, now: () => NOW, sleep: async () => {}, log: () => {}}).run();
    assert.deepEqual(await totals(), {records: 2, called: 1});
  });
});
