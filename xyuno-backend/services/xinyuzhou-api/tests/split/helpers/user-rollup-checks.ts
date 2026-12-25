import type {Database} from '../../../src/data/database.js';
import type {AuditScope} from '../../../src/business/ports/security-audit.js';
import {PROJECTOR_VERSION, ROLLUP_VERSION, USER_ROLLUP_VERSION} from '../../../src/data/security-audit/dashboard-index.js';
import {fixtureScopes} from './audit-users-fixture.js';
import {assertTablesEqualDirect, type Window} from './user-rollup-reference.js';
/** Shared by the tests of the user part of the Rollup_Builder: which hours and days can be read, and the comparison with the direct read for them. */
const hourMs = 3600000, dayMs = 86400000;
const hourText = (column: string) => `to_char(${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')`;
/** Hours that the user audit may read from the tables: all three versions current, no change-log row, no queued record inside the hour (design 3.6). */
export async function usableUserHours(db: Database): Promise<string[]> {
  return (await db.query<{h: string}>(
    `SELECT ${hourText('b.hour')} AS h FROM business_archive.security_audit_dashboard_rollup_hours b
     WHERE b.rollup_version=$1 AND b.projector_version=$2 AND b.users_rollup_version=$3
      AND NOT EXISTS (SELECT 1 FROM business_archive.security_audit_dashboard_rollup_dirty d WHERE d.hour=b.hour)
      AND NOT EXISTS (SELECT 1 FROM business_archive.security_audit_dashboard_queue q JOIN business_archive.security_audit_records r ON r.id=q.record_id
        WHERE r.request_time>=b.hour AND r.request_time<b.hour+interval '1 hour')
     ORDER BY b.hour`, [ROLLUP_VERSION, PROJECTOR_VERSION, USER_ROLLUP_VERSION])).rows.map(row => row.h);
}
const iso = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z');
const beijingDayStart = (hour: string) => Math.floor((Date.parse(hour) + 8 * hourMs) / dayMs) * dayMs - 8 * hourMs;
/** Beijing days (start, ISO text) all of whose 24 hours are usable. */
export function wholeDays(usable: readonly string[]): string[] {
  const counts = new Map<number, number>();
  for (const hour of usable) counts.set(beijingDayStart(hour), (counts.get(beijingDayStart(hour)) ?? 0) + 1);
  return [...counts].filter(([, count]) => count === 24).map(([day]) => iso(day)).sort();
}
export const allScopes: Record<string, AuditScope> = fixtureScopes;
export const someScopes: Record<string, AuditScope> = {root: fixtureScopes.rootProfile, tenantA: fixtureScopes.tenantA, tenantBProfile: fixtureScopes.tenantBProfile};
/** What was compared by a check, so a test can tell it ran on data. */
export interface Compared {hours: number; days: number; windows: number; users: number}
export const emptyCompared = (): Compared => ({hours: 0, days: 0, windows: 0, users: 0});
/**
 * Every usable hour on its own (or a sample of them), every whole day (from the hour rows and from the day tables), and the run of hours from the first to the last usable
 * hour, each against the direct read of the audit table, for each scope.
 */
export async function assertUsableEqualsDirect(db: Database, scopes: Record<string, AuditScope>, where: string, into: Compared = emptyCompared(), sample = {hours: Infinity, offset: 0}) {
  const usable = await usableUserHours(db);
  // The direct read covers every record of the window: a window with an hour that is not usable would compare the tables with data they do not hold.
  const covered = new Set(usable);
  const holdsRecords = new Set((await db.query<{h: string}>(
    `SELECT DISTINCT ${hourText("date_trunc('hour',request_time,'UTC')")} h FROM business_archive.security_audit_records`)).rows.map(row => row.h));
  // An hour with a marker that is not usable still holds rows (from before its change); it cannot be part of a window either.
  const marked = new Set((await db.query<{h: string}>(`SELECT ${hourText('hour')} h FROM business_archive.security_audit_dashboard_rollup_hours`)).rows.map(row => row.h));
  const window = (start: number, hours: number): Window | undefined => {
    const list = Array.from({length: hours}, (_, index) => iso(start + index * hourMs));
    return list.every(hour => covered.has(hour) || (!holdsRecords.has(hour) && !marked.has(hour))) ? {start: iso(start), end: iso(start + hours * hourMs)} : undefined;
  };
  for (const [name, scope] of Object.entries(scopes)) {
    // A sample of the single hours keeps a generated run affordable; every hour is still part of the whole days and of the run.
    const step = Math.max(1, Math.ceil(usable.length / sample.hours));
    for (const hour of usable.filter((_, index) => index % step === sample.offset % step)) {
      into.users += await assertTablesEqualDirect(db, scope, window(Date.parse(hour), 1)!, 'hours', `${where} hour ${hour} scope ${name}`);
      into.hours++;
    }
    for (const day of wholeDays(usable)) {
      const w = window(Date.parse(day), 24)!;
      into.users += await assertTablesEqualDirect(db, scope, w, 'hours', `${where} day ${day} from hours scope ${name}`);
      into.users += await assertTablesEqualDirect(db, scope, w, 'days', `${where} day ${day} from the day tables scope ${name}`);
      into.days++;
    }
    if (usable.length > 1) {
      const first = Date.parse(usable[0]), last = Date.parse(usable.at(-1)!);
      const w = window(first, (last - first) / hourMs + 1);
      if (w) { into.users += await assertTablesEqualDirect(db, scope, w, 'hours', `${where} run ${w.start}..${w.end} scope ${name}`); into.windows++; }
    }
  }
  return into;
}
