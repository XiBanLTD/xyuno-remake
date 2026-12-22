import * as fc from 'fast-check';
import type {Database} from '../../../src/data/database.js';
/**
 * Generators for business_archive.metric_values rows and for raw metric items posted to IngestMetrics.receive.
 * Value sets come from src/shared/ingest-metrics.ts (parseMetricItem, metricTypes) and migration 0014-ingest-metrics.sql.
 * The key pools are small so that batch items collide with stored rows and with each other.
 */
export const metricNodes = ['n1', 'n2'] as const;
const tenants = ['t1', 't2'] as const;
const versions = [1, 2] as const;
const dailyKeys = ['dau', 'new', 'logins'] as const;
/** The first two minute strings are the same instant written differently. */
const minuteStarts = ['2026-11-25T08:15:00+08:00', '2026-11-25T00:15:00Z', '2026-11-25T08:16:00+08:00'] as const;
const days = ['2026-11-24', '2026-11-25'] as const;
const watermarks = ['2026-11-25T16:15:00+08:00', '2026-11-25T16:15:00.123Z'] as const;
const dayInstants = ['2026-11-23T16:00:00Z', '2026-11-24T16:00:00Z'] as const;
const minuteInstants = ['2026-11-25T00:15:00Z', '2026-11-25T00:16:00Z'] as const;

/** A number of any magnitude the parser accepts: ints, fractions, tiny and huge, and ones that need exact text conversion. */
const metricNumber = fc.oneof(
  fc.nat(1000), fc.double({min: 0, max: 1e6, noNaN: true}),
  fc.constantFrom(0.1 + 0.2, 1e21, 1e-7, 12345678901234567890, 123456789.123456789, Number.MAX_VALUE, 5e-324));
const metricValue = fc.oneof({weight: 1, arbitrary: fc.constant(null)}, {weight: 5, arbitrary: metricNumber});
const maxBigint = '9223372036854775807';
/** Revisions cluster at 0-4 so higher, equal and lower all occur against the stored rows. */
const revision = fc.oneof({weight: 12, arbitrary: fc.integer({min: 0, max: 4})},
  {weight: 3, arbitrary: fc.integer({min: 0, max: 4}).map(String)}, {weight: 1, arbitrary: fc.constant(maxBigint)});

export interface StoredMetricRow {
  metric: string; metric_version: number; tenant_id: string; grain: 'day' | 'minute'; period_start: string; node_id: string;
  value: number | null; status: 'provisional' | 'final'; fact_watermark: string; revision: string;
}
const storedRow: fc.Arbitrary<StoredMetricRow> = fc.oneof(
  fc.record({metric: fc.constantFrom(...dailyKeys).map(key => 'users.daily.' + key), grain: fc.constant('day' as const), period_start: fc.constantFrom(...dayInstants)}),
  fc.record({metric: fc.constant('accounts.online.online'), grain: fc.constant('minute' as const), period_start: fc.constantFrom(...minuteInstants)}),
).chain(cell => fc.record({
  metric: fc.constant(cell.metric), metric_version: fc.constantFrom(...versions), tenant_id: fc.constantFrom(...tenants),
  grain: fc.constant(cell.grain), period_start: fc.constant(cell.period_start), node_id: fc.constantFrom(...metricNodes),
  value: metricValue, status: fc.constantFrom('provisional' as const, 'final' as const), fact_watermark: fc.constantFrom('2026-11-25T08:15:00Z', '2026-11-24T00:00:00.5Z'),
  revision: fc.integer({min: 0, max: 4}).map(String),
}));
/** Initial metric_values state: distinct cell keys, as the primary key requires. */
export const storedMetricRows = fc.uniqueArray(storedRow, {
  maxLength: 20,
  selector: row => JSON.stringify([row.metric, row.metric_version, row.tenant_id, row.grain, row.period_start, row.node_id]),
});

export async function insertMetricRows(db: Database, rows: readonly StoredMetricRow[]) {
  for (const row of rows) {
    await db.query(`INSERT INTO business_archive.metric_values
        (metric,metric_version,tenant_id,grain,period_start,node_id,value,status,fact_watermark,revision)
      VALUES($1,$2,$3,$4,$5::timestamptz,$6,$7::numeric,$8,$9::timestamptz,$10::bigint)`,
    [row.metric, row.metric_version, row.tenant_id, row.grain, row.period_start, row.node_id,
      row.value === null ? null : String(row.value), row.status, row.fact_watermark, row.revision]);
  }
}

/** Everything in metric_values except received_at, which is set by clock_timestamp() and differs between runs. */
export async function metricRows(db: Database) {
  return (await db.query(`SELECT metric,metric_version,tenant_id,grain,period_start::text,node_id,value::text,status,
    fact_watermark::text,revision::text FROM business_archive.metric_values
    ORDER BY metric,metric_version,tenant_id,grain,period_start,node_id`)).rows;
}

type Item = Record<string, unknown>;
const validItem: fc.Arbitrary<Item> = fc.oneof(
  fc.record({
    type: fc.constant('users.daily'), schema_version: fc.constant(1), metric_version: fc.constantFrom(...versions), tenant_id: fc.constantFrom(...tenants),
    period: fc.constantFrom(...days).map(date => ({grain: 'day', date})), revision, status: fc.constantFrom('provisional', 'final'),
    fact_watermark: fc.constantFrom(...watermarks),
    data: fc.uniqueArray(fc.constantFrom(...dailyKeys), {minLength: 1, maxLength: 3}).chain(keys =>
      fc.tuple(...keys.map(() => metricValue)).map(values => Object.fromEntries(keys.map((key, i) => [key, values[i]])))),
  }),
  fc.record({
    type: fc.constant('accounts.online'), schema_version: fc.constant(1), metric_version: fc.constantFrom(...versions), tenant_id: fc.constantFrom(...tenants),
    period: fc.constantFrom(...minuteStarts).map(start => ({grain: 'minute', start})), revision, status: fc.constantFrom('provisional', 'final'),
    fact_watermark: fc.constantFrom(...watermarks), data: metricValue.map(online => ({online})),
  }),
);

/** Each mutation breaks one rule of parseMetricItem, so rejections carry several different reasons and fields. */
const mutations: readonly ((item: Item) => unknown)[] = [
  () => null, () => 'text', () => [], () => 5,
  item => ({...item, surplus: 1}),
  item => ({...item, schema_version: 2}), item => ({...item, schema_version: '1'}),
  item => ({...item, type: 'users.secret'}), item => ({...item, type: 'constructor'}), item => ({...item, type: 7}),
  item => ({...item, metric_version: 0}), item => ({...item, metric_version: 1.5}), item => ({...item, metric_version: 1001}), item => ({...item, metric_version: '1'}),
  item => ({...item, tenant_id: ''}), item => ({...item, tenant_id: 'x'.repeat(161)}), item => ({...item, tenant_id: 'a\0b'}), item => ({...item, tenant_id: 3}),
  item => ({...item, revision: -1}), item => ({...item, revision: 1.5}), item => ({...item, revision: 'abc'}),
  item => ({...item, revision: '9223372036854775808'}), item => ({...item, revision: 1e30}), item => ({...item, revision: '01'}),
  item => ({...item, status: 'draft'}),
  item => ({...item, fact_watermark: 'not a date'}), item => ({...item, fact_watermark: 5}),
  item => ({...item, period: {grain: item.type === 'users.daily' ? 'minute' : 'day'}}),
  item => ({...item, period: {grain: 'day', date: '2026-02-30'}}), item => ({...item, period: {grain: 'day', date: '2026-2-3'}}),
  item => ({...item, period: {grain: 'minute', start: '2026-11-25T08:15:30+08:00'}}), item => ({...item, period: null}),
  item => ({...item, data: {}}), item => ({...item, data: null}), item => ({...item, data: [1]}),
  item => ({...item, data: {...(item.data as Item), unknown_key: 1}}),
  item => ({...item, data: {[Object.keys(item.data as Item)[0]]: -1}}),
  item => ({...item, data: {[Object.keys(item.data as Item)[0]]: '5'}}),
  item => ({...item, data: {[Object.keys(item.data as Item)[0]]: Infinity}}),
];
const rawItem: fc.Arbitrary<unknown> = fc.oneof(
  {weight: 3, arbitrary: validItem},
  {weight: 1, arbitrary: fc.tuple(validItem, fc.constantFrom(...mutations)).map(([item, mutate]) => mutate(item))},
);
export const metricBatch = fc.array(rawItem, {minLength: 1, maxLength: 12});
export const metricNode = fc.constantFrom(...metricNodes);
