// Real legacy HTTP + isolated PostgreSQL report work-order verification.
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
const req=async(path,body,{port=18188,key,auth=token,origin}={})=>{
 const r=await fetch('http://127.0.0.1:'+port+(port===5175?'/business-targets/v0/product/':'/admin/v1/product/')+path,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+auth,'Content-Type':'application/json',...(origin?{Origin:origin}:{}),...(body===undefined?{}:{'Idempotency-Key':key??'v0-report:'+run+':'+randomBytes(8).toString('hex')})},...(body===undefined?{}:{body:JSON.stringify(body)})});const value=await r.json();
 if(!r.ok)throw Object.assign(Error(value.error?.message),{status:r.status,code:value.error?.code});return value;
};
const check=async(name,fn)=>{await fn();results.push(name);};
const find=async id=>{
 const all=await req('work-orders?limit=100&domain=report');
 for(const row of all.items){const detail=await req('work-orders/'+row.id);if(detail.evidence.legacy_id===id)return detail;}
 throw Error('Imported report missing: '+id);
};
let current;
const change=async(op,body={},options={})=>current=await req('work-orders/'+current.id+'/'+op,{revision:current.revision,...body},options);
try{
 const r=await fetch('http://127.0.0.1:19190/api/access',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({action:'create_dealer',name:'[本地举报验收审核员] '+run})});const dealer=await r.json();assert.equal(r.status,200);
 const tenant=dealer.dealer_id;
 writeFileSync(root+'/.runtime/business-v0-local/report-reviewer.token',dealer.issued_login+'\n',{mode:0o600});
 const config={name:'本地 v0 举报验收 '+run,reviewers:['root',tenant],actions:['none','hide','suspend'],reasons:['本地举报核实'],checks:[]};
 let flow=await req('workflows',{tenant_id:tenant,domain:'report',source:'report',config});flow=await req('workflows/'+flow.id+'/publish',{revision:flow.revision});
 const account=async(suffix,accountTenant=tenant)=>{const id='v0_report_'+suffix+'_'+run;await db.query('INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES($1,$2,$3,$4)',[id,accountTenant,'synthetic_'+id,{name:'[本地举报验收] '+suffix+' '+run}]);return id;};
 const reporter=await account('reporter','other_reporter_'+run);
 const fixture=async(kind,type='post')=>{const owner=await account(kind);const target='v0_target_'+kind+'_'+run,id='v0_report_case_'+kind+'_'+run;
  if(type==='post')await db.query('INSERT INTO product_posts(id,account_id,text,visibility) VALUES($1,$2,$3,$4)',[target,owner,'[本地举报对象] '+kind+' '+run,'public']);
  await db.query('INSERT INTO product_reports(id,account_id,target_type,target_id,target_account_id,reason) VALUES($1,$2,$3,$4,$5,$6)',[id,reporter,type,type==='account'?owner:target,owner,'[本地合成举报] '+kind+' '+run]);return{id,owner,target,type};};
 const samples={};
 for(const kind of ['none','hide','suspend','dismissed']){
  const f=await fixture(kind,kind==='suspend'?'account':'post');samples[kind]=f;current=await find(f.id);
  await check(kind+': target tenant retained separately from foreign reporter',async()=>{assert.equal(current.tenant_id,tenant);assert.equal(current.account_id,reporter);assert.equal(current.evidence.target_account_id,f.owner);assert.equal(current.attempt_id,f.id);});
  await check(kind+': repeated polling imports only one immutable submission',async()=>assert.equal((await find(f.id)).id,current.id));
  await change('claim');
  if(kind==='hide')await check('stale work-order revision rejected',async()=>{await assert.rejects(req('work-orders/'+current.id+'/decide',{revision:current.revision-1,conclusion:'upheld',action:'hide',reason:'stale'}),e=>e.code==='revision_conflict');});
  await check(kind+': real old resolution and effect only after dispatch',async()=>{
   const key='report-decision:'+run+':'+kind,body={revision:current.revision,conclusion:kind==='dismissed'?'dismissed':'upheld',action:kind==='dismissed'?'none':kind,reason:'本地合成验收 '+kind};
   const path='work-orders/'+current.id+'/decide';current=await req(path,body,{key});assert.equal(current.state,'completed');
   assert.equal((await req(path,body,{key})).id,current.id);
   const old=await req('reports/'+f.id,undefined,{port:18084});assert.equal(old.status,'resolved');assert.equal(old.revision,2);assert.equal(old.reviewed_by,'root');
   assert.equal((await db.query('SELECT count(*)::int n FROM product_operations WHERE resource_id=$1',[f.id])).rows[0].n,1);
   if(kind==='hide')assert.equal((await db.query('SELECT status FROM product_posts WHERE id=$1',[f.target])).rows[0].status,'hidden');
   if(kind==='suspend')assert.equal((await db.query('SELECT product_status FROM accounts WHERE id=$1',[f.owner])).rows[0].product_status,'suspended');
   if(kind==='none'||kind==='dismissed')assert.equal((await db.query('SELECT status FROM product_posts WHERE id=$1',[f.target])).rows[0].status,'active');
  });
 }
 const invalid=await fixture('invalid','account');current=await find(invalid.id);await change('claim');
 await check('account target cannot be hidden',async()=>{await assert.rejects(change('decide',{conclusion:'upheld',action:'hide',reason:'invalid target'}),e=>e.code==='invalid_target');});
 await check('v1-only action cannot enter v0 flow',async()=>{await assert.rejects(req('workflows/'+flow.id+'/draft',{revision:flow.revision,config:{...config,actions:['hide_suspend']}}),e=>e.code==='invalid_action');});
 const external=await fixture('external');const externalOrder=await find(external.id);
 await req('reports/'+external.id+'/resolve',{resolution:'本地旧入口先处理',action:'none',expectedRevision:1},{port:18084});
 await check('old direct resolution supersedes pending order without attributing receipt',async()=>{const o=await req('work-orders/'+externalOrder.id);assert.equal(o.state,'superseded');assert.equal(o.conclusion,null);});
 const loss=await fixture('loss');current=await find(loss.id);await change('claim');
 const inputFile=root+'/.runtime/business-v0-local/report-lost-response-input.json';writeFileSync(inputFile,JSON.stringify({id:current.id,revision:current.revision}));
 await check('actual old commit with lost HTTP response stays unknown',async()=>{
  const injected=JSON.parse(execFileSync('bun',[root+'/tools/business-v0-local/verify-report-lost-response.ts',inputFile],{encoding:'utf8',env:{PATH:process.env.PATH}}));assert.equal(injected.state,'unknown');current=await req('work-orders/'+current.id);assert.equal(current.state,'unknown');assert.equal((await req('reports/'+loss.id,undefined,{port:18084})).status,'resolved');
 });
 await check('different original actor cannot reconcile receipt',async()=>{await assert.rejects(change('reconcile',{}, {auth:dealer.issued_login}),e=>e.code==='original_actor_required');});
 await check('same original receipt recovers unknown without repeated old operation',async()=>{await change('reconcile');assert.equal(current.state,'completed');assert.equal((await db.query('SELECT count(*)::int n FROM product_operations WHERE resource_id=$1',[loss.id])).rows[0].n,1);});
 const pending=await fixture('browser_hide');const pendingOrder=await find(pending.id);
 await check('Vite reads real independent report order',async()=>{const page=await req('work-orders?domain=report&limit=100',undefined,{port:5175});assert.ok(page.items.some(o=>o.id===pendingOrder.id));});
 await check('same-origin reports sync and cross-origin rejection',async()=>{await req('reports/sync',{id:pending.id},{port:5175,origin:'http://127.0.0.1:5175'});await assert.rejects(req('reports/sync',{id:pending.id},{port:5175,origin:'https://other.invalid'}),e=>e.status===403);});
 await check('foreign dealer cannot read report detail or choose target tenant',async()=>{const foreign=readFileSync(root+'/.runtime/business-v0-local/dealer.token','utf8').trim();await assert.rejects(req('work-orders/'+pendingOrder.id,undefined,{auth:foreign}),e=>e.status===404);await assert.rejects(req('work-orders?tenant_id='+tenant,undefined,{auth:foreign}),e=>e.status===403);});
 await check('restricted review-only operator cannot access reports queue',async()=>{const restricted=readFileSync(root+'/.runtime/business-v0-local/restricted-admin.token','utf8').trim();await assert.rejects(req('work-orders?domain=report',undefined,{auth:restricted}),e=>e.status===403);});
 await check('direct report resolution stays blocked in Vite',async()=>{await assert.rejects(req('reports/'+pending.id+'/resolve',{resolution:'blocked',action:'hide',expectedRevision:1},{port:5175}),e=>e.status===403);});
 const artifact={at:new Date().toISOString(),count:results.length,results,target:'legacy-local-18084-19190',fixture:{run,tenant_id:tenant,reviewer_id:tenant,reporter_id:reporter,pending:{...pending,order_id:pendingOrder.id},completed:samples,flow_id:flow.id},isolation:'real legacy 18084 + Python19190; synthetic rows in local legacy database, independent archive18188; no production or v1 writes'};
 writeFileSync(root+'/.runtime/business-v0-local/report-work-orders-verification.json',JSON.stringify(artifact,null,2)+'\n');console.log(JSON.stringify(artifact));
}finally{await db.pool.end();}
