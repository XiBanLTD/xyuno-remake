import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync, writeFileSync} from 'node:fs';
import {Database} from '../../src/data/database.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {legacyReadAuditUserExport, legacyReadAuditUsers, readAuditUser, readAuditUserExport, readAuditUsers} from '../../src/data/security-audit/users.js';
import type {AuditUsers} from '../../src/business/ports/security-audit.js';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {filter, fixturePeriod, fixtureScopes, fixtureStart, dayMs, hourMs, loadUserAuditFixture} from './helpers/audit-users-fixture.js';
// Characterization of the user audit reads (PG9 design, U1): readAuditUsers, readAuditUser and readAuditUserExport over a fixed dataset, for the
// permission scopes, periods, filters, pages and ties that matter. The responses are stored in tests/fixtures/audit-users.golden.jsonl, one line
// per case, and must stay byte-identical: the pre-aggregated read paths of U5 and U6 replace the implementation behind these functions.
// The golden file was written by the implementation that reads the audit table directly (legacyReadAuditUsers, legacyReadAuditUserExport and
// readAuditUser). Regenerate only after a deliberate behaviour change:
//   UPDATE_AUDIT_USERS_GOLDEN=1 node --import tsx --test tests/split/audit-users-characterization.test.ts
const goldenUrl = new URL('../fixtures/audit-users.golden.jsonl', import.meta.url);
const periods = {
  month: fixturePeriod(0, 30), week: fixturePeriod(18, 7), day: fixturePeriod(12, 1), tail: fixturePeriod(26, 3), future: fixturePeriod(20, 20),
  // Not aligned to Beijing midnight: the pre-aggregated path falls back to the direct read for such a period.
  offset: {...fixturePeriod(10, 3), start_at: new Date(fixtureStart + 10 * dayMs + 5 * hourMs).toISOString(), end_at: new Date(fixtureStart + 13 * dayMs + 5 * hourMs).toISOString()},
};
type Case = {key: string; run: () => Promise<unknown>};
function cases(db: Database): Case[] {
  const list: Case[] = [];
  const scopes = Object.entries(fixtureScopes);
  const users = (scopeName: string, periodName: keyof typeof periods, name: string, f = filter()) =>
    list.push({key: `users|${scopeName}|${periodName}|${name}`, run: () => readAuditUsers(db, fixtureScopes[scopeName], periods[periodName], f)});
  // Every permission scope over three periods: the scope decides tenant, unlinked records, R4 and the realtime hit count.
  for (const [scopeName] of scopes) for (const periodName of ['month', 'week', 'day'] as const) users(scopeName, periodName, 'default');
  for (const periodName of ['tail', 'future', 'offset'] as const) for (const scopeName of ['root', 'tenantAProfile']) users(scopeName, periodName, 'default');
  // Filters, risk modes and pages; page boundaries with several pages, a page past the end, ties in the order.
  for (const scopeName of ['root', 'rootProfile', 'tenantAProfile']) {
    users(scopeName, 'month', 'q=acct', filter(1, 25, 'acct'));
    users(scopeName, 'month', 'q=BETA', filter(1, 25, 'BETA'));
    users(scopeName, 'month', 'q=none', filter(1, 25, 'no-such-account'));
    users(scopeName, 'month', 'risk=risk', filter(1, 25, '', 'risk'));
    users(scopeName, 'month', 'risk=realtime', filter(1, 25, '', 'realtime'));
    users(scopeName, 'month', 'risk=risk&q=tie', filter(1, 25, 'tie', 'risk'));
    for (const page of [1, 2, 3, 4, 9]) users(scopeName, 'month', `size=4&page=${page}`, filter(page, 4));
  }
  users('tenantB', 'month', 'realtime-without-profile', filter(1, 25, '', 'realtime'));
  users('root', 'week', 'size=1&page=2', filter(2, 1));
  users('tenantAProfile', 'week', 'risk=realtime', filter(1, 25, '', 'realtime'));
  // Export: below, at and above the limit, with filters.
  for (const [scopeName] of scopes) list.push({key: `export|${scopeName}|month|default`, run: () => readAuditUserExport(db, fixtureScopes[scopeName], periods.month, filter(), 5000)});
  for (const scopeName of ['root', 'tenantAProfile']) {
    list.push({key: `export|${scopeName}|week|risk`, run: () => readAuditUserExport(db, fixtureScopes[scopeName], periods.week, filter(1, 25, '', 'risk'), 5000)});
    list.push({key: `export|${scopeName}|month|realtime`, run: () => readAuditUserExport(db, fixtureScopes[scopeName], periods.month, filter(1, 25, '', 'realtime'), 5000)});
    list.push({key: `export|${scopeName}|month|q`, run: () => readAuditUserExport(db, fixtureScopes[scopeName], periods.month, filter(1, 25, 'acct'), 5000)});
    list.push({key: `export|${scopeName}|month|limit=5`, run: () => readAuditUserExport(db, fixtureScopes[scopeName], periods.month, filter(), 5)});
    list.push({key: `export|${scopeName}|offset|default`, run: () => readAuditUserExport(db, fixtureScopes[scopeName], periods.offset, filter(), 5000)});
  }
  list.push({key: 'export|root|month|limit=total', run: async () => {
    const total = (await readAuditUserExport(db, fixtureScopes.root, periods.month, filter(), 0)).total;
    return readAuditUserExport(db, fixtureScopes.root, periods.month, filter(), total);
  }});
  list.push({key: 'export|root|month|limit=total-1', run: async () => {
    const total = (await readAuditUserExport(db, fixtureScopes.root, periods.month, filter(), 0)).total;
    return readAuditUserExport(db, fixtureScopes.root, periods.month, filter(), total - 1);
  }});
  // Detail of one user: statistics, labels, risk levels, recent records and the risk profile (only with the profile permission).
  const detail = (scopeName: string, tenant: string, account: string, periodName: keyof typeof periods = 'month') =>
    list.push({key: `user|${scopeName}|${tenant}|${account}|${periodName}`, run: () => readAuditUser(db, fixtureScopes[scopeName], periods[periodName], account, tenant)});
  for (const scopeName of ['tenantA', 'tenantAProfile', 'root', 'rootProfile']) {
    for (const account of ['acct-01', 'labels-user', 'r4-only', 'unit-user', 'publisher-0', 'publisher-1', 'shared', 'tie-a', 'ghost']) detail(scopeName, 'tenant-a', account);
    detail(scopeName, 'tenant-a', 'labels-user', 'day');
    detail(scopeName, 'tenant-a', 'unit-user', 'week');
  }
  for (const scopeName of ['tenantB', 'tenantBProfile', 'root', 'rootProfile']) for (const account of ['r4-mixed', 'shared', 'tie-b']) detail(scopeName, 'tenant-b', account);
  detail('tenantA', 'tenant-b', 'shared');
  return list;
}
const line = (key: string, result: unknown) => JSON.stringify({key, result});
async function withFixture<T>(run: (db: Database) => Promise<T>) {
  const fixture = await localCaseDatabase();
  // The text form of timestamptz values (last_detected_at) depends on the session time zone: fix it for a golden file.
  const db = new Database({...fixture.config, options: '-c timezone=UTC'});
  try {
    await migrateCaseSchema(db);
    await loadUserAuditFixture(db);
    return await run(db);
  } finally {
    await db.close();
    await fixture.close();
  }
}
test('the user audit reads return exactly the stored responses of the fixed dataset', {timeout: 600_000}, async () => {
  await withFixture(async db => {
    const lines: string[] = [];
    const actual: Map<string, string> = new Map();
    for (const {key, run} of cases(db)) {
      const text = line(key, await run());
      assert.ok(!actual.has(key), 'duplicate case ' + key);
      actual.set(key, text);
      lines.push(text);
    }
    if (process.env.UPDATE_AUDIT_USERS_GOLDEN === '1') {
      writeFileSync(goldenUrl, lines.join('\n') + '\n');
      return;
    }
    const expected = readFileSync(goldenUrl, 'utf8').split('\n').filter(Boolean);
    assert.equal(lines.length, expected.length, 'the golden file has one line per case');
    for (const [index, text] of lines.entries()) assert.equal(text, expected[index], 'case ' + text.slice(0, text.indexOf(',"result"')));
    assert.equal(lines.join('\n') + '\n', readFileSync(goldenUrl, 'utf8'), 'byte-identical file');
  });
});
test('the fixed dataset exercises what the golden file is meant to lock', {timeout: 600_000}, async () => {
  await withFixture(async db => {
    const root = await legacyReadAuditUsers(db, fixtureScopes.rootProfile, periods.month, filter(1, 100));
    assert.ok(root.total > 20 && root.items.length === root.total, 'many users on one page');
    assert.ok(root.summary.unlinked_count > 0 && root.unlinked_recent!.length === 8, 'unlinked records and the eight most recent ones');
    assert.ok(root.summary.publication_rejected_count > 0 && root.publication_status.length >= 5, 'several publication statuses: ' + JSON.stringify(root.publication_status));
    assert.ok(root.publication_status.some(item => item.status === '7') && root.publication_status.some(item => item.status === 'unknown'));
    assert.ok(root.items.some(item => item.top_labels.length === 5), 'a user with more than five labels');
    assert.ok(root.items.some(item => (item.realtime_hit_count ?? 0) > 0), 'realtime hits with the profile permission');
    assert.ok(root.items.every(item => 'realtime_hit_count' in item));
    const plain = await legacyReadAuditUsers(db, fixtureScopes.root, periods.month, filter(1, 100));
    assert.ok(plain.items.every(item => !('realtime_hit_count' in item)), 'no realtime_hit_count key without the profile permission');
    assert.ok(plain.items.some(item => item.account_id === 'r4-only') && plain.items.some(item => item.account_id === 'r4-mixed'), 'a superadmin sees R4 users');
    const tenant = await legacyReadAuditUsers(db, fixtureScopes.tenantA, periods.month, filter(1, 100));
    assert.ok(!tenant.items.some(item => item.account_id === 'r4-only'), 'a tenant role without risk review does not see the user with only R4 records');
    assert.ok(tenant.items.every(item => item.tenant_id === 'tenant-a') && tenant.unlinked_recent!.length === 0);
    const ties = root.items.filter(item => item.account_id.startsWith('tie-'));
    assert.equal(ties.length, 4);
    assert.ok(new Set(ties.map(item => item.record_count)).size === 1, 'users with equal counts');
    const tieLabels = root.items.find(item => item.account_id === 'labels-user')!.top_labels;
    assert.ok(tieLabels.some((item, index) => index > 0 && item.count === tieLabels[index - 1].count && item.label.localeCompare(tieLabels[index - 1].label) === 0 && item.label !== tieLabels[index - 1].label),
      'labels that tie under localeCompare: ' + JSON.stringify(tieLabels));
    const week = await legacyReadAuditUsers(db, fixtureScopes.root, periods.week, filter());
    assert.ok(week.summary_comparison.record_count.previous !== null && week.summary_comparison.record_count.current !== null, 'the comparison windows are complete and lie before the period');
    assert.ok(root.overall_trend.some(point => point.complete) && root.overall_trend.some(point => !point.complete), 'complete and incomplete days');
  });
});
test('the read functions return what the legacy implementations return', {timeout: 600_000}, async () => {
  await withFixture(async db => {
    for (const scopeName of ['root', 'tenantAProfile']) {
      const scope = fixtureScopes[scopeName];
      const a = await readAuditUsers(db, scope, periods.month, filter(2, 5)) as AuditUsers;
      const b = await legacyReadAuditUsers(db, scope, periods.month, filter(2, 5));
      assert.equal(JSON.stringify(a), JSON.stringify(b));
      assert.equal(JSON.stringify(await readAuditUserExport(db, scope, periods.month, filter(), 5000)), JSON.stringify(await legacyReadAuditUserExport(db, scope, periods.month, filter(), 5000)));
    }
  });
});
