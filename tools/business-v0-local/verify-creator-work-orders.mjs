// Isolated PostgreSQL verification of the real legacy creator transaction methods.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { randomBytes } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
const root = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '');
const legacy = fileURLToPath(new URL('../xyuno/', pathToFileURL(root + '/'))).replace(/\/$/, '');
const deps = createRequire(`${root}/xyuno-backend/services/xinyuzhou-api/package.json`);
const exports = JSON.parse(readFileSync(`${legacy}/packages/xinyuzhou-contracts/package.json`)).exports;
registerHooks({ resolve(specifier, context, next) {
  if (specifier === '@xinyuzhou/contracts' || specifier.startsWith('@xinyuzhou/contracts/')) {
    const key = specifier === '@xinyuzhou/contracts' ? '.' : `.${specifier.slice('@xinyuzhou/contracts'.length)}`;
    return { url: pathToFileURL(`${legacy}/packages/xinyuzhou-contracts/${exports[key]}`).href, shortCircuit: true };
  }
  if (context.parentURL?.startsWith(pathToFileURL(legacy + '/').href) && !specifier.startsWith('.') && !specifier.startsWith('/') && !specifier.startsWith('node:'))
    return next(specifier, { ...context, parentURL: pathToFileURL(`${root}/xyuno-backend/${['parse5','css-tree'].includes(specifier) ? 'packages/xinyuzhou-contracts/index.mjs' : 'services/xinyuzhou-api/server.mjs'}`).href });
  return next(specifier, context);
} });
const { Database } = await import(`${legacy}/services/xinyuzhou-api/backend/db/database.mjs`);
await import(`${legacy}/services/xinyuzhou-api/backend/product/service.mjs`);
const { operationMethods } = await import(`${legacy}/services/xinyuzhou-api/backend/product/operations.mjs`);
const meta = JSON.parse(readFileSync(`${root}/.runtime/business-v0-local/metadata.json`));
const dsn = new URL(JSON.parse(readFileSync(`${root}/.runtime/dev-admin/environment.json`)).WEBAPP2_DATABASE_URL);
assert.equal(dsn.hostname, 'localhost');
assert.match(dsn.searchParams.get('host'), /^\/private\/tmp\/xyuno-admin-pg-/);
assert.match(meta.database, /^xyuno_v0_readonly_[a-f0-9]{12}$/);
dsn.pathname = '/' + meta.database;
const db=new Database(dsn.href,'webapp2',3);
const token=readFileSync(root+'/.runtime/business-v0-local/admin.token','utf8').trim();
const run=randomBytes(5).toString('hex'),results=[];
const req=async(path,body,port=18188,key)=>{
    const r=await fetch('http://127.0.0.1:'+port+'/admin/v1/product/'+path,{method:body===undefined?'GET':'POST',
        headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',...(body===undefined?{}:{'Idempotency-Key':key??'v0-e2e:'+run+':'+randomBytes(8).toString('hex')})},
        ...(body===undefined?{}:{body:JSON.stringify(body)})});const value=await r.json();
    if(!r.ok)throw Object.assign(Error(value.error?.message),{status:r.status,code:value.error?.code});return value;
};
const check=async(name,fn)=>{await fn();results.push(name);};
let current;
const change=async(op,body={})=>current=await req('work-orders/'+current.id+'/'+op,{revision:current.revision,...body});
const submit=async(account,statement)=>db.transaction(c=>operationMethods.creatorApplications(c,{account:{id:account},method:'POST',body:{statement}}));
const find=async(id,attempt)=>{
 const all=await req('work-orders?limit=100&domain=creator');
 for(const row of all.items){const detail=await req('work-orders/'+row.id);if(detail.evidence.legacy_id===id&&detail.attempt_id===String(attempt))return detail;}
 throw Error('Imported order missing');
};
try{
 const issue=await fetch('http://127.0.0.1:19190/api/access',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({action:'create_dealer',name:'[本地工单验收审核员] '+run})});
 const dealer=await issue.json();assert.equal(issue.status,200);
 writeFileSync(root+'/.runtime/business-v0-local/creator-reviewer.token',dealer.issued_login+'\n',{mode:0o600});
 const people=(await req('reviewers')).items;
 const reviewer=people.find(p=>p.id===dealer.dealer_id&&!p.disabled);assert.ok(reviewer,'Verified legacy dealer reviewer required');
 const tenant=reviewer.tenant_id;
 let flow=(await req('workflows')).items.find(f=>f.tenant_id===tenant&&f.source==='creator');
 const config={name:'本地 v0 创作者验收 '+run,reviewers:['root',reviewer.id],actions:['approve'],reasons:['本地隔离验收'],checks:[{id:'materials',title:'核对申请材料',description:'真实复用现有工单检查项',required:true}]};
 if(flow)flow=await req('workflows/'+flow.id+'/draft',{revision:flow.revision,config});
 else flow=await req('workflows',{tenant_id:tenant,domain:'creator',source:'creator',config});
 flow=await req('workflows/'+flow.id+'/publish',{revision:flow.revision});
 const account='v0_creator_e2e_'+run;
 await db.query('INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES($1,$2,$3,$4)',[account,tenant,'synthetic_'+run,{name:'[本地工单验收] '+run}]);
 let application=await submit(account,'[本地工单验收] 同一材料 '+run);
 await check('real legacy application imports into reused engine',async()=>{current=await find(application.id,1);assert.equal(current.state,'available');assert.equal(current.tenant_id,tenant);});
 await check('duplicate polling produces one order',async()=>{const again=await find(application.id,1);assert.equal(again.id,current.id);});
 await check('claim uses current revision and old identity',async()=>{await change('claim');assert.equal(current.assignee,'root');});
 await check('required checklist blocks approval',async()=>{await assert.rejects(change('decide',{conclusion:'approved',reason:''}),e=>e.code==='checks_incomplete');current=await req('work-orders/'+current.id);});
 await check('checklist and rejection execute in legacy authority',async()=>{await change('check',{check_id:'materials',outcome:'passed'});await change('decide',{conclusion:'rejected',reason:'本地验收驳回'});assert.equal(current.state,'completed');const row=await req('creators/'+application.id,undefined,18084);assert.equal(row.status,'rejected');assert.equal(row.attempt,1);});
 const firstId=current.id;
 application=await submit(account,'[本地工单验收] 同一材料 '+run);
 await check('same ID same materials resubmission creates separate round',async()=>{assert.equal(application.attempt,2);current=await find(application.id,2);assert.notEqual(current.id,firstId);assert.equal(current.state,'available');});
 await change('claim');await change('check',{check_id:'materials',outcome:'passed'});
 await check('approval completes only after real legacy execution',async()=>{await change('decide',{conclusion:'approved',reason:'本地验收批准'});assert.equal(current.state,'completed');assert.equal((await req('creators/'+application.id,undefined,18084)).status,'approved');});
 const orderMeta=JSON.parse(readFileSync(root+'/.runtime/business-v0-local/work-orders.json'));
 const archiveDsn=new URL(dsn);archiveDsn.pathname='/'+orderMeta.database;
 const archive=new Database(archiveDsn.href,'public',3);
 try{
  // Simulate the exact durable split after old success and before Business result persistence.
  await archive.query("UPDATE business_archive.work_orders SET state='unknown',result=NULL,revision=revision+1 WHERE id=$1",[current.id]);
  await archive.query("UPDATE business_archive.case_decisions SET state='unknown',result=NULL WHERE domain='creator' AND case_id=$1 AND attempt_id='2'",[current.case_id]);
  current=await req('work-orders/'+current.id);
  await check('lost Business result recovers original actor receipt without new legacy execution',async()=>{const before=(await db.query("SELECT count(*)::int AS n FROM product_operations WHERE resource_id=$1",[application.id])).rows[0].n;
   await change('reconcile');assert.equal(current.state,'completed');const after=(await db.query("SELECT count(*)::int AS n FROM product_operations WHERE resource_id=$1",[application.id])).rows[0].n;assert.equal(after,before);assert.equal(after,2);});
 }finally{await archive.pool.end();}
 const externalAccount='v0_creator_external_'+run;
 await db.query('INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES($1,$2,$3,$4)',[externalAccount,tenant,'external_'+run,{name:'[本地外部审核验收] '+run}]);
 const external=await submit(externalAccount,'[本地验收] 旧入口先处理 '+run);const externalOrder=await find(external.id,1);
 await req('creators/'+external.id+'/decision',{status:'approved',reason:'本地旧入口直接处理',expectedAttempt:1},18084);
 await check('old direct processing supersedes unexecuted order without attributing success',async()=>{const row=await req('work-orders/'+externalOrder.id);assert.equal(row.state,'superseded');assert.equal(row.conclusion,null);});
 await check('account rename does not conflict with repeated event identity',async()=>{await db.query('UPDATE accounts SET display=$2 WHERE id=$1',[account,{name:'[本地工单验收改名] '+run}]);assert.equal((await find(application.id,2)).state,'completed');});
 const pending=[];
 for(const kind of ['loss','approve','reject']){
  const id='v0_creator_'+kind+'_'+run;
  await db.query('INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES($1,$2,$3,$4)',[id,tenant,'pending_'+kind+'_'+run,{name:'[本地浏览器验收] '+kind+' '+run}]);
  const app=await submit(id,'[本地浏览器验收] '+kind+' '+run);let order=await find(app.id,1);
  if(kind==='loss'){
   current=order;await change('claim');await change('check',{check_id:'materials',outcome:'passed'});
   const inputFile=root+'/.runtime/business-v0-local/lost-response-input.json';writeFileSync(inputFile,JSON.stringify({id:current.id,revision:current.revision}));
   await check('actual old success with dropped HTTP response stays unknown then receipt reconciles',async()=>{
    const injected=JSON.parse(execFileSync('bun',[root+'/tools/business-v0-local/verify-creator-lost-response.ts',inputFile],{encoding:'utf8',env:{PATH:process.env.PATH}}));assert.equal(injected.state,'unknown');
    current=await req('work-orders/'+current.id);assert.equal(current.state,'unknown');assert.equal((await req('creators/'+app.id,undefined,18084)).status,'approved');
    const forbidden=await fetch('http://127.0.0.1:18188/admin/v1/product/work-orders/'+current.id+'/reconcile',{method:'POST',headers:{Authorization:'Bearer '+dealer.issued_login,'Content-Type':'application/json','Idempotency-Key':'other-actor:'+run},body:JSON.stringify({revision:current.revision})});
    assert.equal(forbidden.status,403);assert.equal((await forbidden.json()).error.code,'original_actor_required');
    await change('reconcile');assert.equal(current.state,'completed');assert.equal((await db.query('SELECT count(*)::int AS n FROM product_operations WHERE resource_id=$1',[app.id])).rows[0].n,1);
   });
  }else pending.push({kind,creator_id:app.id,order_id:order.id,tenant_id:tenant});
 }
 await check('restricted legacy review-only identity denied creator work orders',async()=>{const restricted=readFileSync(root+'/.runtime/business-v0-local/restricted-admin.token','utf8').trim();const r=await fetch('http://127.0.0.1:18188/admin/v1/product/work-orders',{headers:{Authorization:'Bearer '+restricted}});assert.equal(r.status,403);});
 const artifact={at:new Date().toISOString(),count:results.length,results,target:'legacy-local-18084-19190',legacy:'127.0.0.1:18084',orders:'127.0.0.1:18188',fixture:{run,pending,reviewer_id:dealer.dealer_id,account_id:account,creator_id:application.id,tenant_id:tenant,completed_order_id:current.id,external_order_id:externalOrder.id},isolation:'synthetic account/application rows only in verified local v0 database; separate v0 Business database'};
 writeFileSync(root+'/.runtime/business-v0-local/creator-work-orders-verification.json',JSON.stringify(artifact,null,2)+'\n');console.log(JSON.stringify(artifact));
}finally{await db.pool.end();}
