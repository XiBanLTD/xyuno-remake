// Local-only benchmark for the case archive catch-up after a Business outage (loopback PG and loopback HTTP only).
// Business is the real receiving side: caseListener (HTTP) -> CaseService.receive -> PgCaseStore on its own Database,
// whose pool is the Admin_Pool (POOL connections). Each simulated node is a separate Client database with its own
// outbox holding BACKLOG pending events (two events per case, in version order) and its own CaseDelivery
// (PgCaseDelivery + caseHttp) with the Client default pool of 4. Nodes share nothing but Business, and their event
// IDs and case IDs are disjoint, like separate Client databases posting to one Business.
// A trigger is CaseDelivery.resume(). Triggers start on a 2 second grid like ClientCaseDelivery's timer and never overlap;
// the first one starts at once. "追平" is the time from the first trigger until every outbox row is acknowledged.
// LATENCY adds a fixed delay in the Business handler before the database work (network and gateway time; no connection is held).
// CONFIGS entries are batch/concurrency; "旧" means the pre-C12 behaviour: 8 events per claim, one at a time, ONE claim per
// trigger (a claim is made only once per resume, so 8 events every 2 seconds). Legacy runs stop after LEGACY_TRIGGERS
// triggers and the full time is extrapolated from the events done per trigger, unless LEGACY_FULL=1.
// Run: env XYUNO_CASE_TEST_LOOPBACK=1 RUNS=3 LATENCY=0,20 NODES=1,3 POOL=4,8 CONFIGS=旧8/1,32/1,32/4,32/8 node --import tsx tests/bench-case-relay.local.ts
import os from 'node:os';
import {setTimeout as sleep} from 'node:timers/promises';
import type {AddressInfo} from 'node:net';
import {CaseDelivery} from '../src/business/case-delivery/service.js';
import {CaseService} from '../src/business/cases/service.js';
import {caseListener} from '../src/api/cases/archive-listener.js';
import {PgCaseDelivery} from '../src/data/case-delivery/repository.js';
import {PgCaseStore} from '../src/data/cases/repository.js';
import {migrateCaseSchema} from '../src/data/cases/migrations.js';
import {Database} from '../src/data/database.js';
import {migrateComponent} from '../src/data/migrations/runner.js';
import {caseHttp} from '../src/infrastructure/case-delivery/http.js';
import {localCaseDatabase} from './helpers/case-split-postgres.js';

const BACKLOG=Number(process.env.BACKLOG??600),RUNS=Number(process.env.RUNS??3);
const LATENCIES=(process.env.LATENCY??'0,20').split(',').map(Number),NODES=(process.env.NODES??'1,3').split(',').map(Number);
const POOLS=(process.env.POOL??'4,8').split(',').map(Number);
const CONFIGS=(process.env.CONFIGS??'旧8/1,32/1,32/4,32/8').split(',').map(text=>{
  const [batch,concurrency]=text.replace('旧','').split('/').map(Number);
  return {label:text.startsWith('旧')?`旧 ${batch}/${concurrency}`:`${batch}/${concurrency}`,legacy:text.startsWith('旧'),batch,concurrency};
});
const LEGACY_TRIGGERS=Number(process.env.LEGACY_TRIGGERS??5),LEGACY_FULL=process.env.LEGACY_FULL==='1',GRID=2000,TOKEN='x'.repeat(32);
const percentile=(v:number[],p:number)=>{if(!v.length)return 0;const s=[...v].sort((a,b)=>a-b);return s[Math.min(s.length-1,Math.floor(p*s.length))]!;};
const median=(v:number[])=>percentile(v,.5);
const fmt=(n:number)=>n.toFixed(n<10?2:n<100?1:0);
const out=(line='')=>process.stdout.write(line+'\n');
console.log=()=>{};console.warn=()=>{};console.error=()=>{};

/** The pre-C12 trigger took one claim only. */
class OneClaimPerTrigger extends PgCaseDelivery {
  claimed=false;
  override async claim(limit?:number){
    if(this.claimed) return [];
    this.claimed=true;
    return super.claim(limit);
  }
}
async function clientNode(){
  const cluster=await localCaseDatabase(),db=new Database(cluster.config);
  await db.migrate();
  await db.transaction(client=>migrateComponent(client,'product',db.schema));
  return {cluster,db};
}
/** Replaces the outbox with BACKLOG pending events: two per case, versions starting at `base`. */
async function seed(db:Database,base:number,prefix:string){
  await db.query('DELETE FROM case_archive_outbox');
  await db.query('DELETE FROM case_archive_submissions');
  const cases=Math.ceil(BACKLOG/2);
  await db.query(`INSERT INTO case_archive_submissions(domain,case_id,attempt_id,tenant_id,account_id,submitted_at,evidence)
    SELECT 'review',$1||g,$1||g,'tenant-1','account-'||(g%20),now(),
      jsonb_build_object('source','publication','requested_visibility','public','snapshot',jsonb_build_object('name','作品'||g,'kind','image','content',jsonb_build_object('text',repeat('x',400))))
    FROM generate_series(0,$2::int-1) g`,[prefix,cases]);
  await db.query(`INSERT INTO case_archive_outbox(version,domain,case_id,attempt_id,status,outcome)
    SELECT $2::bigint+n,'review',$1||((n-1)/2),$1||((n-1)/2),CASE WHEN n%2=1 THEN 'pending' ELSE 'approved' END,'{}'::jsonb
    FROM generate_series(1,$3::int) n`,[prefix,base,BACKLOG]);
}
const remaining=async(db:Database)=>(await db.query<{n:number}>('SELECT count(*)::int AS n FROM case_archive_outbox WHERE acknowledged_at IS NULL')).rows[0].n;

interface RunResult{wallMs:number;activeMs:number;triggers:number;failures:number;done:number;sendMs:number[];clientWaits:number[]}
async function drain(node:{db:Database;repository:OneClaimPerTrigger|PgCaseDelivery;delivery:CaseDelivery;sends:number[];waits:number[]},legacy:boolean):Promise<RunResult>{
  const started=performance.now(),limit=legacy&&!LEGACY_FULL?LEGACY_TRIGGERS:Infinity;
  let triggers=0,active=0,failures=0;
  for(;;){
    const begun=performance.now();triggers++;
    if(node.repository instanceof OneClaimPerTrigger) node.repository.claimed=false;
    try{await node.delivery.resume();}catch{failures++;}
    active+=performance.now()-begun;
    if(await remaining(node.db)===0||triggers>=limit) break;
    if(performance.now()-started>600_000) throw Error('catch-up did not finish within 10 minutes');
    await sleep(GRID-(performance.now()-started)%GRID);
  }
  const left=await remaining(node.db);
  return {wallMs:performance.now()-started,activeMs:active,triggers,failures,done:BACKLOG-left,sendMs:node.sends,clientWaits:node.waits};
}

const business=await localCaseDatabase();
const nodes=await Promise.all(Array.from({length:Math.max(...NODES)},clientNode));
const seedDb=new Database(business.config,'public');
try{
  await migrateCaseSchema(seedDb);
  await seedDb.query('ANALYZE');
  const {rows:[settings]}=await seedDb.query<{v:string;shared:string}>(`SELECT current_setting('server_version') v,current_setting('shared_buffers') shared`);
  out(`机器: ${os.cpus()[0].model} ×${os.cpus().length}, ${(os.totalmem()/2**30).toFixed(0)} GiB, ${os.platform()} ${os.release()}, node ${process.version}, PostgreSQL ${settings.v} (loopback, shared_buffers ${settings.shared})`);
  out(`负载(开始): loadavg ${os.loadavg().map(n=>n.toFixed(2)).join(' ')}; 每个节点积压 ${BACKLOG} 条(两条一案), 每组重复 ${RUNS} 次取中位数; Client 连接池 4, 触发间隔 ${GRID} ms`);
  out();
  out('| 延迟 (ms) | 节点 | Admin_Pool | 批次/并发 | 追平耗时 (s) | 范围 (s) | 总条/秒 | 触发数 | 失败 | Business receive p95 (ms) | 单条发送 p95 (ms) | Business 同时 receive 峰值 | 取连接等待 p95 (ms) | 取连接等待最大 (ms) | Client 取连接等待 p95 (ms) | 结果 |');
  out('|---:|---:|---:|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|');
  let run=0;
  for(const latency of LATENCIES)for(const count of NODES)for(const pool of POOLS)for(const config of CONFIGS){
    const per:{wall:number;rate:number;triggers:number;failures:number;receiveP95:number;sendP95:number;peak:number;waitP95:number;waitMax:number;clientWaitP95:number;done:number;total:number;extrapolated:boolean}[]=[];
    for(let r=0;r<RUNS;r++){
      run++;
      const active=nodes.slice(0,count);
      for(const [index,node] of active.entries()) await seed(node.db,run*1_000_000+index*100_000,`r${run}n${index}c`);
      // Fresh Admin_Pool for every run; its connections are opened first so waits are queueing, not connection setup.
      const db=new Database({...business.config,max:pool},'public','bench-business');
      for(const client of await Promise.all(Array.from({length:pool},()=>db.connect()))) client.release();
      const service=new CaseService(new PgCaseStore(db),async()=>[]);
      const waits:number[]=[],receives:number[]=[];let inflight=0,peak=0;
      db.observeAcquisition=ms=>waits.push(ms);
      const server=caseListener(TOKEN,async event=>{
        inflight++;peak=Math.max(peak,inflight);
        try{
          if(latency) await sleep(latency);
          const began=performance.now();
          await service.receive(event);
          receives.push(performance.now()-began);
        }finally{inflight--;}
      });
      await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
      const origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      try{
        const members=active.map(node=>{
          const repository=config.legacy?new OneClaimPerTrigger(node.db):new PgCaseDelivery(node.db);
          const send=caseHttp({origin,token:TOKEN,timeoutMs:20_000}),sends:number[]=[],clientWaits:number[]=[];
          node.db.observeAcquisition=ms=>clientWaits.push(ms);
          const delivery=new CaseDelivery(repository,async event=>{const began=performance.now();try{await send(event);}finally{sends.push(performance.now()-began);}},
            {batch:config.batch,concurrency:config.concurrency});
          return {db:node.db,repository,delivery,sends,waits:clientWaits};
        });
        const results=await Promise.all(members.map(member=>drain(member,config.legacy)));
        for(const node of active) node.db.observeAcquisition=undefined;
        const done=results.reduce((sum,x)=>sum+x.done,0),total=BACKLOG*count;
        const wall=Math.max(...results.map(x=>x.wallMs));
        const extrapolated=config.legacy&&!LEGACY_FULL&&done<total;
        // Legacy sample: events per trigger is constant (one claim of 8), so the full catch-up is the triggers needed on the 2 s grid.
        const perTrigger=done/Math.max(...results.map(x=>x.triggers))/count;
        const full=extrapolated?(Math.ceil(BACKLOG/perTrigger)-1)*GRID+Math.max(...results.map(x=>x.activeMs/x.triggers)):wall;
        if(!extrapolated){
          const {rows:[stored]}=await db.query<{n:number}>('SELECT count(*)::int AS n FROM business_archive.received_events WHERE event_id=ANY($1::text[])',
            [(await Promise.all(active.map(node=>node.db.query<{id:string}>(`SELECT 'case:'||version AS id FROM case_archive_outbox`)))).flatMap(x=>x.rows.map(row=>row.id))]);
          if(stored.n!==total) throw Error(`Business stored ${stored.n} of ${total} events`);
        }
        per.push({wall:full/1000,rate:total/(full/1000),triggers:Math.max(...results.map(x=>x.triggers)),failures:results.reduce((s,x)=>s+x.failures,0),
          receiveP95:percentile(receives,.95),sendP95:percentile(results.flatMap(x=>x.sendMs),.95),peak,waitP95:percentile(waits,.95),waitMax:Math.max(...waits),
          clientWaitP95:percentile(results.flatMap(x=>x.clientWaits),.95),done,total,extrapolated});
      }finally{
        await new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());});
        await db.close();
      }
    }
    const walls=per.map(x=>x.wall),first=per[0];
    out(`| ${latency} | ${count} | ${pool} | ${config.label} | ${fmt(median(walls))}${first.extrapolated?' (外推)':''} | ${fmt(Math.min(...walls))}–${fmt(Math.max(...walls))} | ${fmt(median(per.map(x=>x.rate)))} | ${median(per.map(x=>x.triggers))} | ${per.reduce((s,x)=>s+x.failures,0)} | ${fmt(median(per.map(x=>x.receiveP95)))} | ${fmt(median(per.map(x=>x.sendP95)))} | ${Math.max(...per.map(x=>x.peak))} | ${fmt(median(per.map(x=>x.waitP95)))} | ${fmt(Math.max(...per.map(x=>x.waitMax)))} | ${fmt(median(per.map(x=>x.clientWaitP95)))} | ${first.extrapolated?`样本 ${first.done}/${first.total} 条`:`${first.total}/${first.total} 条`} |`);
  }
  out();
  out(`负载(结束): loadavg ${os.loadavg().map(n=>n.toFixed(2)).join(' ')}`);
}finally{
  await seedDb.close();
  for(const node of nodes){await node.db.close();await node.cluster.close();}
  await business.close();
}
