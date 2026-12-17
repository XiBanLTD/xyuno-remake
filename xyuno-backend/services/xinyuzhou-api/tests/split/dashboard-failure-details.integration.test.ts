import test from 'node:test';
import assert from 'node:assert/strict';
import {Database} from '../../src/data/database.js';
import {migrateComponent} from '../../src/data/migrations/runner.js';
import {PgDashboardRepository} from '../../src/data/repositories/product-dashboard.js';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';

test('failure details reconcile scoped aggregates, precise timestamps and stable pages',async t=>{
 const pg=await localCaseDatabase(),db=new Database(pg.config,'dashboard_failures');
 t.after(async()=>{await db.close();await pg.close();});
 await db.migrate();await db.transaction(c=>migrateComponent(c,'product'));
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('a','ta','a'),('b','tb','b'),('d','local-board-demo','d')");
 const insert=async(id:string,tenant='ta',feature='conversation_turn',time='2026-01-01T00:00:00.000001Z',source='conversation',result='failure')=>{
  await db.query(`INSERT INTO product_usage_events(id,account_id,tenant_id,feature,source,result,error_code,duration_ms,created_at) VALUES($1,$2,$3,$4,$5,$6,'insufficient_balance',0,$7)`,[id,tenant==='ta'?'a':tenant==='tb'?'b':'d',tenant,feature,source,result,time]);
 };
 await insert('first','ta','conversation_turn','2026-01-01T00:00:00Z');
 await insert('second','ta','conversation_turn',undefined,'discovery');
 await insert('third','ta','conversation_turn',undefined,'library');
 await insert('feature','ta','work_view');
 await insert('before','ta','conversation_turn','2025-12-31T23:59:59.999999Z');
 await insert('after','ta','conversation_turn','2026-01-02T00:00:00.000001Z');
 await insert('cross','tb');await insert('demo','local-board-demo');await insert('success','ta','conversation_turn',undefined,'conversation','success');
 const repository=new PgDashboardRepository(db),range:[string|null,Date,Date]=['ta',new Date('2026-01-01Z'),new Date('2026-01-02Z')],codes=['insufficient_balance'];
 const expected=await db.query<{n:number}>(`SELECT count(*)::integer n FROM product_usage_events WHERE tenant_id='ta' AND result='failure' AND created_at BETWEEN $1 AND $2`,range.slice(1));
 for(const aggregate of [await repository.errors(range,codes),await repository.topErrors(range,codes)]) assert.equal(aggregate.rows[0].count,expected.rows[0].n);
 assert.equal((await repository.featureErrors(range,codes)).rows.reduce((sum,row)=>sum+row.count,0),4);
 assert.equal((await repository.featureStats(range)).rows.reduce((sum,row)=>sum+row.failures,0),4);
 const pages=await Promise.all([0,1,2].map(offset=>repository.failureDetails(range,codes[0],'conversation_turn',1,offset)));
 assert.deepEqual(pages.map(page=>page.total),[3,3,3]);
 assert.deepEqual(pages.map(page=>page.items[0].id),['third','second','first']);
 assert.deepEqual(pages.map(page=>page.items[0].source),['library','discovery','conversation']);
 for(const page of pages){assert.equal(page.items[0].account_id,'a');assert.equal(page.items[0].tenant_id,'ta');assert.equal(page.items[0].feature,'conversation_turn');}
 assert.equal((await repository.failureDetails(range,codes[0],null,10,0)).total,4);
 assert.equal((await repository.failureDetails([null,...range.slice(1)] as [null,Date,Date],codes[0],null,10,0)).total,5);
 const empty=await repository.failureDetails(range,codes[0],'conversation_turn',1,3);assert.equal(empty.total,3);assert.deepEqual(empty.items,[]);
});
