import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { temporaryPostgres } from './helpers/postgres.js';
import { ORIGINAL_PREDICATE_MIN_SPAN_MS, PgAndSqliteAuditRangeRepository } from '../src/data/audit-range-repository.js';
import { LegacyPgAuditRangeRepository } from './helpers/audit-range-legacy.js';
import type { AuditAggregate, AuditRange } from '../src/ports/audit.js';
import {
  ddl, expectedAggregate, expectedItems, load, makeRow, makeRows, normalAggregate, prng, randomFilters, zoneOffsets,
  type Row, type Zone,
} from './helpers/audit-range-fixture.js';

// aggregate() reads a range longer than ORIGINAL_PREDICATE_MIN_SPAN_MS (31 days) with the predicate it had before the canonical/other split, and a range up to
// that length with the split predicate. Both have to select the same rows. This file locks:
//   1. the two predicates agree field by field, with each other, with the pre-change SQL of tests/helpers/audit-range-legacy.ts and with the oracle,
//      on random data over random range lengths on both sides of the threshold;
//   2. which predicate a given length sends (the statement text), for aggregate() and for page();
//   3. the one known difference, per length: text of the canonical shape that is no date fails an aggregate over a range longer than the threshold wherever the
//      row is (the original behaviour) and fails a shorter one only inside the range.

const seeds = Number(process.env.AUDIT_RANGE_SEEDS ?? 24);
const zones = Object.keys(zoneOffsets) as Zone[];
const threshold = ORIGINAL_PREDICATE_MIN_SPAN_MS;
const day = 86400000;
const iso = (ms: number) => new Date(ms).toISOString();

function database(t: TestContext) {
  const temp = temporaryPostgres();
  // The session TimeZone decides how zone-less texts are read; it must not change anything else.
  const pools = Object.fromEntries(zones.map(zone => [zone, new pg.Pool({ ...temp.config, options: `-c TimeZone=${zone}`, max: 2 })])) as Record<Zone, pg.Pool>;
  t.after(async () => { await Promise.all(Object.values(pools).map(pool => pool.end())); temp.close(); });
  return { temp, pools, ready: pools.UTC.query(ddl) };
}

// The PostgreSQL half of aggregate() with the predicate forced, as the repository itself runs it.
type Forced = { postgresAggregate(actor: string | undefined, range: AuditRange, original: boolean): Promise<AuditAggregate[]> };
const forced = (repository: PgAndSqliteAuditRangeRepository) => repository as unknown as Forced;
const normal = (rows: AuditAggregate[]) => normalAggregate(rows.map(row => ({ ...row, count: Number(row.count) })));

test('aggregate: the split and the original predicate return the same fields for random data and range lengths on both sides of the threshold', async (t) => {
  const { pools, ready } = database(t);
  await ready;
  // Lengths that sit on the threshold, the usual selections, and a random one per seed.
  const fixed = [threshold - 1, threshold, threshold + 1, threshold - day, threshold + day, day, 3 * day, 7 * day, 30 * day, 32 * day, 90 * day, 366 * day];
  let below = 0, above = 0, nonEmpty = 0, cases = 0;
  for (let seed = 1; seed <= seeds; seed++) {
    const zone = zones[seed % zones.length]!, pool = pools[zone], rand = prng(seed * 6007);
    const current = new PgAndSqliteAuditRangeRepository(pool), legacy = new LegacyPgAuditRangeRepository(pool);
    for (const span of [fixed[seed % fixed.length]!, rand.int(3600e3, 60 * day)]) {
      const from = Date.UTC(2026, 0, 1) + rand.int(0, 200) * day + rand.int(0, 86399) * 1000 + (rand.chance(0.3) ? rand.int(1, 999) : 0), to = from + span;
      const rows = makeRows(rand, zone, from, to, 120);
      await load(pool, rows);
      if (span > threshold) above++; else below++;
      for (const actor of [undefined, 'a', 'nobody']) {
        for (let round = 0; round < 2; round++) {
          const range: AuditRange = { from: iso(from), to: iso(to), ...(round > 0 && randomFilters(rand, false)) };
          const label = `seed ${seed} ${zone} span ${span} actor ${actor} ${JSON.stringify(range)}`;
          const items = expectedItems(rows, actor, range);
          cases++;
          if (items.length) nonEmpty++;
          const split = await forced(current).postgresAggregate(actor, range, false), original = await forced(current).postgresAggregate(actor, range, true);
          assert.deepEqual(normal(split), normal(original), 'split vs original predicate: ' + label);
          assert.deepEqual(normal(original), expectedAggregate(items), 'original predicate vs oracle: ' + label);
          assert.deepEqual(normal(original), normalAggregate(await legacy.aggregate(actor, range)), 'original predicate vs pre-change SQL: ' + label);
          // The public method picks by length and returns the same thing whichever it picks.
          assert.deepEqual(normalAggregate(await current.aggregate(actor, range)), normal(original), 'aggregate() vs original predicate: ' + label);
        }
      }
    }
  }
  if (seeds >= 24) {
    assert.ok(below >= 10 && above >= 10, `lengths on both sides of the threshold: ${below} below, ${above} above`);
    assert.ok(nonEmpty > cases * 0.4, `only ${nonEmpty} of ${cases} cases returned rows`);
  }
});

test('aggregate() sends the original predicate for a range longer than 31 days and the split predicate up to it; page() always sends the split predicate', async (t) => {
  const { temp, pools, ready } = database(t);
  await ready;
  assert.equal(threshold, 31 * day);
  const rand = prng(17);
  await load(pools.UTC, makeRows(rand, 'UTC', Date.UTC(2026, 0, 1), Date.UTC(2026, 3, 1), 60));
  const sent: string[] = [];
  const spy = new pg.Pool({ ...temp.config, max: 1 });
  t.after(() => spy.end());
  const original = spy.query.bind(spy) as (...args: unknown[]) => Promise<unknown>;
  (spy as unknown as { query: unknown }).query = (config: { text: string }, ...rest: unknown[]) => { sent.push(config.text); return original(config, ...rest); };
  const repository = new PgAndSqliteAuditRangeRepository(spy);
  // The regular expression of the canonical shape appears in the statement only in the split predicate.
  const split = (text: string) => text.includes('[0-9]{4}-[0-9]{2}') && text.includes('COLLATE "C"');
  const plain = (text: string) => !text.includes('[0-9]{4}') && !text.includes('COLLATE "C"') && text.includes("NULLIF(created_at::text,'')::timestamptz");
  const from = Date.UTC(2026, 0, 1);
  const spans: [string, number, boolean][] = [
    ['one second', 1000, false], ['one day', day, false], ['30 days', 30 * day, false], ['31 days less a millisecond', threshold - 1, false], ['exactly 31 days', threshold, false],
    ['31 days and a millisecond', threshold + 1, true], ['32 days', 32 * day, true], ['366 days', 366 * day, true],
  ];
  for (const actor of [undefined, 'a']) {
    for (const [label, span, wide] of spans) {
      const range: AuditRange = { from: iso(from), to: iso(from + span) };
      sent.length = 0;
      await repository.aggregate(actor, range);
      assert.equal(sent.length, 1, label);
      assert.ok(wide ? plain(sent[0]!) : split(sent[0]!), `aggregate over ${label} sends the ${wide ? 'original' : 'split'} predicate (${actor})`);
      sent.length = 0;
      await repository.page(actor, range, undefined, 20);
      assert.equal(sent.length, 1, label);
      assert.ok(split(sent[0]!), `page over ${label} sends the split predicate (${actor})`);
    }
  }
  // The length is the one of the range as sent, so as_of cutting 40 selected days to 20 keeps the split predicate and a range of 40 uncut days does not.
  sent.length = 0;
  await repository.aggregate(undefined, { from: iso(from), to: iso(from + 20 * day + 30500) });
  await repository.aggregate(undefined, { from: iso(from), to: iso(from + 40 * day) });
  assert.deepEqual(sent.map(split), [true, false]);
});

// A text of the canonical shape that is no date is never converted by the split predicate unless it lies in the byte range, and converted by the original predicate
// wherever it is. See docs/PG9_AUDIT_AGGREGATION_DESIGN_20261226.md 5.2.
const conversionError = (error: unknown) =>
  // drizzle wraps the driver error; the cause carries the PostgreSQL message.
  /date\/time field value out of range|invalid input syntax for type timestamp/.test(String((error as { cause?: { message?: string } }).cause?.message ?? (error as Error).message));

test('aggregate with a canonical-shaped text that is no date: fails wherever the row is for a range longer than 31 days, only inside the range up to 31 days; page is unchanged', async (t) => {
  const { pools, ready } = database(t);
  await ready;
  const pool = pools.UTC, rand = prng(3);
  const repository = new PgAndSqliteAuditRangeRepository(pool);
  const rows = makeRows(rand, 'UTC', Date.UTC(2026, 9, 1), Date.UTC(2026, 9, 2), 20);
  // Ranges whose byte interval does not contain the text (it is in February 2026), by length: [label, span, longer than the threshold].
  const start = Date.UTC(2026, 9, 1);
  const far = (span: number): AuditRange => ({ from: iso(start), to: iso(start + span) });
  const lengths: [string, number, boolean][] = [
    ['one day', day, false], ['30 days', 30 * day, false], ['31 days less a millisecond', threshold - 1, false], ['exactly 31 days', threshold, false],
    ['31 days and a millisecond', threshold + 1, true], ['32 days', 32 * day, true], ['90 days', 90 * day, true], ['366 days', 366 * day, true],
  ];
  const owners = [undefined, 'a'];
  await load(pool, rows);
  const before = new Map<string, { aggregate: string[]; page: unknown }>();
  for (const [label, span] of lengths)
    for (const actor of owners) before.set(label + actor, { aggregate: normalAggregate(await repository.aggregate(actor, far(span))), page: await repository.page(actor, far(span), undefined, 100) });
  await load(pool, [...rows, makeRow(500, 'access_audit', 'a', { created_at: '2026-02-30T00:00:00Z', instant: null, kind: 'canon' }, rand)]);
  for (const [label, span, wide] of lengths) {
    for (const actor of owners) {
      const read = repository.aggregate(actor, far(span));
      if (wide) await assert.rejects(read, conversionError, `${label} ${actor}: the original predicate converts the row`);
      else assert.deepEqual(normalAggregate(await read), before.get(label + actor)!.aggregate, `${label} ${actor}: the split predicate does not reach the row`);
      // page() is the split predicate for every length, so it reads exactly what it read before the row existed.
      assert.deepEqual(await repository.page(actor, far(span), undefined, 100), before.get(label + actor)!.page, `page ${label} ${actor}`);
    }
    // Another owner's rows are all the split predicate reads for it.
    if (!wide) await repository.aggregate('b', far(span));
  }
  // Inside the range the row is read, and reading it fails, whatever the length.
  const inside: [string, number, number][] = [
    ['28 days', Date.UTC(2026, 1, 1), Date.UTC(2026, 2, 1)], ['exactly 31 days', Date.UTC(2026, 1, 1), Date.UTC(2026, 1, 1) + threshold],
    ['90 days', Date.UTC(2026, 0, 15), Date.UTC(2026, 0, 15) + 90 * day], ['366 days', Date.UTC(2025, 6, 1), Date.UTC(2026, 6, 1)],
  ];
  for (const [label, from, to] of inside) {
    for (const actor of owners) await assert.rejects(repository.aggregate(actor, { from: iso(from), to: iso(to) }), conversionError, `inside ${label} ${actor}`);
    if (to - from <= threshold) await repository.aggregate('b', { from: iso(from), to: iso(to) });
  }
});
