// Actual business services and PG; only the upstream HTTP boundary is controlled.
import test,{after} from 'node:test';
import {temporaryPostgres} from '../helpers/postgres.mjs';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {join,dirname} from 'node:path';
import { Database } from '../../src/runtime/legacy-database.js';
import { IdentityService } from '../../src/runtime/legacy-auth.js';
import { LingxinInference } from '../../src/runtime/inference-gateway.js';
import { JobsFacade as JobsService } from '../../src/runtime/jobs.js';
const createAppServer=options=>createXinyuzhouServer({config:{postgres:options.postgres,upstream:options.upstream,management:options.management||options.upstream,credentialFile:options.credentialFile||join(dirname(options.database),'service.token'),legacyMode:'none'},schema:options.businessSchema,assetStorage:null});
import {createXinyuzhouServer} from '../../src/runtime/server.js';

const listen = s => new Promise(r => s.listen(0, '127.0.0.1', () => r('http://127.0.0.1:' + s.address().port)));
const close = async s => { if (s) { clearInterval(s.business?.product.dashboardSampler); await new Promise(r => { s.close(r); s.closeAllConnections(); }); await s.businessClosed; } };
const delay = ms => new Promise(r => setTimeout(r, ms));
const disposable=temporaryPostgres(),postgres=disposable.config;
after(()=>disposable.close());

function fixture() {
  const faults = new Map(), calls = new Map(), executions = new Set();
  const server = http.createServer(async (req, res) => {
    const path = req.url, token = String(req.headers.authorization || '').slice(7);
    calls.set(path, (calls.get(path) || 0) + 1);
    const json = (body, status = 200) => { res.writeHead(status, {'Content-Type':'application/json'}); res.end(JSON.stringify(body)); };
    const fault = faults.get(path);
    if (fault?.remaining > 0) {
      fault.remaining--;
      return json({error:{code:fault.code || 'upstream_busy'}}, fault.status || 503);
    }
    if (path === '/gateway/v1/identity') return json({tenant_id:'recovery',user_id:token,token_id:token,application_id:'recovery',scopes:['chat:text','history:read','history:write']});
    if (path === '/gateway/v1/configurations') return json({data:[],default:''});
    if (path === '/internal/v1/inference') {
      for await (const _ of req) { /* drain */ }
      const rid = req.headers['idempotency-key'];
      assert.ok(!executions.has(rid), 'Never submit a completed model step twice');
      executions.add(rid);
      return json({choices:[{message:{content:'恢复完成'},finish_reason:'stop'}]});
    }
    return json({text:true});
  });
  return {server, faults, calls, executions};
}

for (const mode of ['express']) test(`${mode}: 64 concurrent saves reuse transaction connection and preserve access/idempotency`, {timeout:45000}, async t => {
  const schema = 'save_' + randomUUID().replaceAll('-', ''), db = new Database(postgres, schema);
  const dir = mkdtempSync(join(tmpdir(), 'save-recovery-')), f = fixture();
  let server, edge;
  t.after(async () => { await close(edge); await close(server); await close(f.server);
    await db.pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await db.pool.query(`DROP SCHEMA IF EXISTS "${schema}_billing" CASCADE`);
    await db.close(); rmSync(dir,{recursive:true}); });
  const upstream = await listen(f.server);
  server = createAppServer({postgres,businessSchema:schema,upstream,management:upstream,credentialFile:join(dir,'key'),database:join(dir,'legacy.sqlite'),assetStorage:null});
  const origin = await listen(server);
  const api = async (i,path,body,key=randomUUID()) => {
    const res = await fetch(origin+'/api/v1'+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer sk-recovery-'+i,'Content-Type':'application/json','Idempotency-Key':key},body:body?JSON.stringify(body):undefined});
    return {status:res.status,body:await res.json()};
  };
  for (let i=0;i<64;i++) assert.equal((await api(i,'/me')).status,200);
  const body = {kind:'character',name:'并发创建',content:{identity:'回归测试',innerOs:false}}, keys = Array.from({length:64},()=>randomUUID());
  const started = performance.now();
  const results = await Promise.all(keys.map((key,i)=>api(i,'/works',body,key)));
  for (const r of results) assert.equal(r.status,200,JSON.stringify(r));
  const durationMs = Math.round(performance.now()-started);
  const replays = await Promise.all(keys.map((key,i)=>api(i,'/works',body,key)));
  replays.forEach((r,i)=>{ assert.equal(r.status,200); assert.equal(r.body.id,results[i].body.id); });
  assert.equal((await api(0,'/works',{...body,name:'冲突'},keys[0])).status,409);
  await db.query(`INSERT INTO capability_policies(id,capability_id,scope_key,enabled,state,updated_by)
    VALUES('disabled','work.create','work.create',false,'deferred','fixture')`);
  assert.equal((await api(0,'/works',body)).status,403);
  assert.equal((await db.query('SELECT count(*)::int n FROM personal_works')).rows[0].n,64);
  t.diagnostic(JSON.stringify({mode,saved:64,replayed:64,conflict:409,disabled:403,durationMs}));
});

test('transient control failures retry; permanent denial does not; accepted jobs survive recovery/restart/cancel', {timeout:60000}, async t => {
  const schema='control_'+randomUUID().replaceAll('-',''), db=new Database(postgres,schema),f=fixture();
  const workers=[];
  t.after(async()=>{for(const worker of workers)await worker.close();await close(f.server);await db.pool.query(`DROP SCHEMA "${schema}" CASCADE`);await db.close();});
  const upstream=await listen(f.server);await db.migrate();
  const identity=new IdentityService(db,upstream),credential={open:x=>x,seal:x=>x,token:'fixture'};
  const authenticate=()=>identity.authenticate({headers:{authorization:'Bearer sk-recovery-worker'}});
  f.faults.set('/gateway/v1/identity',{remaining:2});
  const account=await authenticate();assert.equal(f.calls.get('/gateway/v1/identity'),3);
  for(const status of [401,403]){
    const before=f.calls.get('/gateway/v1/identity');f.faults.set('/gateway/v1/identity',{remaining:1,status});
    await assert.rejects(authenticate(),e=>e.code==='authorization_failed'&&e.status===status);
    assert.equal(f.calls.get('/gateway/v1/identity')-before,1);
  }
  const inference=new LingxinInference({upstream,credential});
  const worker=()=>{const w=new JobsService({db,identity,inference,credential});workers.push(w);return w;};
  for(const stage of ['identity','configurations','sync','cancel']){
    const w=worker(),id=randomUUID(),path=stage==='identity'?'/gateway/v1/identity':stage==='sync'?'/internal/v1/inference':'/gateway/v1/configurations';
    const job=(await db.query(`INSERT INTO generation_jobs(id,account_id,request_id,kind,fingerprint,input,status,credential,lease_owner,lease_until,attempts)
      VALUES($1,$2,$1,'polish','fixture','{"text":"原文","conversation":{"model":"qwen3.7-plus","configuration_id":""}}','running',$3,$4,now()+interval '45 seconds',1) RETURNING *`,[id,account.id,account.credential,w.owner])).rows[0];
    f.faults.set(path,{remaining:Infinity,...(stage==='sync'?{status:409,code:'configuration_sync_pending'}:{})});
    await w.execute(job,{controller:new AbortController()});
    const saved=(await db.query('SELECT * FROM generation_jobs WHERE id=$1',[id])).rows[0];
    assert.equal(saved.status,stage==='sync'?'pending':'running');assert.equal(saved.error.code,stage==='sync'?'awaiting_configuration':'awaiting_service');assert.equal(saved.credential,account.credential);
    const before=f.executions.size;
    if(stage==='cancel') await w.cancel(account,id,randomUUID());
    await w.close();f.faults.delete(path);
    const next=worker();next.start();
    let after;
    for(let i=0;i<90;i++) {after=(await db.query('SELECT * FROM generation_jobs WHERE id=$1',[id])).rows[0];if(['completed','cancelled','failed'].includes(after.status))break;await delay(100);}
    assert.equal(after.status,stage==='cancel'?'cancelled':'completed',JSON.stringify(after.error));
    assert.equal(after.request_id,id);assert.equal(after.credential,null);
    assert.equal(f.executions.size-before,stage==='cancel'?0:1);
    await next.close();
    t.diagnostic(JSON.stringify({stage,waiting:saved.error.code,recovered:after.status,modelCalls:f.executions.size-before}));
  }
});

test('external control retries preserve reservation body/ID, cancellation and unknown model submission', {timeout:15000}, async t=>{
  const seen=[],reservations=new Set();let dropped=false;
  const server=http.createServer(async(req,res)=>{
    let raw='';for await(const part of req)raw+=part;
    seen.push({path:req.url,id:req.headers['idempotency-key'],body:raw});
    res.setHeader('Content-Type','application/json');
    if(req.url==='/internal/v1/external/reserve'){
      reservations.add(req.headers['idempotency-key']);
      if(!dropped){dropped=true;res.destroy();return;}
      return res.end(JSON.stringify({replay:true,request:{status:'running'}}));
    }
    if(req.url==='/gateway/v1/configurations')return res.end('{');
    res.writeHead(503);res.end(JSON.stringify({error:{code:'upstream_busy'}}));
  });
  const upstream=await listen(server);t.after(()=>close(server));
  const inference=new LingxinInference({upstream,credential:{token:'fixture'}}),account={credential:'sk-fixture'};
  const result=await inference.json('/internal/v1/external/reserve',account,{method:'POST',requestId:'same-reservation',body:{policy_hash:'fixture',messages:[{role:'user',content:'one'}]}});
  assert.equal(result.replay,true);assert.equal(reservations.size,1);assert.deepEqual(seen[0],seen[1]);
  await assert.rejects(inference.budget(account,''),{code:'control_unavailable'});
  await assert.rejects(inference.json('/internal/v1/execution-policy',account,{signal:AbortSignal.timeout(200)}),{name:'TimeoutError'});
  const before=seen.length;
  await assert.rejects(inference.json('/internal/v1/inference',account,{method:'POST',requestId:'unknown-model',body:{}}),{code:'upstream_busy'});
  assert.equal(seen.length-before,1,'Never blind-retry model submission');
});

test('500 simultaneous business reads survive a bounded busy identity queue', {timeout:45000}, async t=>{
  const schema='burst_'+randomUUID().replaceAll('-',''),db=new Database(postgres,schema),dir=mkdtempSync(join(tmpdir(),'control-burst-'));
  let active=0,busy=0,peak=0,server;
  const upstreamServer=http.createServer(async(req,res)=>{
    res.setHeader('Content-Type','application/json');
    if(req.url!=='/gateway/v1/identity')return res.end(JSON.stringify({text:true}));
    if(active>=64){busy++;res.writeHead(503);return res.end(JSON.stringify({error:{code:'upstream_busy'}}));}
    active++;peak=Math.max(peak,active);await delay(25);active--;
    const token=String(req.headers.authorization).slice(7);
    res.end(JSON.stringify({tenant_id:'burst',user_id:token,token_id:token,application_id:'burst',scopes:['chat:text','history:read','history:write']}));
  });
  t.after(async()=>{await close(server);await close(upstreamServer);await db.pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);await db.pool.query(`DROP SCHEMA IF EXISTS "${schema}_billing" CASCADE`);await db.close();rmSync(dir,{recursive:true});});
  const upstream=await listen(upstreamServer);
  server=createAppServer({postgres,businessSchema:schema,upstream,database:join(dir,'legacy.sqlite'),assetStorage:null});
  const origin=await listen(server),start=performance.now();
  const statuses=await Promise.all(Array.from({length:500},async(_,i)=>{
    const response=await fetch(origin+'/api/v1/me',{headers:{Authorization:'Bearer sk-burst-'+i}});
    await response.arrayBuffer();return response.status;
  }));
  assert.ok(busy>0);assert.ok(statuses.every(s=>s===200));assert.equal(peak,64);
  t.diagnostic(JSON.stringify({burst:500,passed:statuses.filter(s=>s===200).length,upstreamBusyResponses:busy,upstreamPeak:peak,durationMs:Math.round(performance.now()-start)}));
});
