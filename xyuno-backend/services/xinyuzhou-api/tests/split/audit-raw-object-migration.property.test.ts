import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {retentionTables} from './generators/retention.js';
import {propertyRuns, truncate, withCaseDatabase} from './helpers/property.js';
import {dropUserRollup} from './helpers/user-rollup-schema.js';
type Db = Parameters<Parameters<typeof withCaseDatabase>[0]>[0];
const CONSTRAINT = 'security_audit_records_raw_object';
const object = fc.dictionary(fc.string({maxLength: 6}), fc.oneof(fc.string({maxLength: 6}), fc.integer(), fc.boolean(), fc.constant(null)), {maxKeys: 4});
const nonObject = fc.oneof(
  fc.constant(null), fc.boolean(), fc.integer(), fc.double({noNaN: true, noDefaultInfinity: true}), fc.string({maxLength: 8}),
  fc.array(fc.oneof(fc.string({maxLength: 4}), fc.integer()), {maxLength: 3}),
);
// `clean` datasets hold objects only, so the k = 0 branch is not left to chance.
const dataset = fc.record({
  clean: fc.boolean(),
  raws: fc.array(fc.oneof({weight: 2, arbitrary: object}, {weight: 1, arbitrary: nonObject}), {maxLength: 14}),
  rejected: nonObject,
});
const id = (index: number) => 'r-' + String(index).padStart(3, '0');
const isObject = (value: unknown) => typeof value === 'object' && value !== null && !Array.isArray(value);
const snapshot = async (db: Db) => (await db.query<{id: string; raw: string}>(
  'SELECT id,raw::text FROM business_archive.security_audit_records ORDER BY id')).rows;
const versions = async (db: Db) => (await db.query<{version: number}>(
  'SELECT version FROM business_archive.migrations ORDER BY version')).rows.map(row => row.version);
const constraintCount = async (db: Db) => Number((await db.query<{n: string}>(
  `SELECT count(*) n FROM pg_constraint WHERE conname=$1 AND conrelid='business_archive.security_audit_records'::regclass`, [CONSTRAINT])).rows[0].n);
const insert = (db: Db, rowId: string, raw: unknown) => db.query(
  `INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,raw)
   VALUES($1,$1,'query_security_check_pro',now(),$2::jsonb)`, [rowId, JSON.stringify(raw)]);
/** Returns the schema to the state after 0042: no constraint, no rows from 0043 on in the migration table (0044 columns and 0045 objects dropped), caller data in place. */
async function seedBefore0043(db: Db, raws: unknown[]) {
  await truncate(db, retentionTables);
  await db.query(`ALTER TABLE business_archive.security_audit_records DROP CONSTRAINT IF EXISTS ${CONSTRAINT}`);
  await db.query(`ALTER TABLE business_archive.security_audit_dashboard_state DROP COLUMN IF EXISTS backfill_target,
    DROP COLUMN IF EXISTS backfill_cursor_time, DROP COLUMN IF EXISTS backfill_cursor_id, DROP COLUMN IF EXISTS covered_from`);
  await dropUserRollup(db);
  await db.query(`DROP TABLE IF EXISTS business_archive.security_audit_dashboard_rollup, business_archive.security_audit_dashboard_rollup_users,
    business_archive.security_audit_dashboard_rollup_dirty, business_archive.security_audit_dashboard_rollup_hours, business_archive.security_audit_dashboard_user_days`);
  await db.query('DROP FUNCTION IF EXISTS business_archive.mark_dashboard_rollup_dirty() CASCADE');
  await db.query('DELETE FROM business_archive.migrations WHERE version>=43');
  for (const [index, raw] of raws.entries()) await insert(db, id(index), raw);
}
// Feature: capacity-remediation, Property 13: raw 约束迁移只在无违例时生效
test('migration 0043 fails without changing anything when a raw is not an object, and constrains the table otherwise', {timeout: 300000}, async () => {
  await withCaseDatabase(async db => {
    assert.equal(await constraintCount(db), 1, 'the shared database starts fully migrated');
    await fc.assert(fc.asyncProperty(dataset, async ({clean, raws: generated, rejected}) => {
      const raws = clean ? generated.map(raw => (isObject(raw) ? raw : {})) : generated;
      await seedBefore0043(db, raws);
      const violations = raws.flatMap((raw, index) => (isObject(raw) ? [] : [id(index)]));
      const before = await snapshot(db);
      const versionsBefore = await versions(db);
      assert.deepEqual(versionsBefore, Array.from({length: 42}, (_, i) => i + 1));
      if (violations.length) {
        await assert.rejects(migrateCaseSchema(db), (error: Error & {code?: string}) => {
          assert.equal(error.code, '23514');
          assert.ok(error.message.includes(`有 ${violations.length} 条记录`), error.message);
          assert.ok(error.message.includes('迁移未做任何修改'), error.message);
          const sample = /示例 id：(.*?)）/.exec(error.message)?.[1];
          assert.deepEqual(sample?.split(', '), violations.slice(0, 5));
          return true;
        });
        assert.deepEqual(await snapshot(db), before, 'no row may change');
        assert.deepEqual(await versions(db), versionsBefore, 'version 43 must not be registered');
        assert.equal(await constraintCount(db), 0);
        // After the source is corrected the same migration goes through.
        await db.query(`UPDATE business_archive.security_audit_records SET raw='{}'::jsonb WHERE jsonb_typeof(raw)<>'object'`);
      }
      await migrateCaseSchema(db);
      assert.equal(await constraintCount(db), 1);
      assert.deepEqual((await versions(db)).slice(42, 45), [43, 44, 45]);
      const expected = violations.length
        ? before.map(row => (violations.includes(row.id) ? {id: row.id, raw: '{}'} : row)) : before;
      assert.deepEqual(await snapshot(db), expected);
      // From now on a non-object raw is refused on insert and on update, an object is still accepted.
      await assert.rejects(insert(db, 'new-bad', rejected), {code: '23514'});
      await insert(db, 'new-good', {ok: true});
      await assert.rejects(db.query(
        `UPDATE business_archive.security_audit_records SET raw=$1::jsonb WHERE id='new-good'`, [JSON.stringify(rejected)]), {code: '23514'});
      assert.equal((await snapshot(db)).length, expected.length + 1);
    }), propertyRuns);
  });
});
