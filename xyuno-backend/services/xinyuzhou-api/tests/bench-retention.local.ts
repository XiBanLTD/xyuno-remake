// Local-only capacity test for the audit retention job (loopback PG only).
// Seeds ROWS audit records evenly over 181 days ending at a fixed anchor (default 10,000,000; the triggers also
// write metric facts and queue every record for the dashboard projector), a few risk reviews and alerts, `reconciled_to`
// references, and 8 days of moderation requests and bindings. Then the real RetentionJob and PgRetentionStore delete
// exactly one day (about ROWS/181 records) per run: the clock given to the job is anchor + elapsed, so the cutoff
// stays at a day boundary of the seeded data however long seeding took.
// Order: seed (timed per batch), project the dashboard index (oldest first, within PROJECT_MINUTES), VACUUM ANALYZE,
// control guardrail load, one cleanup run per RUN_PLAN entry (default alone,load,load,alt-load,alt-alone: with or
// without the guardrail load running; "alt-" runs the proposed DELETE below instead of the one in src), control load
// again, VACUUM after the cleanup, EXPLAIN of the batch statement (rolled back) before and after inflating risk_reviews
// (TENANTS distinct tenant ids) and adding an index on risk_reviews(audit_record_id), plus the alternative statement.
// Everything is created in a temporary database; no migration, no change to src.
// The alternative: the shipped statement deletes with `WHERE id IN (batch) OR reconciled_to IN (batch)`, an OR the planner
// can only evaluate as a filter over the whole table. The alternative lists the ids to delete (batch UNION ALL referencers
// found through the reconciled_to index) so the delete runs through the primary key.
// The guardrail load is the one of bench-guardrail.local.ts: TURNS turns/s, each turn two input checks before generation
// and one output check, simulated detector DETECT_MS, guardrail pool GUARD_POOL; the cleanup uses its own pool POOL.
// Run: env XYUNO_CASE_TEST_LOOPBACK=1 ROWS=10000000 node --import tsx tests/bench-retention.local.ts
import assert from 'node:assert/strict';
import {mkdirSync,statfsSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {cpus,loadavg,totalmem} from 'node:os';
import {localCaseDatabase} from './helpers/case-split-postgres.js';
import {Database} from '../src/data/database.js';
import {migrateCaseSchema} from '../src/data/cases/migrations.js';
import {ModerationService,type ModerationInput} from '../src/business/moderation/service.js';
import {PgModerationStore} from '../src/data/security-audit/moderation.js';
import {PgGuardrailPolicies} from '../src/data/security-audit/policies.js';
import {PgDashboardIndexStore} from '../src/data/security-audit/dashboard-index-store.js';
import {RetentionJob} from '../src/business/security-audit/retention.js';
import {PgRetentionStore} from '../src/data/security-audit/retention-store.js';
import type {AuditRetentionBatch,AuditRetentionCursor,RetentionStore} from '../src/business/ports/security-audit-retention.js';
const num=(name:string,fallback:number)=>Number(process.env[name]??fallback);
const RUN_PLAN=(process.env.RUN_PLAN??'alone,load,load,alt-load,alt-alone').split(','),TENANTS=num('TENANTS',1000);
const ROWS=num('ROWS',10_000_000),SEED_BATCH=num('SEED_BATCH',500_000),SPAN_DAYS=181,DAY_RUNS=RUN_PLAN.length;
const BATCH=num('BATCH',5000),PAUSE=num('PAUSE',200),POOL=num('POOL',4),GUARD_POOL=num('GUARD_POOL',4);
const TURNS=num('TURNS',35),DETECT_MS=num('DETECT_MS',150),CONTROL_SECONDS=num('CONTROL_SECONDS',60),LEAD_SECONDS=num('LEAD_SECONDS',5);
const PROJECT_MINUTES=num('PROJECT_MINUTES',Infinity),MIN_FREE_GB=num('MIN_FREE_GB',5),REVIEW_NOISE=num('REVIEW_NOISE',20000),INFLATED_REVIEWS=num('INFLATED_REVIEWS',1_000_000);
assert.ok(ROWS>=SPAN_DAYS*1000,'ROWS too small for a one-day window');
const K=Math.floor(ROWS/SPAN_DAYS);          // records in one day of the seeded span
const HELD_DAYS=DAY_RUNS+1;                 // days (from the oldest) that carry held-back records, enough for every run and the EXPLAIN
const REQUESTS_PER_DAY=num('REQUESTS_PER_DAY',K);
const OLD_DELETE=/WHERE id IN \(SELECT id FROM batch\) OR reconciled_to IN \(SELECT id FROM batch\)/;
const NEW_DELETE='WHERE id IN (SELECT id FROM batch UNION ALL SELECT x.id FROM business_archive.security_audit_records x WHERE x.reconciled_to IN (SELECT id FROM batch))';
const alternative=(sql:string)=>{if(!sql.includes('WITH batch AS')||sql.replace(/\s+/g,' ').includes(NEW_DELETE))return sql;const out=sql.replace(OLD_DELETE,NEW_DELETE);assert.notEqual(out,sql,'delete clause not found in the shipped statement');return out;};
const day=86400e3,sleep=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
const percentile=(v:number[],p:number)=>{if(!v.length)return NaN;const s=[...v].sort((a,b)=>a-b);return s[Math.min(s.length-1,Math.floor(p*s.length))]!;};
const f0=(x:number)=>Number.isFinite(x)?x.toFixed(0):'n/a',f1=(x:number)=>Number.isFinite(x)?x.toFixed(1):'n/a';
const mib=(b:number)=>(b/1048576).toFixed(0)+' MiB';
const freeGb=()=>{const s=statfsSync('/System/Volumes/Data');return Number(s.bavail)*s.bsize/2**30;};
const log=(...a:unknown[])=>console.log(new Date().toISOString().slice(11,19),...a);
const summary:Record<string,unknown>={};
const pgc=await localCaseDatabase();
const admin=new Database({...pgc.config,max:POOL},'public'),guardDb=new Database({...pgc.config,max:GUARD_POOL},'public'),seed=new Database({...pgc.config,max:2},'public');
const T=['security_audit_records','moderation_metric_facts','security_audit_dashboard_index','security_audit_dashboard_projection','security_audit_dashboard_queue','moderation_metric_hourly','risk_reviews','moderation_alerts','moderation_requests','moderation_request_bindings'];
const sizes=async()=>{const r=await seed.query<{relname:string;total:string;heap:string;dead:string;live:string}>(`SELECT c.relname,pg_total_relation_size(c.oid) total,pg_table_size(c.oid) heap,
  coalesce(s.n_dead_tup,0) dead,coalesce(s.n_live_tup,0) live FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_stat_user_tables s ON s.relid=c.oid
  WHERE n.nspname='business_archive' AND c.relname=ANY($1)`,[T]);return Object.fromEntries(r.rows.map(x=>[x.relname,{total:Number(x.total),table:Number(x.heap),dead:Number(x.dead),live:Number(x.live)}]));};
const counts=async()=>{const r=await seed.query<Record<string,string>>(`SELECT (SELECT count(*) FROM business_archive.security_audit_records) records,
  (SELECT count(*) FROM business_archive.moderation_metric_facts) facts,(SELECT count(*) FROM business_archive.security_audit_dashboard_index) idx,
  (SELECT count(*) FROM business_archive.security_audit_dashboard_queue) queue,(SELECT count(*) FROM business_archive.moderation_requests) requests,
  (SELECT count(*) FROM business_archive.moderation_request_bindings) bindings,(SELECT count(*) FROM business_archive.risk_reviews) reviews,
  (SELECT count(*) FROM business_archive.moderation_alerts) alerts,(SELECT count(*) FROM business_archive.security_audit_records WHERE reconciled_to IS NOT NULL) reconciled`);
  return Object.fromEntries(Object.entries(r.rows[0]!).map(([k,v])=>[k,Number(v)]));};
const dbSize=async()=>Number((await seed.query<{s:string}>('SELECT pg_database_size(current_database())::text s')).rows[0]!.s);
const lsn=async()=>(await seed.query<{l:string}>('SELECT pg_current_wal_lsn()::text l')).rows[0]!.l;
const walBytes=async(from:string,to:string)=>Number((await seed.query<{d:string}>('SELECT pg_wal_lsn_diff($1::pg_lsn,$2::pg_lsn)::text d',[to,from])).rows[0]!.d);
try{
  await migrateCaseSchema(seed);
  const role=(await seed.query<{s:boolean}>('SELECT rolsuper s FROM pg_roles WHERE rolname=current_user')).rows[0]?.s;
  const info={database:pgc.config.database,cpus:cpus().length,model:cpus()[0]?.model,memGiB:+(totalmem()/2**30).toFixed(1),load_at_start:loadavg().map(x=>+x.toFixed(2)),
    freeDiskGiB:+freeGb().toFixed(1),node:process.version,pg:(await seed.query<{v:string}>('SHOW server_version')).rows[0]!.v,
    settings:Object.fromEntries((await seed.query<{name:string;setting:string;unit:string|null}>(`SELECT name,setting,unit FROM pg_settings WHERE name IN ('shared_buffers','max_wal_size','wal_level','fsync','synchronous_commit','autovacuum','work_mem','checkpoint_timeout')`)).rows.map(x=>[x.name,x.setting+(x.unit??'')]))};
  summary.environment=info;log('environment',JSON.stringify(info));
  // ---- seed ----
  const anchor=Math.floor(Date.now()/1000);         // seconds; every seeded time is relative to it
  const seedBatches:{rows:number;ms:number}[]=[],t0=performance.now();
  for(let lo=1;lo<=ROWS;lo+=SEED_BATCH){
    const hi=Math.min(ROWS,lo+SEED_BATCH-1),s=performance.now();
    if(freeGb()<MIN_FREE_GB)throw new Error(`Free disk ${freeGb().toFixed(1)} GiB below ${MIN_FREE_GB} GiB after ${lo-1} records`);
    // Mix as in bench-audit-records: realtime guardrail, cloud sync and frozen-work records, ~1 KB per record. Chains:
    // g%100=5 reconciles to g-1 (both expired in the first HELD_DAYS days); some later records reconcile to expired parents (g%100=6).
    await seed.query(`INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,risk_level,labels,suggestion,content,scan_result,raw,account_id,tenant_id,reconciled_to)
      SELECT 'r'||g,'d'||g,CASE WHEN g%10=0 THEN 'card_publication_review' ELSE 'chat_detection' END,
        to_timestamp($3::double precision-($4::bigint-g)*($5::double precision*86400)/$4::bigint),
        CASE WHEN g%3=0 THEN 'R'||(1+g%4) WHEN g%3=1 THEN (ARRAY['high','medium','low','none'])[g%4+1] END,
        CASE WHEN g%5=0 THEN 'porn,abuse' END,'pass',repeat('内容',40),'{"Labels":[]}',
        jsonb_build_object('source',CASE WHEN g%3=0 THEN 'realtime_guardrail' WHEN g%7=0 THEN 'frozen_work_moderation' ELSE 'cloud_sync' END,
          'direction',CASE WHEN g%2=0 THEN 'input' ELSE 'output' END,'status','detected','model_id','m'||(g%3),'model_version','v1',
          'policy_ref','p'||(g%2),'policy_version','1','request_id','q'||g,'extra',repeat('x',400)),
        'a'||(g%500),'t'||(g%4),
        CASE WHEN g<=$7::bigint*$6::bigint AND g%100=5 THEN 'r'||(g-1)
             WHEN g>100*$6::bigint AND g%5000=0 THEN 'r'||(6+100*((g/5000)%($7::bigint*$6::bigint/100))) END
      FROM generate_series($1::bigint,$2::bigint) g`,[lo,hi,anchor,ROWS,SPAN_DAYS,K,HELD_DAYS]);
    await seed.query('VACUUM business_archive.moderation_metric_hourly');   // keep the rollup table from bloating across batches
    const ms=performance.now()-s;seedBatches.push({rows:hi-lo+1,ms});
    log(`seeded ${hi}/${ROWS} (${f1(ms/1000)} s, ${f0((hi-lo+1)/(ms/1000))} rows/s), free disk ${freeGb().toFixed(1)} GiB`);
  }
  const seedMs=performance.now()-t0;
  // Moderation requests and bindings: 8 days ending at the anchor.
  const R=8*REQUESTS_PER_DAY;
  await seed.query(`INSERT INTO business_archive.moderation_requests(id,content_digest,allowed,created_at,completed_at)
    SELECT 'rq'||g,md5(g::text),true,to_timestamp($1::double precision-($2::bigint-g)*(8*86400.0)/$2::bigint),to_timestamp($1::double precision-($2::bigint-g)*(8*86400.0)/$2::bigint)
    FROM generate_series(1,$2::bigint) g`,[anchor,R]);
  await seed.query(`INSERT INTO business_archive.moderation_request_bindings(tenant_id,account_id,request_id,binding,created_at)
    SELECT 't'||(g%4),'a'||(g%500),'rq'||g,md5(g::text),to_timestamp($1::double precision-($2::bigint-g)*(8*86400.0)/$2::bigint)
    FROM generate_series(1,$2::bigint) g`,[anchor,R]);
  // Risk reviews and alerts. In the first HELD_DAYS days: g%100=1 pending review (held), 2 confirmed review with an open alert (held),
  // 3 dismissed review with a closed alert (deletable). REVIEW_NOISE more reviews on later records, 1 in 20 with an alert.
  await seed.query(`INSERT INTO business_archive.risk_reviews(id,audit_record_id,tenant_id,account_id,direction,state)
    SELECT 'rv'||g,'r'||g,'t'||(g%4),'a'||(g%500),'input',CASE g%100 WHEN 1 THEN 'pending' WHEN 2 THEN 'confirmed' ELSE 'dismissed' END
    FROM generate_series(1,$2::bigint*$1::bigint) g WHERE g%100 IN (1,2,3)`,[K,HELD_DAYS]);
  await seed.query(`INSERT INTO business_archive.moderation_alerts(tenant_id,kind,object_key,level,status,first_at,last_at,risk_review_id)
    SELECT 't'||(g%4),'r4_exposure','rv'||g,'R4',CASE WHEN g%100=2 THEN 'open' ELSE 'closed' END,now(),now(),'rv'||g
    FROM generate_series(1,$2::bigint*$1::bigint) g WHERE g%100 IN (2,3)`,[K,HELD_DAYS]);
  await seed.query(`INSERT INTO business_archive.risk_reviews(id,audit_record_id,tenant_id,account_id,direction,state)
    SELECT 'rn'||g,'r'||(4*$1::bigint+1+(g*7919)%($2::bigint-4*$1::bigint)),'t'||(g%4),'a'||(g%500),'output',CASE WHEN g%3=0 THEN 'pending' ELSE 'confirmed' END
    FROM generate_series(1,$3::bigint) g`,[K,ROWS,REVIEW_NOISE]);
  await seed.query(`INSERT INTO business_archive.moderation_alerts(tenant_id,kind,object_key,level,status,first_at,last_at,risk_review_id)
    SELECT 't'||(g%4),'guardrail_bypass','rn'||g,'R3',CASE WHEN g%2=0 THEN 'open' ELSE 'closed' END,now(),now(),'rn'||g
    FROM generate_series(1,$1::bigint) g WHERE g%20=0`,[REVIEW_NOISE]);
  log('seed done',(seedMs/1000).toFixed(0),'s; counts',JSON.stringify(await counts()));
  summary.seed={rows:ROWS,rowsPerDay:K,seconds:+(seedMs/1000).toFixed(1),rowsPerSecond:Math.round(ROWS/(seedMs/1000)),
    batchSeconds:{p50:+(percentile(seedBatches.map(b=>b.ms),.5)/1000).toFixed(1),max:+(Math.max(...seedBatches.map(b=>b.ms))/1000).toFixed(1)},requestsPerDay:REQUESTS_PER_DAY};
  // ---- project the dashboard index, oldest first ----
  let projected=0,projectMs=0;
  if(PROJECT_MINUTES>0){
    const store=new PgDashboardIndexStore(seed),p0=performance.now();
    for(let batches=0;performance.now()-p0<PROJECT_MINUTES*60e3;batches++){
      const r=await store.projectBatch(1000);if(!r.claimed)break;projected+=r.written;
      if(batches%500===499)log(`projected ${projected}, ${f0(projected/((performance.now()-p0)/1000))} rows/s, free disk ${freeGb().toFixed(1)} GiB`);
      if(freeGb()<MIN_FREE_GB){log('stopping projection: low disk');break;}
    }
    projectMs=performance.now()-p0;
  }
  summary.projection={projected,ofRecords:ROWS,share:+(projected/ROWS).toFixed(4),seconds:+(projectMs/1000).toFixed(1),rowsPerSecond:projectMs?Math.round(projected/(projectMs/1000)):0,order:'oldest first (queue order)'};
  log('projection',JSON.stringify(summary.projection));
  await seed.query('VACUUM (ANALYZE) '+T.map(t=>'business_archive.'+t).join(','));
  if(role)await seed.query('CHECKPOINT');
  const before=await sizes(),countsBefore=await counts();
  summary.before={counts:countsBefore,sizes:before,databaseBytes:await dbSize()};log('before',JSON.stringify(countsBefore));
  // ---- guardrail load (same composition as bench-guardrail.local.ts) ----
  const detector={configured:()=>true,check:async(input:ModerationInput)=>{
    await sleep(DETECT_MS);return {suggestion:'pass' as const,request_id:'det-'+input.operation_id,labels:[],risk_level:'none',provider:'aliyun_green' as const};}};
  const service=new ModerationService([{ref:'guard',version:'1',mode:'enforce'}],detector,new PgModerationStore(guardDb),new PgGuardrailPolicies(guardDb));
  const waits:{t:number;ms:number}[]=[];guardDb.observeAcquisition=ms=>waits.push({t:performance.now(),ms});
  let turnSeq=0;
  const mk=(turn:number,direction:'input'|'output',attribution:'current_user'|'mixed_context'|'model_output',text:string):ModerationInput=>({
    operation_id:`ret${turn}:${direction}:${attribution}`,request_id:`ret${turn}`,tenant_id:'t'+(turn%5),account_id:'a'+(turn%3000),model_id:'qwen3.7-plus',model_version:'1',
    policy_ref:'guard',direction,input_attribution:attribution,channel:'conversation',scene:'private_chat',conversation_id:'c'+(turn%3000),message_id:'m'+turn,text});
  const turn=async(n:number)=>{
    const started=performance.now();
    await service.check(mk(n,'input','current_user','你好，今天想聊点什么？'+n));
    await service.check(mk(n,'input','mixed_context','之前的对话内容……'+n));
    const before=performance.now()-started;
    await service.check(mk(n,'output','model_output','这是模型的回复内容。'+n));
    return {before,total:performance.now()-started};
  };
  interface Turn{start:number;before:number;total:number}
  const startLoad=()=>{
    const done:Turn[]=[],failed:{start:number}[]=[];let stop=false;const jobs:Promise<void>[]=[];
    const loop=(async()=>{const start=performance.now();
      for(let i=0;!stop;i++){const wait=start+i*1000/TURNS-performance.now();if(wait>1)await sleep(wait);if(stop)break;
        const s=performance.now();jobs.push(turn(turnSeq++).then(r=>{done.push({start:s,...r});},e=>{if(!failed.length)console.error('first turn error',e);failed.push({start:s});}));}})();
    return {async stop(){stop=true;await loop;await Promise.all(jobs);return {done,failed};}};
  };
  const stats=(done:Turn[],failed:{start:number}[],from:number,to:number)=>{
    const inWindow=done.filter(t=>t.start>=from&&t.start<=to),errors=failed.filter(t=>t.start>=from&&t.start<=to).length;
    const pre=inWindow.map(t=>t.before);
    return {turns:inWindow.length,errors,p50:percentile(pre,.5),p95:percentile(pre,.95),p99:percentile(pre,.99),max:Math.max(...pre),totalP95:percentile(inWindow.map(t=>t.total),.95)};
  };
  const control=async(name:string)=>{
    const l0=await lsn(),w0=waits.length,load=startLoad(),s=performance.now();
    await sleep(LEAD_SECONDS*1000);const from=performance.now();await sleep(CONTROL_SECONDS*1000);const to=performance.now();
    const l1=await lsn(),res=await load.stop(),st=stats(res.done,res.failed,from,to),waitP95=percentile(waits.slice(w0).filter(w=>w.t>=from&&w.t<=to).map(w=>w.ms),.95);
    const r={name,seconds:+((to-from)/1000).toFixed(1),...st,guardPoolWaitP95:waitP95,walBytesPerSecond:Math.round(await walBytes(l0,l1)/((performance.now()-s)/1000))};
    log('control',JSON.stringify(r));return r;
  };
  const controls:Record<string,unknown>[]=[];
  controls.push(await control('control-before'));
  // ---- cleanup runs ----
  class TimedStore implements RetentionStore{
    audit:(AuditRetentionBatch&{ms:number})[]=[];requests:number[]=[];bindings:number[]=[];
    constructor(private readonly inner:RetentionStore){}
    async deleteModerationRequests(c:Date,l:number){const s=performance.now();try{return await this.inner.deleteModerationRequests(c,l);}finally{this.requests.push(performance.now()-s);}}
    async deleteBindings(c:Date,l:number){const s=performance.now();try{return await this.inner.deleteBindings(c,l);}finally{this.bindings.push(performance.now()-s);}}
    async deleteAuditBatch(c:Date,l:number,a:AuditRetentionCursor|null){const s=performance.now(),r=await this.inner.deleteAuditBatch(c,l,a);this.audit.push({...r,ms:performance.now()-s});return r;}
    firstAuditCandidate(c:Date,a:AuditRetentionCursor|null){return this.inner.firstAuditCandidate(c,a);}
  }
  const spread=(v:number[])=>({n:v.length,p50:+f1(percentile(v,.5)),p95:+f1(percentile(v,.95)),max:+f1(Math.max(...v)),sum:+f1(v.reduce((a,b)=>a+b,0))});
  const runs:Record<string,unknown>[]=[];
  for(let k=0;k<DAY_RUNS;k++){
    const [variant,mode]=RUN_PLAN[k]!.includes('-')?RUN_PLAN[k]!.split('-') as [string,string]:['current',RUN_PLAN[k]!];
    assert.ok(['current','alt'].includes(variant)&&['alone','load'].includes(mode),'RUN_PLAN entry '+RUN_PLAN[k]);
    const withLoad=mode==='load',auditDays=SPAN_DAYS-1-k,requestDays=7-k;
    // The alternative goes through the same PgRetentionStore; only the batch statement text changes.
    const altDb={query:(sql:string,args?:unknown[])=>admin.query(sql,args),transaction:(fn:(c:never)=>Promise<unknown>)=>admin.transaction(client=>fn(new Proxy(client,{
      get:(t,prop)=>prop==='query'?(sql:string,...rest:unknown[])=>(t.query as (...a:unknown[])=>unknown)(typeof sql==='string'?alternative(sql):sql,...rest):(t as never)[prop as never]})as never))} as never;
    const cBefore=await counts(),l0=await lsn(),events:Record<string,unknown>[]=[],store=new TimedStore(new PgRetentionStore(variant==='alt'?altDb:admin));
    const w0=waits.length,load=withLoad?startLoad():undefined;
    if(load)await sleep(LEAD_SECONDS*1000);
    const real0=Date.now(),virtual0=anchor*1000;
    const job=new RetentionJob(store,{settings:async()=>({auditDays,moderationRequestDays:requestDays}),batchSize:BATCH,pauseMs:PAUSE,now:()=>virtual0+(Date.now()-real0),log:e=>events.push(e)});
    const from=performance.now(),deleted=await job.run(),to=performance.now(),l1=await lsn();
    if(load)await sleep(LEAD_SECONDS*1000);
    const res=load&&await load.stop();
    const cAfter=await counts(),wal=await walBytes(l0,l1);
    const guard=res?{...stats(res.done,res.failed,from,to),guardPoolWaitP95:percentile(waits.slice(w0).filter(w=>w.t>=from&&w.t<=to).map(w=>w.ms),.95)}:undefined;
    const r={run:k+1,plan:RUN_PLAN[k],auditDays,requestDays,withLoad,wallSeconds:+((to-from)/1000).toFixed(2),deleted,
      durationMsLogged:(events.find(e=>e.event==='audit_retention') as {duration_ms?:number}|undefined)?.duration_ms,
      auditBatches:spread(store.audit.map(b=>b.ms)),auditBatchRows:store.audit.map(b=>[b.selected,b.records,b.linked]),
      requestBatches:spread(store.requests),bindingBatches:spread(store.bindings),
      walBytes:wal,walBytesPerDeletedRecord:Math.round(wal/Math.max(1,deleted.audit_records+deleted.linked_children)),
      recordsRemainingExpiredHeld:cAfter.records,countsDelta:Object.fromEntries(Object.keys(cBefore).map(key=>[key,cAfter[key]!-cBefore[key]!])),guard,events:events.filter(e=>e.event!=='audit_retention')};
    runs.push(r);log('cleanup run',JSON.stringify(r));
  }
  controls.push(await control('control-after'));
  summary.controls=controls;summary.runs=runs;
  const after=await sizes();summary.after={counts:await counts(),sizes:after,databaseBytes:await dbSize()};
  // ---- VACUUM after the cleanup ----
  const vac:Record<string,number>={};
  for(const t of ['security_audit_records','moderation_metric_facts','security_audit_dashboard_index','moderation_requests','moderation_request_bindings']){
    const s=performance.now();await seed.query(`VACUUM business_archive.${t}`);vac[t]=+((performance.now()-s)/1000).toFixed(1);
  }
  summary.vacuumSeconds=vac;summary.afterVacuum=await sizes();summary.databaseBytesAfterVacuum=await dbSize();log('vacuum',JSON.stringify(vac));
  // ---- EXPLAIN of the batch statement on the next unexpired day (rolled back), via the real PgRetentionStore ----
  const plans:Record<string,string>={};
  const explainStore=(sink:{plan?:string},alt:boolean)=>new PgRetentionStore({transaction:async(fn:(c:never)=>Promise<unknown>)=>{
    const client=await seed.connect();
    try{await client.query('BEGIN');
      const proxy={query:async(sql:string,params?:unknown[])=>{
        if(!sql.includes('WITH batch AS'))return client.query(sql,params);
        const r=await client.query<{'QUERY PLAN':string}>('EXPLAIN (ANALYZE,BUFFERS) '+(alt?alternative(sql):sql),params);
        sink.plan=r.rows.map(x=>x['QUERY PLAN']).join('\n');return {rows:[{selected:0,records:0,linked:0}]};}};
      return await fn(proxy as never);
    }finally{await client.query('ROLLBACK');client.release();}
  }} as never);
  const explain=async(label:string,alt=false)=>{
    const sink:{plan?:string}={},cutoff=new Date(anchor*1000-(SPAN_DAYS-1-DAY_RUNS)*day);
    await explainStore(sink,alt).deleteAuditBatch(cutoff,BATCH,null);plans[label]=sink.plan??'';
    const m=/Execution Time: ([\d.]+) ms/.exec(sink.plan??'');log(`explain ${label}: execution ${m?.[1]} ms`);return m?+m[1]!:NaN;
  };
  const reviewCount=(await counts()).reviews;
  const explainMs:Record<string,number>={};
  explainMs[`reviews=${reviewCount}`]=await explain(`reviews=${reviewCount}, no audit_record_id index`);
  explainMs[`reviews=${reviewCount} alt`]=await explain(`reviews=${reviewCount}, no audit_record_id index, alternative delete`,true);
  explainMs[`reviews=${reviewCount} again`]=await explain(`reviews=${reviewCount}, no audit_record_id index, shipped delete again`);
  // Inflate risk_reviews (confirmed, so nothing else changes) to see how the NOT EXISTS behaves on a large review table.
  await seed.query(`INSERT INTO business_archive.risk_reviews(id,audit_record_id,tenant_id,account_id,direction,state)
    SELECT 'rx'||g,'r'||(1+(g*7919)%$2::bigint),'t'||(g%$3::bigint),'a'||(g%500),'card','confirmed' FROM generate_series(1,$1::bigint) g
    ON CONFLICT DO NOTHING`,[INFLATED_REVIEWS,ROWS,TENANTS]);
  await seed.query('VACUUM (ANALYZE) business_archive.risk_reviews');
  const inflated=(await counts()).reviews;
  explainMs[`reviews=${inflated}, ${TENANTS} tenants`]=await explain(`reviews=${inflated}, ${TENANTS} tenants, no audit_record_id index`);
  await seed.query('CREATE INDEX risk_reviews_audit_record_bench ON business_archive.risk_reviews(audit_record_id)');
  await seed.query('ANALYZE business_archive.risk_reviews');
  explainMs[`reviews=${inflated}, ${TENANTS} tenants + index`]=await explain(`reviews=${inflated}, ${TENANTS} tenants, index on audit_record_id`);
  summary.explain={executionMs:explainMs,plans};
  summary.final={freeDiskGiB:+freeGb().toFixed(1)};
  const out=new URL('../../../../.runtime/retention-bench/',import.meta.url);mkdirSync(out,{recursive:true});
  const file=fileURLToPath(new URL(`result-${ROWS}-${Date.now()}.json`,out));writeFileSync(file,JSON.stringify(summary,null,2));
  log('result written',file);
  console.log(JSON.stringify(summary,(k,v)=>k==='plans'?undefined:v,2));
  for(const [label,plan] of Object.entries(plans))console.log('\n--- EXPLAIN',label,'\n'+plan);
}finally{await admin.close().catch(()=>{});await guardDb.close().catch(()=>{});await seed.close().catch(()=>{});await pgc.close();}
