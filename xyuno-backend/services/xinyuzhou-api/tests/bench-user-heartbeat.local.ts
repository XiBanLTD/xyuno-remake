// Local-only open-loop load for the user heartbeat (POST /account/activity) and usage recording
// on one client pool (loopback PG only). Each tick runs the same transaction the dispatcher uses:
// enforce('read') -> recordActivity -> heartbeatPresence, plus one usage insert per request.
// RATES are heartbeats per second; online users at a 30 s client interval = rate x 30.
// Run: env XYUNO_CASE_TEST_LOOPBACK=1 RATES=100,300,600 POOL=4 node --import tsx tests/bench-user-heartbeat.local.ts
import pg from 'pg';
import {localCaseDatabase} from './helpers/case-split-postgres.js';
import {Database} from '../src/data/database.js';
import {migrateComponent} from '../src/data/migrations/runner.js';
import {LegacyProductCore} from '../src/runtime/product-core.js';
import {recordActivity} from '../src/runtime/product-accounts.js';
import {PgDashboardRepository} from '../src/data/repositories/product-dashboard.js';
const ACCOUNTS=Number(process.env.ACCOUNTS??30000),SECONDS=Number(process.env.SECONDS??15);
const RATES=(process.env.RATES??'100,300,600').split(',').map(Number),POOLS=(process.env.POOL??'4').split(',').map(Number);
const USAGE=process.env.USAGE!=='0';
const percentile=(v:number[],p:number)=>{if(!v.length)return 0;const s=[...v].sort((a,b)=>a-b);return s[Math.min(s.length-1,Math.floor(p*s.length))]!;};
const pgc=await localCaseDatabase(),seed=new Database(pgc.config,'bench');
try{
  await seed.migrate();await seed.transaction(c=>migrateComponent(c,'product'));
  await seed.query(`INSERT INTO accounts(id,tenant_id,upstream_user_id) SELECT 'a'||g,'t'||(g%5),'u'||g FROM generate_series(1,$1) g`,[ACCOUNTS]);
  await seed.query('ANALYZE');await seed.close();
  for(const poolSize of POOLS) for(const rate of RATES){
    const db=new Database({...pgc.config,max:poolSize},'bench');
    const waits:number[]=[];db.observeAcquisition=ms=>waits.push(ms);
    const core=new LegacyProductCore(db,'bench_events'),dashboard=new PgDashboardRepository(db);
    const visits=new Map<number,{id:string;seq:number}>();
    const beat=async(n:number)=>{
      const account={id:'a'+n,tenant_id:'t'+(n%5)} as never;
      let v=visits.get(n);if(!v){v={id:'visit-'+n+'-'+rate+'-'+poolSize,seq:0};visits.set(n,v);}
      const body={visit_id:v.id,sequence:v.seq++,active_ms:30000,active:true};
      await db.transaction(async c=>{
        await core.enforce(account,{kind:'read',client:c});
        await recordActivity(c,account,body);
        await core.heartbeatPresence(c,account,true);
      });
      if(USAGE) await dashboard.recordUsage(['u'+n+'-'+v.seq+'-'+rate+'-'+poolSize,'a'+n,'t'+(n%5),'session_progress','conversation','success',5,'',null]);
    };
    // Open loop: requests are issued on schedule whether or not earlier ones finished.
    const lat:number[]=[];let errors=0,next=0,inflight=0,maxInflight=0;
    const total=rate*SECONDS,start=performance.now(),jobs:Promise<void>[]=[];
    for(let i=0;i<total;i++){
      const due=start+i*1000/rate,wait=due-performance.now();
      if(wait>1) await new Promise(r=>setTimeout(r,wait));
      const n=(next++%ACCOUNTS)+1,s=performance.now();inflight++;maxInflight=Math.max(maxInflight,inflight);
      jobs.push(beat(n).then(()=>{lat.push(performance.now()-s);},(e)=>{if(!errors)console.error("first error",e);errors++;}).finally(()=>{inflight--;}));
    }
    await Promise.all(jobs);
    const elapsed=(performance.now()-start)/1000;
    await db.close();
    console.log(`pool ${poolSize} rate ${rate}/s (≈${rate*30} online at 30 s): done ${lat.length}/${total} in ${elapsed.toFixed(1)}s (${(lat.length/elapsed).toFixed(0)}/s), errors ${errors}, p50 ${percentile(lat,.5).toFixed(1)} p95 ${percentile(lat,.95).toFixed(1)} p99 ${percentile(lat,.99).toFixed(1)} ms, pool wait p95 ${percentile(waits,.95).toFixed(1)} ms, max in flight ${maxInflight}`);
  }
}finally{await pgc.close();}
