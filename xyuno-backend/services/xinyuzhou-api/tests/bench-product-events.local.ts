// Local-only ceiling of product event writes behind the global product:event-order lock
// (loopback PG only). Each operation is one transaction: an idempotent like-sized row write,
// then ProductCore.event (global advisory lock, append, notify), then commit.
// Run: env XYUNO_CASE_TEST_LOOPBACK=1 RATES=100,300,600 POOL=4 node --import tsx tests/bench-product-events.local.ts
import {localCaseDatabase} from './helpers/case-split-postgres.js';
import {Database} from '../src/data/database.js';
import {migrateComponent} from '../src/data/migrations/runner.js';
import {LegacyProductCore} from '../src/runtime/product-core.js';
const ACCOUNTS=Number(process.env.ACCOUNTS??5000),SECONDS=Number(process.env.SECONDS??10);
const RATES=(process.env.RATES??'100,300,600').split(',').map(Number),POOLS=(process.env.POOL??'4').split(',').map(Number);
const percentile=(v:number[],p:number)=>{if(!v.length)return 0;const s=[...v].sort((a,b)=>a-b);return s[Math.min(s.length-1,Math.floor(p*s.length))]!;};
const pgc=await localCaseDatabase(),seed=new Database(pgc.config,'bench');
try{
  await seed.migrate();await seed.transaction(c=>migrateComponent(c,'product'));
  await seed.query(`INSERT INTO accounts(id,tenant_id,upstream_user_id) SELECT 'a'||g,'t'||(g%5),'u'||g FROM generate_series(1,$1) g`,[ACCOUNTS]);
  await seed.query(`CREATE TABLE bench_likes(account_id text,target text,PRIMARY KEY(account_id,target))`);
  await seed.query('ANALYZE');await seed.close();
  for(const poolSize of POOLS) for(const rate of RATES){
    const db=new Database({...pgc.config,max:poolSize},'bench'),core=new LegacyProductCore(db,'bench_events');
    const waits:number[]=[];db.observeAcquisition=ms=>waits.push(ms);
    const lat:number[]=[];let errors=0,inflight=0,maxInflight=0;
    const total=rate*SECONDS,start=performance.now(),jobs:Promise<void>[]=[];
    for(let i=0;i<total;i++){
      const due=start+i*1000/rate,wait=due-performance.now();
      if(wait>1) await new Promise(r=>setTimeout(r,wait));
      const account='a'+(i%ACCOUNTS+1),target='p'+i,s=performance.now();inflight++;maxInflight=Math.max(maxInflight,inflight);
      jobs.push(db.transaction(async c=>{
        await c.query('INSERT INTO bench_likes VALUES($1,$2) ON CONFLICT DO NOTHING',[account,target]);
        await core.event(c,account,'like',target,{target});
      }).then(()=>{lat.push(performance.now()-s);},e=>{if(!errors)console.error('first error',e);errors++;}).finally(()=>{inflight--;}));
    }
    await Promise.all(jobs);
    const elapsed=(performance.now()-start)/1000;await db.close();
    console.log(`pool ${poolSize} rate ${rate}/s: done ${lat.length}/${total} in ${elapsed.toFixed(1)}s (${(lat.length/elapsed).toFixed(0)}/s), errors ${errors}, p50 ${percentile(lat,.5).toFixed(1)} p95 ${percentile(lat,.95).toFixed(1)} p99 ${percentile(lat,.99).toFixed(1)} ms, pool wait p95 ${percentile(waits,.95).toFixed(1)} ms, max in flight ${maxInflight}`);
  }
}finally{await pgc.close();}
