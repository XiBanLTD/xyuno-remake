import type { Pool } from 'pg';
import { auditSortFields, type AuditRange } from '../../src/ports/audit.js';

// Fixture, seeded generator and independent oracle for the audit range tests. The oracle models only what the SQL is supposed to mean:
// a row belongs to the range when the instant its created_at text denotes lies in [from,to). It knows nothing about indexes or text comparison.

export const sourceTables = ['access_audit', 'sync_jobs', 'voice_registrations', 'voice_deletions', 'voice_previews'] as const;
export type SourceTable = typeof sourceTables[number];

export const ddl = `CREATE SCHEMA platform;
CREATE TABLE platform.access_audit(id bigserial PRIMARY KEY,actor_id text,action text,target text,created_at text);
CREATE TABLE platform.sync_jobs(id text PRIMARY KEY,actor_id text,target text,state text,message text,created_at text);
CREATE TABLE platform.voice_registrations(id text,creator_id text,name text,voice_code text,state text,message text,request_id text,created_at text);
CREATE TABLE platform.voice_deletions(id text,creator_id text,voice_code text,state text,message text,request_id text,created_at text);
CREATE TABLE platform.voice_previews(id text,creator_id text,voice_code text,state text,message text,request_id text,created_at text);`;

export function prng(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (low: number, high: number) => low + Math.floor(next() * (high - low + 1)),
    pick: <T>(values: readonly T[]) => values[Math.floor(next() * values.length)]!,
    chance: (probability: number) => next() < probability,
  };
}
export type Random = ReturnType<typeof prng>;

export const zoneOffsets = { 'Asia/Shanghai': 8 * 3600e3, UTC: 0 } as const;
export type Zone = keyof typeof zoneOffsets;

const pad = (value: number, width = 2) => String(value).padStart(width, '0');
// YYYY-MM-DD HH:MM:SS[.mmm] of the wall clock at `offset` from UTC.
function wall(ms: number, offset: number, fraction: boolean) {
  const iso = new Date(ms + offset).toISOString();
  return iso.slice(0, 10) + ' ' + iso.slice(11, fraction ? 23 : 19);
}
const sign = (offset: number) => (offset < 0 ? '-' : '+') + pad(Math.abs(offset) / 3600e3) + ':00';

export type TextKind = 'canon' | 'canon-trailing-space' | 'canon-lowercase' | 'offset' | 'space-utc' | 'naive' | 'ms-z' | 'ms-offset' | 'date-only' | 'hour-24' | 'second-60';
export interface Denoted { text: string; instant: number; kind: TextKind }
// Texts a source may hold that PostgreSQL's timestamptz input accepts, each with the instant it denotes. `naive` and `date-only` use the session TimeZone.
export function denote(ms: number, zone: Zone, rand: Random): Denoted {
  const offset = zoneOffsets[zone];
  const kinds: TextKind[] = [];
  if (ms % 1000 !== 0) kinds.push('ms-z', 'ms-offset');
  else {
    kinds.push('canon', 'canon', 'canon', 'canon', 'canon-trailing-space', 'canon-lowercase', 'offset', 'space-utc', 'naive', 'ms-z', 'ms-offset');
    // Rare instants (midnights, whole minutes) are weighted so that the texts that only look canonical show up in every run.
    if (ms % 86400000 === 0) kinds.push('hour-24', 'hour-24', 'hour-24', 'hour-24');
    if (ms % 60000 === 0) kinds.push('second-60', 'second-60', 'second-60');
    if ((ms + offset) % 86400000 === 0) kinds.push('date-only', 'date-only', 'date-only');
  }
  const kind = rand.pick(kinds);
  const canonical = new Date(ms).toISOString().slice(0, 19) + 'Z';
  const text = {
    canon: canonical,
    'canon-trailing-space': canonical + ' ',
    'canon-lowercase': canonical.toLowerCase(),
    offset: wall(ms, 8 * 3600e3, false).replace(' ', 'T') + sign(8 * 3600e3),
    'space-utc': wall(ms, 0, false) + '+00',
    naive: wall(ms, offset, false),
    'ms-z': new Date(ms).toISOString(),
    'ms-offset': wall(ms, 8 * 3600e3, true).replace(' ', 'T') + sign(8 * 3600e3),
    'date-only': wall(ms, offset, false).slice(0, 10),
    // PostgreSQL reads 24:00:00 and :60 as the following instant, so these look canonical but do not sort like canonical text.
    'hour-24': new Date(ms - 86400000).toISOString().slice(0, 10) + 'T24:00:00Z',
    'second-60': new Date(ms - 60000).toISOString().slice(0, 17) + '60Z',
  }[kind];
  return { text, instant: ms, kind };
}

export interface Row {
  table: SourceTable;
  key: string;
  owner: string;
  created_at: string | null;
  instant: number | null;
  kind: TextKind | 'empty' | 'null';
  action: string;
  target: string;
  status: string;
  displayId: string;
  sortKey: string;
  insert: [string, unknown[]];
}
export interface Item { id: string; sort_key: string; actor_id: string; action: string; target: string; status: string; created_at: string }

const targets = ['app-alpha', 'app-beta', 'App-Gamma', '设备-甲', 'sn-0042', ''];
const states = ['completed', 'failed', 'uncertain', 'running', null] as const;

export function makeRow(index: number, table: SourceTable, owner: string, text: { created_at: string | null; instant: number | null; kind: Row['kind'] }, rand: Random): Row {
  const state = rand.pick(states), target = rand.pick(targets), id = String(index);
  const base = { table, key: id, owner, ...text };
  if (table === 'access_audit') {
    const action = rand.pick(['configure', 'update', 'Delete']);
    return { ...base, action, target, status: 'completed', displayId: 'access:' + id, sortKey: 'access:' + id.padStart(20, '0'),
      insert: ['INSERT INTO platform.access_audit(id,actor_id,action,target,created_at) VALUES($1,$2,$3,$4,$5)', [index, owner, action, target, text.created_at]] };
  }
  if (table === 'sync_jobs') {
    const app = rand.pick(['app-1', 'APP-2', '应用三']);
    return { ...base, action: 'sync_provision', target: app, status: state ?? 'unknown', displayId: 'sync:job-' + id, sortKey: 'sync:job-' + id,
      insert: ['INSERT INTO platform.sync_jobs VALUES($1,$2,$3,$4,$5,$6)', ['job-' + id, owner, JSON.stringify({ action: 'provision', app_id: app }), state, 'm', text.created_at]] };
  }
  if (table === 'voice_registrations') {
    const code = rand.chance(0.5) ? null : 'code-' + (index % 7), name = rand.pick(['Voice', 'voice-two', '音色']);
    return { ...base, action: 'register_voice', target: name + (code === null ? '' : ' · ' + code), status: state ?? 'unknown', displayId: 'voice:r-' + id, sortKey: 'voice:r-' + id,
      insert: ['INSERT INTO platform.voice_registrations VALUES($1,$2,$3,$4,$5,$6,$7,$8)', ['r-' + id, owner, name, code, state, 'm', 'req', text.created_at]] };
  }
  const prefix = table === 'voice_deletions' ? 'voice-delete:' : 'voice-preview:', code = 'vc-' + (index % 5);
  return { ...base, action: table === 'voice_deletions' ? 'delete_voice' : 'preview_voice', target: code, status: state ?? 'unknown', displayId: prefix + 'x-' + id, sortKey: prefix + 'x-' + id,
    insert: [`INSERT INTO platform.${table} VALUES($1,$2,$3,$4,$5,$6,$7)`, ['x-' + id, owner, code, state, 'm', 'req', text.created_at]] };
}

export async function load(pool: Pool, rows: Row[]) {
  await pool.query('TRUNCATE platform.access_audit,platform.sync_jobs,platform.voice_registrations,platform.voice_deletions,platform.voice_previews');
  for (const row of rows) await pool.query(...row.insert);
  await pool.query('ANALYZE');
}

// Rows whose instants cluster around the range edges (every neighbour a second or a millisecond away) plus rows spread over the days around it.
export function makeRows(rand: Random, zone: Zone, from: number, to: number, count: number, start = 1, owners: readonly string[] = ['root', 'a', 'b']): Row[] {
  const snaps: number[] = [];
  for (const edge of [from, to]) for (const delta of [-1000, -1, 0, 1, 999, 1000]) snaps.push(edge + delta);
  snaps.push(Math.ceil(from / 1000) * 1000, Math.floor(from / 1000) * 1000, Math.ceil(to / 1000) * 1000, Math.floor(to / 1000) * 1000);
  snaps.push(Math.ceil(to / 86400000) * 86400000, Math.floor(from / 86400000) * 86400000, Math.ceil(from / 60000) * 60000, Math.ceil(to / 60000) * 60000);
  // Midnights and whole minutes inside the range, the instants where hour-24, second-60 and zone-less date texts denote something other than their digits suggest.
  const offset = zoneOffsets[zone];
  for (const unit of [86400000, 60000])
    for (const edge of [from, to]) snaps.push(Math.ceil(edge / unit) * unit, Math.floor(edge / unit) * unit, Math.ceil(edge / unit) * unit - unit);
  snaps.push(Math.ceil((from + offset) / 86400000) * 86400000 - offset, Math.floor((to + offset) / 86400000) * 86400000 - offset, Math.ceil((to + offset) / 86400000) * 86400000 - offset);
  snaps.push(Math.ceil(from / 86400000) * 86400000 + 86400000, Math.floor(to / 86400000) * 86400000 - 86400000);
  const rows: Row[] = [];
  for (let i = start; i < start + count; i++) {
    const table = rand.pick(sourceTables), owner = rand.pick(owners);
    const roll = rand.next();
    if (roll < 0.06) { rows.push(makeRow(i, table, owner, { created_at: null, instant: null, kind: 'null' }, rand)); continue; }
    if (roll < 0.1) { rows.push(makeRow(i, table, owner, { created_at: '', instant: null, kind: 'empty' }, rand)); continue; }
    let instant: number;
    if (roll < 0.45) instant = rand.pick(snaps);
    else if (roll < 0.55) instant = Math.floor((from + rand.next() * (to - from)) / 1000) * 1000;
    else instant = Math.floor((from - 2 * 86400000 + rand.next() * (to - from + 4 * 86400000)) / 1000) * 1000;
    if (rand.chance(0.15)) instant += rand.int(1, 999);
    const denoted = denote(instant, zone, rand);
    rows.push(makeRow(i, table, owner, { created_at: denoted.text, instant: denoted.instant, kind: denoted.kind }, rand));
  }
  return rows;
}

const asItem = (row: Row): Item => ({ id: row.displayId, sort_key: row.sortKey, actor_id: row.owner, action: row.action, target: row.target, status: row.status,
  created_at: new Date(row.instant!).toISOString() });

export function expectedItems(rows: readonly Row[], actor: string | undefined, range: AuditRange): Item[] {
  const from = Date.parse(range.from), to = Date.parse(range.to);
  return rows
    .filter(row => row.instant !== null && row.instant >= from && row.instant < to && (actor === undefined || row.owner === actor))
    .map(asItem)
    .filter(item => (!range.statuses || range.statuses.includes(item.status)) && (range.status === undefined || item.status === range.status) &&
      (range.target === undefined || item.target === range.target) &&
      (!range.q || [item.id, item.actor_id, item.action, item.target, item.status].join(' ').toLowerCase().includes(range.q.toLowerCase())));
}

// The same normal form for repository aggregates and oracle aggregates; GROUPING SETS output order is unspecified.
export function normalAggregate(items: readonly { kind: string; day: string | null; status: string | null; target: string | null; count: number }[]) {
  return items.map(item => item.kind === 'day' ? `day|${item.day}|${item.status}|${item.count}` : `target|${item.target}|${item.count}`).sort();
}
export function expectedAggregate(items: readonly Item[]) {
  const counts = new Map<string, number>();
  const add = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
  for (const item of items) {
    add(`day|${new Date(Date.parse(item.created_at) + 8 * 3600e3).toISOString().slice(0, 10)}|${item.status}`);
    add(`target|${item.target}`);
  }
  return [...counts].map(([key, count]) => `${key}|${count}`).sort();
}

const bytes = (value: string) => Buffer.from(value);
export function expectedOrder(items: readonly Item[], order: AuditRange['order']): Item[] {
  const field = order?.field ?? 'created_at', direction = order?.direction === 'asc' ? 1 : -1;
  return [...items].sort((a, b) => direction * (Buffer.compare(bytes(a[field]), bytes(b[field])) || Buffer.compare(bytes(a.sort_key), bytes(b.sort_key))));
}

export function randomFilters(rand: Random, order: boolean): Pick<AuditRange, 'order' | 'status' | 'statuses' | 'target' | 'q'> {
  const filters: Pick<AuditRange, 'order' | 'status' | 'statuses' | 'target' | 'q'> = {};
  if (order && rand.chance(0.6)) filters.order = { field: rand.pick(auditSortFields), direction: rand.pick(['asc', 'desc'] as const) };
  if (rand.chance(0.25)) filters.status = rand.pick(['completed', 'failed', 'unknown']);
  if (rand.chance(0.2)) filters.statuses = rand.pick([['failed', 'uncertain'], ['completed'], ['unknown', 'running']]);
  if (rand.chance(0.2)) filters.target = rand.pick(targets);
  if (rand.chance(0.2)) filters.q = rand.pick(['app', 'VOICE', 'sync_', 'a', 'x-1', '设备']);
  return filters;
}
