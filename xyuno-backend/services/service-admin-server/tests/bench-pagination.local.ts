// Local-only EXPLAIN (ANALYZE, BUFFERS) baseline for the service-admin pagination backlog items (PG3 audit sources and gw_requests, PG7, PG8, PG9 audit range)
// on a temporary loopback database. The client-side items (PG3 product tables, PG5, PG6, PG9 users and provenance) are in
// services/xinyuzhou-api/tests/bench-pagination.local.ts. Results are written up in docs/PAGINATION_EXPLAIN_BASELINE_20261225.md.
//
// Schema: the service-admin migrations (001, 006-009) create admin_sessions and the service_connection_* tables. The platform tables that the Python control
// plane owns (accounts, access_keys, access_audit, dealer_plans, managed_apps, devices, device_keys, device_deletions, application_routes,
// application_voice_routes, voice_registrations, voice_deletions, voice_previews, sync_jobs) are created with the DDL of the reference source
// (xyuno/apps/webui/access.py, tenancy.py, voices.py, voice_preview.py, storage.py; INTEGER -> BIGINT, id INTEGER PRIMARY KEY -> identity, as platform_db.py translates it) and
// public.gw_requests/gw_users/gw_conversations with the C++ gateway's migration (xyuno/apps/gateway/migrations/001_initial.sql). The Python venv used by
// tests/helpers/legacy-platform.ts is not required.
// Measurement connection: max_parallel_workers_per_gather=0 and jit=off, one connection, warm-up run then median of REPEATS runs of EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON).
// Real code paths (statements captured on the pool): AuditRangeService + PgAndSqliteAuditRangeRepository (PG9), readApplicationAccess + PgApplicationSkRepository (PG8 /api/access),
// ConnectionClients.read + ServiceConnections on PgConnections (PG8 clients). PG3 audit-source statements are copied from data/audit-repository.ts:32 and :37; PG7 orderings are the statements of
// data/service-connections.ts:25, data/admin-auth.ts:298 and data/voices-repository.ts:49, each next to the same statement with `,id` appended as tie-break.
// Scale (SCALE multiplies; basis in the document): 50 dealers, 150 applications, 2,500 devices (large: 200 / 600 / 10,000, LARGE=1); access_audit 300,000 over 366 days;
//   sync_jobs 60,000; voice_registrations 20,000; voice_deletions 5,000; voice_previews 150,000; gw_requests 1,000,000 over 50 tenants and 2,500 users;
//   admin_sessions 50,000 over 250 accounts; service connection clients 50 / 100 / 200 with 2 links, 2 certificates and 3 diagnostics each.
// Env: XINYUZHOU_TEST_PG_BIN=/opt/homebrew/bin XINYUZHOU_TEST_PG_LOOPBACK=1 (as tests/helpers/postgres.ts), ONLY=pg3,pg7,pg8,pg9, REPEATS (default 5), PG9_PHASES (default legacy-noidx,current-noidx,legacy-idx,current-idx), PG9_SESSION_OPTIONS (libpq options of the service pool, e.g. '-c jit=off';
// the EXPLAIN connection always runs with jit=off, so only the wall time of whole requests shows JIT).
// Run: env XINYUZHOU_TEST_PG_BIN=/opt/homebrew/bin XINYUZHOU_TEST_PG_LOOPBACK=1 bun run tests/bench-pagination.local.ts
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, totalmem } from 'node:os';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { temporaryPostgres } from './helpers/postgres.js';
import { PgConnections } from '../src/data/service-connections.js';
import { ConnectionClients } from '../src/business/connection-clients.js';
import { ConnectionOnboarding } from '../src/business/connection-onboarding.js';
import { ServiceConnections } from '../src/business/service-connections.js';
import { validateCatalog } from '../src/business/connection-profiles.js';
import { PgAndSqliteAuditRangeRepository } from '../src/data/audit-range-repository.js';
import { LegacyPgAuditRangeRepository } from './helpers/audit-range-legacy.js';
import { PgApplicationSkRepository } from '../src/data/application-sk-repository.js';
import { AuditRangeService } from '../src/business/audit-range.js';
import { readApplicationAccess } from '../src/business/application-access-read.js';
import type { Connection } from '../src/ports/service-connections.js';
import type { ConnectionOnboardingAdapter } from '../src/ports/connection-onboarding.js';

const REPEATS = Number(process.env.REPEATS ?? 5), ONLY = new Set((process.env.ONLY ?? 'pg3,pg7,pg8,pg9').split(',')), LARGE = process.env.LARGE === '1';
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);
const outDir = new URL('../../../../.runtime/pagination-bench/', import.meta.url);

// ---------- plan summaries ----------
type Summary = { ms: number; planning_ms: number; rows: number; hit: number; read: number; temp: number; seq: string[]; sorts: string[]; index: string[]; max_loops: { node: string; loops: number }; top: string };
function summarise(root: any): Summary {
  const seq: string[] = [], sorts: string[] = [], index = new Set<string>(); let max = { node: '', loops: 1 };
  const walk = (n: any) => {
    const loops = n['Actual Loops'] ?? 1, type = n['Node Type'] as string, relation = n['Relation Name'] as string | undefined;
    if (type.endsWith('Seq Scan')) seq.push(`${relation}（过滤掉 ${((n['Rows Removed by Filter'] ?? 0) * loops).toLocaleString('en')} 行）`);
    if (n['Index Name']) index.add(n['Index Name']);
    if (type === 'Sort') sorts.push(`${n['Sort Method']} ${n['Sort Space Type']} ${n['Sort Space Used']}kB`);
    if (type === 'Incremental Sort') sorts.push(`Incremental ${(n['Full-sort Groups']?.['Sort Methods Used'] ?? []).join('/')}`);
    if (loops > max.loops) max = { node: type + (relation ? ' ' + relation : n['Index Name'] ? ' ' + n['Index Name'] : ''), loops };
    for (const c of n.Plans ?? []) walk(c);
  };
  walk(root.Plan);
  const p = root.Plan;
  return { ms: root['Execution Time'], planning_ms: root['Planning Time'], rows: p['Actual Rows'], hit: p['Shared Hit Blocks'] ?? 0, read: p['Shared Read Blocks'] ?? 0,
    temp: (p['Temp Read Blocks'] ?? 0) + (p['Temp Written Blocks'] ?? 0), seq, sorts, index: [...index], max_loops: max, top: p['Node Type'] };
}
const median = <T extends { ms: number }>(runs: T[]) => [...runs].sort((a, b) => a.ms - b.ms)[Math.floor(runs.length / 2)]!;
async function measure(c: pg.Client, text: string, params: unknown[] = [], repeats = REPEATS): Promise<Summary> {
  await c.query(text, params); // warm-up, result discarded
  const runs: Summary[] = [];
  for (let i = 0; i < repeats; i++) runs.push(summarise((await c.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ' + text, params)).rows[0]['QUERY PLAN'][0]));
  return median(runs);
}
const fmt = (s: Summary) => `${s.ms.toFixed(1)} ms；块 ${(s.hit + s.read).toLocaleString('en')}（读盘 ${s.read.toLocaleString('en')}）；${s.seq.length ? '顺序扫描 ' + s.seq.join('、') : '无顺序扫描'}；${s.sorts.length ? '排序 ' + s.sorts.join('、') : '无排序'}；最大循环 ${s.max_loops.loops.toLocaleString('en')}（${s.max_loops.node || '-'}）`;

// ---------- statement capture on a pool ----------
type Captured = { text: string; values: unknown[]; ms: number };
// Every query of the pool (pool.query and queries on clients from pool.connect) is timed and recorded. Only the promise form is used by the code under test.
function capture(pool: pg.Pool, sink: Captured[]) {
  const connect = pool.connect.bind(pool) as unknown as () => Promise<pg.PoolClient>;
  (pool as unknown as { connect: () => Promise<pg.PoolClient> }).connect = async () => {
    const client = await connect() as pg.PoolClient & { __wrapped?: boolean };
    if (!client.__wrapped) {
      const original = client.query.bind(client) as (q: unknown, v?: unknown) => Promise<unknown>;
      (client as unknown as { query: unknown }).query = async (q: any, v?: any) => {
        const text = typeof q === 'string' ? q : q.text, values = (typeof q === 'string' ? v : q.values ?? v) ?? [], started = performance.now();
        try { return await original(q, v); } finally { sink.push({ text, values, ms: performance.now() - started }); }
      };
      client.__wrapped = true;
    }
    return client;
  };
  (pool as unknown as { query: unknown }).query = async (q: unknown, v?: unknown) => {
    const client = await pool.connect();
    try { return await (client.query as (a: unknown, b?: unknown) => Promise<unknown>)(q, v); } finally { client.release(); }
  };
}
const shape = (text: string) => text.replace(/\s+/g, ' ').replace(/\$\d+/g, '$').replace(/'[^']*'/g, "'?'").slice(0, 110);
function histogram(statements: Captured[]) {
  const map = new Map<string, { n: number; ms: number }>();
  for (const s of statements) { const k = /^(BEGIN|COMMIT|ROLLBACK)/i.test(s.text) ? s.text.trim().toUpperCase() : shape(s.text), e = map.get(k) ?? { n: 0, ms: 0 }; e.n++; e.ms += s.ms; map.set(k, e); }
  return [...map].map(([statement, v]) => ({ statement, count: v.n, total_ms: +v.ms.toFixed(1) })).sort((a, b) => b.count - a.count);
}

// ---------- schema ----------
const platformDdl = `
CREATE SCHEMA platform;
CREATE TABLE platform.accounts (id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, parent_id TEXT, disabled BIGINT NOT NULL DEFAULT 0);
CREATE TABLE platform.access_keys (id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES platform.accounts(id), digest TEXT UNIQUE NOT NULL, expires_at BIGINT NOT NULL, revoked BIGINT NOT NULL DEFAULT 0);
CREATE TABLE platform.access_audit (id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, actor_id TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL,
  created_at TEXT DEFAULT (to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')));
CREATE TABLE platform.dealer_plans (dealer_id TEXT PRIMARY KEY REFERENCES platform.accounts(id), expires_at BIGINT NOT NULL, max_apps BIGINT NOT NULL DEFAULT 10, max_devices BIGINT NOT NULL DEFAULT 0,
  concurrency BIGINT NOT NULL DEFAULT 10, request_quota BIGINT NOT NULL DEFAULT 0, concurrency_max BIGINT NOT NULL DEFAULT 10, concurrency_editable BIGINT NOT NULL DEFAULT 0);
CREATE TABLE platform.managed_apps (id TEXT PRIMARY KEY, dealer_id TEXT NOT NULL REFERENCES platform.accounts(id), name TEXT NOT NULL, config TEXT NOT NULL DEFAULT '{}',
  version BIGINT NOT NULL DEFAULT 1, disabled BIGINT NOT NULL DEFAULT 0, deleted_at BIGINT NOT NULL DEFAULT 0);
CREATE TABLE platform.devices (id TEXT PRIMARY KEY, dealer_id TEXT NOT NULL REFERENCES platform.accounts(id), app_id TEXT NOT NULL REFERENCES platform.managed_apps(id), name TEXT NOT NULL,
  overrides TEXT NOT NULL DEFAULT '{}', disabled BIGINT NOT NULL DEFAULT 0, expires_at BIGINT NOT NULL, request_quota BIGINT NOT NULL DEFAULT 0, concurrency BIGINT NOT NULL DEFAULT 1,
  assignment_version BIGINT NOT NULL DEFAULT 1, legacy BIGINT NOT NULL DEFAULT 0);
CREATE TABLE platform.device_keys (id TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES platform.devices(id), digest TEXT UNIQUE NOT NULL, expires_at BIGINT NOT NULL, revoked BIGINT NOT NULL DEFAULT 0);
CREATE TABLE platform.device_deletions (device_id TEXT PRIMARY KEY REFERENCES platform.devices(id), deleted_at BIGINT NOT NULL);
CREATE TABLE platform.application_routes (app_id TEXT NOT NULL REFERENCES platform.managed_apps(id), sn TEXT NOT NULL, code TEXT NOT NULL, synced_version BIGINT NOT NULL DEFAULT 0, PRIMARY KEY(app_id,sn));
CREATE TABLE platform.application_voice_routes (app_id TEXT NOT NULL REFERENCES platform.managed_apps(id), voice_code TEXT NOT NULL, sn TEXT NOT NULL, code TEXT NOT NULL,
  synced_version BIGINT NOT NULL DEFAULT 0, PRIMARY KEY(app_id,voice_code,sn), UNIQUE(sn,code));
CREATE INDEX devices_dealer ON platform.devices(dealer_id);
CREATE INDEX devices_app ON platform.devices(app_id);
CREATE INDEX managed_apps_dealer ON platform.managed_apps(dealer_id);
CREATE TABLE platform.voice_registrations (id TEXT PRIMARY KEY, creator_id TEXT NOT NULL REFERENCES platform.accounts(id), name TEXT NOT NULL, model TEXT NOT NULL, fingerprint TEXT NOT NULL,
  state TEXT NOT NULL, voice_code TEXT UNIQUE, request_id TEXT, message TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')));
CREATE TABLE platform.voice_deletions (id TEXT PRIMARY KEY, creator_id TEXT NOT NULL REFERENCES platform.accounts(id), registration_id TEXT NOT NULL REFERENCES platform.voice_registrations(id),
  voice_code TEXT NOT NULL, state TEXT NOT NULL, request_id TEXT, message TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')));
CREATE TABLE platform.voice_uploads (job_id TEXT PRIMARY KEY REFERENCES platform.voice_registrations(id), object_key TEXT NOT NULL, cleanup_state TEXT NOT NULL DEFAULT 'pending', cleanup_after DOUBLE PRECISION NOT NULL, attempts BIGINT NOT NULL DEFAULT 0);
CREATE TABLE platform.voice_previews (id TEXT PRIMARY KEY, creator_id TEXT NOT NULL, voice_code TEXT NOT NULL, key_id TEXT, device_id TEXT, state TEXT NOT NULL, text TEXT NOT NULL DEFAULT '',
  request_id TEXT, message TEXT NOT NULL DEFAULT '', expires_at DOUBLE PRECISION NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')));
CREATE INDEX voice_previews_active ON platform.voice_previews(state,creator_id,device_id);
CREATE TABLE platform.sync_jobs (id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, target TEXT NOT NULL, state TEXT NOT NULL, message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')), finished_at TEXT);
CREATE TABLE gw_users (tenant_id text NOT NULL, user_id text NOT NULL, profile jsonb NOT NULL DEFAULT '{}', profile_version bigint NOT NULL DEFAULT 0, PRIMARY KEY (tenant_id,user_id));
CREATE TABLE gw_conversations (id text PRIMARY KEY, tenant_id text NOT NULL, user_id text NOT NULL, model text NOT NULL, instructions text NOT NULL DEFAULT '', revision bigint NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'active', summary text NOT NULL DEFAULT '', covered_through_turn bigint NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id,user_id) REFERENCES gw_users, UNIQUE (tenant_id,user_id,id));
CREATE TABLE gw_requests (tenant_id text NOT NULL, user_id text NOT NULL, id text NOT NULL, conversation_id text, fingerprint text NOT NULL, response_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('running','completed','cancelled','failed')), connection_id text NOT NULL DEFAULT '', key_id text NOT NULL, user_text text NOT NULL, assistant_text text,
  error_code text, profile_eligible boolean NOT NULL DEFAULT false, conversation_revision bigint, created_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz,
  PRIMARY KEY (tenant_id,user_id,id), FOREIGN KEY (tenant_id,user_id) REFERENCES gw_users,
  FOREIGN KEY (tenant_id,user_id,conversation_id) REFERENCES gw_conversations(tenant_id,user_id,id) ON DELETE CASCADE);
CREATE UNIQUE INDEX gw_one_active_request ON gw_requests(conversation_id) WHERE status='running' AND conversation_id IS NOT NULL;`;

const stamp = (secsAgo: string) => `to_char((now()-make_interval(secs=>(${secsAgo})::float8)) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')`;
const YEAR = 366 * 86400;
async function seed(pool: pg.Pool, label: string, statements: string[]) {
  const started = performance.now(), client = await pool.connect();
  try { await client.query('SET session_replication_role=replica'); for (const statement of statements) await client.query(statement); }
  finally { client.release(); }
  log('seeded', label, ((performance.now() - started) / 1000).toFixed(1) + 's');
}
async function seedPlatform(pool: pg.Pool, dealers: number, apps: number, devices: number) {
  await seed(pool, 'accounts', [
    `INSERT INTO platform.accounts(id,name,role,parent_id) VALUES('root','超级管理员','superadmin',NULL)`,
    `INSERT INTO platform.accounts(id,name,role,parent_id) SELECT 'dealer'||g,'代理商'||g,'dealer','root' FROM generate_series(1,${dealers}) g`,
    `INSERT INTO platform.dealer_plans(dealer_id,expires_at) SELECT id,0 FROM platform.accounts`,
    `INSERT INTO platform.access_keys(id,account_id,digest,expires_at) SELECT 'ak'||a.id||'-'||k,a.id,md5(a.id||k),0 FROM platform.accounts a, generate_series(1,3) k`,
    `INSERT INTO platform.managed_apps(id,dealer_id,name,config) SELECT 'pa_'||g,'dealer'||(1+g%${dealers}),'应用'||g,'{"timbre_code":"v0"}' FROM generate_series(1,${apps}) g`,
    `INSERT INTO platform.application_routes(app_id,sn,code,synced_version) SELECT 'pa_'||g,'sn'||g||'_'||r,'app_u_'||g||'_'||r,1 FROM generate_series(1,${apps}) g,generate_series(1,8) r`,
    `INSERT INTO platform.application_voice_routes(app_id,voice_code,sn,code,synced_version) SELECT 'pa_'||g,'v'||v,'vsn'||g||'_'||v,'vapp_u_'||g||'_'||v,1 FROM generate_series(1,${apps}) g,generate_series(1,3) v WHERE g%5=0`,
    `INSERT INTO platform.devices(id,dealer_id,app_id,name,expires_at) SELECT 'dev'||g,'dealer'||(1+(1+g%${apps})%${dealers}),'pa_'||(1+g%${apps}),'设备'||g,0 FROM generate_series(1,${devices}) g`,
    `INSERT INTO platform.device_keys(id,device_id,digest,expires_at,revoked) SELECT 'dk'||g||'_'||k,'dev'||g,md5('d'||g||k),0,CASE WHEN k=1 THEN 1 ELSE 0 END FROM generate_series(1,${devices}) g,generate_series(1,2) k`,
    `INSERT INTO platform.device_deletions(device_id,deleted_at) SELECT 'dev'||g,1 FROM generate_series(1,${Math.round(devices / 20)}) g`,
  ]);
}
async function seedAuditSources(pool: pg.Pool, dealers: number) {
  const owner = (n: number) => `CASE WHEN g%10=0 THEN 'root' ELSE 'dealer'||(1+g%${dealers}) END`;
  await seed(pool, 'audit sources', [
    `INSERT INTO platform.access_audit(actor_id,action,target,created_at) SELECT ${owner(0)},'change','dev'||(g%2500),${stamp(`(g::float8/300000)*${YEAR}`)} FROM generate_series(1,300000) g`,
    `INSERT INTO platform.sync_jobs(id,actor_id,target,state,message,created_at) SELECT 'sj'||g,${owner(0)},'{"action":"push","app_id":"pa_'||(g%150)||'"}',CASE WHEN g%9=0 THEN 'failed' ELSE 'completed' END,'ok',${stamp(`(g::float8/60000)*${YEAR}`)} FROM generate_series(1,60000) g`,
    `INSERT INTO platform.voice_registrations(id,creator_id,name,model,fingerprint,state,voice_code,created_at) SELECT 'vr'||g,'dealer'||(1+g%${dealers}),'音色'||g,'m','f'||g,'completed','vc'||g,${stamp(`(g::float8/20000)*${YEAR}`)} FROM generate_series(1,20000) g`,
    `INSERT INTO platform.voice_deletions(id,creator_id,registration_id,voice_code,state,created_at) SELECT 'vd'||g,'dealer'||(1+g%${dealers}),'vr'||g,'vc'||g,'completed',${stamp(`(g::float8/5000)*${YEAR}`)} FROM generate_series(1,5000) g`,
    `INSERT INTO platform.voice_previews(id,creator_id,voice_code,device_id,state,text,created_at) SELECT 'vp'||g,'dealer'||(1+g%${dealers}),'vc'||(g%20000+1),'dev'||(g%2500+1),'completed','试听文本',${stamp(`(g::float8/150000)*${YEAR}`)} FROM generate_series(1,150000) g`,
  ]);
  // Only the PG3 gw_requests statements read the gateway tables.
  if (ONLY.has('pg3')) await seed(pool, 'gw_requests', [
    `INSERT INTO public.gw_users(tenant_id,user_id) SELECT 'dealer'||(1+u%${dealers}),'user'||u FROM generate_series(0,2499) u`,
    `INSERT INTO public.gw_requests(tenant_id,user_id,id,fingerprint,response_id,status,key_id,user_text,assistant_text,created_at)
       SELECT 'dealer'||(1+(g%2500)%${dealers}),'user'||(g%2500),'req'||g,'fp','resp','completed','k1',repeat('问',20),repeat('答',40),now()-make_interval(secs=>((1000000-g)*2592000.0/1000000)::float8) FROM generate_series(1,1000000) g`,
  ]);
  await pool.query('VACUUM (ANALYZE)');
}

// ---------- main ----------
mkdirSync(outDir, { recursive: true });
const temp = temporaryPostgres(), pool = new pg.Pool({ ...temp.config, max: 4 }), measurement = new pg.Client(temp.config);
const report: Record<string, unknown> = {};
try {
  const started = Date.now(), dealers = LARGE ? 200 : 50, apps = LARGE ? 600 : 150, devices = LARGE ? 10000 : 2500;
  await pool.query(platformDdl);
  for (const file of ['001-admin-auth.sql', '006-service-connections.sql', '007-service-connection-assets.sql', '008-service-connection-agent-identity.sql', '009-service-connection-authorizations.sql'])
    await pool.query(readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8'));
  await seedPlatform(pool, dealers, apps, devices);
  if (ONLY.has('pg3') || ONLY.has('pg9') || ONLY.has('pg7')) await seedAuditSources(pool, dealers);
  await seed(pool, 'admin_sessions', [
    `INSERT INTO platform.admin_sessions(id,digest,account_id,login_method,root_source,created_at,expires_at) SELECT gen_random_uuid(),md5(g::text),CASE WHEN g%250=0 THEN 'root' ELSE 'dealer'||(1+g%${dealers}) END,'password',false,now()-make_interval(secs=>g*600),now()+interval '1 day' FROM generate_series(1,50000) g`,
  ]);
  await measurement.connect();
  await measurement.query('SET max_parallel_workers_per_gather=0'); await measurement.query('SET jit=off'); await measurement.query('SET search_path TO platform, public');
  const settings = Object.fromEntries((await measurement.query(`SELECT name,current_setting(name) AS value FROM pg_settings WHERE name IN ('shared_buffers','work_mem','effective_cache_size','random_page_cost','max_parallel_workers_per_gather','jit')`)).rows.map(r => [r.name, r.value]));
  report.environment = { cpus: cpus().length, memory_gib: +(totalmem() / 2 ** 30).toFixed(0), loadavg_start: loadavg().map(v => +v.toFixed(1)), postgres: (await measurement.query('SHOW server_version')).rows[0].server_version, settings, repeats: REPEATS, large: LARGE, dealers, apps, devices };
  report.tables = (await measurement.query(`SELECT n.nspname||'.'||c.relname AS name,c.reltuples::bigint AS rows,pg_size_pretty(pg_total_relation_size(c.oid)) AS size FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind='r' AND n.nspname IN ('platform','public') AND c.reltuples>1000 ORDER BY pg_total_relation_size(c.oid) DESC LIMIT 20`)).rows;

  // ----- PG3 (service-admin part): audit sources by created_at, gw_requests by (tenant_id, created_at) -----
  if (ONLY.has('pg3')) {
    const audit = (table: string, columns: string, owner: string) => ({
      root: `SELECT ${columns},${owner} AS actor_id FROM platform.${table} ORDER BY ${table}.created_at DESC,${table}.id DESC LIMIT 100`,
      dealer: `SELECT ${columns},${owner} AS actor_id FROM platform.${table} WHERE ${owner}=$1 ORDER BY ${table}.created_at DESC,${table}.id DESC LIMIT 100`,
    });
    const sources = {
      access_audit: audit('access_audit', `'access:' || id::text AS id, action, target, 'completed' AS status, created_at, json_build_object('message','已完成') AS result`, 'actor_id'),
      sync_jobs: audit('sync_jobs', `'sync:' || id AS id,'sync_' || (target::json->>'action') AS action,COALESCE(target::json->>'app_id',target::json->>'app_code',target::json->>'sn','全部应用与设备') AS target,state AS status,created_at,json_build_object('message',message) AS result`, 'actor_id'),
      voice_registrations: audit('voice_registrations', `'voice:' || id AS id,'register_voice' AS action,name || COALESCE(' · ' || voice_code,'') AS target,state AS status,created_at,json_build_object('message',message,'request_id',request_id,'audio_cleanup',(SELECT cleanup_state FROM platform.voice_uploads WHERE job_id=voice_registrations.id)) AS result`, 'creator_id'),
      voice_deletions: audit('voice_deletions', `'voice-delete:' || id AS id,'delete_voice' AS action,voice_code AS target,state AS status,created_at,json_build_object('message',message,'request_id',request_id) AS result`, 'creator_id'),
      voice_previews: audit('voice_previews', `'voice-preview:' || id AS id,'preview_voice' AS action,voice_code AS target,state AS status,created_at,json_build_object('message',message,'request_id',request_id) AS result`, 'creator_id'),
    };
    const rows: unknown[] = [];
    for (const [table, s] of Object.entries(sources)) {
      const cases: [string, string, unknown[]][] = [['超级管理员（全部）', s.root, []], ['代理商 dealer7（仅自己）', s.dealer, ['dealer7']]];
      const ddls = [
        ['created_at（PG3 所列）', `CREATE INDEX bench_created ON platform.${table}(created_at)`],
        ['（补充，PG3 未列）owner,created_at DESC,id DESC', `CREATE INDEX bench_owner ON platform.${table}(${table === 'access_audit' || table === 'sync_jobs' ? 'actor_id' : 'creator_id'},created_at DESC,id DESC)`],
      ] as const;
      const before = []; for (const [label, sql, params] of cases) before.push({ label, summary: await measure(measurement, sql, params) });
      const steps = [];
      for (const [name, ddl] of ddls) {
        const t = performance.now(); await measurement.query(ddl); const build_ms = Math.round(performance.now() - t);
        const index = ddl.split(' ')[2]!, size_mb = +(Number((await measurement.query(`SELECT pg_relation_size('platform.${index}') b`)).rows[0].b) / 1048576).toFixed(1);
        await measurement.query(`ANALYZE platform.${table}`);
        const queries = []; for (const [label, sql, params] of cases) queries.push({ label, summary: await measure(measurement, sql, params) });
        steps.push({ index: name, build_ms, size_mb, queries });
      }
      await measurement.query('DROP INDEX platform.bench_created'); await measurement.query('DROP INDEX platform.bench_owner'); await measurement.query(`ANALYZE platform.${table}`);
      rows.push({ table, rows: Number((await measurement.query(`SELECT count(*) n FROM platform.${table}`)).rows[0].n), before, steps });
      log('PG3 service-admin', table, before.map(b => b.label + ' ' + fmt(b.summary)).join(' || '), '=>', steps.map(st => st.index + ': ' + st.queries.map(q => q.summary.ms.toFixed(1) + ' ms').join('/')).join(' ; '));
    }
    // gw_requests: tenant scope (account detail) and device scope (device detail), PG3 index (tenant_id, created_at) and the full-order variant.
    const gw = [
      ['租户范围（/api/access/detail kind=account）', `SELECT id,user_id,key_id,status,error_code,created_at FROM public.gw_requests WHERE tenant_id=$1 ORDER BY created_at DESC,id DESC,user_id DESC LIMIT 11`, ['dealer7']],
      ['设备范围（kind=device）', `SELECT id,user_id,key_id,status,error_code,created_at FROM public.gw_requests WHERE user_id=$1 AND tenant_id=(SELECT dealer_id FROM platform.devices WHERE id=$2) ORDER BY created_at DESC,id DESC,user_id DESC LIMIT 11`, ['user7', 'dev7']],
    ] as const;
    const gwBefore = []; for (const [label, sql, params] of gw) gwBefore.push({ label, summary: await measure(measurement, sql, [...params]) });
    const gwSteps = [];
    for (const [name, ddl] of [['tenant_id,created_at（PG3 所列）', 'CREATE INDEX bench_gw1 ON public.gw_requests(tenant_id,created_at)'], ['（补充，PG3 未列）tenant_id,created_at DESC,id DESC,user_id DESC', 'CREATE INDEX bench_gw2 ON public.gw_requests(tenant_id,created_at DESC,id DESC,user_id DESC)']] as const) {
      const t = performance.now(); await measurement.query(ddl); const build_ms = Math.round(performance.now() - t);
      const index = ddl.split(' ')[2]!, size_mb = +(Number((await measurement.query(`SELECT pg_relation_size('public.${index}') b`)).rows[0].b) / 1048576).toFixed(1);
      await measurement.query('ANALYZE public.gw_requests');
      const queries = []; for (const [label, sql, params] of gw) queries.push({ label, summary: await measure(measurement, sql, [...params]) });
      gwSteps.push({ index: name, build_ms, size_mb, queries });
    }
    await measurement.query('DROP INDEX public.bench_gw1'); await measurement.query('DROP INDEX public.bench_gw2'); await measurement.query('ANALYZE public.gw_requests');
    rows.push({ table: 'gw_requests', rows: Number((await measurement.query('SELECT count(*) n FROM public.gw_requests')).rows[0].n), before: gwBefore, steps: gwSteps });
    log('PG3 gw_requests', gwBefore.map(b => b.label + ' ' + fmt(b.summary)).join(' || '), '=>', gwSteps.map(st => st.index + ': ' + st.queries.map(q => q.summary.ms.toFixed(1) + ' ms').join('/')).join(' ; '));
    report.pg3 = rows;
  }

  // ----- PG7: ordering with and without the id tie-break -----
  if (ONLY.has('pg7')) {
    // 100 clients with 2 certificates and 3 diagnostics each (600 assets).
    const assetRows = 100 * 6;
    await pool.query(`INSERT INTO platform.service_connection_assets(id,kind,environment,node_id,actor,created_at,state)
      SELECT gen_random_uuid(),(ARRAY['client','certificate','certificate','diagnostic','diagnostic','diagnostic'])[g%6+1],'default','node'||(g%100),'op',now()-make_interval(secs=>g*3600),'{}' FROM generate_series(1,${assetRows}) g`);
    const pairs: [string, string, string, unknown[]][] = [
      ['service_connection_assets（clients/assets 列表）', `SELECT id,kind,environment,node_id,actor,created_at,state FROM platform.service_connection_assets WHERE ($1::text IS NULL OR kind=$1) ORDER BY created_at DESC`, `SELECT id,kind,environment,node_id,actor,created_at,state FROM platform.service_connection_assets WHERE ($1::text IS NULL OR kind=$1) ORDER BY created_at DESC,id DESC`, ['client']],
      ['admin_sessions（会话列表，dealer7，已有索引 account_id,created_at DESC）', `SELECT id,login_method,created_at,expires_at,revoked_at FROM platform.admin_sessions WHERE account_id=$1 ORDER BY created_at DESC LIMIT 100`, `SELECT id,login_method,created_at,expires_at,revoked_at FROM platform.admin_sessions WHERE account_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100`, ['dealer7']],
      ['voice_deletions（dealer7，最近 50 条）', `SELECT * FROM platform.voice_deletions WHERE creator_id=$1 ORDER BY created_at DESC LIMIT 50`, `SELECT * FROM platform.voice_deletions WHERE creator_id=$1 ORDER BY created_at DESC,id DESC LIMIT 50`, ['dealer7']],
      ['voice_deletions（超级管理员，无过滤，最近 50 条）', `SELECT * FROM platform.voice_deletions ORDER BY created_at DESC LIMIT 50`, `SELECT * FROM platform.voice_deletions ORDER BY created_at DESC,id DESC LIMIT 50`, []],
    ];
    const rows: unknown[] = [];
    for (const [label, current, withId, params] of pairs) {
      rows.push({ label, current: await measure(measurement, current, params), with_id: await measure(measurement, withId, params) });
      const r = rows.at(-1) as { current: Summary; with_id: Summary }; log('PG7', label, '现状', fmt(r.current), '| 补 id', fmt(r.with_id));
    }
    report.pg7 = rows;
  }

  // ----- PG8: N+1 in /api/access and in the clients list -----
  if (ONLY.has('pg8')) {
    const out: Record<string, unknown> = {};
    for (const [name, actor] of [['超级管理员', { id: 'root', role: 'superadmin', name: 'root' }], ['代理商 dealer7', { id: 'dealer7', role: 'dealer', name: 'd' }]] as const) {
      const sink: Captured[] = []; const instrumented = new pg.Pool({ ...temp.config, max: 1 }); capture(instrumented, sink);
      const repository = new PgApplicationSkRepository(instrumented as pg.Pool);
      const wall: number[] = []; let counts = { accounts: 0, applications: 0, devices: 0 };
      for (let i = 0; i < REPEATS + 1; i++) { sink.length = 0; const s = performance.now(); const r = await readApplicationAccess(repository as never, actor as never); wall.push(performance.now() - s); counts = { accounts: r.accounts.length, applications: r.applications.length, devices: r.devices.length }; }
      wall.shift(); const statements = sink.length, hist = histogram(sink), sqlMs = sink.reduce((sum, s) => sum + s.ms, 0);
      await instrumented.end();
      // Lower bound: the same data with one statement per entity type (ANY over the ids), measured on the measurement connection.
      const appIds = (await measurement.query(`SELECT array_agg(id) a FROM platform.managed_apps WHERE deleted_at=0 AND ($1::text IS NULL OR dealer_id=$1)`, [actor.role === 'superadmin' ? null : actor.id])).rows[0].a as string[];
      const deviceIds = (await measurement.query(`SELECT array_agg(id) a FROM platform.devices WHERE id NOT IN (SELECT device_id FROM platform.device_deletions) AND ($1::text IS NULL OR dealer_id=$1)`, [actor.role === 'superadmin' ? null : actor.id])).rows[0].a as string[];
      const accountIds = (await measurement.query(`SELECT array_agg(id) a FROM platform.accounts WHERE role IN ('dealer','superadmin') AND ($1::text IS NULL OR id=$1)`, [actor.role === 'superadmin' ? null : actor.id])).rows[0].a as string[];
      const batch = [
        ['routes', `SELECT * FROM platform.application_routes WHERE app_id=ANY($1)`, [appIds]],
        ['voice routes', `SELECT app_id,voice_code,sn,code,synced_version FROM platform.application_voice_routes WHERE app_id=ANY($1)`, [appIds]],
        ['device counts', `SELECT app_id,count(*) FROM platform.devices d WHERE app_id=ANY($1) AND NOT EXISTS(SELECT 1 FROM platform.device_deletions x WHERE x.device_id=d.id) GROUP BY app_id`, [appIds]],
        ['device keys', `SELECT device_id,id,expires_at,revoked FROM platform.device_keys WHERE device_id=ANY($1)`, [deviceIds]],
        ['plans', `SELECT p.*,a.disabled,a.role AS owner_role FROM platform.dealer_plans p JOIN platform.accounts a ON a.id=p.dealer_id WHERE dealer_id=ANY($1)`, [accountIds]],
        ['account keys', `SELECT account_id,id,expires_at,revoked FROM platform.access_keys WHERE account_id=ANY($1)`, [accountIds]],
      ] as const;
      const batched = []; for (const [label, sql, params] of batch) batched.push({ label, summary: await measure(measurement, sql, [...params]) });
      out[name] = { counts, statements_per_request: statements, sql_ms_total: +sqlMs.toFixed(0), wall_ms_median: +[...wall].sort((a, b) => a - b)[Math.floor(wall.length / 2)]!.toFixed(0), histogram: hist.slice(0, 12), batched,
        batched_ms_total: +batched.reduce((s, b) => s + b.summary.ms, 0).toFixed(1) };
      log('PG8 /api/access', name, JSON.stringify(counts), '语句', statements, '整请求', (out[name] as { wall_ms_median: number }).wall_ms_median, 'ms；批量下界 SQL 合计', (out[name] as { batched_ms_total: number }).batched_ms_total, 'ms');
    }
    // Clients list: real ConnectionClients on PgConnections.
    const adapter = (character: string): ConnectionOnboardingAdapter => ({
      capabilities: () => ({ diagnostics: true, certificate_issuing: true, certificate_import: true, allow_loopback: false }), validateTarget: v => v,
      diagnose: async () => { throw Error('unexpected'); },
      certificate: async () => ({ certificate_pem: 'P', chain_pem: 'C', ca_pem: 'A', certificate_ref: 'r' + character, trust_ref: 't' + character, public_key_fingerprint: character.repeat(64),
        certificate: { issuer: 'test', serial: character, fingerprint256: character.repeat(64), not_before: '2026-01-01T00:00:00Z', not_after: '2028-01-01T00:00:00Z', revoked: false } }),
    });
    const clientsOut: unknown[] = [];
    await pool.query("INSERT INTO platform.accounts(id,name,role,disabled) VALUES('op','运维','superadmin',0) ON CONFLICT DO NOTHING");
    for (const [clientCount, generation] of [[50, false], [100, false], [200, false], [100, true]] as const) {
      await pool.query('TRUNCATE platform.service_connection_assets, platform.service_connections, platform.service_connection_agents');
      const sink: Captured[] = []; const instrumented = new pg.Pool({ ...temp.config, max: 1 }); capture(instrumented, sink);
      const repository = new PgConnections(instrumented), seedRepository = new PgConnections(pool);
      const data = new ConnectionOnboarding(repository, adapter('a')), control = new ConnectionOnboarding(repository, adapter('b'));
      const service = new ServiceConnections(validateCatalog({ nodes: [], profiles: [] }), repository);
      const deliveries = generation ? ({ inspect: async () => undefined, prepare: async () => { throw Error('unused'); }, archive: async () => Buffer.alloc(0) } as never) : undefined;
      const clients = new ConnectionClients(repository, service, data, control, 'default', 'bootstrap-service-v1', { control: { address: '192.0.2.1', port: 18446, servername: 'control.test', fingerprint: 'c'.repeat(64) } }, deliveries);
      service.clientFacade = clients;
      // As in production, one connection per direction is shared by every client of the environment; its state grows with the clients
      // (a revision profile with two bindings per client, four operations and six audit entries per client). Certificate assets carry PEM material (~4 KB).
      const pem = 'MIIC' + 'x'.repeat(1100), stamp = new Date().toISOString();
      const certificate = (id: string, purpose: string, node: string) => ({ id, kind: 'certificate' as const, environment: 'default', node_id: node, actor: 'op', created_at: stamp,
        state: { status: 'complete', purpose, reason: '管理员显式后台生成', result: { certificate_pem: pem, chain_pem: pem, ca_pem: pem, certificate_ref: 'ref-' + id, trust_ref: 'trust-' + id, public_key_fingerprint: id.replaceAll('-', '').padEnd(64, '0').slice(0, 64),
          certificate: { issuer: 'test', serial: id, fingerprint256: id.replaceAll('-', '').padEnd(64, '0').slice(0, 64), not_before: '2026-01-01T00:00:00Z', not_after: '2028-01-01T00:00:00Z', revoked: false } } } });
      const ids = Array.from({ length: clientCount }, () => ({ data: randomUUID(), control: randomUUID() }));
      const directions = ['business-to-client', 'client-to-business'] as const;
      const shared = directions.map(direction => {
        const operations = Array.from({ length: clientCount * 4 }, (_, n) => ({ operation_id: randomUUID(), kind: n % 2 ? 'activation' : 'test', revision: 1, epoch: 0, version: 1, status: n % 2 ? 'converged' : 'passed', nodes: [], created_by: 'op', authorized_by: 'op', created_at: stamp, test_expires_at: null }));
        const bindings = ids.flatMap((id, i) => (['data', 'control'] as const).map(purpose => ({ node_id: 'node' + i, role: (direction === 'business-to-client' ? 'receiver' : 'caller') as 'receiver' | 'caller', certificate_ref: 'ref-' + id[purpose], trust_ref: 'trust-' + id[purpose], credential_ref: 'bootstrap-service-v1' })));
        const profile = { environment: 'default', direction, profile_id: 'p-' + direction, label: direction, endpoint_refs: [], timeout_profile_ref: 'standard-v1', bindings };
        const audit = Array.from({ length: clientCount * 6 }, (_, n) => ({ actor: 'op', action: 'step-' + n, at: stamp, reason: '边界测试', subject: 'x' }));
        const connection = { id: randomUUID(), name: direction, description: '', environment: 'default', direction, control_version: 1, desired_revision: 1, last_converged_revision: 1, active_operation_id: null, next_revision: 2, epoch: 0,
          revisions: [{ revision: 1, profile_id: profile.profile_id, profile, digest: 'd', source_revision: null, reason: 'seed', created_at: stamp, created_by: 'op' }], operations, audit } as unknown as Connection;
        return { connection, operations };
      });
      for (const { connection } of shared) await seedRepository.transaction(tx => tx.save(connection));
      for (let i = 0; i < clientCount; i++) {
        const links: Record<string, unknown>[] = shared.map(({ connection, operations }) => ({ direction: connection.direction, connection_id: connection.id, revision: 1, operation_id: operations[i * 4 + 1]!.operation_id, status: 'converged' }));
        await seedRepository.transaction(async tx => { await tx.saveAsset(certificate(ids[i]!.data, 'data', 'node' + i)); await tx.saveAsset(certificate(ids[i]!.control, 'control', 'node' + i)); });
        for (let d = 0; d < 3; d++) await seedRepository.transaction(tx => tx.saveAsset({ id: randomUUID(), kind: 'diagnostic', environment: 'default', node_id: 'node' + i, actor: 'op', created_at: new Date(Date.now() - d * 3600e3).toISOString(), state: { status: 'complete', target: 'node' + i, result: { layers: Array.from({ length: 4 }, (_, n) => ({ name: 'layer' + n, ok: true, detail: 'x'.repeat(200) })) } } } as never));
        await seedRepository.transaction(tx => tx.saveAsset({ id: randomUUID(), kind: 'client', environment: 'default', node_id: 'node' + i, actor: 'op', created_at: new Date(Date.now() - i * 60e3).toISOString(),
          state: { address: '192.0.2.' + (i % 250), description: '节点 ' + i, port: 18443, servername: 'node' + i, candidate_port: 18444, connect_timeout_ms: 3000, request_timeout_ms: 10000, control_version: 1, updated_at: stamp,
            diagnostics: [], certificates: [], data_certificate_id: ids[i]!.data, control_certificate_id: ids[i]!.control, links, status: 'converged', runs: [] } } as never));
      }
      await pool.query('ANALYZE platform.service_connection_assets, platform.service_connections');
      const stateBytes = Number((await pool.query('SELECT (SELECT sum(pg_column_size(state)) FROM platform.service_connection_assets) AS assets,(SELECT sum(pg_column_size(state)) FROM platform.service_connections) AS connections')).rows[0].assets);
      const wall: number[] = []; let total = 0, items = 0;
      for (let i = 0; i < 4; i++) { sink.length = 0; const s = performance.now(); const r = await clients.read('op', [], new URLSearchParams('page=1&page_size=20'), undefined) as { total: number; items: unknown[] }; wall.push(performance.now() - s); total = r.total; items = r.items.length; }
      wall.shift();
      const hist = histogram(sink), sqlMs = sink.reduce((sum, s) => sum + s.ms, 0), transactions = sink.filter(s => /^BEGIN/i.test(s.text)).length;
      const lockCount = sink.filter(s => /pg_advisory_xact_lock/.test(s.text)).length;
      await instrumented.end();
      clientsOut.push({ clients: clientCount, generation_available: generation, asset_state_bytes: stateBytes, total, returned: items, statements: sink.length, transactions, advisory_locks: lockCount, sql_ms_total: +sqlMs.toFixed(0), wall_ms_median: +[...wall].sort((a, b) => a - b)[1]!.toFixed(0), histogram: hist.slice(0, 8) });
      const last = clientsOut.at(-1) as { statements: number; transactions: number; wall_ms_median: number };
      log('PG8 clients', clientCount, generation ? '（含证书签发能力）' : '', '语句', last.statements, '事务', last.transactions, '整请求', last.wall_ms_median, 'ms，返回', items, '/', total);
    }
    out.clients = clientsOut; report.pg8 = out;
  }

  // ----- PG9: audit range (every page request runs aggregate and page) -----
  if (ONLY.has('pg9')) {
    const out: unknown[] = [];
    const iso = (offset: number) => new Date(Date.now() + 8 * 3600e3 + offset * 86400e3).toISOString().slice(0, 10);
    const root = { id: 'root', role: 'superadmin', name: 'root' }, dealer7 = { id: 'dealer7', role: 'dealer', name: 'd' };
    // [label, actor, query, second page]: with the last flag the scenario first reads page 1 and then measures the page that its next_cursor opens.
    const scenarios: [string, typeof root | typeof dealer7, string, boolean][] = [
      ['超级管理员，最近 30 天，第 1 页（50 条）', root, `from=${iso(-29)}&to=${iso(0)}&limit=50`, false],
      ['超级管理员，最近 366 天，第 1 页（50 条）', root, `from=${iso(-365)}&to=${iso(0)}&limit=50`, false],
      ['超级管理员，最近 366 天，第 2 页（游标）', root, `from=${iso(-365)}&to=${iso(0)}&limit=50`, true],
      ['超级管理员，最近 366 天，汇总模式（含对比期）', root, `from=${iso(-365)}&to=${iso(0)}&mode=summary`, false],
      ['超级管理员，最近 30 天，汇总模式（含对比期）', root, `from=${iso(-29)}&to=${iso(0)}&mode=summary`, false],
      ['超级管理员，最近 32 天，汇总模式（含对比期）', root, `from=${iso(-31)}&to=${iso(0)}&mode=summary`, false],
      ['代理商 dealer7，最近 366 天，汇总模式（含对比期）', dealer7, `from=${iso(-365)}&to=${iso(0)}&mode=summary`, false],
      ['代理商 dealer7，最近 30 天，汇总模式（含对比期）', dealer7, `from=${iso(-29)}&to=${iso(0)}&mode=summary`, false],
      ['代理商 dealer7，最近 30 天，第 1 页', dealer7, `from=${iso(-29)}&to=${iso(0)}&limit=50`, false],
      ['代理商 dealer7，最近 366 天，第 1 页', dealer7, `from=${iso(-365)}&to=${iso(0)}&limit=50`, false],
      ['代理商 dealer7，最近 366 天，按 action 排序，第 1 页', dealer7, `from=${iso(-365)}&to=${iso(0)}&limit=50&sort=action:asc`, false],
      ['短区间：超级管理员，当天，第 1 页', root, `from=${iso(0)}&to=${iso(0)}&limit=50`, false],
      ['短区间：超级管理员，当天，汇总模式', root, `from=${iso(0)}&to=${iso(0)}&mode=summary`, false],
      ['短区间：代理商 dealer7，当天，第 1 页', dealer7, `from=${iso(0)}&to=${iso(0)}&limit=50`, false],
      ['短区间：超级管理员，最近 3 天，第 1 页', root, `from=${iso(-2)}&to=${iso(0)}&limit=50`, false],
    ];
    const migration010 = readFileSync(new URL('../migrations/010-platform-audit-time-indexes.sql', import.meta.url), 'utf8');
    // PG9_PHASES: legacy = the statement before the predicate was split (tests/helpers/audit-range-legacy.ts), current = the repository under test;
    // noidx = the tables as the Python control plane created them, idx = after migration 010. The noidx phases must come first.
    const phases = (process.env.PG9_PHASES ?? 'legacy-noidx,current-noidx,legacy-idx,current-idx').split(',');
    let indexed = false;
    for (const phase of phases) {
      if (phase.endsWith('-idx') && !indexed) {
        await pool.query(migration010); await pool.query('ANALYZE'); indexed = true;
        log('migration 010 applied:', (await measurement.query(`SELECT count(*)::int n, pg_size_pretty(sum(pg_relation_size(indexrelid))) size FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid WHERE c.relname LIKE '%\\_created\\_%idx'`)).rows[0]);
      }
      const sink: Captured[] = []; const instrumented = new pg.Pool({ ...temp.config, max: 1, ...(process.env.PG9_SESSION_OPTIONS && { options: process.env.PG9_SESSION_OPTIONS }) }); capture(instrumented, sink);
      const service = new AuditRangeService(phase.startsWith('legacy') ? new LegacyPgAuditRangeRepository(instrumented) : new PgAndSqliteAuditRangeRepository(instrumented));
      for (const [label, actor, baseQuery, second] of scenarios) {
        let query = baseQuery;
        if (second) {
          const first = await service.read(actor as never, new Map(new URLSearchParams(baseQuery))) as unknown as { next_cursor: string | null };
          query = baseQuery + '&cursor=' + first.next_cursor;
        }
        const wall: number[] = []; let returned = 0, total = 0;
        for (let i = 0; i < 4; i++) { sink.length = 0; const s = performance.now(); const r = await service.read(actor as never, new Map(new URLSearchParams(query))) as { total: number; items?: unknown[] }; wall.push(performance.now() - s); total = r.total; returned = r.items?.length ?? 0; }
        wall.shift();
        const statements = [];
        for (const s of sink.filter(s => /^\s*(select|with)/i.test(s.text))) statements.push({ text: s.text.replace(/\s+/g, ' ').slice(0, 130), summary: await measure(measurement, s.text, s.values, 3), values: s.values.map(String).map(v => v.slice(0, 40)) });
        out.push({ phase, label, query, total_rows_in_range: total, returned, wall_ms_median: +[...wall].sort((a, b) => a - b)[1]!.toFixed(0), statements });
        log('PG9', phase, label, '范围内', total, '条，整请求', (out.at(-1) as { wall_ms_median: number }).wall_ms_median, 'ms，语句', statements.map(s => s.summary.ms.toFixed(0) + 'ms').join('+'));
      }
      await instrumented.end();
    }
    // The plain index PG3 lists on created_at cannot serve the range predicate: the code filters on NULLIF(created_at::text,'')::timestamptz.
    const rangeSql = `SELECT count(*) FROM platform.access_audit WHERE NULLIF(created_at::text,'')::timestamptz >= $1::timestamptz AND NULLIF(created_at::text,'')::timestamptz < $2::timestamptz`;
    const params = [new Date(Date.now() - 30 * 86400e3).toISOString(), new Date(Date.now() + 60e3).toISOString()];
    const beforeIndex = await measure(measurement, rangeSql, params);
    await measurement.query('CREATE INDEX bench_created ON platform.access_audit(created_at)'); await measurement.query('ANALYZE platform.access_audit');
    const afterIndex = await measure(measurement, rangeSql, params);
    await measurement.query('DROP INDEX platform.bench_created'); await measurement.query('ANALYZE platform.access_audit');
    report.pg9 = { scenarios: out, created_at_index_on_range_predicate: { before: beforeIndex, after: afterIndex } };
    log('PG9 范围谓词加 created_at 索引', fmt(beforeIndex), '=>', fmt(afterIndex));
  }
  (report.environment as Record<string, unknown>).loadavg_end = loadavg().map(v => +v.toFixed(1));
  (report.environment as Record<string, unknown>).wall_minutes = +((Date.now() - started) / 60000).toFixed(1);
  const file = new URL(`service-admin-${Date.now()}.json`, outDir); writeFileSync(file, JSON.stringify(report, null, 1)); console.log('结果已写入', file.pathname);
} finally {
  await measurement.end().catch(() => {}); await pool.end(); temp.close();
}
