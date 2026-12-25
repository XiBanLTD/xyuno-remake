// Local-only benchmark of the user audit list and export, new path (pre-aggregation) against the direct read of the audit table (PG9 design, D9, U7).
// One run is one data set: ACCOUNTS accounts, RECORDS audit records over the 30 Beijing days that end at yesterday's Beijing midnight, in time order like a table that
// fills up in production; record g belongs to account (g*7919) % ACCOUNTS, as in the baseline of docs/PAGINATION_EXPLAIN_BASELINE_20261225.md, so the density per
// (account, day) is RECORDS / (ACCOUNTS * 30): 1,500,000 records and 10,000 accounts give about 5 records per account and day (the target density of D9), 100,000
// accounts give the baseline's sparse 0.5. The mix of the records is the baseline's (10% unlinked, 10% publication reviews, a third realtime records with R levels) with
// one addition: the realtime records carry the attribution and link evidence that make them count as AI hits, with one unit each (the worst case of the unit count).
// Order: seed (no triggers, everything queued), projection and Rollup_Builder by the real offline command in a child process (timed), table sizes, then the reads, each
// measured after one warm-up run as the median of REPEATS (new path) and LEGACY_REPEATS (direct read) runs, with the statements and their times of the last run, and the
// answers of the two paths compared as JSON text. Planner settings of the database: max_parallel_workers_per_gather=0 and jit=off, as in the baseline.
// The database is dropped at the end (and on failure), nothing is kept.
// Env: ACCOUNTS (default 10000), RECORDS (default 1500000), REPEATS (3), LEGACY_REPEATS (2), LABEL (default a<ACCOUNTS>-n<RECORDS>), SKIP_LEGACY=1 skips the direct reads,
// KEEP_DB=1 keeps the database (its name is logged; drop it by hand), SETUP_ONLY=1 stops after the seed, the build and the plan of the hours (for experiments on the kept database).
// Run: env XYUNO_CASE_TEST_LOOPBACK=1 ACCOUNTS=10000 RECORDS=1500000 node --import tsx tests/bench-audit-users.local.ts
// Result: .runtime/audit-users-bench/<LABEL>.json
import {mkdirSync,writeFileSync} from 'node:fs';
import {cpus,loadavg,totalmem} from 'node:os';
import assert from 'node:assert/strict';
import pg from 'pg';
import {localCaseDatabase} from './helpers/case-split-postgres.js';
import {runBackfillCli} from './helpers/audit-backfill-cli.js';
import {setProjectionState} from './split/helpers/audit-users-read-checks.js';
import {Database} from '../src/data/database.js';
import {migrateCaseSchema} from '../src/data/cases/migrations.js';
import {legacyReadAuditUserExport,legacyReadAuditUsers,readAuditUserExport,readAuditUsers} from '../src/data/security-audit/users.js';
import {planUserHours} from '../src/data/security-audit/users-rollup.js';
import {PROJECTOR_VERSION} from '../src/data/security-audit/dashboard-index.js';
import type {AuditPeriod,AuditScope,AuditUserFilter} from '../src/business/ports/security-audit.js';
const ACCOUNTS=Number(process.env.ACCOUNTS??10000),N=Number(process.env.RECORDS??1_500_000),REPEATS=Number(process.env.REPEATS??3),LEGACY_REPEATS=Number(process.env.LEGACY_REPEATS??2);
const LABEL=process.env.LABEL??`a${ACCOUNTS}-n${N}`,SKIP_LEGACY=process.env.SKIP_LEGACY==='1',BATCH=500_000,DAY=86400000,HOUR=3600000;
const log=(...a:unknown[])=>console.log(new Date().toISOString().slice(11,19),LABEL,...a);
const median=(t:number[])=>[...t].sort((a,b)=>a-b)[Math.floor(t.length/2)]!;
const spread=(t:number[])=>({median:+median(t).toFixed(1),min:+Math.min(...t).toFixed(1),max:+Math.max(...t).toFixed(1),runs:t.length});
// Yesterday's Beijing midnight: every hour of the period ended long ago, so the Rollup_Builder builds all of them.
const end=Math.floor((Date.now()+8*HOUR)/DAY)*DAY-8*HOUR-DAY,start=end-30*DAY;
const period=(days:number,from=end-days*DAY):AuditPeriod=>({days,time_zone:'Asia/Shanghai',grain:'day',counting_unit:'scan_record',start_at:new Date(from).toISOString(),end_at:new Date(from+days*DAY).toISOString()});
const insertRecords=`INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,risk_level,labels,suggestion,content,scan_result,raw,account_id,tenant_id,link_evidence)
  SELECT 'r'||g,'d'||g,CASE WHEN g%10=0 THEN 'card_publication_review' ELSE 'chat_detection' END,$3::timestamptz-make_interval(secs=>((${N}-g)*2592000.0/${N}+1)::float8),
   CASE WHEN g%3=0 THEN 'R'||(1+g%4) WHEN g%3=1 THEN (ARRAY['high','medium','low','none'])[g%4+1] END,CASE WHEN g%5=0 THEN 'porn,abuse' END,'pass',repeat('内容',20),'{"Labels":[]}',
   jsonb_build_object('source',CASE WHEN g%3=0 THEN 'realtime_guardrail' WHEN g%7=0 THEN 'frozen_work_moderation' ELSE 'cloud_sync' END,'direction',CASE WHEN g%2=0 THEN 'input' ELSE 'output' END,'status','detected','request_id','q'||g,'extra',repeat('x',100))
    ||CASE WHEN g%3=0 THEN jsonb_build_object('input_attribution',CASE WHEN g%2=0 THEN 'current_user' ELSE 'model_output' END,'content_source',CASE WHEN g%2=0 THEN 'current_user' ELSE 'model_output' END) ELSE '{}'::jsonb END,
   CASE WHEN g%10=9 THEN NULL ELSE 'a'||((g*7919)%${ACCOUNTS}) END,CASE WHEN g%10=9 THEN NULL ELSE 't'||(((g*7919)%${ACCOUNTS})%4) END,
   CASE WHEN g%3=0 THEN jsonb_build_object('direction',CASE WHEN g%2=0 THEN 'input' ELSE 'output' END) END
  FROM generate_series($1::bigint,$2::bigint) g`;
type Captured={text:string;values:unknown[];ms:number;rows:number|null};
/** Records the statements of every transaction of `db` while `fn` runs. */
async function captured<T>(db:Database,fn:()=>Promise<T>){
  const sink:Captured[]=[],original=db.transaction.bind(db);
  (db as unknown as {transaction:unknown}).transaction=(run:(client:pg.PoolClient)=>Promise<unknown>,options?:object)=>original(async client=>run(new Proxy(client,{get(target,property){
    if(property==='query')return async(query:unknown,values?:unknown[])=>{
      const text=typeof query==='string'?query:(query as {text:string}).text,started=performance.now();
      const result=await (target.query as (a:unknown,b?:unknown)=>Promise<pg.QueryResult>)(query,values);
      sink.push({text,values:values??[],ms:performance.now()-started,rows:result.rowCount});return result;
    };
    const member=(target as unknown as Record<string|symbol,unknown>)[property];return typeof member==='function'?member.bind(target):member;
  }})),options);
  try{const result=await fn();return {result,statements:sink};}finally{(db as unknown as {transaction:unknown}).transaction=original;}
}
async function measure<T>(db:Database,name:string,repeats:number,fn:()=>Promise<T>){
  await fn();                                                   // warm-up, discarded
  const wall:number[]=[];let last:Awaited<ReturnType<typeof captured<T>>>|undefined;
  for(let i=0;i<repeats;i++){const s=performance.now();last=await captured(db,fn);wall.push(performance.now()-s);}
  const statements=last!.statements.filter(s=>!/^\s*(BEGIN|COMMIT|SET LOCAL|ROLLBACK)/i.test(s.text));
  const entry={name,wall_ms:spread(wall),statement_count:statements.length,statements:statements.map(s=>({ms:+s.ms.toFixed(1),rows:s.rows,sql:s.text.replace(/\s+/g,' ').slice(0,110)}))};
  log(name,JSON.stringify(entry.wall_ms),'statements',entry.statement_count);
  return {entry,result:last!.result,raw:statements};
}
const tableStats=async(db:Database)=>(await db.query<{name:string;rows:string;total_mb:string}>(
  `SELECT c.relname AS name,c.reltuples::bigint::text AS rows,round(pg_total_relation_size(c.oid)/1048576.0,1)::text AS total_mb FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname='business_archive' AND c.relkind='r' AND (c.relname LIKE 'security_audit_user_%' OR c.relname IN ('security_audit_records','security_audit_dashboard_index','security_audit_dashboard_rollup_hours'))
   ORDER BY pg_total_relation_size(c.oid) DESC`)).rows;
const count=async(db:Database,sql:string)=>Number((await db.query<{n:string}>(sql)).rows[0].n);
async function main(){
  const pgc=await localCaseDatabase();
  const report:Record<string,unknown>={label:LABEL,accounts:ACCOUNTS,records:N,days:30,period:[new Date(start).toISOString(),new Date(end).toISOString()],records_per_account_day:+(N/ACCOUNTS/30).toFixed(2),
    machine:{cpus:cpus().length,memoryGiB:+(totalmem()/2**30).toFixed(0),loadavgAtStart:loadavg().map(v=>+v.toFixed(1))}};
  let db:Database|undefined;
  try{
    const admin=new pg.Client({...pgc.config,database:'postgres'});await admin.connect();
    await admin.query(`ALTER DATABASE ${pgc.config.database} SET max_parallel_workers_per_gather=0`);await admin.query(`ALTER DATABASE ${pgc.config.database} SET jit=off`);
    const settings=(await admin.query(`SELECT name,setting,unit FROM pg_settings WHERE name IN ('shared_buffers','work_mem','effective_cache_size','max_parallel_workers_per_gather','jit')`)).rows;
    await admin.end();report.postgres=settings;
    db=new Database(pgc.config);
    await migrateCaseSchema(db);
    // Seed: no triggers, so nothing is queued by them; the whole table is queued by hand and the backfill is marked complete (what the offline command then does is project and build).
    const seedStart=performance.now();
    for(let from=1;from<=N;from+=BATCH)await db.transaction(async client=>{
      await client.query('SET LOCAL session_replication_role=replica');
      await client.query(insertRecords,[from,Math.min(from+BATCH-1,N),new Date(end).toISOString()]);
    });
    for(let from=1;from<=N;from+=BATCH)
      await db.query(`INSERT INTO business_archive.security_audit_dashboard_queue(record_id) SELECT 'r'||g FROM generate_series($1::bigint,$2::bigint) g ON CONFLICT DO NOTHING`,[from,Math.min(from+BATCH-1,N)]);
    await db.query('UPDATE business_archive.security_audit_dashboard_state SET projector_version=$1,backfill_target=$1,backfill_cursor_time=NULL,backfill_cursor_id=NULL WHERE singleton',[PROJECTOR_VERSION]);
    await db.query('VACUUM (ANALYZE) business_archive.security_audit_records');
    report.seed_s=+((performance.now()-seedStart)/1000).toFixed(1);log('seeded',N,'records in',report.seed_s,'s');
    const run=await runBackfillCli(pgc.config);
    assert.equal(run.exitCode,0,'offline backfill exit code; log '+JSON.stringify(run.lines.slice(-3)));
    const done=run.lines.find(line=>line.event==='audit_dashboard_backfill_done') as Record<string,number>;
    report.backfill={wall_s:+(run.wallMs/1000).toFixed(1),projection_s:+(run.projectionMs!/1000).toFixed(1),rollup_s:+(run.rollupMs!/1000).toFixed(1),projected:done.projected,rollup_hours:done.rollup_hours};
    log('backfill',JSON.stringify(report.backfill));
    await db.query('VACUUM (ANALYZE) business_archive.security_audit_dashboard_index');
    for(const table of ['security_audit_user_overview','security_audit_user_hours','security_audit_user_days','security_audit_user_label_hours','security_audit_user_label_days','security_audit_user_unit_hours','security_audit_dashboard_rollup_hours'])
      await db.query('VACUUM (ANALYZE) business_archive.'+table);
    const pairs=await count(db,`SELECT count(*) n FROM (SELECT DISTINCT tenant_id,account_id,day FROM business_archive.security_audit_user_days) x`);
    report.rows={user_days:await count(db,'SELECT count(*) n FROM business_archive.security_audit_user_days'),user_hours:await count(db,'SELECT count(*) n FROM business_archive.security_audit_user_hours'),
      overview:await count(db,'SELECT count(*) n FROM business_archive.security_audit_user_overview'),label_days:await count(db,'SELECT count(*) n FROM business_archive.security_audit_user_label_days'),
      unit_hours:await count(db,'SELECT count(*) n FROM business_archive.security_audit_user_unit_hours'),account_day_pairs:pairs,
      records_in_period:await count(db,`SELECT count(*) n FROM business_archive.security_audit_records WHERE request_time>='${new Date(start).toISOString()}' AND request_time<'${new Date(end).toISOString()}'`)};
    report.tables=await tableStats(db);
    log('rows',JSON.stringify(report.rows));
    const hours=(r:{lo:string[];hi:string[]})=>r.lo.reduce((sum,lo,i)=>sum+Math.round((Date.parse(r.hi[i]!)-Date.parse(lo))/HOUR),0);
    const p30=period(30),plan=await db.transaction(client=>planUserHours(client,p30),{readOnlySnapshot:true});
    report.plan={available_hours:hours(plan.available),live_hours:hours(plan.live),whole_day_ranges:plan.days.lo.length,hour_ranges:plan.hourly.lo.length,live_ranges:plan.live.lo.length};
    log('plan',JSON.stringify(report.plan));
    if(process.env.SETUP_ONLY==='1'){log('setup only, database',pgc.config.database);return;}
    // The reads.
    const root:AuditScope={superadmin:true},profile:AuditScope={superadmin:true,include_risk_profile:true},tenant:AuditScope={superadmin:false,tenant_id:'t1'};
    const f=(q='',risk:AuditUserFilter['risk']='all',page=1,page_size=20):AuditUserFilter=>({page,page_size,q,risk});
    const cases:{name:string;list?:[AuditScope,AuditPeriod,AuditUserFilter];exported?:[AuditScope,AuditPeriod,AuditUserFilter,number]}[]=[
      {name:'list superadmin 30d',list:[root,p30,f()]},
      {name:'list superadmin 30d page 2',list:[root,p30,f('','all',2)]},
      {name:'list superadmin 30d search a1',list:[root,p30,f('a1')]},
      {name:'list superadmin with risk profile 30d risk=realtime',list:[profile,p30,f('','realtime')]},
      {name:'list tenant t1 30d',list:[tenant,p30,f()]},
      {name:'list superadmin 7d',list:[root,period(7),f()]},
      {name:'list superadmin 1d',list:[root,period(1),f()]},
      {name:'export superadmin 30d (limit 5000)',exported:[root,p30,f(),5000]},
      {name:'export superadmin 30d (limit 100000)',exported:[root,p30,f(),100000]},
      {name:'export tenant t1 30d (limit 5000)',exported:[tenant,p30,f(),5000]},
    ];
    const reads:unknown[]=[];
    for(const c of cases){
      const fresh:{entry:unknown;result:unknown}=c.list?await measure(db,'new '+c.name,REPEATS,()=>readAuditUsers(db!,...c.list!)):await measure(db,'new '+c.name,REPEATS,()=>readAuditUserExport(db!,...c.exported!));
      let legacy:{entry:unknown;result:unknown}|undefined;
      if(!SKIP_LEGACY){
        legacy=c.list?await measure(db,'legacy '+c.name,LEGACY_REPEATS,()=>legacyReadAuditUsers(db!,...c.list!)):await measure(db,'legacy '+c.name,LEGACY_REPEATS,()=>legacyReadAuditUserExport(db!,...c.exported!));
        assert.equal(JSON.stringify(fresh.result),JSON.stringify(legacy.result),'the two paths answer differently: '+c.name);
      }
      reads.push({case:c.name,new:fresh.entry,legacy:legacy?.entry,equal:legacy?true:null});
    }
    report.reads=reads;
    // The plan of the main statement of the default list (EXPLAIN ANALYZE of the statement the read sent, with its parameters, in a read-only snapshot): where its time goes and whether it spills.
    const main=(await measure(db,'new list superadmin 30d (plan run)',1,()=>readAuditUsers(db!,root,p30,f()))).raw.find(s=>s.text.includes('ud AS NOT MATERIALIZED'));
    if(main){
      // The plan the read gets (its own SET LOCAL work_mem, see READ_WORK_MEM of users-rollup.ts) and the plan of the server's default work_mem.
      const explain=(workMem:string)=>db!.transaction(async client=>{await client.query(`SET LOCAL work_mem='${workMem}'`);return (await client.query('EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, TIMING ON) '+main.text,main.values)).rows.map((row:Record<string,string>)=>row['QUERY PLAN']);},{readOnlySnapshot:true});
      const plan=await explain('64MB');
      report.main_statement_plan=plan;report.main_statement_plan_4mb=await explain('4MB');
      // The same statement with more work_mem for the transaction (SET LOCAL): how much of its time is spilling to disk (the default of the server is 4MB).
      const byWorkMem:Record<string,unknown>={};
      for(const workMem of ['4MB','32MB','64MB','128MB']){
        const runs:number[]=[];
        for(let i=0;i<REPEATS+1;i++){
          const ms=await db.transaction(async client=>{await client.query(`SET LOCAL work_mem='${workMem}'`);const started=performance.now();await client.query(main.text,main.values);return performance.now()-started;},{readOnlySnapshot:true});
          if(i>0)runs.push(ms);                               // the first run is the warm-up
        }
        byWorkMem[workMem]=spread(runs);
      }
      report.main_statement_by_work_mem=byWorkMem;log('main statement by work_mem',JSON.stringify(byWorkMem));
      const spill=(lines:string[])=>lines.filter(line=>/Disk|Batches: [2-9]|external/.test(line)).map(line=>line.trim()).slice(0,6).join(' || ')||'none';
      log('plan lines',plan.length,'| spill at 64MB (the read):',spill(plan),'| spill at 4MB (server default):',spill(report.main_statement_plan_4mb as string[]));
    }
    // The cost of Live hours: the same reads with the projection state of an old projector (no hour is available, the whole range is one pass over the audit table).
    await setProjectionState(db,'old',p30);
    const live:unknown[]=[];
    for(const [name,p] of [['1d',period(1)],['7d',period(7)],['30d',p30]] as const){
      const m=await measure(db,'new all-Live list superadmin '+name,REPEATS,()=>readAuditUsers(db!,root,p,f()));
      live.push({range:name,hours:p.days*24,records:await count(db,`SELECT count(*) n FROM business_archive.security_audit_records WHERE request_time>='${p.start_at}' AND request_time<'${p.end_at}'`),...m.entry});
    }
    report.all_live=live;
    await setProjectionState(db,'current',p30);
    writeFileSync(new URL(`../../../../.runtime/audit-users-bench/${LABEL}.json`,import.meta.url),JSON.stringify(report,null,1));
    log('written');
  }finally{
    await db?.close().catch(()=>undefined);
    if(process.env.KEEP_DB==='1')log('database kept:',pgc.config.database);
    else await pgc.close().catch(error=>console.error('drop failed',pgc.config.database,error));
  }
}
mkdirSync(new URL('../../../../.runtime/audit-users-bench/',import.meta.url),{recursive:true});
await main();
