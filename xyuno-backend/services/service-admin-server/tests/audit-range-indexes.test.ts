import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { temporaryPostgres } from './helpers/postgres.js';
import { ddl, sourceTables } from './helpers/audit-range-fixture.js';
import { CANONICAL_CREATED_AT, PgAndSqliteAuditRangeRepository } from '../src/data/audit-range-repository.js';

const script = readFileSync(new URL('../migrations/010-platform-audit-time-indexes.sql', import.meta.url), 'utf8');
const owner = { access_audit: 'actor_id', sync_jobs: 'actor_id', voice_registrations: 'creator_id', voice_deletions: 'creator_id', voice_previews: 'creator_id' } as const;
const canonical = "'^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]Z$'";

test('migration 010 creates the three partial indexes per source, repeatably, and is a no-op for data', async (t) => {
  const temp = temporaryPostgres(), pool = new pg.Pool(temp.config);
  t.after(async () => { await pool.end(); temp.close(); });
  await pool.query(ddl);
  await pool.query(script);
  await pool.query(script);
  const indexes = new Map((await pool.query(`SELECT tablename,indexname,indexdef FROM pg_indexes WHERE schemaname='platform' AND indexname LIKE '%\\_idx'`)).rows
    .map(row => [row.indexname as string, row.indexdef as string]));
  assert.equal(indexes.size, 15);
  for (const table of sourceTables) {
    assert.equal(indexes.get(`${table}_created_canonical_idx`),
      `CREATE INDEX ${table}_created_canonical_idx ON platform.${table} USING btree (created_at COLLATE "C") WHERE (created_at ~ ${canonical}::text)`);
    assert.equal(indexes.get(`${table}_owner_created_canonical_idx`),
      `CREATE INDEX ${table}_owner_created_canonical_idx ON platform.${table} USING btree (${owner[table]}, created_at COLLATE "C") WHERE (created_at ~ ${canonical}::text)`);
    assert.equal(indexes.get(`${table}_created_other_idx`),
      `CREATE INDEX ${table}_created_other_idx ON platform.${table} USING btree (id) WHERE ((created_at <> ''::text) AND (created_at !~ ${canonical}::text))`);
  }
  // Every statement of the script repeats one predicate text; it is also the text the repository has to send for PostgreSQL to use the indexes.
  assert.equal(script.split(canonical).length - 1, 15);
});

test('migration 010 refuses a source whose created_at is not text', async (t) => {
  const temp = temporaryPostgres(), pool = new pg.Pool(temp.config);
  t.after(async () => { await pool.end(); temp.close(); });
  await pool.query(ddl);
  await pool.query('ALTER TABLE platform.voice_previews ALTER COLUMN created_at TYPE timestamptz USING created_at::timestamptz');
  await assert.rejects(pool.query(script), (error: Error) => /operator does not exist/.test(error.message));
});

test('the partial indexes serve the canonical text range of the super administrator and of one dealer, and the other-format index serves the rest', async (t) => {
  const temp = temporaryPostgres(), pool = new pg.Pool(temp.config);
  t.after(async () => { await pool.end(); temp.close(); });
  await pool.query(ddl);
  await pool.query(script);
  await pool.query(`INSERT INTO platform.access_audit(actor_id,action,target,created_at)
    SELECT 'dealer'||(g%50),'change','t'||g,to_char(timestamp '2026-01-01' + g * interval '10 minutes','YYYY-MM-DD"T"HH24:MI:SS"Z"') FROM generate_series(1,60000) g`);
  await pool.query(`INSERT INTO platform.access_audit(actor_id,action,target,created_at) VALUES('dealer1','x','y','2026-03-01 08:00:00+08'),('dealer1','x','y',''),('dealer1','x','y',NULL)`);
  await pool.query('ANALYZE platform.access_audit');
  const plan = async (statement: string, params: unknown[] = []) => JSON.stringify((await pool.query('EXPLAIN (FORMAT JSON) ' + statement, params)).rows[0]['QUERY PLAN']);
  const canonicalRange = `SELECT id FROM platform.access_audit WHERE created_at ~ ${canonical} AND created_at COLLATE "C" >= '2026-03-01T00:00:00Z' AND created_at COLLATE "C" < '2026-03-02T00:00:00Z'`;
  const superadmin = await plan(canonicalRange);
  assert.match(superadmin, /access_audit_(owner_)?created_canonical_idx/);
  assert.ok(!superadmin.includes('Seq Scan'), superadmin);
  const dealer = await plan(canonicalRange + " AND actor_id='dealer7'");
  assert.match(dealer, /access_audit_owner_created_canonical_idx/);
  const other = await plan(`SELECT id FROM platform.access_audit WHERE created_at <> '' AND created_at !~ ${canonical} AND NULLIF(created_at::text,'')::timestamptz >= '2026-03-01'::timestamptz`);
  assert.match(other, /access_audit_created_other_idx/);
  assert.ok(!other.includes('Seq Scan'), other);
  // The predicate really selects what the migration indexed: one non-canonical row, and nothing for the empty and NULL ones.
  assert.equal((await pool.query(`SELECT count(*)::int AS n FROM platform.access_audit WHERE created_at <> '' AND created_at !~ ${canonical}`)).rows[0].n, 1);
});

test('the repository sends the predicate text of migration 010, and its statements are served by the partial indexes', async (t) => {
  assert.equal(`'${CANONICAL_CREATED_AT}'`, canonical);
  const temp = temporaryPostgres(), pool = new pg.Pool({ ...temp.config, max: 1 });
  t.after(async () => { await pool.end(); temp.close(); });
  await pool.query(ddl);
  await pool.query(script);
  await pool.query(`INSERT INTO platform.access_audit(actor_id,action,target,created_at)
    SELECT 'dealer'||(g%50),'change','t'||g,to_char(timestamp '2026-01-01' + g * interval '10 minutes','YYYY-MM-DD"T"HH24:MI:SS"Z"') FROM generate_series(1,60000) g`);
  await pool.query(`INSERT INTO platform.access_audit(actor_id,action,target,created_at) VALUES('dealer1','x','y','2026-03-01 08:00:00+08'),('dealer1','x','y',''),('dealer1','x','y',NULL)`);
  await pool.query('ANALYZE');
  // Every statement the repository sends is recorded (drizzle calls query({text,...}, values)) and planned with the same values.
  const sent: { text: string; values: unknown[] }[] = [];
  const query = pool.query.bind(pool) as (...args: unknown[]) => Promise<pg.QueryResult>;
  (pool as unknown as { query: unknown }).query = (config: { text: string }, values: unknown[]) => { sent.push({ text: config.text, values }); return query(config, values); };
  const repository = new PgAndSqliteAuditRangeRepository(pool);
  const ranges = [
    { from: '2026-03-01T00:00:00.000Z', to: '2026-03-02T00:00:00.000Z' },
    // as_of in the middle of a second: the bound is rounded up for the byte comparison.
    { from: '2026-03-01T00:00:00.000Z', to: '2026-03-01T12:00:30.500Z' },
  ];
  for (const range of ranges) {
    for (const actor of [undefined, 'dealer7']) {
      sent.length = 0;
      await repository.aggregate(actor, range);
      await repository.page(actor, range, undefined, 50);
      assert.equal(sent.length, 2);
      for (const { text, values } of sent) {
        const plan = (await query({ text: 'EXPLAIN (FORMAT JSON) ' + text, values } as never)).rows[0]['QUERY PLAN'][0].Plan;
        const nodes: { 'Node Type': string; 'Relation Name'?: string; 'Index Name'?: string; Plans?: unknown[] }[] = [];
        const walk = (node: (typeof nodes)[number]) => { nodes.push(node); for (const child of (node.Plans ?? []) as (typeof nodes)) walk(child); };
        walk(plan);
        const label = `${range.to} ${actor}`;
        assert.deepEqual(nodes.filter(node => node['Node Type'] === 'Seq Scan' && node['Relation Name'] === 'access_audit').length, 0, 'access_audit is read through an index: ' + label);
        assert.ok(nodes.some(node => node['Index Name']?.startsWith(actor ? 'access_audit_owner_created_canonical' : 'access_audit_created_canonical')), 'canonical index: ' + label);
        assert.ok(nodes.some(node => node['Index Name'] === 'access_audit_created_other_idx'), 'other-format index: ' + label);
        // The list statement stops each source after its first rows (and the aggregate has no Limit at all).
        assert.equal(nodes.filter(node => node['Node Type'] === 'Limit').length, text.includes('LIMIT') ? 6 : 0, 'one Limit per source and one on top: ' + label);
      }
    }
  }
});
