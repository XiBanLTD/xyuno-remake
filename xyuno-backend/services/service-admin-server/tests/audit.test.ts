import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import pg from 'pg';
import { temporaryPostgres } from './helpers/postgres.js';
import { bootstrapLegacyPlatform } from './helpers/legacy-platform.js';
import { AuditService } from '../src/business/audit.js';
import { PgAndSqliteAuditRepository } from '../src/data/audit-repository.js';
test('audit and detail match original Python on shared isolated PG/SQLite, including root actions visible to resource owner', async t => {
    const temp = temporaryPostgres(), pool = new pg.Pool(temp.config), dir = mkdtempSync(join(tmpdir(), 'xyuno-audit-'));
    const { Database } = createRequire(import.meta.url)('bun:sqlite');
    const legacy = await bootstrapLegacyPlatform(pool, dir, temp.config), sqlite = new Database(legacy.path);
    t.after(async () => { sqlite.close(); await pool.end(); temp.close(); rmSync(dir, { recursive: true, force: true }); });
    sqlite.exec(`CREATE TABLE operations(id TEXT,action TEXT,app_code TEXT,sn TEXT,status TEXT,created_at TEXT,result TEXT,actor_id TEXT);`);
    sqlite.query('INSERT INTO operations VALUES(?,?,?,?,?,?,?,?)').run('operation', 'update', 'app_u_a', 'sn', 'uncertain', '2026-01-01T00:00:00Z', '{"message":"unknown","license":"never"}', 'root');
    await pool.query(`CREATE TABLE IF NOT EXISTS platform.sync_jobs(id TEXT,actor_id TEXT,target TEXT,state TEXT,message TEXT,created_at TEXT);
        CREATE TABLE IF NOT EXISTS platform.voice_registrations(id TEXT,creator_id TEXT,name TEXT,voice_code TEXT,state TEXT,message TEXT,request_id TEXT,created_at TEXT);
        CREATE TABLE IF NOT EXISTS platform.voice_uploads(job_id TEXT,cleanup_state TEXT);
        CREATE TABLE IF NOT EXISTS platform.voice_deletions(id TEXT,creator_id TEXT,voice_code TEXT,state TEXT,message TEXT,request_id TEXT,created_at TEXT);
        CREATE TABLE IF NOT EXISTS platform.voice_previews(id TEXT,creator_id TEXT,device_id TEXT,voice_code TEXT,state TEXT,message TEXT,request_id TEXT,created_at TEXT);`);
    const root = { id: 'root', name: '超级管理员', role: 'superadmin' } as const;
    const dealer = legacy.run('mutate', { body: { action: 'create_dealer', name: 'audit dealer' } }).ok.dealer_id;
    await pool.query("UPDATE platform.access_audit SET created_at='2026-01-01T00:00:00Z'");
    for (let i = 0; i < 55; i++) await pool.query("INSERT INTO platform.access_audit(actor_id,action,target,created_at) VALUES('root','change',$1,'2026-01-01T00:00:00Z')", [dealer]);
    const service = new AuditService(new PgAndSqliteAuditRepository(pool, sqlite));
    const oracle = (actor: unknown, kind: string, query = {}) => JSON.parse(execFileSync(legacy.python, ['-B', '-c', `import sys,json
sys.path.insert(0,sys.argv[1])
from webui.tenancy import Tenancy
from webui.audit import read_audit
from webui.inspector import read_detail
access=Tenancy.__new__(Tenancy); access.path=sys.argv[2]; access.dsn=sys.argv[3]
body=json.load(sys.stdin)
result=read_audit(access,body['actor']) if body['kind']=='audit' else read_detail(access,body['actor'],{k:[v] for k,v in body['query'].items()})
print(json.dumps(result,ensure_ascii=False))`, process.env.XYUNO_LEGACY_APPS || '/Users/markqin/xb-project/xyuno/apps', legacy.path, `host=${temp.config.host} port=${temp.config.port} user=postgres dbname=postgres`], { input: JSON.stringify({ actor, kind, query }), encoding: 'utf8' }));
    // 默认模式的 has_more 是用户 2026-12-28 授权的新增字段（PG14），旧 Python 没有，所以与 Python 对照时只比较 items，has_more 另行断言。
    const withoutHasMore = ({ has_more, ...rest }: Record<string, unknown>) => rest;
    assert.deepEqual(withoutHasMore(await service.read(root)), oracle(root, 'audit'));
    const owner = { id: dealer, name: 'audit dealer', role: 'dealer' } as const;
    assert.deepEqual(withoutHasMore(await service.read(owner)), oracle(owner, 'audit'));
    assert.equal((await service.read(root)).has_more, false);
    assert.equal((await service.read(owner)).has_more, false);
    // 用户 2026-12-28 决定（PG1）：审计详情每页统一为 10 条，不恢复旧 Python 的 50 条。
    // 其余字段（排序、可见范围、has_more 语义）仍与 Python 一致，所以 Python 的页只取前 10 条比较。
    const pageSize = 10;
    for (const offset of ['0', '10', '50']) {
        const query = { kind: 'account', id: dealer, offset };
        const original = oracle(owner, 'detail', query);
        const actual = await service.detail(owner, new Map(Object.entries(query)));
        assert.deepEqual(actual, { ...original, items: original.items.slice(0, pageSize), has_more: original.items.length > pageSize || original.has_more });
        assert.ok(actual.items.length <= pageSize);
        if (offset !== '50') assert.equal(actual.items.length, pageSize);
    }
    await assert.rejects(service.detail(owner, new Map([['kind', 'account'], ['id', 'root']])), { kind: 'not_found' });
    // 默认模式取最近 100 条：合并后恰好 100 条时没有更多，多 1 条时 has_more 为 true，条数仍为 100。
    const fill = (count: number) => pool.query("INSERT INTO platform.access_audit(actor_id,action,target,created_at) SELECT 'root','change',$1,'2026-01-01T00:00:00Z' FROM generate_series(1,$2)", [dealer, count]);
    const total = async () => Number((await pool.query('SELECT count(*) FROM platform.access_audit')).rows[0].count) + 1; // 加上 SQLite 里的 1 条 operation
    await fill(100 - await total());
    const exact = await service.read(root);
    assert.equal(exact.items.length, 100);
    assert.equal(exact.has_more, false);
    assert.deepEqual(withoutHasMore(exact), oracle(root, 'audit'));
    await fill(1);
    await pool.query("INSERT INTO platform.access_audit(actor_id,action,target,created_at) SELECT $1,'change',$1,'2026-01-01T00:00:00Z' FROM generate_series(1,101)", [dealer]);
    for (const actor of [root, owner]) {
        const truncated = await service.read(actor);
        assert.equal(truncated.items.length, 100);
        assert.equal(truncated.has_more, true);
        assert.deepEqual(withoutHasMore(truncated), oracle(actor, 'audit'));
    }
});
