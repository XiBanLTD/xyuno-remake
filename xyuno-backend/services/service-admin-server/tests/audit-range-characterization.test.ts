import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { temporaryPostgres } from './helpers/postgres.js';
import { PgAndSqliteAuditRangeRepository } from '../src/data/audit-range-repository.js';
import { AuditRangeService } from '../src/business/audit-range.js';
import { LegacyPgAuditRangeRepository } from './helpers/audit-range-legacy.js';
import type { AuditCursor, AuditRange, AuditRangeItem, AuditRangeRepository } from '../src/ports/audit.js';
import type { Principal } from '../src/ports/bootstrap.js';
import {
  ddl, expectedAggregate, expectedItems, expectedOrder, load, makeRow, makeRows, normalAggregate, prng, randomFilters, zoneOffsets,
  type Item, type Row, type Zone,
} from './helpers/audit-range-fixture.js';

// Characterization of the audit range (aggregate and list) over the five platform.* source tables, whose created_at is TEXT written by the
// Python control plane (default 'YYYY-MM-DDTHH:MM:SSZ') but may hold other texts. Three views of the same behaviour:
//   1. an independent oracle (instant denoted by the text lies in [from,to)),
//   2. the pre-change SQL kept in helpers/audit-range-legacy.ts, compared field by field,
//   3. hand-written boundary rows with the expected ids written out.
// The suite passes unchanged before and after the predicate is split into canonical and other branches.

const seeds = Number(process.env.AUDIT_RANGE_SEEDS ?? 24);
const zones = Object.keys(zoneOffsets) as Zone[];
const root: Principal = { id: 'root', name: 'root', role: 'superadmin' } as Principal;
const dealer = (id: string) => ({ id, name: id, role: 'dealer' }) as Principal;

function database(t: TestContext) {
  const temp = temporaryPostgres();
  // The session TimeZone decides how zone-less texts are read; it must not change anything else.
  const pools = Object.fromEntries(zones.map(zone => [zone, new pg.Pool({ ...temp.config, options: `-c TimeZone=${zone}`, max: 2 })])) as Record<Zone, pg.Pool>;
  t.after(async () => { await Promise.all(Object.values(pools).map(pool => pool.end())); temp.close(); });
  return { temp, pools, ready: pools.UTC.query(ddl) };
}
const iso = (ms: number) => new Date(ms).toISOString();

async function traverse(repository: AuditRangeRepository, actor: string | undefined, range: AuditRange, limit: number) {
  const pages: AuditRangeItem[][] = [];
  let cursor: AuditCursor | undefined;
  do {
    const page = await repository.page(actor, range, cursor, limit);
    pages.push(page);
    const last = page.at(-1);
    if (page.length < limit || !last) break;
    cursor = { ...(range.order && { value: String(last[range.order.field]) }), created_at: last.created_at, sort_key: last.sort_key };
    assert.ok(pages.length < 200);
  } while (true);
  return pages;
}

test('audit range boundary instants: from inclusive, to exclusive, milliseconds in as_of, texts that denote other instants', async (t) => {
  const { pools, ready } = database(t);
  await ready;
  const pool = pools['Asia/Shanghai'], rand = prng(7);
  // Beijing day 2026-11-18 is [2026-11-17T16:00:00Z, 2026-11-18T16:00:00Z); as_of cuts it at 10:00:30.500Z (and, second case, at 10:00:30Z).
  const rowsOf: [string | null, number | null, string][] = [
    ['2026-11-17T15:59:59Z', Date.parse('2026-11-17T15:59:59Z'), 'canonical one second before from'],
    ['2026-11-17T16:00:00Z', Date.parse('2026-11-17T16:00:00Z'), 'canonical at from'],
    ['2026-11-17T16:00:00.000Z', Date.parse('2026-11-17T16:00:00Z'), 'milliseconds text at from'],
    ['2026-11-17T15:59:59.999Z', Date.parse('2026-11-17T15:59:59.999Z'), 'milliseconds text just before from'],
    ['2026-11-18T10:00:00Z', Date.parse('2026-11-18T10:00:00Z'), 'canonical inside'],
    ['2026-11-18T10:00:30Z', Date.parse('2026-11-18T10:00:30Z'), 'canonical in the second of as_of'],
    ['2026-11-18T10:00:31Z', Date.parse('2026-11-18T10:00:31Z'), 'canonical after as_of'],
    ['2026-11-18T10:00:30.499Z', Date.parse('2026-11-18T10:00:30.499Z'), 'milliseconds text before as_of'],
    ['2026-11-18T10:00:30.500Z', Date.parse('2026-11-18T10:00:30.500Z'), 'milliseconds text at as_of'],
    ['2026-11-18T10:00:30.501Z', Date.parse('2026-11-18T10:00:30.501Z'), 'milliseconds text after as_of'],
    ['2026-11-18 18:00:30+08', Date.parse('2026-11-18T10:00:30Z'), 'offset text at 10:00:30Z'],
    ['2026-11-18T18:00:30.250+08:00', Date.parse('2026-11-18T10:00:30.250Z'), 'offset text with milliseconds'],
    ['2026-11-18 18:00:00', Date.parse('2026-11-18T10:00:00Z'), 'zone-less text read in the session zone (+08)'],
    ['2026-11-18', Date.parse('2026-11-17T16:00:00Z'), 'date only, midnight in the session zone, equals from'],
    ['2026-11-17T24:00:00Z', Date.parse('2026-11-18T00:00:00Z'), '24:00:00 is the next midnight (inside)'],
    ['2026-11-18T24:00:00Z', Date.parse('2026-11-19T00:00:00Z'), '24:00:00 on the 18th is 11-19 00:00 (after to)'],
    ['2026-11-18T09:59:60Z', Date.parse('2026-11-18T10:00:00Z'), 'second 60 rolls over (inside)'],
    ['2026-11-18T23:59:60Z', Date.parse('2026-11-19T00:00:00Z'), 'second 60 rolls over (after to)'],
    ['', null, 'empty'],
    [null, null, 'null'],
  ];
  const rows: Row[] = [];
  rowsOf.forEach(([text, instant], index) => {
    // Same boundary rows in every source and for two owners, so that every table and the owner filter are exercised.
    for (const [offset, table] of (['access_audit', 'sync_jobs', 'voice_registrations', 'voice_deletions', 'voice_previews'] as const).entries())
      rows.push(makeRow(1 + index * 10 + offset, table, index % 2 ? 'a' : 'b', { created_at: text, instant, kind: text === null ? 'null' : text === '' ? 'empty' : 'ms-z' }, rand));
  });
  await load(pool, rows);
  const legacy = new AuditRangeService(new LegacyPgAuditRangeRepository(pool)), current = new AuditRangeService(new PgAndSqliteAuditRangeRepository(pool));
  const now = Date.now;
  Date.now = () => Date.parse('2026-12-01T00:00:00Z');
  t.after(() => { Date.now = now; });
  // Indexes into rowsOf that belong to the range, written out by hand for each as_of. Row i has owner 'a' when i is odd, 'b' when even, in each of the five sources.
  const truth: [string | undefined, number[]][] = [
    ['2026-11-18T10:00:30.500Z', [1, 2, 4, 5, 7, 10, 11, 12, 13, 14, 16]],
    ['2026-11-18T10:00:30Z', [1, 2, 4, 12, 13, 14, 16]],
    ['2026-11-18T10:00:30.001Z', [1, 2, 4, 5, 10, 12, 13, 14, 16]],
    [undefined, [1, 2, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 16]],
  ];
  const indexOf = new Map(rows.map(row => [row.displayId, Math.floor((Number(row.key) - 1) / 10)]));
  for (const [asOf, inside] of truth) {
    const query = (extra: Record<string, string> = {}) => new Map(Object.entries({ from: '2026-11-18', to: '2026-11-18', ...(asOf && { as_of: asOf }), ...extra }));
    const from = Date.parse('2026-11-17T16:00:00Z'), to = asOf ? Date.parse(asOf) : Date.parse('2026-11-18T16:00:00Z');
    for (const actor of [root, dealer('a'), dealer('b')]) {
      const owner = actor.role === 'superadmin' ? undefined : actor.id;
      const mine = inside.filter(index => owner === undefined || (owner === 'a') === (index % 2 === 1));
      const oracle = expectedItems(rows, owner, { from: iso(from), to: iso(to) });
      assert.deepEqual(oracle.map(item => indexOf.get(item.id)!).sort((a, b) => a - b), mine.flatMap(index => Array(5).fill(index)), `${actor.id} oracle at as_of ${asOf}`);
      const summary = await current.read(actor, query({ mode: 'summary' })) as { total: number };
      assert.deepEqual(summary, await legacy.read(actor, query({ mode: 'summary' })));
      assert.equal(summary.total, mine.length * 5, `${actor.id} total at as_of ${asOf}`);
      const ids: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await current.read(actor, query({ limit: '7', ...(cursor && { cursor }) })) as unknown as { items: Pick<Item, 'id'>[]; next_cursor: string | null };
        assert.deepEqual(page, await legacy.read(actor, query({ limit: '7', ...(cursor && { cursor }) })));
        ids.push(...page.items.map(item => item.id));
        cursor = page.next_cursor ?? undefined;
      } while (cursor);
      assert.deepEqual(ids.map(id => indexOf.get(id)!).sort((a, b) => a - b), mine.flatMap(index => Array(5).fill(index)), `${actor.id} list at as_of ${asOf}`);
      assert.deepEqual(ids, expectedOrder(oracle, undefined).map(item => item.id));
    }
  }
});

test('audit range property: random data, ranges, owners, filters and orders agree with the oracle and the pre-change SQL', async (t) => {
  const { pools, ready } = database(t);
  await ready;
  // Guards against a vacuous run: the generator has to put every kind of text inside and outside the ranges.
  const inside = new Map<string, number>(), outside = new Map<string, number>();
  let nonEmpty = 0, cases = 0;
  for (let seed = 1; seed <= seeds; seed++) {
    const zone = zones[seed % zones.length]!, pool = pools[zone], rand = prng(seed * 7919);
    const base = Date.UTC(2026, 9, 1) + rand.int(0, 60) * 86400000;
    const from = base + rand.int(0, 86399) * 1000 + (rand.chance(0.3) ? rand.int(1, 999) : 0);
    const to = from + rand.pick([1000, 1500, 60e3, 3600e3, 86400e3, 3 * 86400e3, 31 * 86400e3, 366 * 86400e3]) + (rand.chance(0.4) ? rand.int(1, 999) : 0);
    const rows = makeRows(rand, zone, from, to, 110);
    for (const row of rows) {
      const bucket = row.instant !== null && row.instant >= from && row.instant < to ? inside : outside;
      bucket.set(row.kind, (bucket.get(row.kind) ?? 0) + 1);
    }
    await load(pool, rows);
    const current = new PgAndSqliteAuditRangeRepository(pool), legacy = new LegacyPgAuditRangeRepository(pool);
    for (const actor of [undefined, 'a', 'b', 'nobody']) {
      for (let round = 0; round < 3; round++) {
        const range: AuditRange = { from: iso(from), to: iso(to), ...(round > 0 && randomFilters(rand, true)) };
        const label = `seed ${seed} ${zone} actor ${actor} round ${round} ${JSON.stringify(range)}`;
        const items = expectedItems(rows, actor, range);
        cases++;
        if (items.length) nonEmpty++;
        const aggregate = await current.aggregate(actor, range);
        assert.deepEqual(normalAggregate(aggregate), expectedAggregate(items), 'aggregate vs oracle: ' + label);
        assert.deepEqual(normalAggregate(aggregate), normalAggregate(await legacy.aggregate(actor, range)), 'aggregate vs pre-change SQL: ' + label);
        const limit = rand.int(1, 30);
        const pages = await traverse(current, actor, range, limit);
        assert.deepEqual(pages, await traverse(legacy, actor, range, limit), 'pages vs pre-change SQL: ' + label);
        assert.deepEqual(pages.flat().map(({ result: _result, ...row }) => row), expectedOrder(items, range.order), 'pages vs oracle: ' + label);
      }
    }
  }
  if (seeds >= 24) {
    assert.ok(nonEmpty > cases * 0.4, `only ${nonEmpty} of ${cases} cases returned rows`);
    for (const kind of ['canon', 'canon-trailing-space', 'canon-lowercase', 'offset', 'space-utc', 'naive', 'ms-z', 'ms-offset', 'date-only', 'hour-24', 'second-60'])
      assert.ok((inside.get(kind) ?? 0) > 0, `no ${kind} text inside a range`);
    for (const kind of ['canon', 'ms-z', 'offset', 'hour-24', 'second-60', 'null', 'empty']) assert.ok((outside.get(kind) ?? 0) > 0, `no ${kind} text outside a range`);
  }
});

test('audit range service property: Beijing day ranges, as_of with milliseconds, summary with previous period and list pages equal the pre-change service', async (t) => {
  const { pools, ready } = database(t);
  await ready;
  const now = Date.now;
  Date.now = () => Date.parse('2026-12-31T00:00:00Z');
  t.after(() => { Date.now = now; });
  const beijing = (ms: number) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10);
  for (let seed = 1; seed <= seeds; seed++) {
    const zone = zones[seed % zones.length]!, pool = pools[zone], rand = prng(seed * 104729);
    const days = rand.pick([1, 1, 2, 3, 7, 31, 366]);
    const start = Date.parse('2026-01-05T00:00:00+08:00') + rand.int(0, 300) * 86400000, finish = start + days * 86400000;
    // as_of anywhere from before the range to after it; undefined reads up to the end of the last day.
    const asOf = rand.chance(0.25) ? undefined : start + rand.int(0, days * 86400 + 86400) * 1000 + (rand.chance(0.6) ? rand.int(0, 999) : 0);
    const to = Math.min(finish, asOf ?? finish);
    const rows = [...makeRows(rand, zone, start, Math.max(to, start + 1), 70), ...makeRows(rand, zone, start - days * 86400000, Math.max(to - days * 86400000, start - days * 86400000 + 1), 40, 1000)];
    await load(pool, rows);
    const current = new AuditRangeService(new PgAndSqliteAuditRangeRepository(pool)), legacy = new AuditRangeService(new LegacyPgAuditRangeRepository(pool));
    for (const actor of [root, dealer('a'), dealer('b')]) {
      const owner = actor.role === 'superadmin' ? undefined : actor.id;
      const base = { from: beijing(start), to: beijing(finish - 86400000), ...(asOf !== undefined && { as_of: iso(asOf) }) };
      const label = `seed ${seed} ${zone} ${actor.id} ${JSON.stringify(base)}`;
      const summaryQuery = (compare: string) => new Map(Object.entries({ ...base, mode: 'summary', compare }));
      for (const compare of ['true', 'false']) {
        const summary = await current.read(actor, summaryQuery(compare)) as { total: number; previous_total: number | null; series: { date: string; count: number }[] };
        assert.deepEqual(summary, await legacy.read(actor, summaryQuery(compare)), 'summary vs pre-change: ' + label);
        const inRange = expectedItems(rows, owner, { from: iso(start), to: iso(to) });
        assert.equal(summary.total, inRange.length, 'summary total vs oracle: ' + label);
        for (const day of summary.series) assert.equal(day.count, inRange.filter(item => beijing(Date.parse(item.created_at)) === day.date).length, 'series ' + day.date + ' ' + label);
        if (compare === 'true')
          assert.equal(summary.previous_total, expectedItems(rows, owner, { from: iso(start - days * 86400000), to: iso(to - days * 86400000) }).length, 'previous total vs oracle: ' + label);
      }
      const filters = randomFilters(rand, true);
      const query = { ...base, limit: String(rand.int(1, 40)), ...(filters.order && { sort: `${filters.order.field}:${filters.order.direction}` }), ...(filters.status && { status: filters.status }),
        ...(filters.statuses && { statuses: filters.statuses.join(',') }), ...(filters.target !== undefined && { target: filters.target }), ...(filters.q && { q: filters.q }),
        ...(rand.chance(0.5) && { with_filter_options: '1' }) };
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const params = new Map(Object.entries({ ...query, ...(cursor && { cursor }) }));
        const page = await current.read(actor, params) as unknown as { items: Pick<Item, 'id'>[]; next_cursor: string | null };
        assert.deepEqual(page, await legacy.read(actor, params), 'list page vs pre-change: ' + label + ' ' + JSON.stringify(query));
        seen.push(...page.items.map(item => item.id));
        cursor = page.next_cursor ?? undefined;
        assert.ok(seen.length <= rows.length);
      } while (cursor);
      const range: AuditRange = { from: iso(start), to: iso(to), ...filters };
      assert.deepEqual(seen, expectedOrder(expectedItems(rows, owner, range), filters.order).map(item => item.id), 'list vs oracle: ' + label + ' ' + JSON.stringify(query));
    }
  }
});

test('audit range service refuses devices and invalid input before reading the sources', async () => {
  let reads = 0;
  const counting: AuditRangeRepository = { aggregate: async () => { reads++; return []; }, page: async () => { reads++; return []; } };
  const service = new AuditRangeService(counting);
  await assert.rejects(service.read({ id: 'd', name: 'd', role: 'device' } as unknown as Principal, new Map([['from', '2026-11-18'], ['to', '2026-11-18']])), { kind: 'forbidden' });
  await assert.rejects(service.read(root, new Map([['from', '2026-11-18'], ['to', '2026-11-18'], ['as_of', 'x']])), { kind: 'invalid' });
  assert.equal(reads, 0);
});

test('audit range with text that looks canonical but is not a date: the whole read fails, whatever the range', async (t) => {
  const { pools, ready } = database(t);
  await ready;
  const pool = pools.UTC, rand = prng(3);
  const from = Date.parse('2026-11-17T16:00:00Z'), to = from + 86400000;
  const rows = makeRows(rand, 'UTC', from, to, 20);
  const bad: Row[] = [];
  for (const [index, text] of ['2026-13-45T00:00:00Z', '2026-02-30T00:00:00Z', '2026-11-18T25:00:00Z', '0000-01-01T00:00:00Z'].entries())
    bad.push(makeRow(500 + index, 'access_audit', 'a', { created_at: text, instant: null, kind: 'canon' }, rand));
  const ranges: AuditRange[] = [{ from: '2026-11-17T00:00:00.000Z', to: '2026-11-18T00:00:00.000Z' }, { from: '2026-10-01T00:00:00.000Z', to: '2026-10-02T00:00:00.000Z' }];
  // drizzle wraps the driver error; the cause carries the PostgreSQL message.
  const outOfRange = (error: unknown) => /date\/time field value out of range/.test(String((error as { cause?: { message?: string } }).cause?.message ?? (error as Error).message));
  for (const [index, row] of bad.entries()) {
    await load(pool, [...rows, row]);
    const repository = new PgAndSqliteAuditRangeRepository(pool), legacy = new LegacyPgAuditRangeRepository(pool);
    // None of these texts is near the ranges, and still the pre-change SQL cannot read the table.
    for (const range of ranges) {
      for (const actor of [undefined, 'a']) {
        await assert.rejects(legacy.aggregate(actor, range), outOfRange, `pre-change SQL ${index} ${range.from} ${actor}`);
        await assert.rejects(repository.aggregate(actor, range), outOfRange, `aggregate ${index} ${range.from} ${actor}`);
        await assert.rejects(repository.page(actor, range, undefined, 10), outOfRange, `page ${index} ${range.from} ${actor}`);
      }
    }
  }
});
