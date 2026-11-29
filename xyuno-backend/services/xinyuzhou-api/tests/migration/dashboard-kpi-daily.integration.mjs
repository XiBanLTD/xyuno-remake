import test from 'node:test';
import assert from 'node:assert/strict';
import { Database } from '../../src/data/database.js';
import { migrateComponent } from '../../src/data/migrations/runner.js';
import { PgDashboardRepository } from '../../src/data/repositories/product-dashboard.js';
import { temporaryPostgres } from '../helpers/postgres.mjs';
import { localPilotDatabase } from '../helpers/local-pilot-database.mjs';

test('KPI days use Shanghai facts, retained cohorts, selected work filters and at most seven days', async t => {
    const pg=process.env.XYUNO_PILOT_LOCAL_PG==='1'?await localPilotDatabase():temporaryPostgres();
    const db=new Database(pg.config,'dashboard_daily');
    t.after(async()=>{await db.close();await pg.close();});
    await db.migrate();await db.transaction(c=>migrateComponent(c,'product'));
    await db.query(`INSERT INTO accounts(id,tenant_id,upstream_user_id,created_at) VALUES
        ('a','ta','a','2026-01-04T17:00:00Z'),('b','ta','b','2025-01-01'),
        ('other','tb','other','2026-01-04T17:00:00Z'),('demo','local-board-demo','demo','2026-01-04T17:00:00Z')`);
    await db.query(`INSERT INTO account_activity_days(account_id,day,active_ms) VALUES
        ('a','2026-01-05',120000),('b','2026-01-05',240000),('a','2026-01-06',60000),
        ('other','2026-01-05',900000),('demo','2026-01-05',900000)`);
    await db.query(`INSERT INTO product_usage_events(id,tenant_id,feature,source,result,duration_ms,created_at) VALUES
        ('one','ta','work_view','discovery','success',0,'2026-01-04T17:00:00Z'),
        ('end','ta','work_view','discovery','success',0,'2026-01-09T16:00:00Z'),
        ('other','tb','work_view','discovery','success',0,'2026-01-04T17:00:00Z'),
        ('demo','local-board-demo','work_view','discovery','success',0,'2026-01-04T17:00:00Z')`);
    await db.query(`INSERT INTO shared_works(id,account_id,kind,name,content,visibility,moderation_status,source_work_id) VALUES
        ('selected','a','character','A','{"tags":["chosen"]}','public','approved','source'),
        ('unselected','a','story','B','{}','public','approved','source')`);
    await db.query(`INSERT INTO conversations(id,account_id,work_id,title,kind,work_snapshot)
        VALUES('c','a','source','C','character','{"publication_id":"selected"}')`);
    await db.query(`INSERT INTO messages(id,conversation_id,seq,role,content,active,created_at) VALUES
        ('m1','c',1,'user','x',true,'2026-01-04T17:00:00Z'),
        ('m2','c',2,'user','x',true,'2026-01-04T18:00:00Z'),
        ('inactive','c',3,'user','x',false,'2026-01-05T18:00:00Z')`);
    const repo=new PgDashboardRepository(db),from=new Date('2026-01-01T00:00:00+08:00'),to=new Date('2026-01-10T00:00:00+08:00');
    const rows=(await repo.kpiDaily({scope:'ta',kind:'character',tag:'chosen'},from,to)).rows;
    assert.equal(rows.length,7);assert.equal(rows[0].day,'2026-01-03');assert.equal(rows.at(-1).day,'2026-01-09');
    assert.deepEqual(rows.find(r=>r.day==='2026-01-05'),{day:'2026-01-05',average_online_minutes:3,dau:2,
        new_users:1,d1_retention:1,active_works:1,feature_calls:1});
    assert.deepEqual(rows[0],{day:'2026-01-03',average_online_minutes:null,dau:0,new_users:0,d1_retention:null,active_works:0,feature_calls:0});
    assert.equal(rows.at(-1).feature_calls,0);
    assert.equal((await repo.kpiDaily({scope:'ta',kind:'story'},from,to)).rows.find(r=>r.day==='2026-01-05').active_works,1);
    assert.equal((await repo.kpiDaily({scope:'ta',tag:'missing'},from,to)).rows.find(r=>r.day==='2026-01-05').active_works,0);
    const global=(await repo.kpiDaily({scope:null},from,to)).rows.find(r=>r.day==='2026-01-05');
    assert.equal(global.new_users,2);assert.equal(global.dau,3);assert.equal(global.feature_calls,2);
    const today=(await db.query("SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date::text AS day")).rows[0].day;
    await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,created_at) VALUES('today','ta','today',now()-interval '1 second')");
    const current=(await repo.kpiDaily({scope:'ta'},new Date(today+'T00:00:00+08:00'),new Date(Date.now()+60000))).rows;
    assert.equal(current.at(-1).new_users,1);assert.equal(current.at(-1).d1_retention,null);
});
