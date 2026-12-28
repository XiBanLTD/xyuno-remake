import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {sql} from 'drizzle-orm';
import {drizzle} from 'drizzle-orm/node-postgres';
import {Database} from '../../src/data/database.js';
import {PgAccountsRepository} from '../../src/data/repositories/accounts.js';
import {PgPersonasRepository} from '../../src/data/repositories/personas.js';
import {temporaryPostgres} from '../helpers/postgres.mjs';
const delay=ms=>new Promise(r=>setTimeout(r,ms));
function code(error){for(let e=error;e;e=e.cause)if(e.code)return e.code;}

test('physical-client FIFO preserves transaction scope, failure ordering and independent-connection concurrency',{timeout:30000},async t=>{
 const server=temporaryPostgres(),db=new Database(server.config,'query_fifo');
 const warnings=[],trace=[],running=new Map();let maximum=0;const original=pg.Client.prototype.query;
 // Instrument the actual driver entry, below the application wrapper. This detects
 // overlap even after pg emits its process-wide one-time deprecation only once.
 pg.Client.prototype.query=function(...args){
  const client=this,query=typeof args[0]==='string'?args[0]:args[0].text;
  const active=(running.get(client)||0)+1;running.set(client,active);maximum=Math.max(maximum,active);
  trace.push({query,client,active});
  const last=args.at(-1);if(typeof last==='function'){args[args.length-1]=(...values)=>{running.set(client,running.get(client)-1);last(...values);};}
  let result;try{result=original.apply(client,args);}catch(error){running.set(client,active-1);throw error;}
  if(result?.then)return result.then(value=>{running.set(client,running.get(client)-1);return value;},error=>{running.set(client,running.get(client)-1);throw error;});
  if(typeof last==='function')return result;
  throw Error('Unexpected query overload in test');
 };
 const warning=w=>{if(w.name==='DeprecationWarning'&&w.message.includes('client.query()'))warnings.push(w.message);};process.on('warning',warning);
 t.after(async()=>{await db.close();pg.Client.prototype.query=original;process.off('warning',warning);server.close();});
 await db.migrate();await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('alice','tenant','alice')");
 await t.test('mixed native and Drizzle calls share one backend, transaction and FIFO',async()=>{
  await db.transaction(async client=>{
   await client.query('CREATE TEMP TABLE fifo_order(position serial, label text) ON COMMIT DROP');
   const orm=drizzle({client});
   const first=client.query("INSERT INTO fifo_order(label) VALUES('native-first') RETURNING pg_backend_pid() pid,txid_current()::text tx");
   const second=orm.execute(sql`INSERT INTO fifo_order(label) VALUES('drizzle-second') RETURNING pg_backend_pid() pid,txid_current()::text tx`).then(x=>x);
   const third=client.query("INSERT INTO fifo_order(label) VALUES('native-third') RETURNING pg_backend_pid() pid,txid_current()::text tx");
   // Drizzle execute is lazy until .then; assertion fixes the actual submitted order.
   const rows=await Promise.all([first,second,third]);
   assert.equal(new Set(rows.map(r=>r.rows[0].pid)).size,1);assert.equal(new Set(rows.map(r=>r.rows[0].tx)).size,1);
   const labels=(await client.query('SELECT label FROM fifo_order ORDER BY position')).rows.map(r=>r.label);
   assert.deepEqual(labels,['native-first','drizzle-second','native-third']);
   const accounts=new PgAccountsRepository(client),personas=new PgPersonasRepository(client);
   const values=await Promise.all([accounts.listFactPage('alice',null,201),personas.list('alice','',10),accounts.updateSettings('alice',{extraction_enabled:false})]);
   assert.deepEqual(values[0],[]);assert.deepEqual(values[1],[]);assert.equal(values[2].revision,1);
  });
  assert.equal((await db.query("SELECT revision FROM accounts WHERE id='alice'")).rows[0].revision,1);
 });
 await t.test('queued SQL failures finish before rollback and do not escape into a reused transaction',async()=>{
  const start=trace.length;let settled;
  await assert.rejects(db.transaction(async client=>{
   await client.query("UPDATE accounts SET revision=revision+1 WHERE id='alice'");
   const orm=drizzle({client});
   const tasks=[client.query('SELECT 1/0 AS intentional_failure'),orm.execute(sql`SELECT 42 AS queued_after_error`).then(x=>x),client.query("UPDATE accounts SET revision=revision+100 WHERE id='alice' RETURNING revision")];
   settled=Promise.allSettled(tasks);await Promise.all(tasks);
  }),error=>code(error)==='22012');
  assert.deepEqual((await settled).map(r=>r.status),['rejected','rejected','rejected']);
  assert.deepEqual((await settled).map(r=>code(r.reason)),['22012','25P02','25P02']);
  const statements=trace.slice(start).map(r=>r.query);assert(statements.indexOf('ROLLBACK')>statements.findIndex(s=>s.includes('revision+100')));
  assert.equal((await db.query("SELECT revision FROM accounts WHERE id='alice'")).rows[0].revision,1);
  await db.transaction(async client=>{assert.equal((await client.query('SELECT 7 n')).rows[0].n,7);});
  assert.equal(db.pool.waitingCount,0);
 });
 await t.test('returned business failure commits while a thrown business failure rolls back',async()=>{
  const result=await db.transaction(async client=>{await Promise.all([client.query("UPDATE accounts SET revision=revision+1 WHERE id='alice'"),client.query('SELECT 1')]);return {_error:{code:'invalid_pin'}};});
  assert.equal(result._error.code,'invalid_pin');
  await assert.rejects(db.transaction(async client=>{await Promise.all([client.query("UPDATE accounts SET revision=revision+1 WHERE id='alice'"),client.query('SELECT 1')]);throw Error('business rollback');}),/business rollback/);
  assert.equal((await db.query("SELECT revision FROM accounts WHERE id='alice'")).rows[0].revision,2);
 });
 await t.test('callback overloads retain successful values, errors and FIFO with promise queries',async()=>{
  await db.transaction(async client=>{
   const values=await Promise.all([
    new Promise((resolve,reject)=>{const returned=client.query('SELECT $1::int n',[11],(error,result)=>error?reject(error):resolve(result));assert.equal(returned,undefined);}),
    client.query('SELECT 22 n'),
    new Promise((resolve,reject)=>client.query({text:'SELECT $1::int n',values:[33],rowMode:'array'},(error,result)=>error?reject(error):resolve(result))),
   ]);
   assert.equal(values[0].rows[0].n,11);assert.equal(values[1].rows[0].n,22);assert.deepEqual(values[2].rows,[[33]]);
  });
  await assert.rejects(db.transaction(client=>new Promise((resolve,reject)=>client.query('SELECT 1/0',(error,result)=>error?reject(error):resolve(result)))),error=>code(error)==='22012');
  assert.equal((await db.query('SELECT 1 n')).rows[0].n,1);
 });
 await t.test('read timeout drains the wire before rollback and leaves the connection reusable',async()=>{
  await assert.rejects(db.transaction(async client=>{
   await client.query("UPDATE accounts SET revision=revision+100 WHERE id='alice'");
   await client.query({text:'SELECT pg_sleep(0.08)',query_timeout:10});
  }),/Query read timeout/);
  assert.equal((await db.query("SELECT revision FROM accounts WHERE id='alice'")).rows[0].revision,2);
 });
 await t.test('queued timeout keeps its original admission deadline and never executes expired writes',async()=>{
  const start=trace.length;
  await db.transaction(async client=>{
   let headFinished=false;
   const head=client.query({text:'SELECT pg_sleep(0.08)',query_timeout:1000}).then(value=>{headFinished=true;return value;});
   const expired=client.query({text:"UPDATE accounts SET revision=revision+999 WHERE id='alice'",query_timeout:10});
   const observed=expired.then(()=>assert.fail('queued write must expire'),error=>{assert.match(error.message,/Query read timeout/);assert.equal(headFinished,false,'timeout includes time waiting in the application queue');});
   const query=new pg.Query("UPDATE accounts SET revision=revision+888 WHERE id='alice'");query.query_timeout=10;
   const custom=new Promise((resolve,reject)=>{const returned=client.query(query,error=>{try{assert.match(error.message,/Query read timeout/);assert.equal(headFinished,false);resolve();}catch(failure){reject(failure);}});assert.equal(returned,query);});
   await Promise.all([head,observed,custom]);
  });
  assert(!trace.slice(start).some(row=>row.query.includes('revision+999')||row.query.includes('revision+888')),'expired queued SQL must never reach pg');
  assert.equal((await db.query("SELECT revision FROM accounts WHERE id='alice'")).rows[0].revision,2);
  const defaults=new Database({...server.config,query_timeout:20},'query_fifo');
  try{
   const client=await defaults.connect();
   try{
    let headFinished=false;
    const head=client.query({text:'SELECT pg_sleep(0.08)',query_timeout:1000}).then(()=>{headFinished=true;});
    const tail=new Promise((resolve,reject)=>client.query("UPDATE accounts SET revision=revision+777 WHERE id='alice'",error=>{try{assert.match(error.message,/Query read timeout/);assert.equal(headFinished,false);resolve();}catch(failure){reject(failure);}}));
    await Promise.all([head,tail]);
   }finally{client.release();}
  }finally{await defaults.close();}
  assert.equal((await db.query("SELECT revision FROM accounts WHERE id='alice'")).rows[0].revision,2);
 });
 await t.test('repeatable-read read-only boundary remains unchanged',async()=>{
  await db.transaction(async client=>{
   const values=await Promise.all([client.query('SHOW transaction_isolation'),client.query('SHOW transaction_read_only'),client.query('SELECT pg_backend_pid() pid')]);
   assert.equal(values[0].rows[0].transaction_isolation,'repeatable read');assert.equal(values[1].rows[0].transaction_read_only,'on');
  },{readOnlySnapshot:true});
 });
 await t.test('a blocked connection cannot hold up another connection',async()=>{
  const locker=await db.connect(),blocked=await db.connect(),independent=await db.connect();let pending;
  const bounded=async promise=>{let timer;try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('independent connection blocked behind another client')),2000);})]);}finally{clearTimeout(timer);}};
  try{
   await locker.query('SELECT pg_advisory_lock(77001919)');const pid=(await blocked.query('SELECT pg_backend_pid() pid')).rows[0].pid;
   pending=blocked.query('SELECT pg_advisory_lock(77001919)');pending.catch(()=>{});let waiting=false;
   for(let i=0;i<100;i++){const row=(await bounded(independent.query("SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1",[pid]))).rows[0];if(row?.wait_event_type==='Lock'){waiting=true;break;}await delay(10);}
   assert(waiting,'second connection really waits on lock while third continues reading');
   assert.equal((await bounded(independent.query('SELECT 99 n'))).rows[0].n,99);
  }finally{await original.call(locker,'SELECT pg_advisory_unlock(77001919)');await pending;await blocked.query('SELECT pg_advisory_unlock(77001919)');locker.release();blocked.release();independent.release();}
 });
 await t.test('connection loss rejects queued work, discards failed rollback connection and recovers',async()=>{
  const controller=await db.connect();let pending,pid;
  try{
   pending=db.transaction(async client=>{
    pid=(await client.query('SELECT pg_backend_pid() pid')).rows[0].pid;
    await Promise.all([client.query('SELECT pg_sleep(10)'),client.query("UPDATE accounts SET revision=revision+9999 WHERE id='alice'")]);
   });
   const rejected=assert.rejects(pending,error=>error.code==='database_unavailable');
   let sleeping=false;
   for(let i=0;i<100;i++){
    if(pid){const row=(await controller.query('SELECT wait_event FROM pg_stat_activity WHERE pid=$1',[pid])).rows[0];if(row?.wait_event==='PgSleep'){sleeping=true;break;}}
    await delay(5);
   }
   assert(sleeping,'termination hits an active query with one queued write');
   assert.equal((await controller.query('SELECT pg_terminate_backend($1) stopped',[pid])).rows[0].stopped,true);
   await rejected;
  }finally{controller.release();}
  assert.equal((await db.query("SELECT revision FROM accounts WHERE id='alice'")).rows[0].revision,2);
  assert.equal(db.pool.waitingCount,0);
 });
 await delay(0);assert.equal(maximum,1,'at most one in-flight native query per physical client: '+JSON.stringify(trace.filter(row=>row.active>1).map(row=>({query:row.query,active:row.active}))));assert.deepEqual(warnings,[],'no pg overlapping-query warning');
});
