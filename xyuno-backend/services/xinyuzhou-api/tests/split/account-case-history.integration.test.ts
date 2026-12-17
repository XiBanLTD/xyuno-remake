import test from 'node:test';
import express from 'express';
import {AccountHistory} from '../../src/business/ingest/account-history.js';
import {UserSummaries} from '../../src/business/ingest/user-summaries.js';
import {accountHistoryAdmin} from '../../src/api/ingest/account-history.js';
import assert from 'node:assert/strict';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {Database} from '../../src/data/database.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {PgAccountHistory} from '../../src/data/repositories/account-history.js';
test('account history retains rounds and separates report participants across tenant boundaries',async t=>{
 const pg=await localCaseDatabase(),db=new Database(pg.config,'public');
 t.after(async()=>{await db.close();await pg.close();});await migrateCaseSchema(db);
 for(const [domain,id,attempt,tenant,account,evidence] of [
  ['review','p','r1','t','a',{publication_id:'p',snapshot:{name:'old'}}],
  ['review','p','r2','t','a',{publication_id:'p',snapshot:{name:'new'}}],
  ['review','foreign','rf','other','a',{}],
  ['report','complaint','rp','t','reporter',{target_account_id:'a'}],
  ['report','unrelated','ru','t','another',{target_account_id:'else'}]
 ] as const) await db.query(`INSERT INTO business_archive.case_files(domain,case_id,attempt_id,tenant_id,account_id,submitted_at,recorded_at,evidence,outcome,status,source_version)
 VALUES($1,$2,$3,$4,$5,now(),now(),$6,'{}','pending',1)`,[domain,id,attempt,tenant,account,JSON.stringify(evidence)]);
 const store=new PgAccountHistory(db);const rows=await store.list('t','a',null,'',100);
 assert.equal(rows.length,3);assert.deepEqual(rows.filter(x=>x.kind==='review').map(x=>x.title).sort(),['new','old']);
 const report=rows.find(x=>x.kind==='report')!;assert.equal(report.reporter_id,'reporter');assert.equal(report.target_account_id,'a');
 assert.equal((await store.list('t','a','unassigned-reviewer','',100)).length,0,'restricted review work orders remain hidden');
 await db.query(`UPDATE business_archive.case_files SET submitted_at=CASE attempt_id WHEN 'r1' THEN '2026-12-01T00:00:00.000001Z'::timestamptz WHEN 'r2' THEN '2026-12-01T00:00:00.000002Z'::timestamptz ELSE '2026-11-01T00:00:00Z'::timestamptz END`);
 const ordered=await store.list('t','a',null,'',100);
 assert.deepEqual(ordered.filter(x=>x.kind==='review').map(x=>x.review_id),['r2','r1']);
 assert.ok(ordered[0].cursor.includes('.000002'));
 assert.equal((await store.list('t','a',null,ordered[0].cursor,1))[0].review_id,'r1');
 assert.equal(ordered[0].round,undefined,'submission identity is not a numeric review round');
 const first=await store.list('t','a',null,'',1);const rest=await store.list('t','a',null,first[0].cursor,100);
 assert.equal(rest.length,2);assert.equal(new Set([...first,...rest].map(x=>x.id)).size,3);
 assert.deepEqual(await store.list('other','missing',null,'',100),[]);
 // Report tenant is the target's tenant. Account IDs are global IDs, never display names.
 await db.query(`INSERT INTO business_archive.case_files(domain,case_id,attempt_id,tenant_id,account_id,submitted_at,recorded_at,evidence,outcome,status,source_version)
 VALUES('report','cross','cross','other','a',now(),now(),'{"target_account_id":"target-b"}','{}','pending',1)`);
 const cross=await store.list('t','a',null,'',100);assert.equal(cross.length,4);
 assert.equal(cross.find(x=>x.reporter_id==='a')?.tenant_id,'other');
 assert.equal((await store.list('t','a','unassigned-reviewer','',100)).length,0);
 assert.equal((await store.list('other','target-b',null,'',100)).length,1);
 assert.equal((await store.list('t','same-display-name',null,'',100)).length,0);
 const users=new UserSummaries({get:async()=>({account_id:'a',tenant_id:'t',detail:null})} as any);
 const service=new AccountHistory(users,store),app=express();
 app.get('/admin/v1/product/accounts/:id/history',async(req,res,next)=>{try{
  const url=new URL(req.originalUrl,'http://localhost');
  const actor=req.headers['x-viewer']==='root'?{id:'root',role:'superadmin',tenant_id:null}:
   {id:'unassigned-reviewer',role:'dealer',tenant_id:req.headers['x-tenant']??'t'};
  res.json(await accountHistoryAdmin(service,{method:'GET',path:url.pathname,url,actor} as any));
 }catch(e){next(e);}});
 app.use((e:any,_req:any,res:any,_next:any)=>res.status(e.status??500).json({code:e.code}));
 const server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));
 t.after(()=>new Promise<void>(r=>server.close(()=>r())));
 const base='http://127.0.0.1:'+(server.address() as any).port+'/admin/v1/product/accounts/a/history';
 const privileged=await fetch(base+'?limit=1',{headers:{'x-viewer':'root'}});assert.equal(privileged.status,200);
 const page=await privileged.json();assert.equal(page.items.length,1);assert.ok(page.next_cursor);
 const second=await (await fetch(base+'?cursor='+encodeURIComponent(page.next_cursor),{headers:{'x-viewer':'root'}})).json();assert.equal(second.items.length,3);
 assert.deepEqual((await (await fetch(base)).json()).items,[]);
 assert.equal((await fetch(base,{headers:{'x-tenant':'foreign'}})).status,404);
 assert.equal((await fetch(base+'?cursor=bad',{headers:{'x-viewer':'root'}})).status,400);
 for(const stamp of ['2026-99-99 00:00:00+00','2026-02-30 00:00:00+00','2026-01-01 25:00:00+00','2026-01-01 00:00:00+99']){
  const invalid=JSON.stringify([stamp,'review','p','r']);
  assert.equal((await fetch(base+'?cursor='+encodeURIComponent(invalid),{headers:{'x-viewer':'root'}})).status,400);
 }
 const longCursor=JSON.stringify(['2026-01-01 00:00:00.000001+00','review','x'.repeat(1200),'r']);
 assert.equal((await fetch(base+'?cursor='+encodeURIComponent(longCursor),{headers:{'x-viewer':'root'}})).status,200);


});
