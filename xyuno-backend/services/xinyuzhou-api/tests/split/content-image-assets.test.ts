import test from 'node:test';
import assert from 'node:assert/strict';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {Database} from '../../src/data/database.js';
import {PgProvenanceStore} from '../../src/data/content-provenance/repository.js';
import {applyMigrations} from '../../src/data/migrations/runner.js';
import {componentMigrations} from '../../src/data/migrations/manifest.js';
import {ContentProvenance} from '../../src/business/content-provenance/service.js';

test('image ledger deduplicates references, scopes summaries/URLs and excludes deleted assets before pagination',async t=>{
 const pg=await localCaseDatabase(),db=new Database(pg.config,'image_ledger');t.after(async()=>{await db.close();await pg.close();});await db.migrate();
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('a','tenant-a','up-a'),('b','tenant-b','up-b')");
 const ids=Array.from({length:4},(_,i)=>'asset_00000000-0000-0000-0000-'+String(i+1).padStart(12,'0'));
 for(const [i,id] of ids.entries())await db.query('INSERT INTO assets(id,account_id,object_key,status,width,height,bytes) VALUES($1,$2,$3,$4,100,100,100)',[id,i===2?'b':'a','webapp2-assets/'+id+'.webp',i===3?'deleted':'ready']);
 await db.query("INSERT INTO personal_works(id,account_id,kind,name,content) VALUES('own','a','story','本人作品','{\"description\":\"本人描述\"}'),('foreign','b','story','别人作品','{\"description\":\"不能泄漏\"}')");
 await db.query("INSERT INTO conversations(id,account_id,title,kind,work_snapshot) VALUES('conversation','a','本人会话','story','{}')");
 await db.query("INSERT INTO asset_references(asset_id,account_id,kind,resource_id) VALUES($1,'a','work','own'),($1,'a','conversation','conversation'),($1,'a','work','foreign'),($1,'b','work','foreign')",[ids[0]]);
 const store=new PgProvenanceStore(db),config={producer_name:'',content_producer:'',algorithm_name:''},codec={embed:(c:Buffer)=>c,read:()=>({metadata:null,contentHash:null})};
 const signed:string[]=[],fingerprinted:string[]=[],service=new ContentProvenance(store,config,codec,async key=>{signed.push(key);return 'https://fixture.test/'+key;},async key=>{fingerprinted.push(key);return {asset_sha256:'image-sha256',asset_sha1:'image-sha1',asset_bytes:100};});
 const tenant={id:'admin',role:'admin',tenant_id:'tenant-a'},root={id:'root',role:'superadmin'};
 const listed=await service.list(tenant,{content_type:'image',page_size:'1'});assert.equal(listed.total,2);assert.equal(listed.items.length,1);
 const all=await service.list(tenant,{content_type:'image'});const own=all.items.find(r=>r.id===ids[0])!;
 assert.equal(all.total,2);assert.equal(own.content,'本人作品\n本人描述');assert.equal(own.content_name,'本人作品');assert.equal(own.attachment_id,own.id);assert.match(own.produce_id!,/^[a-f0-9-]{36}$/);assert.equal(own.produce_id_kind,'asset_registration');assert.ok(own.registered_at);assert.equal(own.metadata,null);assert.equal(own.model,'');assert.equal(own.explicit_label_status,'not_applicable');assert.ok(own.preview_url);assert.equal(own.output_url,own.preview_url);assert.equal(own.content_sha1,null);assert.equal(own.image_object_key,undefined);assert.ok(!JSON.stringify(all).includes('不能泄漏'));
 assert.equal(fingerprinted.length,0,'lists must not read image bytes');
 const detail=await service.detail(tenant,own.id);assert.equal(detail.asset_sha256,'image-sha256');assert.equal(detail.asset_sha1,'image-sha1');assert.equal(detail.content_sha1,null);assert.equal(detail.content_hash,'');assert.deepEqual(fingerprinted,['webapp2-assets/'+own.id+'.webp']);
 assert.deepEqual(detail.asset_references,[{kind:'conversation',id:'conversation',name:'本人会话'},{kind:'work',id:'own',name:'本人作品'}]);
 await assert.rejects(service.attachment(tenant,own.id),{code:'attachment_not_found'});
 assert.equal((await service.list(tenant,{produce_id:own.produce_id!})).total,1);assert.equal((await service.list(tenant,{produce_id:own.id})).total,0);assert.equal((await service.list(tenant,{attachment_id:own.id})).total,1);
 assert.equal((await service.list(root,{content_type:'image'})).total,3);
 await assert.rejects(service.detail(tenant,ids[2]),{code:'record_not_found'});await assert.rejects(service.detail(root,ids[3]),{code:'record_not_found'});
 const unavailable=await new ContentProvenance(store,config,codec).list(tenant,{content_type:'image'});assert.equal(unavailable.total,2);assert.equal(unavailable.items[0].preview_status,'unavailable');assert.ok(unavailable.items[0].preview_error);assert.equal(unavailable.items[0].image_object_key,undefined);
 const missing=await new ContentProvenance(store,config,codec,async()=>null).list(tenant,{content_type:'image'});assert.equal(missing.items[0].preview_status,'missing');assert.equal(missing.items[0].preview_url,undefined);assert.equal(missing.items[0].preview_error,'未找到原图。');
 await service.retainCompletion({id:'a',tenant_id:'tenant-a'},'text','model','文字输出');assert.equal((await service.list(tenant,{})).total,3);assert.equal((await service.list(tenant,{content_type:'text'})).total,1);
 const second=await service.list(tenant,{content_type:'image',page:'2',page_size:'1'});assert.equal(second.total,2);assert.equal(second.items.length,1);assert.notEqual(second.items[0].id,listed.items[0].id);
 const example={id:own.id,tenant_id:'tenant-a',account_id:'a',job_id:'task-image-example',step_name:'image_render',request_id:'request-image-example',conversation_id:'conversation',created_at:'2026-11-17T03:48:21.000Z',producer_name:'图片主体',algorithm_name:'图片算法',model:'image-model',input_summary:'绘制故事封面',metadata:{Label:'1',ContentProducer:'图片主体',ProduceID:own.produce_id!,ReservedCode1:'material-sha256',ContentPropagator:'图片主体',PropagateID:own.produce_id!,ReservedCode2:'image/webp'}};
 const textRecord=(await service.list(tenant,{content_type:'text'})).items[0];
 const exampleStore=new PgProvenanceStore(db,undefined,[example,{...example,id:ids[2],tenant_id:'tenant-a'},{kind:'business_fields',id:textRecord.id,tenant_id:textRecord.tenant_id,account_id:textRecord.account_id,input_summary:'补齐原始输入展示',asset_display_url:'https://www.xyuno-ai.com/content/example.json',preview_display_url:'https://www.xyuno-ai.com/content-preview/example'}]);
 const examples=new ContentProvenance(exampleStore,config,codec,async key=>'https://fixture.test/'+key);
 const exampleList=await examples.list(tenant,{task_id:'task-image-example',content_type:'image'});assert.equal(exampleList.total,1);
 const exampleDetail=await examples.detail(tenant,own.id);
 for(const key of ['job_id','model','request_id','step_name','conversation_id','input_summary','producer_name','algorithm_name'] as const){assert.equal(exampleList.items[0][key],example[key]);assert.equal(exampleDetail[key],example[key]);}
 assert.equal(exampleDetail.configuration_status,'local_image_example');assert.equal(exampleDetail.implicit_label_status,'missing');assert.equal(exampleDetail.explicit_label_status,'unknown');assert.equal(exampleDetail.metadata?.ProduceID,own.produce_id);assert.equal(exampleDetail.produce_id,own.produce_id);assert.equal(exampleDetail.attachment_id,own.id);
 assert.equal((await examples.detail(root,ids[2])).model,'','wrong-account supplements cannot apply');
 assert.equal((await service.detail(tenant,own.id)).model,'','examples never mutate source rows');
 const supplementedText=await examples.detail(tenant,textRecord.id);assert.equal(supplementedText.input_summary,'补齐原始输入展示');assert.equal(supplementedText.asset_display_url,'https://www.xyuno-ai.com/content/example.json');assert.equal(supplementedText.configuration_status,textRecord.configuration_status);assert.equal(supplementedText.model,textRecord.model);assert.deepEqual(supplementedText.metadata,textRecord.metadata);
 assert.equal((await examples.list(tenant,{input_summary:'补齐原始输入展示'})).total,1);
 assert.equal((await service.detail(tenant,textRecord.id)).input_summary,null,'display supplements do not write the original record');

});


test('material registration upgrades existing ready assets and registers completed uploads exactly once without generation declarations',async t=>{
 const pg=await localCaseDatabase(),db=new Database(pg.config,'image_registration');t.after(async()=>{await db.close();await pg.close();});
 await db.query('CREATE SCHEMA image_registration');await db.transaction(c=>applyMigrations(c,db.schema,componentMigrations('core',db.schema).filter(m=>m.version<=13)));
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('a','tenant-a','up-a'),('b','tenant-b','up-b')");
 await db.query("INSERT INTO assets(id,account_id,object_key,status,width,height,bytes,updated_at) VALUES('old','a','old.webp','ready',10,20,100,'2026-01-01T00:00:00Z'),('pending','a','pending.webp','pending',10,20,100,'2026-01-02T00:00:00Z'),('gone','a','gone.webp','deleted',10,20,100,'2026-01-03T00:00:00Z')");
 await db.migrate();await db.migrate();
 const before=(await db.query('SELECT * FROM content_asset_registrations')).rows;assert.equal(before.length,1);assert.equal(before[0].asset_id,'old');
 assert.equal((await db.query("SELECT updated_at FROM assets WHERE id='old'")).rows[0].updated_at.toISOString(),'2026-01-01T00:00:00.000Z');
 await db.query("SELECT register_content_asset('old')");await db.query("UPDATE assets SET status='ready' WHERE id='old'");
 const repeated=(await db.query("SELECT * FROM content_asset_registrations WHERE asset_id='old'")).rows[0];assert.equal(repeated.produce_id,before[0].produce_id);assert.equal(repeated.registered_at.getTime(),before[0].registered_at.getTime());
 await db.query("UPDATE assets SET status='ready' WHERE id='pending'");assert.equal((await db.query('SELECT count(*) FROM content_asset_registrations')).rows[0].count,'2');
 await assert.rejects(db.query("UPDATE assets SET account_id='b' WHERE id='old'"),/content_asset_identity_conflict/);assert.equal((await db.query("SELECT account_id FROM assets WHERE id='old'")).rows[0].account_id,'a');
 assert.equal((await db.query('SELECT count(*) FROM content_provenance_records')).rows[0].count,'0');assert.equal((await db.query('SELECT count(*) FROM content_output_assets')).rows[0].count,'0');
});
