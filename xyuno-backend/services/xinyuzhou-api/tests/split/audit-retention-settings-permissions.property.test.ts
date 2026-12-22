import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import {SecurityAudit} from '../../src/business/security-audit/service.js';
import {BusinessError} from '../../src/shared/rule-error.js';
import {PgAuditStore} from '../../src/data/security-audit/repository.js';
import {PgRetentionSettingsStore} from '../../src/data/security-audit/retention-settings.js';
import {propertyRuns, withCaseDatabase} from './helpers/property.js';
type Db = Parameters<Parameters<typeof withCaseDatabase>[0]>[0];
const root = {id: 'root-0', role: 'superadmin'};
const defaults = {auditDays: 180, moderationRequestDays: 7};
const service = (db: Db) => {
  const store = new PgRetentionSettingsStore(db);
  return new SecurityAudit(new PgAuditStore(db), {configured: () => false, read: async () => { throw new Error('no cloud'); }}, undefined,
    {store, ensure: () => store.initialize(defaults)});
};
const reset = async (db: Db) => {
  await db.query('DELETE FROM business_archive.security_audit_retention_revisions');
  await db.query('UPDATE business_archive.security_audit_retention_settings SET audit_days=NULL,moderation_request_days=NULL,revision=0,updated_by=NULL,updated_at=NULL');
};
const snapshot = async (db: Db) => ({
  settings: (await db.query('SELECT audit_days,moderation_request_days,revision,updated_by,updated_at::text FROM business_archive.security_audit_retention_settings')).rows,
  revisions: (await db.query('SELECT revision,audit_days,moderation_request_days,previous_audit_days,previous_moderation_request_days,actor_id,created_at::text FROM business_archive.security_audit_retention_revisions ORDER BY revision')).rows,
});
const valid = (days: unknown) => typeof days === 'number' && Number.isInteger(days) && days >= 1 && days <= 3650;
const days = fc.oneof(fc.constantFrom<unknown>(0, 1, 3650, 3651, 1.5, -1, '30', null), fc.integer({min: 1, max: 3650}));
const request = fc.record({
  role: fc.constantFrom('superadmin', 'superadmin', 'superadmin', 'admin', 'dealer', 'reviewer'),
  actor: fc.constantFrom('root-a', 'root-b'),
  drift: fc.integer({min: -2, max: 2}),
  audit_days: days,
  moderation_request_days: days,
});
const outcome = (kind: string, code: string) => (error: unknown) => error instanceof BusinessError && error.kind === kind && error.code === code;
// Feature: capacity-remediation, Property 11: 保留期设置的权限与并发
test('retention settings change only for a superadmin with the current revision and valid days, one revision record per success', async () => {
  await withCaseDatabase(async db => {
    const seen = {success: 0, forbidden: 0, invalid: 0, conflict: 0};
    await fc.assert(fc.asyncProperty(fc.array(request, {minLength: 1, maxLength: 12}), async requests => {
      await reset(db);
      const audit = service(db);
      await audit.settings(root);
      let current = {revision: 0, audit_days: 180, moderation_request_days: 7};
      let records = 1;
      for (const item of requests) {
        const body = {revision: Math.max(0, current.revision + item.drift), audit_days: item.audit_days, moderation_request_days: item.moderation_request_days};
        const actor = {id: item.actor, role: item.role};
        const before = await snapshot(db);
        if (item.role !== 'superadmin') {
          await assert.rejects(audit.changeRetention(actor, body), outcome('forbidden', 'permission_denied'));
          seen.forbidden++;
        } else if (!valid(body.audit_days) || !valid(body.moderation_request_days)) {
          await assert.rejects(audit.changeRetention(actor, body), outcome('invalid', 'invalid_retention_days'));
          seen.invalid++;
        } else if (body.revision !== current.revision) {
          await assert.rejects(audit.changeRetention(actor, body), outcome('conflict', 'revision_conflict'));
          seen.conflict++;
        } else {
          const result = await audit.changeRetention(actor, body);
          const previous = current;
          current = {revision: previous.revision + 1, audit_days: body.audit_days as number, moderation_request_days: body.moderation_request_days as number};
          records++;
          const shown = (result as {retention: Record<string, unknown>}).retention;
          assert.deepEqual({...shown, updated_at: undefined}, {...current, updated_by: item.actor, updated_at: undefined});
          const after = await snapshot(db);
          assert.deepEqual(after.revisions.slice(0, -1), before.revisions);
          assert.deepEqual({...after.revisions.at(-1), created_at: undefined}, {revision: current.revision, audit_days: current.audit_days,
            moderation_request_days: current.moderation_request_days, previous_audit_days: previous.audit_days,
            previous_moderation_request_days: previous.moderation_request_days, actor_id: item.actor, created_at: undefined});
          assert.equal(after.revisions.length, records);
          seen.success++;
          continue;
        }
        assert.deepEqual(await snapshot(db), before, 'a failed request changes nothing');
      }
    }), propertyRuns);
    for (const [name, count] of Object.entries(seen)) assert.ok(count > 0, `generator never produced a ${name} request`);
  });
});
// Feature: capacity-remediation, Property 11: 保留期设置的权限与并发
test('of two concurrent changes carrying the same revision exactly one succeeds', async () => {
  await withCaseDatabase(async db => {
    await fc.assert(fc.asyncProperty(fc.integer({min: 0, max: 5}), fc.tuple(fc.integer({min: 1, max: 3650}), fc.integer({min: 1, max: 3650})),
      fc.tuple(fc.integer({min: 1, max: 3650}), fc.integer({min: 1, max: 3650})), async (advance, first, second) => {
        await reset(db);
        const audit = service(db);
        await audit.settings(root);
        for (let n = 0; n < advance; n++) await audit.changeRetention(root, {revision: n, audit_days: 10 + n, moderation_request_days: 5});
        const revision = advance;
        const results = await Promise.allSettled([
          audit.changeRetention({id: 'root-a', role: 'superadmin'}, {revision, audit_days: first[0], moderation_request_days: first[1]}),
          audit.changeRetention({id: 'root-b', role: 'superadmin'}, {revision, audit_days: second[0], moderation_request_days: second[1]}),
        ]);
        assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
        const failed = results.find(result => result.status === 'rejected') as PromiseRejectedResult;
        assert.ok(outcome('conflict', 'revision_conflict')(failed.reason));
        const after = await snapshot(db);
        assert.equal(after.settings[0].revision, revision + 1);
        assert.equal(after.revisions.length, revision + 2);
      }), propertyRuns);
  });
});
