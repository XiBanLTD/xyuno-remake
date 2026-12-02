import test from 'node:test';
import assert from 'node:assert/strict';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {Database} from '../../src/data/database.js';
import {migrateComponent} from '../../src/data/migrations/runner.js';
import {PgProvenanceStore} from '../../src/data/content-provenance/repository.js';
import {ContentProvenance} from '../../src/business/content-provenance/service.js';

test('generated content searches user phone, email, ID and nickname before tenant-scoped pagination',async t=>{
 const pg=await localCaseDatabase(),db=new Database(pg.config,'provenance_query');t.after(async()=>{await db.close();await pg.close();});await db.migrate();
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('user-a','tenant-a','external-a','{\"name\":\"共同昵称甲\"}'),('user-b','tenant-b','external-b','{\"name\":\"共同昵称乙\"}')");
 await db.query("INSERT INTO account_contact_phones(account_id,phone) VALUES('user-a','13812345678'),('user-b','13912345678')");
 const service=new ContentProvenance(new PgProvenanceStore(db),{producer_name:'测试主体',content_producer:'TEST',algorithm_name:'测试模型'},{embed:content=>content,read:()=>({metadata:null,contentHash:null})});
 const root={id:'root',role:'superadmin'},tenant={id:'operator',role:'admin',tenant_id:'tenant-a'};
 for(const id of ['one','two','three'])await service.retainCompletion({id:'user-a',tenant_id:'tenant-a'},id,'model','output');
 await service.retainCompletion({id:'user-b',tenant_id:'tenant-b'},'four','model','other');
 for(const user_query of ['1381234','USER-A','external-a','  昵称甲  ']){
  const result=await service.list(tenant,{user_query,page:'2',page_size:'1'});assert.equal(result.total,3);assert.equal(result.items.length,1);assert.equal(result.items[0].account_id,'user-a');assert.equal(result.page,2);
 }
 assert.equal((await service.list(tenant,{user_query:'13912345678'})).total,0);
 assert.equal((await service.list(root,{user_query:'共同昵称'})).total,4);
 const record=(await service.list(tenant,{})).items[0];assert.equal((await service.list(tenant,{user_query:record.id})).total,0,'generation IDs are not user queries');
 assert.equal((await service.list(tenant,{user_query:'%'})).total,0,'wildcards are treated literally');
 await db.transaction(client=>migrateComponent(client,'email',db.schema));
 await db.query("INSERT INTO email_accounts(email,account_id,password_hash,credential,allocation_subject,consent_version) VALUES('Alice@Example.test','user-a','hash','credential','subject','v1'),('Other@Example.test','user-b','hash','other','subject-b','v1')");
 assert.equal((await service.list(tenant,{user_query:'ALICE@EXAMPLE'})).total,3);
 assert.equal((await service.list(tenant,{user_query:'Other@Example'})).total,0);
 assert.equal((await service.list(tenant,{user_query:'Alice',content_type:'image'})).total,0);
 assert.equal((await service.list(tenant,{user_query:'Alice',end_date:'2000-01-01'})).total,0);
 assert.throws(()=>service.list({id:'x',role:'user'},{user_query:'Alice'}),{code:'permission_denied'});
 assert.throws(()=>service.list(tenant,{user_query:'a'.repeat(321)}),{code:'invalid_query'});
});


test('explicit historical source exposes completed final answers without creating provenance declarations',async t=>{
 const pg=await localCaseDatabase(),db=new Database(pg.config,'history_query');t.after(async()=>{await db.close();await pg.close();});await db.migrate();
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('user-a','tenant-a','external-a','{\"name\":\"历史昵称\"}'),('user-b','tenant-b','external-b','{}')");
 for(const [id,account,status] of [['done','user-a','completed'],['failed','user-a','failed'],['other','user-b','completed']]){
  await db.query("INSERT INTO generation_jobs(id,account_id,request_id,kind,fingerprint,input,status,created_at) VALUES($1,$2,$1,'turn',$1,'{}',$3,'2026-10-20T12:00:00+08:00')",[id,account,status]);
  for(const name of ['answer','inner-os'])await db.query("INSERT INTO generation_steps(job_id,name,request_id,request,result) VALUES($1,$2,$1,'{\"model\":\"historical-model\"}','{\"text\":\"真实留存输出\"}')",[id,name]);
 }
 const store=new PgProvenanceStore(db,'已验证历史快照'),service=new ContentProvenance(store,{producer_name:'',content_producer:'',algorithm_name:''},{embed:()=>{throw Error('History must never be embedded')},read:()=>({metadata:null,contentHash:null})});
 const root={id:'root',role:'superadmin'},tenant={id:'admin',role:'admin',tenant_id:'tenant-a'};
 assert.equal((await new PgProvenanceStore(db).list(root,{})).total,0,'history is explicitly opt-in');
 const result=await service.list(tenant,{user_query:'历史昵称',page_size:'1'});
 assert.equal(result.total,1);const row=result.items[0];assert.match(row.id,/^history_[a-f0-9]{64}$/);assert.equal(row.job_id,'done');assert.equal(row.step_name,'answer');assert.equal(row.metadata,null);assert.equal(row.configuration_status,'historical_unmarked');assert.equal(row.source,'已验证历史快照');assert.equal(row.model,'historical-model');
 assert.equal((await service.detail(tenant,row.id)).content,row.content);
 await assert.rejects(service.detail({...tenant,tenant_id:'tenant-b'},row.id),{code:'record_not_found'});
 await assert.rejects(service.artifact(root,row.id),{code:'historical_content_unmarked'});
 assert.equal((await service.list(root,{})).total,2);
 const upload={file_name:'历史原文.txt',mime_type:'text/plain',content_base64:Buffer.from(row.content).toString('base64')};
 const inspected=await service.inspect(tenant,upload);assert.equal(inspected.status,'missing_metadata');assert.equal(inspected.historical_content_match,true);assert.equal(inspected.content_matches,true);assert.equal(inspected.metadata,null);assert.equal(inspected.artifact_hash_matches,false);assert.equal(inspected.matches.length,1);assert.equal(inspected.matches[0].tenant_id,'tenant-a');
 const noMatch=await service.inspect(tenant,{...upload,content_base64:Buffer.from(row.content+'\n').toString('base64')});assert.equal(noMatch.historical_content_match,false);
 const isolated=await service.inspect({...tenant,tenant_id:'no-records'},upload);assert.equal(isolated.content_matches,false);
 await assert.rejects(service.inspect(tenant,{...upload,content_base64:Buffer.from([0xff]).toString('base64')}),{code:'invalid_file'});
 const original=await service.original(tenant,row.id);assert.equal(original.mime_type,'text/plain');assert.equal(Buffer.from(original.content_base64,'base64').toString(),row.content);

 assert.equal((await service.list(root,{start_date:'2026-11-01'})).total,0);
 assert.equal((await service.list(root,{content_type:'image'})).total,0);
 assert.equal((await db.query('SELECT count(*) n FROM content_provenance_records')).rows[0].n,'0','reading history never writes provenance records');
});
