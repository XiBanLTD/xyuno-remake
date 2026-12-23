// Local-only open-loop load for per-turn guardrail checks on the business side (loopback PG only).
// Each chat turn sends the checks a client node issues before and after generation:
// current-user input, mixed context input, and model output (POST /internal/v1/inference-moderation).
// Composition mirrors createBusinessAdmin: the real ModerationService, PgModerationStore and PgGuardrailPolicies
// run on their own guardrail pool (GUARD_POOL, default 4); operator reads (PgAuditStore.dashboardRecords) run
// on the admin pool (POOL) with the read statement timeout (READ_TIMEOUT ms, default 8000). Only the detector
// is simulated with a fixed delay (no DB connection is held while it waits).
// A configuration fails (exit code 1) when a turn fails or the pre-generation p95 exceeds P95_LIMIT (default 350 ms).
// AUDIT_ROWS history is projected into the dashboard index (PgDashboardIndexStore.projectBatch until the queue is empty) before
// the load starts, so the readers use the index path; PROJECT=0 skips that and the readers fall back to the legacy path.
// TOTAL_CAP is the detail total cap given to the readers (default 10000, the production default).
// HEAVY_PROCESS=1 runs the readers in a child process (own admin pool, same HEAVY_READERS) instead of this process.
// IDLE_BACKFILL=1 runs the projector the way an idle dashboard lets it run (requirement 16): every second, unless the previous trigger is
// still running, DashboardProjector.tick with the idle budget AUDIT_DASHBOARD_PROJECTOR_IDLE_MAX records (default 10000, no early stop) and then
// DashboardRollup.run with the 10 s idle budget, on the admin pool of the configuration, in this process (the production composition).
// It keeps the projector busy with a real backfill: besides the AUDIT_ROWS recent records (projected, rollup built, scanned by the backfill) the seed
// holds BACKFILL_ROWS older records (default 1,000,000, spread over BACKFILL_DAYS days, default 30, starting 31 days back; written with
// session_replication_role=replica so nothing is queued), which the backfill scans newest to oldest, projects and builds while the load runs.
// The state is the one of a backfill that has passed the 30-day mark, so the readers keep the index path (reader probe: unprojected 0).
// Nothing drains the queue between configurations in this mode; each configuration reports what the projector did.
// Run: env XYUNO_CASE_TEST_LOOPBACK=1 TURNS=35 POOL=4,8 GUARD_POOL=4 AUDIT_ROWS=500000 HEAVY_READERS=4 SECONDS=20 DETECT_MS=150 node --import tsx tests/bench-guardrail.local.ts
import {fork} from 'node:child_process';
import {monitorEventLoopDelay} from 'node:perf_hooks';
import {PROJECTOR_VERSION} from '../src/data/security-audit/dashboard-index.js';
import {PgDashboardIndexStore} from '../src/data/security-audit/dashboard-index-store.js';
import {PgDashboardRollupStore} from '../src/data/security-audit/dashboard-rollup-store.js';
import {DashboardProjector} from '../src/business/security-audit/dashboard-projector.js';
import {DashboardRollup,ROLLUP_IDLE_BUDGET_MS} from '../src/business/security-audit/dashboard-rollup.js';
import {localCaseDatabase} from './helpers/case-split-postgres.js';
import {Database} from '../src/data/database.js';
import {migrateCaseSchema} from '../src/data/cases/migrations.js';
import {ModerationService,type ModerationInput} from '../src/business/moderation/service.js';
import {PgModerationStore} from '../src/data/security-audit/moderation.js';
import {PgGuardrailPolicies} from '../src/data/security-audit/policies.js';
const TURNS=(process.env.TURNS??'20,40,80').split(',').map(Number),POOLS=(process.env.POOL??'4,8').split(',').map(Number);
const GUARD_POOLS=(process.env.GUARD_POOL??'4').split(',').map(Number),READ_TIMEOUT=Number(process.env.READ_TIMEOUT??8000),P95_LIMIT=Number(process.env.P95_LIMIT??350);
const TOTAL_CAP=Number(process.env.TOTAL_CAP??10000),SECONDS=Number(process.env.SECONDS??10),DETECT_MS=Number(process.env.DETECT_MS??150);
const IDLE_BACKFILL=process.env.IDLE_BACKFILL==='1',IDLE_MAX=Number(process.env.AUDIT_DASHBOARD_PROJECTOR_IDLE_MAX??10000);
const BACKFILL_ROWS=Number(process.env.BACKFILL_ROWS??1000000),BACKFILL_DAYS=Number(process.env.BACKFILL_DAYS??30);
const percentile=(v:number[],p:number)=>{if(!v.length)return 0;const s=[...v].sort((a,b)=>a-b);return s[Math.min(s.length-1,Math.floor(p*s.length))]!;};
// The projector of an idle dashboard (requirement 16.2): one trigger per second, never re-entered, the Rollup_Builder right after it.
function startIdleProjector(db:Database){
  const projector=new DashboardProjector(new PgDashboardIndexStore(db)),rollup=new DashboardRollup(new PgDashboardRollupStore(db));
  const stats={ticks:0,claimed:0,written:0,batches:0,rollupHours:0,errors:0,tickMs:[] as number[],rollupMs:[] as number[]};
  let running:Promise<void>|undefined,stopped=false;
  const timer=setInterval(()=>{
    if(running||stopped)return;
    running=(async()=>{
      let s=performance.now();
      try{
        const run=await projector.tick({maxRecords:IDLE_MAX,keepGoing:()=>true});
        stats.ticks++;stats.claimed+=run.claimed;stats.written+=run.written;stats.batches+=run.batches;stats.tickMs.push(performance.now()-s);
        s=performance.now();stats.rollupHours+=(await rollup.run(ROLLUP_IDLE_BUDGET_MS)).built;stats.rollupMs.push(performance.now()-s);
      }catch(e){if(!stats.errors++)console.error('idle projector error',e);}
    })().finally(()=>{running=undefined;});
  },1000);
  return {stats,async stop(){stopped=true;clearInterval(timer);await running;}};
}
const pgc=await localCaseDatabase(),seed=new Database(pgc.config,'public');
try{
  await migrateCaseSchema(seed);
  // AUDIT_ROWS seeds existing audit history so HEAVY_READERS can replay the audit detail list
  // (dashboardRecords) on the same pool while turns are checked.
  const AUDIT_ROWS=Number(process.env.AUDIT_ROWS??0);
  if(AUDIT_ROWS) await seed.query(`INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,risk_level,labels,suggestion,content,scan_result,raw,account_id,tenant_id)
    SELECT 'h'||g,'d'||g,'chat_detection',now()-make_interval(secs=>(g*13)%2592000),'R1',NULL,'pass',repeat('内容',40),'{"Labels":[]}',
      jsonb_build_object('source','realtime_guardrail','direction','input','status','detected','model_id','m1','extra',repeat('x',400)),'a'||(g%500),'t1'
    FROM generate_series(1,$1) g`,[AUDIT_ROWS]);
  if(AUDIT_ROWS&&process.env.PROJECT!=='0'){
    const store=new PgDashboardIndexStore(seed),p0=performance.now();let written=0;
    for(;;){const r=await store.projectBatch(1000);if(!r.claimed)break;written+=r.written;}
    const s=(performance.now()-p0)/1000;console.log(`projected ${written} audit records in ${s.toFixed(1)} s (${(written/s).toFixed(0)} rows/s)`);
    if(IDLE_BACKFILL){
      if(!BACKFILL_ROWS)throw new Error('IDLE_BACKFILL needs BACKFILL_ROWS');
      // History the backfill still has to scan: older than the 30-day readers' period, nothing queued.
      const s0=performance.now();
      for(let from=1;from<=BACKFILL_ROWS;from+=500000)await seed.transaction(async client=>{
        await client.query('SET LOCAL session_replication_role=replica');
        await client.query(`INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,risk_level,labels,suggestion,content,scan_result,raw,account_id,tenant_id)
          SELECT 'o'||g,'od'||g,'chat_detection',now()-interval '31 days'-make_interval(secs=>(g*7919)%($3::bigint*86400)),'R1',NULL,'pass',repeat('内容',40),'{"Labels":[]}',
            jsonb_build_object('source','realtime_guardrail','direction','input','status','detected','model_id','m1','extra',repeat('x',400)),'a'||(g%500),'t1'
          FROM generate_series($1::bigint,$2::bigint) g`,[from,Math.min(from+499999,BACKFILL_ROWS),BACKFILL_DAYS]);
      });
      // The backfill has scanned the recent records (all projected, so nothing is queued) and stands at the 30-day mark.
      const index=new PgDashboardIndexStore(seed);let scanned=0,enqueued=0;
      while(scanned<AUDIT_ROWS){const page=await index.backfillPage(5000);if(!page.scanned)throw new Error('backfill page scanned nothing');scanned+=page.scanned;enqueued+=page.enqueued;}
      const seedSeconds=(performance.now()-s0)/1000;
      const rollup=new DashboardRollup(new PgDashboardRollupStore(seed)),r0=performance.now(),built=(await rollup.run(Infinity)).built;
      const state=(await seed.query('SELECT projector_version,backfill_target,covered_from::text FROM business_archive.security_audit_dashboard_state')).rows[0];
      console.log(`backfill seed: ${BACKFILL_ROWS} older records inserted and the recent ones scanned in ${seedSeconds.toFixed(1)} s; scanned ${scanned}, enqueued ${enqueued}; `+
        `rollup hours built ${built} in ${((performance.now()-r0)/1000).toFixed(1)} s; state completed ${state.projector_version}, target ${state.backfill_target}, covered_from ${state.covered_from}`);
    }else{
      // The state a finished backfill leaves: the readers use the index path only once the state is current.
      await seed.query('UPDATE business_archive.security_audit_dashboard_state SET projector_version=$1,backfill_cursor=NULL WHERE singleton',[PROJECTOR_VERSION]);
    }
  }
  await seed.query('ANALYZE');await seed.close();
  const {PgAuditStore}=await import('../src/data/security-audit/repository.js');
  for(const poolSize of POOLS) for(const guardPool of GUARD_POOLS) for(const turns of TURNS){
    // The guardrail writes audit records during every round and no projector runs here, so empty the queue first: each round starts with U = 0.
    if(AUDIT_ROWS&&process.env.PROJECT!=='0'&&!IDLE_BACKFILL){
      const drain=new Database({...pgc.config,max:1},'public'),store=new PgDashboardIndexStore(drain);
      for(;;){const r=await store.projectBatch(1000);if(!r.claimed)break;}
      await drain.query('ANALYZE business_archive.security_audit_records, business_archive.security_audit_dashboard_index');await drain.close();
    }
    const db=new Database({...pgc.config,max:poolSize},'public');
    const guardDb=new Database({...pgc.config,max:guardPool},'public');
    const waits:number[]=[],adminWaits:number[]=[];guardDb.observeAcquisition=ms=>waits.push(ms);db.observeAcquisition=ms=>adminWaits.push(ms);
    const detector={configured:()=>true,check:async(input:ModerationInput)=>{
      await new Promise(r=>setTimeout(r,DETECT_MS));
      return {suggestion:'pass' as const,request_id:'det-'+input.operation_id,labels:[],risk_level:'none',provider:'aliyun_green' as const};
    }};
    const service=new ModerationService([{ref:'guard',version:'1',mode:'enforce'}],detector,new PgModerationStore(guardDb),new PgGuardrailPolicies(guardDb));
    const base=(turn:number,direction:'input'|'output',attribution:'current_user'|'mixed_context'|'model_output',text:string):ModerationInput=>({
      operation_id:`t${poolSize}-${guardPool}-${turns}-${turn}:${direction}:${attribution}`,request_id:`t${poolSize}-${guardPool}-${turns}-${turn}`,
      tenant_id:'t'+(turn%5),account_id:'a'+(turn%3000),model_id:'qwen3.7-plus',model_version:'1',policy_ref:'guard',
      direction,input_attribution:attribution,channel:'conversation',scene:'private_chat',conversation_id:'c'+(turn%3000),message_id:'m'+turn,text});
    // One turn: two input checks before generation, one output check after it.
    const turn=async(n:number)=>{
      const started=performance.now();
      await service.check(base(n,'input','current_user','你好，今天想聊点什么？'+n));
      await service.check(base(n,'input','mixed_context','之前的对话内容……'+n));
      const before=performance.now()-started;
      await service.check(base(n,'output','model_output','这是模型的回复内容。'+n));
      return {before,total:performance.now()-started};
    };
    const pre:number[]=[],all:number[]=[];let errors=0,inflight=0,maxInflight=0;
    // Operators repeatedly opening the audit detail list during the run.
    const HEAVY=Number(process.env.HEAVY_READERS??0),audit=new PgAuditStore(db,db,READ_TIMEOUT,TOTAL_CAP);let heavyRuns=0,stopHeavy=false;
    const heavyMs:number[]=[],heavyErrors=new Map<string,number>();
    const period={start_at:new Date(Date.now()-30*86400e3).toISOString(),end_at:new Date(Date.now()+60e3).toISOString()};
    if(HEAVY){const probe=await audit.dashboardRecords({superadmin:true},period,{dimension:'all',scenario:'all',metric:'total',page:1,page_size:20});
      console.log(`reader probe: total ${probe.total}${probe.total_capped?' (capped)':''}, unprojected ${probe.unprojected_count} (0 = index path)`);}
    const child=process.env.HEAVY_PROCESS&&HEAVY?fork('tests/bench-guardrail-readers.local.ts',{execArgv:['--import','tsx'],env:{...process.env,PG_CONFIG:JSON.stringify(pgc.config),POOL_SIZE:String(poolSize),READ_TIMEOUT:String(READ_TIMEOUT),TOTAL_CAP:String(TOTAL_CAP)}}):undefined;
    const childDone=child&&new Promise<void>(resolve=>child.once('message',(m:{runs:number;ms:number[];errors:[string,number][]})=>{heavyRuns+=m.runs;heavyMs.push(...m.ms);for(const [k,v] of m.errors)heavyErrors.set(k,v);resolve();}));
    const heavy=Array.from({length:child?0:HEAVY},async()=>{while(!stopHeavy){const t0=performance.now();try{await audit.dashboardRecords({superadmin:true},period,
      {dimension:'all',scenario:'all',metric:'total',page:1,page_size:20});heavyRuns++;}catch(e){const code=(e as {code?:string}).code??'error';heavyErrors.set(code,(heavyErrors.get(code)??0)+1);}heavyMs.push(performance.now()-t0);}});
    // Event-loop stalls show whether in-process work (not the pools) delays the checks.
    const loop=monitorEventLoopDelay({resolution:10});loop.enable();
    const cpu0=process.cpuUsage();
    const idle=IDLE_BACKFILL?startIdleProjector(db):undefined;
    const indexRows=async()=>Number((await db.query<{n:string}>('SELECT count(*) n FROM business_archive.security_audit_dashboard_index')).rows[0].n);
    const indexBefore=idle?await indexRows():0;
    const total=turns*SECONDS,start=performance.now(),jobs:Promise<void>[]=[];
    for(let i=0;i<total;i++){
      const wait=start+i*1000/turns-performance.now();
      if(wait>1) await new Promise(r=>setTimeout(r,wait));
      inflight++;maxInflight=Math.max(maxInflight,inflight);
      jobs.push(turn(i).then(r=>{pre.push(r.before);all.push(r.total);},e=>{if(!errors)console.error('first error',e);errors++;}).finally(()=>{inflight--;}));
    }
    await Promise.all(jobs);
    stopHeavy=true;child?.send('stop');await childDone;await Promise.all(heavy);
    await idle?.stop();
    if(HEAVY) console.log(`audit detail reads alongside: ${HEAVY} readers, ${heavyRuns} completed, read p50 ${percentile(heavyMs,.5).toFixed(0)} p95 ${percentile(heavyMs,.95).toFixed(0)} max ${Math.max(...heavyMs,0).toFixed(0)} ms, `+
      `failed ${[...heavyErrors.values()].reduce((a,b)=>a+b,0)} (${[...heavyErrors].map(([k,v])=>k+'='+v).join(' ')||'none'}), query_timeout ${heavyErrors.get('query_timeout')??0}`);
    if(idle){
      const st=(await db.query('SELECT projector_version,covered_from::text FROM business_archive.security_audit_dashboard_state')).rows[0],queued=Number((await db.query<{n:string}>('SELECT count(*) n FROM business_archive.security_audit_dashboard_queue')).rows[0].n);
      const seconds=(performance.now()-start)/1000,projectedRows=(await indexRows())-indexBefore;
      console.log(`idle projector (${IDLE_MAX} records per trigger): ${idle.stats.ticks} triggers, ${idle.stats.batches} batches, claimed ${idle.stats.claimed}, written ${idle.stats.written}, index rows added ${projectedRows} (${(projectedRows/seconds).toFixed(0)}/s); `+
        `trigger p50 ${percentile(idle.stats.tickMs,.5).toFixed(0)} p95 ${percentile(idle.stats.tickMs,.95).toFixed(0)} max ${Math.max(...idle.stats.tickMs,0).toFixed(0)} ms; `+
        `rollup run p50 ${percentile(idle.stats.rollupMs,.5).toFixed(0)} p95 ${percentile(idle.stats.rollupMs,.95).toFixed(0)} max ${Math.max(...idle.stats.rollupMs,0).toFixed(0)} ms, ${idle.stats.rollupHours} hours built; `+
        `errors ${idle.stats.errors}; queue ${queued}, backfill completed version ${st.projector_version}, covered_from ${st.covered_from}`);
    }
    loop.disable();const cpu=process.cpuUsage(cpu0);
    const elapsed=(performance.now()-start)/1000;
    if(process.env.ROWS){
      const {rows}=await db.query(`SELECT relname,n_tup_ins FROM pg_stat_user_tables WHERE schemaname='business_archive' AND n_tup_ins>0 ORDER BY 2 DESC`);
      console.log('rows inserted so far:',rows.map(r=>r.relname+'='+r.n_tup_ins).join(' '));
      const {rows:sizes}=await db.query(`SELECT c.relname,pg_total_relation_size(c.oid) bytes,(SELECT count(*) FROM pg_index i WHERE i.indrelid=c.oid) indexes FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='business_archive' AND c.relname IN ('security_audit_records','moderation_metric_facts','moderation_requests','moderation_request_bindings')`);
      console.log('total bytes:',sizes.map(r=>r.relname+'='+r.bytes+' ('+r.indexes+' idx)').join(' '));
    }
    await db.close();await guardDb.close();
    // Added latency excludes the simulated detector time (2 sequential calls before, 1 after).
    console.log(`admin pool ${poolSize}, guardrail pool ${guardPool}, ${turns} turns/s (${turns*3} checks/s), detector ${DETECT_MS} ms: done ${all.length}/${total} in ${elapsed.toFixed(1)}s, errors ${errors}; `+
      `before generation p50 ${percentile(pre,.5).toFixed(0)} p95 ${percentile(pre,.95).toFixed(0)} p99 ${percentile(pre,.99).toFixed(0)} ms (detector alone ${2*DETECT_MS}); `+
      `all three p95 ${percentile(all,.95).toFixed(0)} ms; guardrail pool wait p95 ${percentile(waits,.95).toFixed(1)} ms; admin pool wait p95 ${percentile(adminWaits,.95).toFixed(1)} ms; max turns in flight ${maxInflight}; benchmark process CPU ${((cpu.user+cpu.system)/1e6/((performance.now()-start)/1000)).toFixed(2)} cores; event-loop delay p95 ${(loop.percentile(95)/1e6).toFixed(0)} max ${(loop.max/1e6).toFixed(0)} ms`);
    const p95=percentile(pre,.95);
    if(errors||p95>P95_LIMIT){process.exitCode=1;console.log(`FAIL: errors ${errors} (want 0), before-generation p95 ${p95.toFixed(0)} ms (limit ${P95_LIMIT})`);}
    else console.log(`PASS: errors 0, before-generation p95 ${p95.toFixed(0)} ms <= ${P95_LIMIT}`);
  }
}finally{await pgc.close();}
