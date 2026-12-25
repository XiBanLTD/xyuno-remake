import assert from 'node:assert/strict';
import type {PoolClient} from 'pg';
import type {Database} from '../../../src/data/database.js';
import type {AuditPeriod, AuditScope, AuditUserFilter} from '../../../src/business/ports/security-audit.js';
import {PROJECTOR_VERSION} from '../../../src/data/security-audit/dashboard-index.js';
import {legacyReadAuditUserExport, legacyReadAuditUsers, readAuditUserExport, readAuditUsers} from '../../../src/data/security-audit/users.js';
import {planUserHours, rangeStart} from '../../../src/data/security-audit/users-rollup.js';
/**
 * Shared by the tests of the user audit reads over the pre-aggregation (PG9 design, U5 and U6): the comparison of the new reads with the direct read of the
 * audit table field by field and as JSON text (key order and number types), the state of the dashboard projection a read is made in, and a capture of the
 * statements a read sends.
 */
export const everything: AuditUserFilter = {page: 1, page_size: 1000, q: '', risk: 'all'};
export interface Kinds {
  /** reads (lists) made with this many available hours in the plan, whole days, other available hours, Live hours */
  reads: number; withDays: number; withHours: number; withLive: number; allLive: number; mixed: number; users: number; pages: number; exports: number; overLimit: number;
}
export const emptyKinds = (): Kinds => ({reads: 0, withDays: 0, withHours: 0, withLive: 0, allLive: 0, mixed: 0, users: 0, pages: 0, exports: 0, overLimit: 0});
/**
 * The new list and export equal the direct ones for the scope, the period and the filter, and a full list and a limit one below its size. Returns what the
 * read used, so a property can tell that it ran on pre-aggregated data.
 */
export async function assertReadsEqualDirect(db: Database, scope: AuditScope, period: AuditPeriod, filter: AuditUserFilter, where: string, into: Kinds = emptyKinds()) {
  const name = `${where} ${JSON.stringify({scope, period: [period.start_at, period.days], filter})}`;
  const direct = await legacyReadAuditUsers(db, scope, period, filter);
  const fresh = await readAuditUsers(db, scope, period, filter);
  assert.deepStrictEqual(fresh, direct, `list of ${name}`);
  assert.equal(JSON.stringify(fresh), JSON.stringify(direct), `list text of ${name}`);
  const plan = await db.transaction(client => planUserHours(client, period), {readOnlySnapshot: true});
  into.reads++;
  if (plan.days.lo.length) into.withDays++;
  if (plan.hourly.lo.length) into.withHours++;
  if (plan.live.lo.length) into.withLive++;
  if (!plan.available.lo.length) into.allLive++;
  if (plan.available.lo.length && plan.live.lo.length) into.mixed++;
  into.users += direct.items.length;
  if (direct.items.length) into.pages++;
  const exportFilter = {...filter, page: 1, page_size: 25};
  for (const limit of [5000, Math.max(0, direct.total - 1)]) {
    const directExport = await legacyReadAuditUserExport(db, scope, period, exportFilter, limit);
    const freshExport = await readAuditUserExport(db, scope, period, exportFilter, limit);
    assert.deepStrictEqual(freshExport, directExport, `export (limit ${limit}) of ${name}`);
    assert.equal(JSON.stringify(freshExport), JSON.stringify(directExport), `export text (limit ${limit}) of ${name}`);
    into.exports++;
    if (directExport.total > limit) into.overLimit++;
  }
  return into;
}
/** The dashboard projection states a read can be made in: current, a backfill whose covered range starts before / after the range of the read, and an old projector. */
export type ProjectionState = 'current' | 'backfill covers' | 'backfill misses' | 'old';
export async function setProjectionState(db: Database, state: ProjectionState, period: AuditPeriod) {
  const covered = state === 'backfill covers' ? new Date(Date.parse(rangeStart(period)) - 86400000).toISOString() : state === 'backfill misses' ? new Date(Date.parse(period.end_at)).toISOString() : null;
  await db.query(
    'UPDATE business_archive.security_audit_dashboard_state SET projector_version=$1,backfill_target=$2,covered_from=$3::timestamptz,backfill_cursor=NULL WHERE singleton',
    [state === 'current' ? PROJECTOR_VERSION : 0, state === 'current' || state === 'old' ? 0 : PROJECTOR_VERSION, covered]);
}
/** The statements of the transactions `fn` runs on `db`, in order. */
export async function capture<T>(db: Database, fn: () => Promise<T>): Promise<{result: T; statements: string[]}> {
  const statements: string[] = [];
  const original = db.transaction.bind(db);
  (db as unknown as {transaction: unknown}).transaction = (run: (client: PoolClient) => Promise<unknown>, options?: object) => original(async client => run(new Proxy(client, {
    get(target, property) {
      if (property === 'query') return (query: unknown, values?: unknown[]) => { statements.push(typeof query === 'string' ? query : (query as {text: string}).text); return (target.query as (a: unknown, b?: unknown) => unknown)(query, values); };
      const member = (target as unknown as Record<string | symbol, unknown>)[property];
      return typeof member === 'function' ? member.bind(target) : member;
    },
  })), options);
  try { return {result: await fn(), statements}; } finally { (db as unknown as {transaction: unknown}).transaction = original; }
}
