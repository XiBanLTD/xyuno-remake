import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import {ModerationService, staleModerationRequestSeconds, type ModerationInput} from '../../src/business/moderation/service.js';
import {PgModerationStore} from '../../src/data/security-audit/moderation.js';
import {auditRecordTables} from './generators/audit-records.js';
import {propertyRuns, truncate, withCaseDatabase} from './helpers/property.js';

// Audit inserts fire triggers that fill metric tables without a foreign key, so those are emptied as well.
const tables = ['moderation_requests', 'moderation_request_bindings', ...auditRecordTables] as const;
const input: ModerationInput = {
  operation_id: 'op-p6', request_id: 'req-p6', tenant_id: 'tenant', account_id: 'account',
  model_id: 'model', model_version: '1', policy_ref: 'p', direction: 'output', text: 'synthetic',
};

// Age `a` in seconds since created_at. The SQL condition is `created_at < clock_timestamp() - 30s`, so the exact
// boundary a = 30 depends on how long the seeding and the claim take. The generator therefore never produces
// values in [29.5, 30.5]; 29, 31 and 0..120 integers other than 30 are always included, and 29.4 / 30.6 stand for
// "just before" and "just after" the threshold with a 0.5 s margin for clock and query latency.
const age = fc.oneof(
  fc.integer({min: 0, max: 120}).filter(a => a !== 30),
  fc.constantFrom(29, 31, 29.4, 30.6),
  fc.double({min: 0, max: 120, noNaN: true}).filter(a => a < 29.5 || a > 30.5),
);
const state = fc.oneof(
  fc.constant({exists: false as const}),
  fc.record({exists: fc.constant(true as const), completed: fc.boolean(), age}),
);
type State = fc.ValueOf<typeof state>;
const shouldClaim = (s: State) => !s.exists || (!s.completed && s.age >= staleModerationRequestSeconds);

// Feature: capacity-remediation, Property 6: 卡住检测的领取判定
test('claim takes a record only when it is missing or unfinished for at least 30 seconds, then refreshes created_at', {timeout: 600000}, async () => {
  await withCaseDatabase(async db => {
    const store = new PgModerationStore(db);
    await fc.assert(fc.asyncProperty(state, async s => {
      await truncate(db, tables);
      if (s.exists)
        await db.query(`INSERT INTO business_archive.moderation_requests(id,content_digest,created_at,completed_at)
          VALUES('p6','d',clock_timestamp() - make_interval(secs => $1::double precision),
                 CASE WHEN $2::boolean THEN clock_timestamp() ELSE NULL END)`, [s.age, s.completed]);
      const expected = shouldClaim(s);
      const before = Date.now();
      const first = await store.claim('p6', 'd', staleModerationRequestSeconds);
      assert.equal(first.fresh, expected, JSON.stringify(s));
      if (expected) {
        assert.equal(first.reclaimed, s.exists);
        const {rows: [row]} = await db.query<{created_at: Date}>("SELECT created_at FROM business_archive.moderation_requests WHERE id='p6'");
        assert.ok(row.created_at.getTime() >= before - 1000, 'created_at must be refreshed by the claim');
      }
      // Immediately afterwards the record is either freshly claimed or unchanged and not stale: never claimed again.
      const second = await store.claim('p6', 'd', staleModerationRequestSeconds);
      assert.equal(second.fresh, false, JSON.stringify(s));
    }), propertyRuns);
  });
});

test('the service calls the detector once exactly when claim is fresh and not again on the next call', {timeout: 600000}, async t => {
  t.mock.method(console, 'warn', () => undefined); // guardrail.request_reclaimed log lines
  await withCaseDatabase(async db => {
    let calls = 0;
    const service = new ModerationService([{ref: 'p', mode: 'enforce'}], {
      async check() { calls++; return {suggestion: 'pass', request_id: 'provider', labels: [], risk_level: 'R0'}; },
    }, new PgModerationStore(db));
    await fc.assert(fc.asyncProperty(state, async s => {
      await truncate(db, tables);
      calls = 0;
      if (s.exists) {
        // Create the record through the service so its id, digest and audit record are real, then rewrite its state.
        await service.check(input);
        calls = 0;
        await db.query(`UPDATE business_archive.moderation_requests
          SET created_at=clock_timestamp() - make_interval(secs => $1::double precision),
              completed_at=CASE WHEN $2::boolean THEN clock_timestamp() ELSE NULL END`, [s.age, s.completed]);
      }
      await service.check(input);
      assert.equal(calls, shouldClaim(s) ? 1 : 0, JSON.stringify(s));
      const afterFirst = calls;
      await service.check(input);
      assert.equal(calls, afterFirst, 'the second call must not reach the detector: ' + JSON.stringify(s));
    }), propertyRuns);
  });
});

