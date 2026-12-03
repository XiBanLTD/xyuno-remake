import test from 'node:test';
import assert from 'node:assert/strict';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {Database} from '../../src/data/database.js';
import {PgProvenanceStore} from '../../src/data/content-provenance/repository.js';
import {ContentProvenance} from '../../src/business/content-provenance/service.js';
import {contentProvenanceAdmin} from '../../src/api/content-provenance/admin.js';

test('tenant/model filing settings persist, filter before pagination, retain unknown models, and reject stale or unauthorized writes',async t=>{
 const pg=await localCaseDatabase(),db=new Database(pg.config,'filing_test');t.after(async()=>{await db.close();await pg.close();});await db.migrate();
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('a','tenant-a','a'),('b','tenant-b','b')");
 const service=new ContentProvenance(new PgProvenanceStore(db),{producer_name:'主体',content_producer:'主体',algorithm_name:'算法'},{embed:c=>c,read:()=>({metadata:null,contentHash:null})});
 const admin={id:'admin',role:'admin',tenant_id:'tenant-a'},other={...admin,tenant_id:'tenant-b'},root={id:'root',role:'superadmin'};
 for(const [account,tenant,request,model] of [['a','tenant-a','one','model'],['a','tenant-a','two','model'],['a','tenant-a','different','other-model'],['a','tenant-a','unknown',''],['b','tenant-b','foreign','model']])await service.retainCompletion({id:account,tenant_id:tenant},request,model,'content');
 const before=await service.list(admin,{});assert.ok(before.items.every(r=>r.filing_status==='not_recorded'));
 assert.equal((await service.filingSettings(admin)).items.length,2,'missing model cannot be configured');assert.equal((await service.filingSettings(root)).items.length,3);
 assert.throws(()=>service.saveFilingSetting({...admin,role:'reviewer'},{tenant_id:'tenant-a',model:'model',status:'algorithm_filed',revision:0}),{code:'permission_denied'});
 assert.throws(()=>service.saveFilingSetting(admin,{tenant_id:'tenant-b',model:'model',status:'algorithm_filed',revision:0}),{code:'permission_denied'});
 assert.throws(()=>service.saveFilingSetting(admin,{tenant_id:'tenant-a',model:'',status:'algorithm_filed',revision:0}),{code:'invalid_filing_setting'});
 assert.throws(()=>service.saveFilingSetting(admin,{tenant_id:'tenant-a',model:'model',status:'unsupported',revision:0}),{code:'invalid_filing_setting'});
 const save=(status:string,revision:number)=>service.saveFilingSetting(admin,{tenant_id:'tenant-a',model:'model',status,revision});
 for(const [index,status] of ['algorithm_filed','filing_pending','filing_failed','not_recorded'].entries()){
  const setting=await save(status,index);assert.equal(setting.revision,index+1);assert.equal(setting.updated_by,'admin');
  const read=(await service.filingSettings(admin)).items.find(r=>r.model==='model')!;assert.equal(read.status,status);assert.equal(read.revision,index+1);
  const page=await service.list(admin,{filing_status:status,page:'2',page_size:'1'});assert.equal(page.total,status==='not_recorded'?4:2);assert.equal(page.items.length,1);
  const own=(await service.list(admin,{})).items.find(r=>r.model==='model')!;assert.equal((await service.detail(admin,own.id)).filing_status,status);
  assert.ok((await service.list(other,{})).items.every(r=>r.filing_status==='not_recorded'),'same model in other tenant unchanged');
  assert.ok((await service.list(admin,{})).items.filter(r=>r.model!=='model').every(r=>r.filing_status==='not_recorded'),'other/absent model unchanged');
 }
 await assert.rejects(save('algorithm_filed',1),{code:'filing_revision_conflict'});
 await assert.rejects(service.saveFilingSetting(admin,{tenant_id:'tenant-a',model:'not-present',status:'algorithm_filed',revision:0}),{code:'filing_model_not_found'});
 const route=await contentProvenanceAdmin(service,{actor:admin,path:'/admin/v1/product/content-provenance/filing-settings',method:'GET'} as never);assert.equal((route as {items:unknown[]}).items.length,2);
 assert.equal((await db.query('SELECT count(*) n FROM content_provenance_filing_settings')).rows[0].n,'1');
});
