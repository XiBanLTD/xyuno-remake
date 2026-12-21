import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import {propertyRuns, truncate, withCaseDatabase} from './helpers/property.js';

test('fast-check runs with the shared parameters and truncate empties the listed tables between runs', async () => {
  assert.equal(propertyRuns.numRuns, Number(process.env.XYUNO_PROPERTY_RUNS ?? 100));
  await withCaseDatabase(async db => {
    let executed = 0;
    await fc.assert(fc.asyncProperty(fc.uniqueArray(fc.uuid(), {maxLength: 20}), async ids => {
      executed++;
      await truncate(db, ['security_audit_records']);
      for (const id of ids)
        await db.query(`INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,raw)
          VALUES($1,$1,'fixture',now(),'{}')`, [id]);
      const {rows: [row]} = await db.query<{count: number}>('SELECT count(*)::int count FROM business_archive.security_audit_records');
      assert.equal(row.count, ids.length);
    }), propertyRuns);
    assert.equal(executed, propertyRuns.numRuns);
  });
});

test('truncate rejects table names outside plain identifiers', async () => {
  await assert.rejects(truncate({} as never, ['x; DROP TABLE y']), /Invalid table name/);
  await assert.rejects(truncate({} as never, []), /at least one table/);
});
