import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import {RetentionJob} from '../../src/business/security-audit/retention.js';
import type {RetentionStore} from '../../src/business/ports/security-audit-retention.js';
import {PgRetentionStore} from '../../src/data/security-audit/retention-store.js';
import {PgRetentionSettingsStore} from '../../src/data/security-audit/retention-settings.js';
import {retentionTables} from './generators/retention.js';
import {propertyRuns, truncate, withCaseDatabase} from './helpers/property.js';
type Db = Parameters<Parameters<typeof withCaseDatabase>[0]>[0];
const day = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-06-01T00:00:00Z');
const at = (days: number) => new Date(NOW - days * day).toISOString();
const key = (record: {age: number; id: string}) => [-record.age, record.id] as const;
const after = (a: {age: number; id: string}, b: {age: number; id: string}) => a.age < b.age || (a.age === b.age && a.id > b.id);
const periods = fc.record({audit_days: fc.integer({min: 1, max: 42}), moderation_request_days: fc.integer({min: 1, max: 42})});
const step = fc.record({
  before: fc.option(periods, {nil: undefined}),
  during: fc.option(periods, {nil: undefined}),
  hookAt: fc.integer({min: 1, max: 6}),
  fail: fc.boolean(),
});
const dataset = fc.record({
  records: fc.array(fc.integer({min: 1, max: 40}), {minLength: 1, maxLength: 14}),
  requests: fc.array(fc.integer({min: 1, max: 40}), {maxLength: 8}),
  steps: fc.array(step, {minLength: 1, maxLength: 6}),
});
async function seed(db: Db, ages: number[], requestAges: number[]) {
  await truncate(db, retentionTables);
  await db.query('DELETE FROM business_archive.security_audit_retention_revisions');
  await db.query('UPDATE business_archive.security_audit_retention_settings SET audit_days=NULL,moderation_request_days=NULL,revision=0,updated_by=NULL,updated_at=NULL');
  const records = ages.map((age, index) => ({age, id: 'r-' + String(index).padStart(2, '0')}));
  for (const record of records) await db.query(
    `INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,raw,tenant_id,account_id)
     VALUES($1,$1,'query_security_check_pro',$2,'{}','tenant-a','account-a')`, [record.id, at(record.age)]);
  const requests = requestAges.map((age, index) => ({age, id: 'q-' + index}));
  for (const request of requests) await db.query(
    `INSERT INTO business_archive.moderation_requests(id,content_digest,created_at) VALUES($1,'d',$2)`, [request.id, at(request.age)]);
  return {records, requests};
}
const ids = async (db: Db, table: string) => (await db.query<{id: string}>(`SELECT id FROM business_archive.${table} ORDER BY id`)).rows.map(row => row.id);
// Feature: capacity-remediation, Property 12: 清理按运行开始时读到的设置执行
test('each cleanup run deletes what the settings read at its start select; changes during a run wait for the next one', async () => {
  await withCaseDatabase(async db => {
    const settings = new PgRetentionSettingsStore(db);
    const seen = {runs: 0, midRunChanges: 0, failedBatches: 0, cursorDropped: 0, deletedRecords: 0, deletedRequests: 0};
    await fc.assert(fc.asyncProperty(dataset, async ({records: recordAges, requests: requestAges, steps}) => {
      const data = await seed(db, recordAges, requestAges);
      await settings.initialize({auditDays: 180, moderationRequestDays: 7});
      let current = {audit_days: 180, moderation_request_days: 7, revision: 0};
      const change = async (next: {audit_days: number; moderation_request_days: number}) => {
        const saved = await settings.change({revision: current.revision, ...next}, 'root');
        assert.ok(saved);
        current = {...next, revision: saved.revision};
      };
      let hook: (() => Promise<void>) | undefined, failAudit = false, calls = 0, reads = 0;
      const real = new PgRetentionStore(db);
      const tick = async () => { if (++calls === hookCall) await hook?.(); };
      let hookCall = 0;
      const store: RetentionStore = {
        deleteModerationRequests: async (...args) => { await tick(); return real.deleteModerationRequests(...args); },
        deleteBindings: async (...args) => { await tick(); return real.deleteBindings(...args); },
        deleteAuditBatch: async (...args) => {
          await tick();
          if (failAudit) { failAudit = false; throw Object.assign(new Error('violates foreign key'), {code: '23503'}); }
          return real.deleteAuditBatch(...args);
        },
        firstAuditCandidate: (...args) => real.firstAuditCandidate(...args),
      };
      const logs: Record<string, unknown>[] = [];
      const job = new RetentionJob(store, {
        settings: async () => {
          reads++;
          const stored = await settings.read();
          assert.ok(stored);
          return {auditDays: stored.audit_days, moderationRequestDays: stored.moderation_request_days};
        },
        batchSize: 2, now: () => NOW, sleep: async () => {}, log: event => logs.push(event)});
      let alive = data.records, requests = data.requests;
      let cursor: {age: number; id: string} | null = null, lastDays: number | undefined;
      for (const item of steps) {
        if (item.before) await change(item.before);
        const started = {...current};
        let applied = false;
        calls = 0; hookCall = item.hookAt; failAudit = item.fail;
        const readsBefore = reads;
        hook = item.during ? async () => { applied = true; seen.midRunChanges++; await change(item.during!); } : undefined;
        const result = await job.run();
        if (item.during && !applied) await change(item.during);
        assert.equal(reads - readsBefore, 1, 'settings are read once per run');
        // Model: the cutoffs come from the values read at the start.
        if (lastDays !== undefined && lastDays !== started.audit_days && cursor) { cursor = null; seen.cursorDropped++; }
        lastDays = started.audit_days;
        const expiredRequests = requests.filter(request => request.age > started.moderation_request_days);
        requests = requests.filter(request => request.age <= started.moderation_request_days);
        const eligible = alive.filter(record => record.age > started.audit_days && (!cursor || after(record, cursor)))
          .sort((a, b) => (key(a)[0] - key(b)[0]) || (a.id < b.id ? -1 : 1));
        let deletedRecords = 0;
        if (item.fail) {
          if (eligible.length) cursor = eligible[0];
          seen.failedBatches++;
        } else {
          alive = alive.filter(record => !eligible.includes(record));
          deletedRecords = eligible.length;
          cursor = null;
        }
        assert.equal(result.moderation_requests, expiredRequests.length);
        assert.equal(result.audit_records, deletedRecords);
        assert.deepEqual(await ids(db, 'security_audit_records'), alive.map(record => record.id).sort());
        assert.deepEqual(await ids(db, 'moderation_requests'), requests.map(request => request.id).sort());
        const summary = logs.filter(log => log.event === 'audit_retention').at(-1);
        assert.equal(summary?.audit_days, started.audit_days);
        assert.equal(summary?.moderation_request_days, started.moderation_request_days);
        assert.deepEqual({audit_days: (await settings.read())?.audit_days, moderation_request_days: (await settings.read())?.moderation_request_days},
          {audit_days: current.audit_days, moderation_request_days: current.moderation_request_days});
        seen.runs++; seen.deletedRecords += deletedRecords; seen.deletedRequests += expiredRequests.length;
      }
    }), propertyRuns);
    for (const [name, count] of Object.entries(seen)) assert.ok(count > 0, `generator never produced ${name}: ${JSON.stringify(seen)}`);
  });
});
