import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import pg from 'pg';
import { temporaryPostgres } from './helpers/postgres.js';
import { DatabaseInspectionService } from '../src/business/database-inspection.js';
import { ReadonlyDatabaseInspectionRepository } from '../src/data/database-inspection-repository.js';
// Q14（D3 用户 2026-12-28 授权）：数据库检查的关键字搜索下推到查询，总数、分页与搜索条件一致。
// 这是 Node 端新增的参数；旧 Python 管理服务没有 q，所以 Python 对照测试（control-http）只比较未带 q 的请求，这里不涉及对照。
test('database browser searches the whole table; total and paging use the same condition', async t => {
    const temp = temporaryPostgres(), pool = new pg.Pool(temp.config);
    const { Database } = createRequire(import.meta.url)('bun:sqlite');
    const sqlite = new Database(':memory:');
    t.after(async () => { sqlite.close(); await pool.end(); temp.close(); });
    await pool.query(`CREATE SCHEMA platform;
        CREATE TABLE platform.accounts(id text,name text,role text,parent_id text,disabled integer);
        CREATE TABLE platform.managed_apps(id text,dealer_id text,name text,config text,version integer,disabled integer,deleted_at integer);
        INSERT INTO platform.accounts SELECT 'a'||lpad(n::text,3,'0'),'same','dealer','root',0 FROM generate_series(1,52)n;
        INSERT INTO platform.accounts VALUES('z','Literal_%!','agent','root',0);`);
    await pool.query('INSERT INTO platform.managed_apps VALUES($1,$2,$3,$4,1,0,0)', ['app', 'root', 'name', JSON.stringify({ token: 'needle-secret' })]);
    sqlite.exec('CREATE TABLE cloud_snapshots(namespace TEXT,kind TEXT,identity TEXT,data TEXT,checked_at TEXT);');
    sqlite.query('INSERT INTO cloud_snapshots VALUES(?,?,?,?,?)').run('ns', 'app', 'Alpha', '{"n":1}', 'now');
    sqlite.query('INSERT INTO cloud_snapshots VALUES(?,?,?,?,?)').run('ns', 'app', 'beta', '{"n":2}', 'now');
    sqlite.exec('PRAGMA query_only=ON');
    const service = new DatabaseInspectionService(new ReadonlyDatabaseInspectionRepository(pool, sqlite));
    const root = { id: 'root', name: 'root', role: 'superadmin' } as const;
    const read = (query: Record<string, string>) => service.read(root, new Map(Object.entries(query))) as Promise<any>;
    // 搜索覆盖整张表，而不是当前页：a050 位于第二页之后，总数与分页都按匹配条数计算。
    const first = await read({ table: 'accounts', q: 'a05', limit: '2' });
    assert.deepEqual([first.total, first.items.map((v: any) => v.id), first.has_more], [3, ['a050', 'a051'], true]);
    const second = await read({ table: 'accounts', q: 'a05', limit: '2', offset: '2' });
    assert.deepEqual([second.total, second.items.map((v: any) => v.id), second.has_more], [3, ['a052'], false]);
    // 所有可筛选列都参与搜索，大小写不敏感，LIKE 通配符按字面匹配。
    assert.equal((await read({ table: 'accounts', q: 'DEALER', limit: '50' })).total, 52);
    assert.deepEqual((await read({ table: 'accounts', q: 'l_%!', limit: '50' })).items.map((v: any) => v.id), ['z']);
    assert.equal((await read({ table: 'accounts', q: 'nothing-matches', limit: '50' })).total, 0);
    // 与字段筛选同时给出时取交集；排序仍然生效。
    assert.deepEqual((await read({ table: 'accounts', q: '2', field: 'id', value: 'a05', limit: '50' })).items.map((v: any) => v.id), ['a052']);
    assert.equal((await read({ table: 'accounts', q: 'a0', sort: 'id:desc', limit: '1' })).items[0].id, 'a052');
    // JSON 列不参与搜索，不会成为探测隐藏字段内容的途径。
    assert.equal((await read({ table: 'managed_apps', q: 'needle', limit: '10' })).total, 0);
    assert.equal((await read({ table: 'managed_apps', q: 'root', limit: '10' })).total, 1);
    // 上游快照库同样适用。
    const snapshot = await read({ store: 'upstream', table: 'cloud_snapshots', q: 'ALPHA', limit: '10' });
    assert.deepEqual([snapshot.total, snapshot.items.map((v: any) => v.identity)], [1, ['Alpha']]);
    // 未带 q 时行为不变；非法的 q 返回 400。
    assert.equal((await read({ table: 'accounts', limit: '1' })).total, 53);
    for (const q of ['x'.repeat(201), 'a\0b']) await assert.rejects(read({ table: 'accounts', q }), { kind: 'invalid' });
    assert.equal((await pool.query('SELECT count(*) FROM platform.accounts')).rows[0].count, '53');
});
