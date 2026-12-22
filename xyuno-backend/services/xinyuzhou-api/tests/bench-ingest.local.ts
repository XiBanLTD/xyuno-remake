// Local-only benchmark for Business ingest batches (loopback PG only): 500 metric items, 500 account summaries and
// 500 account statistics per batch, with elapsed time, SQL statements, transactions and round trips per batch.
// Metrics run twice: "per value" is the pre-C13 path (the store's applyMany throws, so IngestMetrics falls back to one
// `apply` per value, exactly the old loop) and "merged" is the current IngestMetrics.receive. UserSummaries.receive is
// unchanged by the remediation (requirement 10.8) and is measured once. Each metric kind is repeated REPS times:
//   new       keys that do not exist yet
//   duplicate keys already stored at the same revision
//   update    keys already stored at a lower revision
// A concurrent scenario sends NODES batches of 500 metric items at once (one per simulated node, same tenants and days,
// distinct node IDs) on an admin pool of POOL connections and reports Database.connect acquisition waits.
// Statements are counted on pg.Client.prototype.query for the benchmark database only: BEGIN/COMMIT/ROLLBACK/SET LOCAL/
// set_config are not statements. Transactions are Database.transaction calls plus Database.query calls (each is its own
// implicit transaction). Round trips are every query sent to the server.
// Run: env XYUNO_CASE_TEST_LOOPBACK=1 REPS=15 VALUES=1,7 POOL=4,8 NODES=3,8 node --import tsx tests/bench-ingest.local.ts
import os from 'node:os';
import pg from 'pg';
import {localCaseDatabase} from './helpers/case-split-postgres.js';
import {Database} from '../src/data/database.js';
import {migrateCaseSchema} from '../src/data/cases/migrations.js';
import {PgIngestMetricsStore} from '../src/data/ingest/ingest-metrics.js';
import {PgUserSummaryStore} from '../src/data/ingest/user-summaries.js';
import {IngestMetrics} from '../src/business/ingest/ingest-metrics.js';
import {UserSummaries} from '../src/business/ingest/user-summaries.js';
import type {IngestMetricsStore} from '../src/business/ports/ingest-metrics.js';

const ITEMS=500,REPS=Number(process.env.REPS??15),WARMUP=2,CREPS=Number(process.env.CREPS??8);
const VALUES=(process.env.VALUES??'1,7').split(',').map(Number),POOLS=(process.env.POOL??'4,8').split(',').map(Number);
const NODES=(process.env.NODES??'3,8').split(',').map(Number);
const KEYS=['dau','wau','mau','new','logins','login_users','active_90d'];
const percentile=(v:number[],p:number)=>{if(!v.length)return 0;const s=[...v].sort((a,b)=>a-b);return s[Math.min(s.length-1,Math.floor(p*s.length))]!;};
const fmt=(n:number)=>n.toFixed(n<10?2:1);
const out=(line='')=>process.stdout.write(line+'\n');
// The services log one JSON line per fallback and the helpers log nothing else; keep the report readable.
console.warn=()=>{};console.log=()=>{};

// ---- counters ----
const counts={trips:0,statements:0,transactions:0};let counting=false,watched='';
const original=pg.Client.prototype.query as (...args:unknown[])=>unknown;
(pg.Client.prototype as unknown as {query:unknown}).query=function(this:{database?:string},...args:unknown[]){
  if(counting&&this.database===watched){
    const first=args[0],text=typeof first==='string'?first:(first as {text?:string}|undefined)?.text??'';
    counts.trips++;
    if(!/^\s*(BEGIN|COMMIT|ROLLBACK|SET LOCAL|SELECT set_config)/i.test(text)) counts.statements++;
  }
  return original.apply(this,args);
};
function instrument(db:Database){
  const query=db.query.bind(db),transaction=db.transaction.bind(db);
  db.query=((...args:Parameters<Database['query']>)=>{if(counting)counts.transactions++;return query(...args);}) as Database['query'];
  db.transaction=((...args:Parameters<Database['transaction']>)=>{if(counting)counts.transactions++;return transaction(...args);}) as Database['transaction'];
}
async function measure<T>(run:()=>Promise<T>){
  counts.trips=counts.statements=counts.transactions=0;counting=true;
  const start=performance.now();
  try{const result=await run();return {result,ms:performance.now()-start,...counts};}
  finally{counting=false;}
}

// ---- items ----
const day=(n:number)=>new Date(Date.UTC(2026,10,1+n)).toISOString().slice(0,10);
const metricItems=(tag:string,values:number,revision:number)=>Array.from({length:ITEMS},(_,i)=>({
  type:'users.daily',schema_version:1,metric_version:1,tenant_id:`${tag}-t${i%25}`,period:{grain:'day',date:day(Math.floor(i/25))},
  revision:String(revision),status:'provisional',fact_watermark:'2026-12-20T10:00:00.000Z',
  data:Object.fromEntries(KEYS.slice(0,values).map((key,k)=>[key,i+k]))}));
const summaryItems=(tag:string,revision:number)=>Array.from({length:ITEMS},(_,i)=>({
  type:'account.summary',entity_id:`${tag}-a${i}`,revision:String(revision),
  data:{tenant_id:`shop-${i%10}`,status:'active',created_at:'2026-11-01T00:00:00Z',display_name:'用户'+i,registration_source:'invitation',is_beta:i%7===0,account_revision:revision}}));
const statsItems=(tag:string,revision:number)=>Array.from({length:ITEMS},(_,i)=>({
  type:'account.stats',entity_id:`${tag}-a${i}`,revision:String(revision),
  data:{online_ms:String(60000*(i+1)*revision),last_active_at:'2026-12-20T09:00:00.000Z',used_data_bytes:String(1024*(i+1))}}));

// ---- stats ----
interface Row{label:string;ms:number[];statements:number;transactions:number;trips:number;outcome:string}
const rows:Row[]=[];
function summarize(label:string,samples:{ms:number;statements:number;transactions:number;trips:number}[],outcome:string){
  const row={label,ms:samples.map(s=>s.ms),statements:samples[0].statements,transactions:samples[0].transactions,trips:samples[0].trips,outcome};
  rows.push(row);
  out(`| ${label} | ${fmt(percentile(row.ms,.5))} | ${fmt(percentile(row.ms,.95))} | ${row.statements} | ${row.transactions} | ${row.trips} | ${outcome} |`);
}
const header=()=>{out('| 批次 | p50 (ms) | p95 (ms) | 语句数 | 事务数 | 往返数 | 结果 |');out('|---|---:|---:|---:|---:|---:|---|');};
const tally=(results:{result:string}[])=>Object.entries(results.reduce<Record<string,number>>((acc,r)=>({...acc,[r.result]:(acc[r.result]??0)+1}),{})).map(([k,v])=>`${k} ${v}`).join(', ');

const pgc=await localCaseDatabase(),db=new Database(pgc.config,'public');
watched=pgc.config.database;
try{
  await migrateCaseSchema(db);
  await db.query('ANALYZE');
  instrument(db);
  const metricStore=new PgIngestMetricsStore(db);
  const legacyStore:IngestMetricsStore=Object.assign(Object.create(metricStore) as IngestMetricsStore,
    {applyMany:async()=>{throw Error('per-value reference path');}});
  const merged=new IngestMetrics(metricStore),perValue=new IngestMetrics(legacyStore);
  const summaries=new UserSummaries(new PgUserSummaryStore(db));
  const {rows:[settings]}=await db.query<{shared_buffers:string;synchronous_commit:string;fsync:string;server_version:string}>(
    `SELECT current_setting('shared_buffers') shared_buffers,current_setting('synchronous_commit') synchronous_commit,current_setting('fsync') fsync,current_setting('server_version') server_version`);
  out(`机器: ${os.cpus()[0].model} ×${os.cpus().length}, ${(os.totalmem()/2**30).toFixed(0)} GiB, ${os.platform()} ${os.release()}, node ${process.version}`);
  out(`PostgreSQL ${settings.server_version} (loopback), shared_buffers ${settings.shared_buffers}, synchronous_commit ${settings.synchronous_commit}, fsync ${settings.fsync}`);
  out(`负载(开始): loadavg ${os.loadavg().map(n=>n.toFixed(2)).join(' ')}; 每批 ${ITEMS} 条, 重复 ${REPS} 次(预热 ${WARMUP} 次不计)`);
  out();

  // ---- metrics, sequential ----
  for(const values of VALUES){
    out(`#### 指标 500 条, 每条 ${values} 个值 (共 ${ITEMS*values} 个 Metric_Value)`);
    out();header();
    for(const kind of ['new','duplicate','update'] as const){
      const samples={perValue:[] as Awaited<ReturnType<typeof measure>>[],merged:[] as Awaited<ReturnType<typeof measure>>[]};
      for(let rep=-WARMUP;rep<REPS;rep++){
        const answers:string[]=[];
        for(const [name,ingest] of [['perValue',perValue],['merged',merged]] as const){
          const tag=`${name[0]}${kind[0]}${values}r${rep+WARMUP}`;
          if(kind!=='new') await merged.receive(metricItems(tag,values,5),'client-a');
          const batch=metricItems(tag,values,kind==='update'?6:5);
          const sample=await measure(()=>ingest.receive(batch,'client-a'));
          answers.push(JSON.stringify(sample.result));
          const expected=kind==='duplicate'?'duplicate':'accepted';
          if(!sample.result.every(r=>r.result===expected)) throw Error(`${name} ${kind}: unexpected results ${tally(sample.result)}`);
          if(rep>=0) samples[name].push(sample as never);
        }
        if(answers[0]!==answers[1]) throw Error(`${kind}: merged results differ from per-value results`);
      }
      const expected=kind==='duplicate'?'duplicate':'accepted';
      summarize(`逐值 · ${kind}`,samples.perValue,`${expected} ${ITEMS}`);
      summarize(`合并 · ${kind}`,samples.merged,`${expected} ${ITEMS}`);
    }
    out();
  }

  // ---- summaries and statistics, unchanged path ----
  out('#### 账号摘要与账号统计 500 条 (UserSummaries.receive, 未改动, 逐条事务)');
  out();header();
  for(const [name,build] of [['摘要',summaryItems],['统计',statsItems]] as const){
    for(const kind of ['new','update'] as const){
      const samples:Awaited<ReturnType<typeof measure>>[]=[];let last='';
      for(let rep=-WARMUP;rep<REPS;rep++){
        const tag=`${name==='摘要'?'s':'t'}${kind[0]}r${rep+WARMUP}`;
        if(kind==='update') await summaries.receive(build(tag,1));
        const batch=build(tag,kind==='update'?2:1);
        const sample=await measure(()=>summaries.receive(batch));
        if(!sample.result.every(r=>r.result==='accepted')) throw Error(`${name} ${kind}: ${tally(sample.result)}`);
        last=tally(sample.result);
        if(rep>=0) samples.push(sample);
      }
      summarize(`${name} · ${kind}`,samples,last);
    }
  }
  out();
}finally{await db.close();}

// ---- metrics, concurrent nodes ----
try{
  out('#### 并发: 每个节点同时发送一批 500 条指标 (每条 1 个值, 各节点相同租户和日期、不同 node_id)');
  out();
  out('| 池 | 并发批次 | 路径 | 键 | 总耗时 p50 (ms) | 总耗时 p95 (ms) | 单批 p95 (ms) | 每轮取连接次数 | 取连接等待 p95 (ms) | 取连接等待最大 (ms) | 等待超过 5 ms 的次数 |');
  out('|---:|---:|---|---|---:|---:|---:|---:|---:|---:|---:|');
  for(const pool of POOLS)for(const nodes of NODES){
    const cdb=new Database({...pgc.config,max:pool},'public');
    watched=pgc.config.database;
    const store=new PgIngestMetricsStore(cdb);
    const legacy:IngestMetricsStore=Object.assign(Object.create(store) as IngestMetricsStore,{applyMany:async()=>{throw Error('per-value reference path');}});
    const paths=[['逐值',new IngestMetrics(legacy)],['合并',new IngestMetrics(store)]] as const;
    try{
      // Open every pooled connection first so the measured waits are queueing, not connection setup.
      for(const client of await Promise.all(Array.from({length:pool},()=>cdb.connect()))) client.release();
      for(const kind of ['new','update'] as const)for(const [name,ingest] of paths){
        const totals:number[]=[],singles:number[]=[],waits:number[]=[];let acquisitions=0;
        for(let rep=-WARMUP;rep<CREPS;rep++){
          const tag=`c${pool}-${nodes}${name}${kind[0]}${rep+WARMUP}`;
          const batches=Array.from({length:nodes},(_,k)=>({node:'node-'+k,items:metricItems(tag,1,kind==='update'?6:5)}));
          if(kind==='update') for(const b of batches) await new IngestMetrics(store).receive(metricItems(tag,1,5),b.node);
          const observed:number[]=[];cdb.observeAcquisition=ms=>observed.push(ms);
          const start=performance.now(),each:number[]=[];
          await Promise.all(batches.map(async b=>{
            const began=performance.now(),results=await ingest.receive(b.items,b.node);each.push(performance.now()-began);
            if(!results.every(r=>r.result==='accepted')) throw Error('concurrent batch not fully accepted');
          }));
          const total=performance.now()-start;cdb.observeAcquisition=undefined;
          if(rep>=0){totals.push(total);singles.push(...each);waits.push(...observed);acquisitions+=observed.length;}
        }
        out(`| ${pool} | ${nodes} | ${name} | ${kind} | ${fmt(percentile(totals,.5))} | ${fmt(percentile(totals,.95))} | ${fmt(percentile(singles,.95))} | ${Math.round(acquisitions/CREPS)} | ${fmt(percentile(waits,.95))} | ${fmt(Math.max(...waits))} | ${waits.filter(w=>w>5).length} |`);
      }
    }finally{await cdb.close();}
  }
  out();
  out(`负载(结束): loadavg ${os.loadavg().map(n=>n.toFixed(2)).join(' ')}`);
}finally{await pgc.close();}
