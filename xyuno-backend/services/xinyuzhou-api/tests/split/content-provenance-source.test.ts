import test from 'node:test';
import assert from 'node:assert/strict';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {PgUserSummaryStore} from '../../src/data/ingest/user-summaries.js';
import {UserSummaries} from '../../src/business/ingest/user-summaries.js';
import {accountsLocalAdmin} from '../../src/api/ingest/user-summaries.js';
import {Database} from '../../src/data/database.js';
import {PgProvenanceStore} from '../../src/data/content-provenance/repository.js';
import {ContentProvenance} from '../../src/business/content-provenance/service.js';

test('only explicit owned seed provenance reaches paginated list/detail, preserving source content and metadata',async t=>{
 const pg=await localCaseDatabase(),db=new Database(pg.config,'source_query');t.after(async()=>{await db.close();await pg.close();});await db.migrate();
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('a','tenant-a','up-a'),('b','tenant-b','up-b')");
 const store=new PgProvenanceStore(db),service=new ContentProvenance(store,{producer_name:'test',content_producer:'test',algorithm_name:'test'},{embed:c=>c,read:()=>({metadata:null,contentHash:null})});
 const seed={synthetic:true,source:'local_development_examples',batch:'verified-batch'};
 for(const [id,account,input] of [['declared','a',{local_seed:seed}],['seed_audit_content_20261203_job_33','a',{}],['foreign','b',{local_seed:seed}]] as const){
  await service.retainCompletion({id:account,tenant_id:account==='a'?'tenant-a':'tenant-b'},id,'model','unchanged content');
  const row=(await db.query('SELECT job_id FROM content_provenance_records WHERE request_id=$1',[id])).rows[0];
  await db.query("INSERT INTO generation_jobs(id,account_id,request_id,kind,fingerprint,input,status) VALUES($1,$2,$3,'turn',$3,$4,'completed')",[row.job_id,account,id,JSON.stringify(input)]);
 }
 const scope={superadmin:false,tenant_id:'tenant-a'},first=await store.list(scope,{page:'1',page_size:'1'}),second=await store.list(scope,{page:'2',page_size:'1'});
 assert.equal(first.total,2);assert.equal(second.total,2);assert.notEqual(first.items[0].id,second.items[0].id);
 for(const row of [...first.items,...second.items]){const detail=await store.detail(scope,row.id);assert.equal(detail?.content,'unchanged content');assert.deepEqual(detail?.metadata,row.metadata);assert.deepEqual(detail?.source_provenance,row.source_provenance);if(row.request_id==='declared')assert.deepEqual(row.source_provenance,seed);else assert.equal(row.source_provenance,null);}
 const all=await store.list({superadmin:true},{});const foreign=all.items.find(r=>r.account_id==='b')!;assert.equal(await store.detail(scope,foreign.id),undefined);
});


test('Business local account page retains only explicit sample provenance from copied details with unchanged counts and tenant scope',async t=>{
 const pg=await localCaseDatabase(),db=new Database(pg.config,'public');t.after(async()=>{await db.close();await pg.close();});await migrateCaseSchema(db);
 const service=new UserSummaries(new PgUserSummaryStore(db));
 for(const [id,tenant,synthetic]of [['a','tenant-a',true],['b','tenant-a',false],['c','tenant-b',true]] as const){
  await service.receive([{type:'account.summary',entity_id:id,data:{tenant_id:tenant,status:'active',created_at:'2026-12-01T00:00:00Z',display_name:'相同显示名'}}]);
  await db.query('UPDATE business_archive.client_accounts SET detail=$2 WHERE account_id=$1',[id,JSON.stringify({display:{name:'相同显示名',bio:'must not leak',avatar:'private-profile',local_seed:{synthetic,batch:'known-batch',unrelated:'must not leak'}}})]);
 }
 const read=async(page:number)=>(await accountsLocalAdmin(service,{method:'GET',path:'/admin/v1/product/accounts',url:new URL('http://localhost/admin/v1/product/accounts?q='+encodeURIComponent('相同显示名')+'&sort=name:asc&limit=1&page='+page),actor:{role:'dealer',tenant_id:'tenant-a'}} as any)) as any;
 const first=await read(1),second=await read(2);assert.equal(first.total,2);assert.equal(second.total,2);assert.equal(first.items[0].id,'a');assert.equal(second.items[0].id,'b');assert.deepEqual(first.items[0].display,{name:'相同显示名',local_seed:{synthetic:true,batch:'known-batch'}});assert.deepEqual(second.items[0].display,{name:'相同显示名'});
});
