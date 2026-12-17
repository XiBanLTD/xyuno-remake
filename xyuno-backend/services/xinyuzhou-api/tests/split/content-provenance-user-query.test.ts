import test from 'node:test';
import {createHash} from 'node:crypto';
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
 assert.equal((await service.list(tenant,{produce_id:row.id})).total,0,'historical row ID is not an original ProduceID');
 assert.equal((await service.list(tenant,{content_id:row.id})).total,1);
 assert.equal((await service.detail(tenant,row.id)).content,row.content);assert.equal((await service.detail(tenant,row.id)).content_sha1,createHash('sha1').update(row.content).digest('hex'));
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


test('ledger derives display names and input summaries only from the same account and tenant task',async t=>{
 const pg=await localCaseDatabase(),db=new Database(pg.config,'provenance_columns');t.after(async()=>{await db.close();await pg.close();});await db.migrate();
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('a','tenant-a','up-a'),('b','tenant-b','up-b')");
 const store=new PgProvenanceStore(db),service=new ContentProvenance(store,{producer_name:'主体',content_producer:'producer',algorithm_name:'算法'},{embed:content=>content,read:()=>({metadata:null,contentHash:null})});
 await service.retainCompletion({id:'a',tenant_id:'tenant-a'},'owned','model','<!--说明-->\r\n<answer>\r\n  <title>真实首行</title>\r\n第二行\r\n</answer>');
 await service.retainCompletion({id:'a',tenant_id:'tenant-a'},'foreign','model','第二条内容');
 await db.query("INSERT INTO generation_jobs(id,account_id,request_id,kind,fingerprint,input,status,result) VALUES('api:a:owned','a','owned','turn','owned',jsonb_build_object('text','用户输入  多个空格'),'completed',NULL),('api:a:foreign','b','foreign','turn','foreign',jsonb_build_object('text','不应泄漏的输入'),'completed',NULL)");
 const result=await service.list({id:'root',role:'superadmin'},{});
 const own=result.items.find(row=>row.job_id==='api:a:owned')!,foreign=result.items.find(row=>row.job_id==='api:a:foreign')!;
 assert.equal(own.content,'<!--说明-->\r\n<answer>\r\n  <title>真实首行</title>\r\n第二行\r\n</answer>','the original retained output is unchanged');assert.equal(own.content_name,'真实首行');assert.equal(own.content_name_source,'content_first_line');assert.equal(own.input_summary,'用户输入 多个空格');
 assert.ok(own.attachment_id);assert.equal(own.filing_status,'not_recorded');assert.equal(own.configuration_status,'configured');
 assert.equal(foreign.input_summary,null,'a different account cannot supply the input');
 const root={id:'root',role:'superadmin'},tenant={id:'operator',role:'admin',tenant_id:'tenant-a'};
 const combined={content_id:own.id.slice(0,20),produce_id:own.id,content_type:'text',content_name:'首行',task_id:'OWNED',input_summary:'输入 多个',user_query:'a',attachment_status:'linked',filing_status:'not_recorded'};
 const filtered=await service.list(tenant,combined);assert.equal(filtered.total,1);assert.equal(filtered.items[0].id,own.id);
 const secondPage=await service.list(tenant,{...combined,page:'2',page_size:'1'});assert.equal(secondPage.total,1);assert.equal(secondPage.items.length,0);
 assert.equal((await service.list({...tenant,tenant_id:'tenant-b'},combined)).total,0);
 for(const query of [{content_name:'第二行'},{input_summary:'不应泄漏的输入'},{task_id:'%'},{content_id:'%'},{content_name:'%'}])assert.equal((await service.list(root,query)).total,0);
 assert.equal((await service.list(root,{})).total,2,'cleared filters restore all records');
 for(const query of [{attachment_status:'unknown'},{filing_status:'filed'},{content_type:'unknown'},{start_date:'2026-02-30'},{start_date:'2026-12-03',end_date:'2026-12-02'},{input_summary:'x'.repeat(161)}])assert.throws(()=>service.list(root,query),{code:'invalid_query'});
 const detail=await service.detail({id:'operator',role:'admin',tenant_id:'tenant-a'},own.id);assert.equal(detail.input_summary,own.input_summary);
});


test('mixed-source pages keep complete filtered totals, stable order and full detail under tenant isolation',async t=>{
 const pg=await localCaseDatabase(),db=new Database(pg.config,'provenance_paging');t.after(async()=>{await db.close();await pg.close();});await db.migrate();
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('a','tenant-a','up-a'),('b','tenant-b','up-b')");
 const store=new PgProvenanceStore(db,'历史快照'),service=new ContentProvenance(store,{producer_name:'主体',content_producer:'producer',algorithm_name:'algorithm'},{embed:c=>c,read:()=>({metadata:null,contentHash:null})});
 for(const id of ['retained-one','retained-two'])await service.retainCompletion({id:'a',tenant_id:'tenant-a'},id,'model','生成正文 '+id);
 await service.retainCompletion({id:'b',tenant_id:'tenant-b'},'foreign','model','needle foreign');
 await db.query("UPDATE content_provenance_records SET created_at='2026-12-01T00:00:00Z'");
 for(const [id,content] of [['history-one','needle historical'],['history-two','plain historical']]){
  await db.query("INSERT INTO generation_jobs(id,account_id,request_id,kind,fingerprint,input,status,created_at) VALUES($1,'a',$1,'turn',$1,$2,'completed','2026-12-01T00:00:00Z')",[id,JSON.stringify({text:id==='history-one'?'needle input':'plain input'})]);
  await db.query("INSERT INTO generation_steps(job_id,name,request_id,request,result) VALUES($1,'answer',$1,'{}',$2)",[id,JSON.stringify({text:content})]);
 }
 for(const id of ['asset_image-one','asset_image-two'])await db.query("INSERT INTO assets(id,account_id,object_key,status,width,height,bytes,updated_at) VALUES($1,'a',$1,'ready',10,10,100,'2026-12-01T00:00:00Z')",[id]);
 await db.query("INSERT INTO personal_works(id,account_id,kind,name,content) VALUES('image-work','a','story','needle image','{}')");
 await db.query("INSERT INTO asset_references(asset_id,account_id,kind,resource_id) VALUES('asset_image-one','a','work','image-work')");
 const scope={superadmin:false,tenant_id:'tenant-a'},whole=await store.list(scope,{page_size:'100'});assert.equal(whole.total,6);
 const pages=[];for(let page=1;page<=3;page++){const result=await store.list(scope,{page:String(page),page_size:'2'});assert.equal(result.total,6);assert.equal(result.items.length,2);pages.push(...result.items);}
 assert.deepEqual(pages.map(r=>r.id),whole.items.map(r=>r.id));assert.equal(new Set(pages.map(r=>r.id)).size,6);assert.ok(pages.every(r=>r.tenant_id==='tenant-a'));
 for(const row of pages){
  const {asset_references,...fields}=await store.detail(scope,row.id);
  assert.deepEqual(row,fields);
  if(row.id==='asset_image-one')assert.deepEqual(asset_references,[{kind:'work',id:'image-work',name:'needle image'}]);
  else if(row.content_type==='image')assert.deepEqual(asset_references,[]);
  else assert.equal(asset_references,undefined);
 }
 assert.equal(await store.detail({superadmin:false,tenant_id:'tenant-b'},'asset_image-one'),undefined);
 const first=await store.list(scope,{content_name:'needle',page_size:'1',page:'1'}),second=await store.list(scope,{content_name:'needle',page_size:'1',page:'2'});assert.equal(first.total,2);assert.equal(second.total,2);assert.notEqual(first.items[0].id,second.items[0].id);assert.deepEqual([first.items[0].content_name,second.items[0].content_name].sort(),['needle historical','needle image']);
 const input=await store.list(scope,{input_summary:'needle',page_size:'1'});assert.equal(input.total,1);assert.equal(input.items[0].job_id,'history-one');assert.equal(input.items[0].content,'needle historical');
 assert.equal((await store.list(scope,{attachment_status:'unlinked'})).total,2);assert.equal((await store.list({superadmin:false,tenant_id:'tenant-other'},{})).total,0);
});
