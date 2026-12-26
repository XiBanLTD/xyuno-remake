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
// PLANNER=serial (default) sets jit=off and max_parallel_workers_per_gather=0 on the database; PLANNER=prod leaves the server defaults (jit=on, 2 workers per gather), the production setting.
// PLANNERS=serial,prod runs the reads once per setting on the same built database (the reads then reconnect). ALL_LIVE=1 adds the reads with the whole range as Live. READERS=<name=module,...> see below.
// LIVE=1 measures the Live hours instead (PG9 design 9.7, F): the 30 days of records end one hour before the current UTC hour, the period is the production one (it ends at tomorrow's
// Beijing midnight, so the current hour and the empty rest of the day are Live), and for each size in LIVE_SIZES (records per Live hour, default 2083,21000) a clone of the built database
// is read in four states (STATES_ONLY=1 only builds the states, without reads, and keeps the last clone, whose name is logged, for experiments on it): nothing in the Live hours, the current hour (projected), plus the hour that just ended (not built yet), plus a built hour with change-log rows and one
// with queued records. Each read is compared with the direct read. Last, the plan with the whole range read as Live (old projector) for 1, 7 and 30 days.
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
import {legacyReadAuditUserExport,legacyReadAuditUsers} from '../src/data/security-audit/users.js';
import {planUserHours,rangeStart} from '../src/data/security-audit/users-rollup.js';
import {PgDashboardIndexStore} from '../src/data/security-audit/dashboard-index-store.js';
import {PROJECTOR_VERSION} from '../src/data/security-audit/dashboard-index.js';
import type {AuditPeriod,AuditScope,AuditUserFilter} from '../src/business/ports/security-audit.js';
const ACCOUNTS=Number(process.env.ACCOUNTS??10000),N=Number(process.env.RECORDS??1_500_000),REPEATS=Number(process.env.REPEATS??3),LEGACY_REPEATS=Number(process.env.LEGACY_REPEATS??2);
const LABEL=process.env.LABEL??`a${ACCOUNTS}-n${N}`,SKIP_LEGACY=process.env.SKIP_LEGACY==='1',BATCH=500_000,DAY=86400000,HOUR=3600000;
// READERS=name=module[,name=module...]: modules that export readAuditUsersPreAggregated and readAuditUserExportPreAggregated (default: new=the current one). The reads run once per module
// on the same data, to compare versions of the statements; the first is the one checked against the direct read (SKIP_LEGACY unset), the others are only timed.
type Reader=Pick<typeof import('../src/data/security-audit/users-rollup.js'),'readAuditUsersPreAggregated'|'readAuditUserExportPreAggregated'>;
const readers=await Promise.all((process.env.READERS??'new=../src/data/security-audit/users-rollup.js').split(',').map(async spec=>{
  const at=spec.indexOf('=');return {name:spec.slice(0,at),module:await import(spec.slice(at+1)) as Reader};
}));
let readAuditUsers=readers[0]!.module.readAuditUsersPreAggregated,readAuditUserExport=readers[0]!.module.readAuditUserExportPreAggregated;
const useReader=(reader:typeof readers[number])=>{readAuditUsers=reader.module.readAuditUsersPreAggregated;readAuditUserExport=reader.module.readAuditUserExportPreAggregated;};
const LIVE=process.env.LIVE==='1',PROD_PLANNER=process.env.PLANNER==='prod',STATES_ONLY=process.env.STATES_ONLY==='1',LIVE_SIZES=(process.env.LIVE_SIZES??'2083,21000').split(',').map(Number);
const log=(...a:unknown[])=>console.log(new Date().toISOString().slice(11,19),LABEL,...a);
const median=(t:number[])=>[...t].sort((a,b)=>a-b)[Math.floor(t.length/2)]!;
const spread=(t:number[])=>({median:+median(t).toFixed(1),min:+Math.min(...t).toFixed(1),max:+Math.max(...t).toFixed(1),runs:t.length});
// Yesterday's Beijing midnight: every hour of the period ended long ago, so the Rollup_Builder builds all of them.
// With LIVE the records end one hour before the current UTC hour and the period ends at tomorrow's Beijing midnight (auditDashboardPeriod).
const todayStart=Math.floor((Date.now()+8*HOUR)/DAY)*DAY-8*HOUR;
const seedEnd=LIVE?Math.floor(Date.now()/HOUR)*HOUR-HOUR:todayStart-DAY,end=LIVE?todayStart+DAY:seedEnd,start=end-30*DAY;
const period=(days:number,from=end-days*DAY):AuditPeriod=>({days,time_zone:'Asia/Shanghai',grain:'day',counting_unit:'scan_record',start_at:new Date(from).toISOString(),end_at:new Date(from+days*DAY).toISOString()});
/** The records of the baseline mix; `id` is the id prefix and `time` the SQL of the request time of record g. */
const insertSql=(id:string,time:string)=>`INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,risk_level,labels,suggestion,content,scan_result,raw,account_id,tenant_id,link_evidence)
  SELECT '${id}'||g,'d${id.slice(1)}'||g,CASE WHEN g%10=0 THEN 'card_publication_review' ELSE 'chat_detection' END,${time},
   CASE WHEN g%3=0 THEN 'R'||(1+g%4) WHEN g%3=1 THEN (ARRAY['high','medium','low','none'])[g%4+1] END,CASE WHEN g%5=0 THEN 'porn,abuse' END,'pass',repeat('内容',20),'{"Labels":[]}',
   jsonb_build_object('source',CASE WHEN g%3=0 THEN 'realtime_guardrail' WHEN g%7=0 THEN 'frozen_work_moderation' ELSE 'cloud_sync' END,'direction',CASE WHEN g%2=0 THEN 'input' ELSE 'output' END,'status','detected','request_id','q${id.slice(1)}'||g,'extra',repeat('x',100))
    ||CASE WHEN g%3=0 THEN jsonb_build_object('input_attribution',CASE WHEN g%2=0 THEN 'current_user' ELSE 'model_output' END,'content_source',CASE WHEN g%2=0 THEN 'current_user' ELSE 'model_output' END) ELSE '{}'::jsonb END,
   CASE WHEN g%10=9 THEN NULL ELSE 'a'||((g*7919)%${ACCOUNTS}) END,CASE WHEN g%10=9 THEN NULL ELSE 't'||(((g*7919)%${ACCOUNTS})%4) END,
   CASE WHEN g%3=0 THEN jsonb_build_object('direction',CASE WHEN g%2=0 THEN 'input' ELSE 'output' END) END
  FROM generate_series($1::bigint,$2::bigint) g`;
const insertRecords=insertSql('r',`$3::timestamptz-make_interval(secs=>((${N}-g)*2592000.0/${N}+1)::float8)`);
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

/** The main statement of a list or export read: the one with the `ud` CTE (`users` after the single aggregation of PG9 design 10). */
const isMain=(text:string)=>/(^|[\s,])(ud|users) AS /.test(text);
/** EXPLAIN (ANALYZE, BUFFERS) of the main statement a read sent, with its parameters, in a read-only snapshot and the work_mem of the read. */
const explainMain=(db:Database,raw:Captured[])=>{
  const main=raw.find(s=>isMain(s.text));
  if(!main)return Promise.resolve(null);
  return db.transaction(async client=>{await client.query(`SET LOCAL work_mem='64MB'`);return (await client.query('EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, TIMING ON) '+main.text,main.values)).rows.map((row:Record<string,string>)=>row['QUERY PLAN']);},{readOnlySnapshot:true});
};
/** `serial`: jit=off and no parallel workers on the database (as the baseline); `prod`: the server defaults (jit=on, 2 workers per gather), which the production database runs with. */
const setPlanner=async(admin:pg.Client,database:string,name=PROD_PLANNER?'prod':'serial')=>{
  if(name==='prod'){await admin.query(`ALTER DATABASE ${database} RESET max_parallel_workers_per_gather`);await admin.query(`ALTER DATABASE ${database} RESET jit`);return;}
  await admin.query(`ALTER DATABASE ${database} SET max_parallel_workers_per_gather=0`);await admin.query(`ALTER DATABASE ${database} SET jit=off`);
};
const plannerSettings=async(db:Database)=>Object.fromEntries((await db.query<{name:string;setting:string}>(`SELECT name,setting FROM pg_settings WHERE name IN ('jit','max_parallel_workers_per_gather','work_mem')`)).rows.map(row=>[row.name,row.setting]));
const cutPlan=(plan:string[]|null)=>plan&&plan.filter(line=>/Execution Time|Planning Time|JIT|Timing:|CTE live|live|Scan on security_audit_records|Index Scan|Bitmap|Parallel|Workers|Sort|Disk|Batches|Buffers: shared hit/.test(line));
/**
 * The Live hours (PG9 design 9.7, F). One database per size: a clone of the built template, so that each size starts from the same state. `size` is the number of records in each of the
 * Live hours that get records. The states, each cumulative on the one before: 0 the current hour and the rest of the day are empty (what the Live part costs when it has nothing to read);
 * 1 the current hour holds `size` records (projected, as the projector keeps up); 2 the hour that ended less than two minutes ago holds `size` records and is not built (an unbuilt hour is
 * what the two-minute rule of planDashboardHours leaves, and what the Rollup_Builder leaves until its next run); 3 a built hour has change-log rows (a record updated and projected, not
 * rebuilt) and another built hour has queued records (updated, not projected). Every read of a state is compared with the direct read.
 */
async function liveSize(template:string,size:number,report:Record<string,unknown>){
  const clone=await localCaseDatabase(template),admin=new pg.Client({...clone.config,database:'postgres'});
  await admin.connect();await setPlanner(admin,clone.config.database);
  const db=new Database(clone.config);
  const out:Record<string,unknown>={size,planner:await plannerSettings(db)},states:unknown[]=[];
  let KEEP_CLONE=false;
  try{
    const now=Date.now(),current=Math.floor(now/HOUR)*HOUR,span=(from:number,to:number)=>Math.max(1,(to-from)/1000-1);
    const root:AuditScope={superadmin:true},profile:AuditScope={superadmin:true,include_risk_profile:true},tenant:AuditScope={superadmin:false,tenant_id:'t1'};
    const f=(q='',risk:AuditUserFilter['risk']='all',page=1,page_size=20):AuditUserFilter=>({page,page_size,q,risk});
    const p30=period(30),p7=period(7),p1=period(1);
    const queued=()=>count(db,'SELECT count(*) n FROM business_archive.security_audit_dashboard_queue');
    const dirty=()=>count(db,'SELECT count(*) n FROM business_archive.security_audit_dashboard_rollup_dirty');
    const projectAll=async()=>{const store=new PgDashboardIndexStore(db);while((await store.projectBatch(2000)).claimed>0);};
    const insertHour=async(tag:string,offset:number,from:number,to:number)=>{
      const sql=insertSql(tag,`'${new Date(from).toISOString()}'::timestamptz+make_interval(secs=>((g-${offset})::float8/${size+1})*${span(from,to)})`);
      for(let at=1;at<=size;at+=BATCH)await db.query(sql,[offset+at,offset+Math.min(at+BATCH-1,size)]);
    };
    const reads=(p:AuditPeriod,name:string)=>[
      {name:'list superadmin '+name,run:()=>readAuditUsers(db,root,p,f()),direct:()=>legacyReadAuditUsers(db,root,p,f())},
      {name:'list tenant t1 '+name,run:()=>readAuditUsers(db,tenant,p,f()),direct:()=>legacyReadAuditUsers(db,tenant,p,f())},
    ];
    const state=async(name:string,note:string)=>{
      if(STATES_ONLY){log('state',name,'built');return;}
      const plan30=await db.transaction(client=>planUserHours(client,p30),{readOnlySnapshot:true});
      const hours=(r:{lo:string[];hi:string[]})=>r.lo.reduce((sum,lo,i)=>sum+Math.round((Date.parse(r.hi[i]!)-Date.parse(lo))/HOUR),0);
      const entry:Record<string,unknown>={state:name,note,queue:await queued(),dirty_hours:await dirty(),live_hours:hours(plan30.live),live_ranges:plan30.live.lo.map((lo,i)=>[lo,plan30.live.hi[i]]),available_hours:hours(plan30.available),
        records_in_live_range:await count(db,`SELECT count(*) n FROM business_archive.security_audit_records WHERE ${plan30.live.lo.map((lo,i)=>`(request_time>='${lo}' AND request_time<'${plan30.live.hi[i]}')`).join(' OR ')||'false'}`)};
      log('state',name,JSON.stringify({live_hours:entry.live_hours,records_in_live_range:entry.records_in_live_range,queue:entry.queue,dirty:entry.dirty_hours}));
      const all=[...reads(p30,'30d'),...reads(p7,'7d'),...reads(p1,'1d'),
        {name:'list superadmin with risk profile risk=realtime 30d',run:()=>readAuditUsers(db,profile,p30,f('','realtime')),direct:()=>legacyReadAuditUsers(db,profile,p30,f('','realtime'))},
        {name:'export superadmin 30d (limit 5000)',run:()=>readAuditUserExport(db,root,p30,f(),5000),direct:()=>legacyReadAuditUserExport(db,root,p30,f(),5000)}];
      const others:Record<string,unknown>={};
      for(const reader of readers){
        useReader(reader);
        const results:unknown[]=[];
        for(const c of all){
          const m=await measure(db,`${size}/${name}: ${c.name}${readers.length>1?' ['+reader.name+']':''}`,REPEATS,c.run);
          let equal:boolean|null=null;
          if(reader===readers[0]&&!SKIP_LEGACY&&/superadmin 30d|1d|risk profile|export/.test(c.name)){equal=JSON.stringify(m.result)===JSON.stringify(await c.direct());assert.ok(equal,'the two paths answer differently: '+name+' '+c.name);}
          results.push({case:c.name,...m.entry,equal,...(c.name==='list superadmin 30d'?{plan:cutPlan(await explainMain(db,m.raw))}:{})});
        }
        if(reader===readers[0])entry.reads=results;else others[reader.name]=results;
      }
      useReader(readers[0]!);
      entry.other_readers=others;states.push(entry);
    };
    await state('0 empty Live hours','the current hour and the future hours of the day have no records');
    await insertHour('l1_',0,current,now);await projectAll();
    await state('1 current hour','current UTC hour holds the records, projected');
    await insertHour('l2_',size,current-HOUR,current);await projectAll();
    await state('2 current hour and the hour that just ended','the previous hour holds records and has no built marker');
    // A built hour with change-log rows: records updated and projected, the hour not rebuilt. A built hour with queued records: records updated, not projected.
    const touch=(from:number,to:number,count=50)=>db.query(`UPDATE business_archive.security_audit_records SET risk_level='high' WHERE id IN (SELECT id FROM business_archive.security_audit_records WHERE request_time>=$1 AND request_time<$2 AND risk_level IS DISTINCT FROM 'high' LIMIT ${count})`,[new Date(from).toISOString(),new Date(to).toISOString()]);
    await touch(current-5*HOUR,current-4*HOUR);await projectAll();await touch(current-3*HOUR,current-2*HOUR);
    await state('3 plus a built hour with change-log rows and a built hour with queued records','2 more Live hours: dirty and pending');
    if(STATES_ONLY){log('clone kept:',clone.config.database);KEEP_CLONE=true;return;}
    // The whole range as Live (old projector): why 1 day and 7 days cost about the same.
    await setProjectionState(db,'old',p30);
    const allLive:unknown[]=[];
    for(const [name,p] of [['1d',p1],['7d',p7],['30d',p30]] as const){
      const m=await measure(db,`${size}/all-Live: list superadmin ${name}`,REPEATS,()=>readAuditUsers(db,root,p,f()));
      allLive.push({range:name,period_records:await count(db,`SELECT count(*) n FROM business_archive.security_audit_records WHERE request_time>='${p.start_at}' AND request_time<'${p.end_at}'`),
        range_start:rangeStart(p),records_in_range:await count(db,`SELECT count(*) n FROM business_archive.security_audit_records WHERE request_time>='${rangeStart(p)}' AND request_time<'${p.end_at}'`),...m.entry,plan:cutPlan(await explainMain(db,m.raw))});
    }
    out.all_live=allLive;out.states=states;
    (report.live_sizes as unknown[]).push(out);
  }finally{
    await db.close().catch(()=>undefined);await admin.end().catch(()=>undefined);if(!KEEP_CLONE)await clone.close().catch(error=>console.error('drop failed',clone.config.database,error));
  }
}
async function main(){
  const pgc=await localCaseDatabase();
  const report:Record<string,unknown>={label:LABEL,planner:PROD_PLANNER?'prod (jit=on, 2 workers per gather)':'serial (jit=off, 0 workers per gather)',live:LIVE,live_sizes:[],accounts:ACCOUNTS,records:N,days:30,period:[new Date(start).toISOString(),new Date(end).toISOString()],records_per_account_day:+(N/ACCOUNTS/30).toFixed(2),
    machine:{cpus:cpus().length,memoryGiB:+(totalmem()/2**30).toFixed(0),loadavgAtStart:loadavg().map(v=>+v.toFixed(1))}};
  let db:Database|undefined;
  try{
    const admin=new pg.Client({...pgc.config,database:'postgres'});await admin.connect();
    await setPlanner(admin,pgc.config.database);
    const settings=(await admin.query(`SELECT name,setting,unit FROM pg_settings WHERE name IN ('shared_buffers','work_mem','effective_cache_size','max_parallel_workers_per_gather','jit')`)).rows;
    await admin.end();report.postgres=settings;
    db=new Database(pgc.config);
    await migrateCaseSchema(db);
    // Seed: no triggers, so nothing is queued by them; the whole table is queued by hand and the backfill is marked complete (what the offline command then does is project and build).
    const seedStart=performance.now();
    for(let from=1;from<=N;from+=BATCH)await db.transaction(async client=>{
      await client.query('SET LOCAL session_replication_role=replica');
      await client.query(insertRecords,[from,Math.min(from+BATCH-1,N),new Date(seedEnd).toISOString()]);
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
    if(LIVE){
      // The template: no connection may be open while it is cloned.
      await db.close();db=undefined;
      const manager=new pg.Client({...pgc.config,database:'postgres'});await manager.connect();
      await manager.query(`ALTER DATABASE ${pgc.config.database} ALLOW_CONNECTIONS false`);await manager.end();
      for(const size of LIVE_SIZES)await liveSize(pgc.config.database,size,report);
      writeFileSync(new URL(`../../../../.runtime/audit-users-bench/${LABEL}.json`,import.meta.url),JSON.stringify(report,null,1));
      log('written');return;
    }
    // The reads, once per planner setting.
    const root:AuditScope={superadmin:true},profile:AuditScope={superadmin:true,include_risk_profile:true},tenant:AuditScope={superadmin:false,tenant_id:'t1'};
    const f=(q='',risk:AuditUserFilter['risk']='all',page=1,page_size=20):AuditUserFilter=>({page,page_size,q,risk});
    const planners=(process.env.PLANNERS??(PROD_PLANNER?'prod':'serial')).split(','),byPlanner:Record<string,unknown>={};
    report.planners=byPlanner;
    for(const planner of planners){
      // New connections take the database settings, so the pool is replaced.
      await db.close();
      const manager=new pg.Client({...pgc.config,database:'postgres'});await manager.connect();await setPlanner(manager,pgc.config.database,planner);await manager.end();
      db=new Database(pgc.config);
      const settings=await plannerSettings(db);
      log('planner',planner,JSON.stringify(settings));
      for(const reader of readers){
      useReader(reader);
      const result:Record<string,unknown>={settings,reader:reader.name};byPlanner[readers.length>1?`${planner}:${reader.name}`:planner]=result;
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
        const fresh:{entry:unknown;result:unknown}=c.list?await measure(db,(readers.length>1?reader.name:'new')+' '+c.name,REPEATS,()=>readAuditUsers(db!,...c.list!)):await measure(db,(readers.length>1?reader.name:'new')+' '+c.name,REPEATS,()=>readAuditUserExport(db!,...c.exported!));
        let legacy:{entry:unknown;result:unknown}|undefined;
        if(!SKIP_LEGACY&&reader===readers[0]){
          legacy=c.list?await measure(db,'legacy '+c.name,LEGACY_REPEATS,()=>legacyReadAuditUsers(db!,...c.list!)):await measure(db,'legacy '+c.name,LEGACY_REPEATS,()=>legacyReadAuditUserExport(db!,...c.exported!));
          assert.equal(JSON.stringify(fresh.result),JSON.stringify(legacy.result),'the two paths answer differently: '+c.name);
        }
        reads.push({case:c.name,new:fresh.entry,legacy:legacy?.entry,equal:legacy?true:null});
      }
      result.reads=reads;
      // The plan of the main statement of the default list (EXPLAIN ANALYZE of the statement the read sent, with its parameters, in a read-only snapshot): where its time goes and whether it spills.
      const main=(await measure(db,'new list superadmin 30d (plan run)',1,()=>readAuditUsers(db!,root,p30,f()))).raw.find(s=>isMain(s.text));
      if(main){
        // The plan the read gets (its own SET LOCAL work_mem, see READ_WORK_MEM of users-rollup.ts) and the plan of the server's default work_mem.
        const explain=(workMem:string)=>db!.transaction(async client=>{await client.query(`SET LOCAL work_mem='${workMem}'`);return (await client.query('EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, TIMING ON) '+main.text,main.values)).rows.map((row:Record<string,string>)=>row['QUERY PLAN']);},{readOnlySnapshot:true});
        const plan=await explain('64MB');
        result.main_statement_plan=plan;result.main_statement_plan_4mb=await explain('4MB');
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
        result.main_statement_by_work_mem=byWorkMem;log('main statement by work_mem',JSON.stringify(byWorkMem));
        const spill=(lines:string[])=>lines.filter(line=>/Disk|Batches: [2-9]|external/.test(line)).map(line=>line.trim()).slice(0,6).join(' || ')||'none';
        log('plan lines',plan.length,'| spill at 64MB (the read):',spill(plan),'| spill at 4MB (server default):',spill(result.main_statement_plan_4mb as string[]));
      }
      }
      useReader(readers[0]!);
      if(process.env.ALL_LIVE==='1'){
        // The cost of Live hours: the same reads with the projection state of an old projector (no hour is available, the whole range is one pass over the audit table).
        await setProjectionState(db,'old',p30);
        const live:unknown[]=[];
        for(const [name,p] of [['1d',period(1)],['7d',period(7)],['30d',p30]] as const){
          const m=await measure(db,'new all-Live list superadmin '+name,REPEATS,()=>readAuditUsers(db!,root,p,f()));
          live.push({range:name,hours:p.days*24,records:await count(db,`SELECT count(*) n FROM business_archive.security_audit_records WHERE request_time>='${p.start_at}' AND request_time<'${p.end_at}'`),...m.entry});
        }
        byPlanner[planner+' all-Live']={settings,all_live:live};
        await setProjectionState(db,'current',p30);
      }
    }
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
