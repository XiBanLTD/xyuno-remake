import assert from 'node:assert/strict';
import test from 'node:test';
import type {Database} from '../../src/data/database.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {withCaseDatabase} from './helpers/property.js';
import {dropUserRollup} from './helpers/user-rollup-schema.js';
// Migration 0047: the per-day user table of the hourly pre-aggregation and its initial rows (design C21, "去重用户").
const hourMs = 3600000;
// Beijing days 2026-03-01 and 2026-03-02 start at 2026-02-28T16:00Z and 2026-03-01T16:00Z.
const day1 = Date.parse('2026-02-28T16:00:00Z'), day2 = day1 + 24 * hourMs;
const cell = (model: string) => `false,'cloud','${model}','v1','p','1'`;
const user = (hour: number, tenant: string, account: string, model: string, views: number) =>
  `('${new Date(hour).toISOString()}','${tenant}','${account}',${cell(model)},${views})`;
async function rewind(db: Database) {
  await dropUserRollup(db);
  await db.query('DROP TABLE business_archive.security_audit_dashboard_user_days');
  // Migrations after 0047 touch other objects; they are applied again with it.
  await db.query('DELETE FROM business_archive.migrations WHERE version>=47');
}
test('migration 0047 creates the day table with its indexes and the migration is registered', async () => {
  await withCaseDatabase(async db => {
    const columns = (await db.query<{column_name: string; data_type: string; is_nullable: string}>(
      `SELECT column_name,data_type,is_nullable FROM information_schema.columns WHERE table_schema='business_archive' AND table_name='security_audit_dashboard_user_days' ORDER BY ordinal_position`)).rows;
    assert.deepEqual(columns.map(column => column.column_name),
      ['day', 'tenant_id', 'account_id', 'r4', 'source', 'match_model_id', 'match_model_version', 'match_policy_ref', 'match_policy_version', 'views']);
    assert.equal(columns[0].data_type, 'date');
    assert.ok(columns.every(column => column.is_nullable === 'NO'));
    const indexes = (await db.query<{indexname: string}>(
      `SELECT indexname FROM pg_indexes WHERE schemaname='business_archive' AND tablename='security_audit_dashboard_user_days' ORDER BY indexname`)).rows.map(row => row.indexname);
    assert.deepEqual(indexes, ['security_audit_dashboard_user_days_day', 'security_audit_dashboard_user_days_tenant']);
    assert.equal((await db.query('SELECT 1 FROM business_archive.migrations WHERE version=47')).rowCount, 1);
  });
});
test('the initial rows are the OR of the user rows of each Beijing day whose 24 hours all have a built marker, and only those days', async () => {
  await withCaseDatabase(async db => {
    await rewind(db);
    // Day 1 has all 24 markers, day 2 only 23 (its last hour was never built).
    const markers = [...Array.from({length: 24}, (_, h) => day1 + h * hourMs), ...Array.from({length: 23}, (_, h) => day2 + h * hourMs)];
    await db.query(`INSERT INTO business_archive.security_audit_dashboard_rollup_hours(hour,rollup_version,projector_version)
      SELECT x::timestamptz,1,1 FROM unnest($1::text[]) x`, [markers.map(hour => new Date(hour).toISOString())]);
    await db.query(`INSERT INTO business_archive.security_audit_dashboard_rollup_users(hour,tenant_id,account_id,r4,source,match_model_id,match_model_version,match_policy_ref,match_policy_version,views) VALUES
      ${[
        user(day1 + 0 * hourMs, 't1', 'a1', 'm1', 0b0001),
        user(day1 + 23 * hourMs, 't1', 'a1', 'm1', 0b0100),          // the same user and cell, last hour of the day: bits are OR-ed
        user(day1 + 5 * hourMs, 't1', 'a1', 'm2', 0b0010),           // another cell of the same user: its own row
        user(day1 + 5 * hourMs, 't1', 'a2', 'm1', 0b1000),
        user(day2 + 3 * hourMs, 't1', 'a1', 'm1', 0b0001),           // day 2 is incomplete: no row
      ].join(',')}`);
    await migrateCaseSchema(db);
    const rows = (await db.query<{day: string; tenant_id: string; account_id: string; match_model_id: string; views: number}>(
      `SELECT day::text,tenant_id,account_id,match_model_id,views FROM business_archive.security_audit_dashboard_user_days ORDER BY day,account_id,match_model_id`)).rows;
    assert.deepEqual(rows, [
      {day: '2026-03-01', tenant_id: 't1', account_id: 'a1', match_model_id: 'm1', views: 0b0101},
      {day: '2026-03-01', tenant_id: 't1', account_id: 'a1', match_model_id: 'm2', views: 0b0010},
      {day: '2026-03-01', tenant_id: 't1', account_id: 'a2', match_model_id: 'm1', views: 0b1000},
    ]);
  });
});
test('the migration on a database without any built hour leaves the table empty', async () => {
  await withCaseDatabase(async db => {
    await rewind(db);
    await migrateCaseSchema(db);
    assert.equal(Number((await db.query<{n: string}>('SELECT count(*) n FROM business_archive.security_audit_dashboard_user_days')).rows[0].n), 0);
  });
});
