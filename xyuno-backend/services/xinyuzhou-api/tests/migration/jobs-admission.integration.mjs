// Adapted from original job-admission.integration.mjs; business assertions retained.
import test, { after } from 'node:test';
import { temporaryPostgres } from '../helpers/postgres.mjs';
const temporary = temporaryPostgres();
after(() => temporary.close());
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Database} from '../../src/runtime/legacy-database.js';
import {JobsFacade as JobsService} from '../../src/runtime/jobs.js';
import {BusinessError} from '../../src/api/errors.js';
const delay=ms=>new Promise(r=>setTimeout(r,ms));

test('migrated: expired background lease is recovered before a queued foreground turn', { timeout: 10000 }, async t => {
  const Worker = JobsService;
  const postgres = temporary.config; assert.ok(postgres);
  const schema = 'autorecovery_' + randomUUID().replaceAll('-', ''), db = new Database(postgres, schema);
  await db.migrate();
  const worker = new Worker({ db, pollMs: 10 });
  let release; const barrier = new Promise(resolve => { release = resolve; });
  t.after(async () => { release(); await worker.close(); await db.query(`DROP SCHEMA "${schema}" CASCADE`); await db.close(); });
  await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('fixture','fixture','fixture')");
  await db.query(`INSERT INTO generation_jobs(id,account_id,request_id,kind,fingerprint,input,status,lease_owner,lease_until)
    VALUES('background','fixture','background','close','fixture','{"automatic":true}','running','dead-worker',now()-interval '1 second'),
      ('foreground','fixture','foreground','turn','fixture','{}','pending',NULL,NULL)`);
  const order = [];
  worker.execute = async job => {
    order.push(job.id);
    if (job.id === 'background') await barrier;
    await db.query("UPDATE generation_jobs SET status='completed',lease_owner=NULL,lease_until=NULL WHERE id=$1", [job.id]);
  };
  await worker.scan(); assert.deepEqual(order, ['background']);
  await worker.scan(); assert.deepEqual(order, ['background']);
  release(); await Promise.all([...worker.running.values()].map(entry => entry.promise));
  for (let i = 0; i < 100 && order.length < 2; i++) { await worker.scan(); await delay(10); }
  assert.deepEqual(order, ['background', 'foreground']);
});

test('bounded schedulers drain every accepted task and serialize each account', {timeout:30000}, async t=>{
  const postgres=temporary.config;
  assert.ok(postgres,'Explicit isolated PostgreSQL required');
  const schema='admission_'+randomUUID().replaceAll('-','');
  const db=new Database(postgres,schema),active=new Map(),seen=new Set(),errors=[];
  const workers=[new JobsService({db,pollMs:10,maxRunning:3}),new JobsService({db,pollMs:10,maxRunning:3})];
  t.after(async()=>{for(const worker of workers)await worker.close();await db.pool.query(`DROP SCHEMA "${schema}" CASCADE`);await db.close();});
  await db.migrate();
  await db.transaction(async c=>{
    for(let i=0;i<30;i++){
      const account='account'+i;
      await c.query('INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES($1,$2,$1)',[account,'fixture']);
      for(let j=0;j<3;j++)await c.query(`INSERT INTO generation_jobs(id,account_id,request_id,kind,fingerprint,input,status)
        VALUES($1,$2,$1,'turn','fixture','{}','pending')`,[account+'job'+j,account]);
    }
  });
  let peak=0;
  for(const worker of workers)worker.execute=async job=>{
    if(active.has(job.account_id))errors.push('overlap:'+job.account_id);
    if(seen.has(job.id))errors.push('duplicate:'+job.id);
    active.set(job.account_id,job.id);seen.add(job.id);peak=Math.max(peak,active.size);
    await delay(120);
    await db.query("UPDATE generation_jobs SET status='completed',lease_until=NULL,lease_owner=NULL WHERE id=$1",[job.id]);
    active.delete(job.account_id);
  };
  workers.forEach(worker=>worker.start());
  for(let i=0;i<1000&&seen.size<90;i++)await delay(10);
  assert.equal(seen.size,90);assert.deepEqual(errors,[]);assert.ok(peak>4);assert.ok(peak<=6);
  // A local execution must not admit another task for the same account even
  // when its lease timestamp expires before its heartbeat can renew it.
  for(const worker of workers)await worker.close();
  const worker=new JobsService({db});workers.push(worker);
  const account='account0';
  await db.query(`INSERT INTO generation_jobs(id,account_id,request_id,kind,fingerprint,input,status)
    VALUES('expired-a',$1,'expired-a','turn','fixture','{}','pending'),('expired-b',$1,'expired-b','turn','fixture','{}','pending')`,[account]);
  let release;const barrier=new Promise(r=>release=r);let calls=0;
  worker.execute=async()=>{calls++;await barrier;};
  await worker.scan();assert.equal(calls,1);
  await db.query("UPDATE generation_jobs SET lease_until=now()-interval '1 second' WHERE id='expired-a'");
  await worker.scan();assert.equal(calls,1);
  worker.stopped=true;release();
  t.diagnostic(JSON.stringify({tasks:90,workers:2,peak,overlaps:errors.length,expiredLocalLease:'serialized'}));
});

test('dealer/provider capacity waits; transport ambiguity keeps IDs; supplier rejection fails', async t=>{
  const postgres=temporary.config;assert.ok(postgres);
  const schema='backoff_'+randomUUID().replaceAll('-',''),db=new Database(postgres,schema);
  await db.migrate();
  t.after(async()=>{await db.pool.query(`DROP SCHEMA "${schema}" CASCADE`);await db.close();});
  await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('fixture','fixture','fixture')");
  for(const [code,expected] of [
    ['inference_capacity','pending'],['rate_limited','pending'],['provider_concurrency_exceeded','pending'],
    ['inference_unavailable','running'],['provider_rate_limited','failed'],['lingxin_rejected','failed'],
    ['authorization_unavailable','running'],['identity_unavailable','running'],['control_unavailable','running'],
    ['database_unavailable','running'],['lease_unconfirmed','running'],
    ['configuration_sync_pending','pending'],
  ]){
    const worker=new JobsService({db,credential:{open:()=> 'sk-fixture'},
      identity:{authenticate:async()=>({id:'fixture',grants:['chat:text','history:write']})},
      inference:{budget:async()=>{throw new BusinessError(429,code,'fixture');}},
    });
    const job=(await db.query(`INSERT INTO generation_jobs(id,account_id,request_id,kind,fingerprint,input,status,credential,lease_owner,lease_until,attempts)
      VALUES($1,'fixture',$1,'turn','fixture','{"conversation":{"model":"qwen3.7-plus"}}','running','sealed-fixture',$2,now()+interval '45 seconds',1) RETURNING *`,
      [code,worker.owner])).rows[0];
    await worker.execute(job,{controller:new AbortController()});
    const saved=(await db.query('SELECT *,not_before>now() AS delayed FROM generation_jobs WHERE id=$1',[job.id])).rows[0];
    assert.equal(saved.status,expected,code);assert.equal(saved.request_id,job.request_id);
    if(expected==='pending'){
      assert.equal(saved.error.code,code==='configuration_sync_pending'?'awaiting_configuration':'awaiting_capacity');assert.equal(saved.delayed,true);
      assert.equal(saved.lease_owner,null);assert.equal(saved.credential,'sealed-fixture');
    }else if(expected==='running'){
      assert.equal(saved.error.code,['authorization_unavailable','identity_unavailable','control_unavailable','database_unavailable','lease_unconfirmed'].includes(code)?'awaiting_service':'awaiting_upstream');assert.equal(saved.credential,'sealed-fixture');
    }else assert.equal(saved.credential,null);
  }
});

test('a stale worker cannot fail or overwrite a task now owned by another worker', async t=>{
  const postgres=temporary.config;assert.ok(postgres);
  const schema='lease_'+randomUUID().replaceAll('-',''),db=new Database(postgres,schema);
  await db.migrate();t.after(async()=>{await db.pool.query(`DROP SCHEMA "${schema}" CASCADE`);await db.close();});
  await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('fixture','fixture','fixture')");
  const worker=new JobsService({db,credential:{open:()=> 'sk-fixture'},
    identity:{authenticate:async()=>({id:'fixture',grants:['chat:text','history:write']})},
    inference:{budget:async()=>{
      await db.query("UPDATE generation_jobs SET lease_owner='new-owner' WHERE id='job'");
      throw new BusinessError(409,'lease_lost','fixture');
    }},
  });
  const job=(await db.query(`INSERT INTO generation_jobs(id,account_id,request_id,kind,fingerprint,input,status,credential,lease_owner,lease_until)
    VALUES('job','fixture','job','turn','fixture','{"conversation":{"model":"qwen3.7-plus"}}','running','sealed-fixture',$1,now()+interval '45 seconds') RETURNING *`,[worker.owner])).rows[0];
  await worker.execute(job,{controller:new AbortController()});
  const saved=(await db.query("SELECT * FROM generation_jobs WHERE id='job'")).rows[0];
  assert.equal(saved.status,'running');assert.equal(saved.lease_owner,'new-owner');assert.equal(saved.credential,'sealed-fixture');assert.equal(saved.error,null);

  // Lease ownership can also change while a completed model result is arriving.
  await db.query('UPDATE generation_jobs SET lease_owner=$1 WHERE id=$2',[worker.owner,job.id]);
  worker.inference.generate=async()=>{await db.query("UPDATE generation_jobs SET lease_owner='new-owner' WHERE id='job'");return {text:'stale result'};};
  await assert.rejects(worker.step(job,{controller:new AbortController(),account:{id:'fixture'}},'answer',{}),e=>e.code==='lease_lost');
  assert.equal((await db.query("SELECT result FROM generation_steps WHERE job_id='job'")).rows[0].result,null);
});
