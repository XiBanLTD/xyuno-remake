import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type { Pool } from 'pg';
import type { AuditRange } from '../src/ports/audit.js';
import { PgAndSqliteAuditRangeRepository } from '../src/data/audit-range-repository.js';

const { Database } = createRequire(import.meta.url)('bun:sqlite');

test('audit range parses result JSON only for returned SQLite rows, preserving filters and cursor order', async (t) => {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE operations(id text PRIMARY KEY,action text,app_code text,sn text,status text,created_at text,result text,actor_id text)');
  const insert = sqlite.query('INSERT INTO operations VALUES(?,?,?,?,?,?,?,?)');
  const fixture = Array.from({ length: 400 }, (_, i) => ({
    id: 'operation:op-' + i,
    sort_key: 'operation:op-' + i,
    actor_id: i % 2 ? 'a' : 'b',
    action: 'update',
    target: i % 3 ? 'app-alpha' : 'app-beta',
    status: i % 4 ? 'completed' : 'failed',
    created_at: '2026-11-18T00:00:00.000Z',
    result: { message: 'message-' + i, request_id: 'request-' + i, code: 'ok' },
  }));
  for (const row of fixture) insert.run(row.id.slice(10), row.action, row.target, '', row.status, row.created_at,
    JSON.stringify({ ...row.result, payload: 'x'.repeat(4000) }), row.actor_id);

  let extractions = 0;
  sqlite.function('json_extract', (value: string, path: string) => {
    extractions++;
    return JSON.parse(value)[path.slice(2)] ?? null;
  });
  // This regression isolates the SQLite source; PostgreSQL returns no rows.
  const repository = new PgAndSqliteAuditRangeRepository({ query: async () => ({ rows: [] }) } as unknown as Pool, sqlite);
  const base = { from: '2026-11-17T00:00:00Z', to: '2026-11-19T00:00:00Z' };
  const ranges: AuditRange[] = [
    base,
    { ...base, order: { field: 'target', direction: 'asc' } },
    { ...base, status: 'completed', target: 'app-alpha', q: 'update', order: { field: 'actor_id', direction: 'desc' } },
  ];
  for (const range of ranges) {
    const field = range.order?.field ?? 'created_at';
    const direction = range.order?.direction === 'asc' ? 1 : -1;
    const expected = fixture.filter(row => row.actor_id === 'a' && (!range.status || row.status === range.status) && (!range.target || row.target === range.target))
      .sort((a, b) => direction * (a[field].localeCompare(b[field]) || a.sort_key.localeCompare(b.sort_key)));
    let cursor;
    for (let offset = 0; offset < 40; offset += 20) {
      extractions = 0;
      const rows = await repository.page('a', range, cursor, 20);
      assert.deepEqual(rows, expected.slice(offset, offset + 20));
      assert.equal(extractions, rows.length * 3, 'result projection must run after LIMIT');
      const last = rows.at(-1)!;
      cursor = { value: String(last[field]), created_at: last.created_at, sort_key: last.sort_key };
    }
    extractions = 0;
    const aggregates = await repository.aggregate('a', range);
    assert.equal(aggregates.filter(row => row.kind === 'target').reduce((n, row) => n + row.count, 0), expected.length);
    assert.equal(extractions, 0);
  }
  extractions = 0;
  assert.deepEqual(await repository.page('a', { ...base, q: 'missing' }, undefined, 20), []);
  assert.equal(extractions, 0);
});
