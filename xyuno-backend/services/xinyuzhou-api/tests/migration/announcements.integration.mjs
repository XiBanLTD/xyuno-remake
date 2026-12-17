import test from 'node:test';
import assert from 'node:assert/strict';
import {Database} from '../../src/data/database.js';
import {PgAnnouncementRepository} from '../../src/data/announcements/repository.js';
import {AnnouncementsService} from '../../src/business/announcements/service.js';
import {componentMigrations} from '../../src/data/migrations/manifest.js';
import {announcementsAdmin} from '../../src/api/announcements.js';
import {temporaryPostgres} from '../helpers/postgres.mjs';
test('tenant announcements keep drafts separate, publish atomic snapshots, enforce revision and replay deletion',async t=>{
 const pg=temporaryPostgres(),db=new Database(pg.config,'public');t.after(async()=>{await db.close();pg.close();});
 const migration=componentMigrations('product','public').find(m=>m.version===10);assert.equal(migration.version,10);
 await db.query(migration.statements[0]);
 // Runtime role can use the migrated data but cannot create schemas/tables.
 await db.query('CREATE ROLE announcement_runtime LOGIN; REVOKE CREATE ON SCHEMA public FROM PUBLIC; GRANT USAGE ON SCHEMA public TO announcement_runtime; GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO announcement_runtime; GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO announcement_runtime');
 const runtime=new Database({...pg.config,user:'announcement_runtime'},'public');t.after(()=>runtime.close());
 let now='2026-12-01T00:00:00.000Z';let counter=0;
 const service=new AnnouncementsService(new PgAnnouncementRepository(runtime),()=>now,()=>`notice-${++counter}`);
 const dealer={id:'operator-one',role:'dealer',tenant_id:'tenant-one'},other={id:'operator-two',role:'admin',tenant_id:'tenant-two'},root={id:'root',role:'superadmin',tenant_id:null};
 const draft={title:'公告标题',content:'第一版\n正文',expires_at:null};let k=0;
 const change=(actor,method,id,action,body,key=`announcement-key-${++k}`)=>service.change(actor,method,id,action,body,key);
 const created=await change(dealer,'POST',undefined,undefined,draft,'create-request-1');
 assert.deepEqual(await change(dealer,'POST',undefined,undefined,draft,'create-request-1'),created);
 await assert.rejects(change(dealer,'POST',undefined,undefined,{...draft,title:'不同'},'create-request-1'),{code:'idempotency_conflict'});
 assert.equal(created.status,'draft');assert.equal((await service.forClient('tenant-one')).total,0);
 await assert.rejects(service.read(other,created.id,new URLSearchParams()),{code:'not_found'});
 await assert.rejects(change(other,'PATCH',created.id,undefined,{...draft,revision:1}),{code:'not_found'});
 await assert.rejects(change(dealer,'POST',undefined,undefined,{...draft,tenant_id:'tenant-two'}),{code:'unknown_field'});
 await assert.rejects(change(root,'POST',undefined,undefined,draft),{code:'invalid_field'});
 await assert.rejects(service.read(dealer,undefined,new URLSearchParams('tenant_id=tenant-two')),{code:'permission_denied'});
 await assert.rejects(service.read({...dealer,role:'viewer'},undefined,new URLSearchParams()),{code:'permission_denied'});
 let published=await change(dealer,'POST',created.id,'publish',{revision:1});
 assert.equal(published.status,'published');assert.equal((await service.forClient('tenant-one',created.id)).content,draft.content);
 const edited=await change(dealer,'PATCH',created.id,undefined,{...draft,title:'草稿修改',revision:2});
 assert.equal(edited.draft_changed,true);assert.equal((await service.forClient('tenant-one',created.id)).title,draft.title);
 await assert.rejects(change(dealer,'POST',created.id,'publish',{revision:2}),{code:'revision_conflict'});
 const race=await Promise.allSettled([change(dealer,'POST',created.id,'publish',{revision:3}),change(dealer,'PATCH',created.id,undefined,{...draft,title:'并发编辑',revision:3})]);
 assert.equal(race.filter(r=>r.status==='fulfilled').length,1);assert.equal(race.find(r=>r.status==='rejected').reason.code,'revision_conflict');
 let current=await service.read(dealer,created.id,new URLSearchParams());
 current=await change(dealer,'POST',created.id,'offline',{revision:current.revision});assert.equal(current.status,'offline');assert.ok(current.published);
 assert.equal((await service.forClient('tenant-one')).items.length,0);await assert.rejects(service.forClient('tenant-one',created.id),{code:'not_found'});
 await assert.rejects(change(dealer,'DELETE',created.id,undefined,{revision:current.revision}),{code:'published_announcement'});
 current=await change(dealer,'PATCH',created.id,undefined,{...draft,revision:current.revision,expires_at:'2026-12-02T00:00:00Z'});
 current=await change(dealer,'POST',created.id,'publish',{revision:current.revision});now='2026-12-02T00:00:00.000Z';
 assert.equal((await service.read(dealer,created.id,new URLSearchParams())).status,'expired');assert.equal((await service.forClient('tenant-one')).total,0);
 await assert.rejects(change(dealer,'POST',created.id,'publish',{revision:current.revision}),{code:'announcement_expired'});
 // Audit failure rolls back both draft and idempotency result, so the original key can safely retry.
 await db.query("ALTER TABLE product_announcement_audit ADD CONSTRAINT reject_test_patch CHECK (action<>'patch') NOT VALID");
 const beforeFailure=await service.read(dealer,created.id,new URLSearchParams());
 const retryBody={...draft,revision:beforeFailure.revision};
 await assert.rejects(change(dealer,'PATCH',created.id,undefined,retryBody,'rollback-request-1'));
 assert.equal((await service.read(dealer,created.id,new URLSearchParams())).revision,beforeFailure.revision);
 await db.query('ALTER TABLE product_announcement_audit DROP CONSTRAINT reject_test_patch');
 await change(dealer,'PATCH',created.id,undefined,retryBody,'rollback-request-1');
 const second=await change(root,'POST',undefined,undefined,{...draft,tenant_id:'tenant-two'});
 assert.equal((await service.read(root,undefined,new URLSearchParams())).total,2);
 assert.equal((await service.read(other,undefined,new URLSearchParams())).total,1);
 const deleted=await change(root,'DELETE',second.id,undefined,{revision:1},'delete-request-1');
 assert.deepEqual(await change(root,'DELETE',second.id,undefined,{revision:1},'delete-request-1'),deleted);
 assert.equal((await service.read(root,undefined,new URLSearchParams('status=expired&page_size=1'))).total,1);
 const audit=(await db.query('SELECT action,tenant_id FROM product_announcement_audit')).rows;assert.ok(audit.some(row=>row.action==='delete'&&row.tenant_id==='tenant-two'));
 // Per-status totals match the list totals under the same tenant and search.
 for(const [actor,params] of [[root,''],[dealer,''],[other,''],[dealer,'q=草稿'],[root,'tenant_id=tenant-one']]){
  const {counts,as_of}=await service.summary(actor,new URLSearchParams(params));assert.equal(as_of,now);
  for(const status of ['all','draft','published','offline','expired'])
   assert.equal(counts[status],(await service.read(actor,undefined,new URLSearchParams(params+(params?'&':'')+'status='+status))).total,status+' '+params);
 }
 assert.equal((await service.summary(dealer,new URLSearchParams())).counts.expired,1);
 await assert.rejects(service.summary(dealer,new URLSearchParams('tenant_id=tenant-two')),{code:'permission_denied'});
 const summaryInput={actor:dealer,method:'GET',path:'/admin/v1/product/announcements/summary',url:new URL('http://local/admin/v1/product/announcements/summary'),body:{},requestId:undefined};
 assert.equal((await announcementsAdmin(service,summaryInput)).counts.all,1);
 const adminInput={actor:dealer,method:'GET',path:'/admin/v1/product/announcements',url:new URL('http://local/admin/v1/product/announcements'),body:{},requestId:undefined};
 assert.equal((await announcementsAdmin(service,adminInput)).items[0].id,created.id);
 await assert.rejects(announcementsAdmin(service,{...adminInput,method:'POST',body:draft}),{status:400,code:'idempotency_key_required'});
 await assert.rejects(runtime.query('CREATE TABLE forbidden_runtime_ddl(id text)'),/permission denied/);
});
