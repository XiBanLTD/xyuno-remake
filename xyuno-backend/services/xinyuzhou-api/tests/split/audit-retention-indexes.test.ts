import assert from 'node:assert/strict';
import test from 'node:test';
import {withCaseDatabase} from './helpers/property.js';

// Migration 0038: indexes used by audit/moderation retention cleanup.
test('migration 0038 creates the retention cleanup indexes', async () => {
  await withCaseDatabase(async db => {
    const {rows} = await db.query<{indexname: string; tablename: string; indexdef: string}>(
      `SELECT indexname, tablename, indexdef FROM pg_indexes WHERE schemaname='business_archive' AND indexname = ANY($1) ORDER BY indexname`,
      [['security_audit_records_reconciled_to', 'moderation_requests_created', 'moderation_request_bindings_created']]);
    const byName = new Map(rows.map(row => [row.indexname, row]));
    assert.equal(byName.size, 3);

    const reconciled = byName.get('security_audit_records_reconciled_to')!;
    assert.equal(reconciled.tablename, 'security_audit_records');
    assert.match(reconciled.indexdef, /\(reconciled_to\)/);
    assert.match(reconciled.indexdef, /WHERE \(?reconciled_to IS NOT NULL\)?/);

    const requests = byName.get('moderation_requests_created')!;
    assert.equal(requests.tablename, 'moderation_requests');
    assert.match(requests.indexdef, /\(created_at\)/);
    assert.doesNotMatch(requests.indexdef, /WHERE/);

    const bindings = byName.get('moderation_request_bindings_created')!;
    assert.equal(bindings.tablename, 'moderation_request_bindings');
    assert.match(bindings.indexdef, /\(created_at\)/);
    assert.doesNotMatch(bindings.indexdef, /WHERE/);

    for (const row of rows) {
      const {rows: [state]} = await db.query<{valid: boolean; unique: boolean}>(
        `SELECT i.indisvalid valid, i.indisunique "unique" FROM pg_index i WHERE i.indexrelid = ('business_archive.' || $1)::regclass`, [row.indexname]);
      assert.equal(state.valid, true, row.indexname);
      assert.equal(state.unique, false, row.indexname);
    }
  });
});

// Migration 0041: audit_record_id is NOT NULL, so the index is a plain one (no partial predicate). The retention
// batch selection looks reviews up by audit_record_id alone; the unique key starts with tenant_id.
test('migration 0041 indexes risk_reviews by audit_record_id', async () => {
  await withCaseDatabase(async db => {
    const {rows} = await db.query<{tablename: string; indexdef: string; valid: boolean; unique: boolean}>(
      `SELECT p.tablename, p.indexdef, i.indisvalid valid, i.indisunique "unique" FROM pg_indexes p
       JOIN pg_index i ON i.indexrelid = ('business_archive.' || p.indexname)::regclass
       WHERE p.schemaname='business_archive' AND p.indexname='risk_reviews_audit_record'`);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].tablename, 'risk_reviews');
    assert.match(rows[0].indexdef, /\(audit_record_id\)$/);
    assert.equal(rows[0].valid, true);
    assert.equal(rows[0].unique, false);
    const {rows: [column]} = await db.query<{is_nullable: string}>(
      `SELECT is_nullable FROM information_schema.columns WHERE table_schema='business_archive' AND table_name='risk_reviews' AND column_name='audit_record_id'`);
    assert.equal(column.is_nullable, 'NO');
    const {rows: [version]} = await db.query<{version: number}>('SELECT max(version) version FROM business_archive.migrations');
    assert.ok(version.version >= 41);
  });
});
