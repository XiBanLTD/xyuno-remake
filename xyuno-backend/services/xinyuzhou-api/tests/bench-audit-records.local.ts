// Local-only benchmark for the audit dashboard summary and record list on synthetic records (loopback PG only).
// Compares the legacy path (legacyDashboard/legacyDashboardRecords: records read into JS) with the index path
// (dashboard/dashboardRecords on the projected dashboard index). Order: legacy timings, projection of all records
// (PgDashboardIndexStore.projectBatch until the queue is empty, timed), index-path timings, equivalence check.
// TOTAL_CAP is the detail total cap (default 10000, the production default); REPEATS is the number of timed index-path runs
// (median reported, default 3); LEGACY=0 skips the legacy timings and the equivalence check.
// ROLLUP=1 measures the hourly pre-aggregation of the 30-day summary instead (requirement 17.11): RECORDS records (seeded in batches of SEED_BATCH
// with session_replication_role=replica, so nothing is queued) are projected and built by the real offline backfill command, run as a
// child process; then it times the 30-day summary for the scenarios all and card with every Rollup_Hour built (median of ROLLUP_REPEATS runs,
// default 9), the planDashboardHours statement alone, and the rebuild of a typical hour and of a peak hour of PEAK_ROWS records (default
// 380,000 = 105 records/s for one hour, the design traffic); it reports the rows and sizes of the pre-aggregation tables. With LEGACY=1
// (the default only up to 2,000,000 records) the summaries are also compared with legacyDashboard. INTERRUPT_AT=n stops the command with SIGINT
// after n projected records and starts it again before anything is measured (the extra cost of a resume). ROLLUP_SEGMENTS=2,10,100 also times the summaries with that many ranges of available hours (a dirty hour between every two), see the scenario. PREQUEUE=1 queues every record and marks the backfill complete first, so the command only projects and builds (a scan of 10,000,000 records does not
// finish in a useful time, see the page probe, which times one scan page at several depths). PROFILE_SETTINGS (SET LOCAL list separated by ;) changes the planner for the profiled requests. ACCOUNTS is the number of distinct accounts
// of the seed (default 500); the user-appearance table of the pre-aggregation grows with the users per hour, not with the records. Results go to .runtime/rollup-bench/.
// Run: env XYUNO_CASE_TEST_LOOPBACK=1 RECORDS=200000 node --import tsx tests/bench-audit-records.local.ts
//      env XYUNO_CASE_TEST_LOOPBACK=1 ROLLUP=1 RECORDS=10000000 node --import tsx tests/bench-audit-records.local.ts
import {mkdirSync,writeFileSync} from 'node:fs';
import {cpus,loadavg,totalmem} from 'node:os';
import {localCaseDatabase} from './helpers/case-split-postgres.js';
import {runBackfillCli} from './helpers/audit-backfill-cli.js';
import {Database} from '../src/data/database.js';
import {migrateCaseSchema} from '../src/data/cases/migrations.js';
import {PgAuditStore} from '../src/data/security-audit/repository.js';
import {PgDashboardIndexStore} from '../src/data/security-audit/dashboard-index-store.js';
import {PgDashboardRollupStore} from '../src/data/security-audit/dashboard-rollup-store.js';
import {planDashboardHours} from '../src/data/security-audit/dashboard-rollup-summary.js';
import {PROJECTOR_VERSION} from '../src/data/security-audit/dashboard-index.js';
import assert from 'node:assert/strict';
import type {PoolClient} from 'pg';
import type {AuditDashboardRecordFilter,AuditPeriod} from '../src/business/ports/security-audit.js';
const ROLLUP=process.env.ROLLUP==='1';
const N=Number(process.env.RECORDS??200000),CAP=Number(process.env.TOTAL_CAP??10000),REPEATS=Number(process.env.REPEATS??3),LEGACY=process.env.LEGACY?process.env.LEGACY!=='0':!ROLLUP||N<=2_000_000;
const PREQUEUE=process.env.PREQUEUE==='1',INTERRUPT_AT=Number(process.env.INTERRUPT_AT??0),ACCOUNTS=Number(process.env.ACCOUNTS??500);
const SEED_BATCH=Number(process.env.SEED_BATCH??500000),ROLLUP_REPEATS=Number(process.env.ROLLUP_REPEATS??9),PEAK_ROWS=Number(process.env.PEAK_ROWS??380000);
const log=(...a:unknown[])=>console.log(new Date().toISOString().slice(11,19),...a);
const median=(t:number[])=>[...t].sort((a,b)=>a-b)[Math.floor(t.length/2)]!;
const spread=(t:number[])=>({median:+median(t).toFixed(1),min:+Math.min(...t).toFixed(1),max:+Math.max(...t).toFixed(1),runs:t.length});
const T0=new Date();
// Mix of realtime guardrail (input/output), cloud and card detections over 30 days, with typical raw size. Records from..to (g values).
// request_time: the default spreads records over 30 days in a pattern that puts every time neighbour far away in the heap (g*13 mod 30 days). The ROLLUP
// scenario writes them in time order (record g at (g/N) of the 30 days), the way a table fills up in production, so the backfill's time-ordered scans are
// sequential reads; with the scattered pattern a page of the backfill scan is thousands of random heap reads, which dominates once the table is larger than the cache.
const TIME_EXPR=ROLLUP?`$3::timestamptz-make_interval(secs=>((${N}-g)*2592000.0/${N})::float8)`:'$3::timestamptz-make_interval(secs=>(g*13)%2592000)';
const insertRecords=`INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,risk_level,labels,suggestion,content,scan_result,raw,account_id,tenant_id)
    SELECT 'r'||g,'d'||g,CASE WHEN g%10=0 THEN 'card_publication_review' ELSE 'chat_detection' END,${TIME_EXPR},
      CASE WHEN g%3=0 THEN 'R'||(1+g%4) WHEN g%3=1 THEN (ARRAY['high','medium','low','none'])[g%4+1] END,
      CASE WHEN g%5=0 THEN 'porn,abuse' END,'pass',repeat('内容',40),'{"Labels":[]}',
      jsonb_build_object('source',CASE WHEN g%3=0 THEN 'realtime_guardrail' WHEN g%7=0 THEN 'frozen_work_moderation' ELSE 'cloud_sync' END,
        'direction',CASE WHEN g%2=0 THEN 'input' ELSE 'output' END,'status','detected','model_id','m'||(g%3),'model_version','v1',
        'policy_ref','p'||(g%2),'policy_version','1','request_id','q'||g,'extra',repeat('x',400)),
      'a'||(g%${ACCOUNTS}),'t'||(g%4)
    FROM generate_series($1::bigint,$2::bigint) g`;
const tableSizes=async(db:Database)=>(await db.query<{name:string;rows:string;table_mb:string;index_mb:string;total_mb:string;avg_row_bytes:string}>(
  `SELECT c.relname AS name,c.reltuples::bigint AS rows,round(pg_table_size(c.oid)/1048576.0,1) AS table_mb,round(pg_indexes_size(c.oid)/1048576.0,1) AS index_mb,
     round(pg_total_relation_size(c.oid)/1048576.0,1) AS total_mb,round(pg_relation_size(c.oid)::numeric/greatest(c.reltuples,1)::numeric,0) AS avg_row_bytes
   FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname='business_archive' AND c.relkind='r' AND c.relname IN ('security_audit_records','security_audit_dashboard_index','security_audit_dashboard_rollup','security_audit_dashboard_rollup_users','security_audit_dashboard_rollup_hours','security_audit_dashboard_rollup_dirty','security_audit_dashboard_queue')
   ORDER BY pg_total_relation_size(c.oid) DESC`)).rows;
// The pre-aggregation scenario: everything from the seeded records to the sizes. `pgc` is the temporary database.
async function rollupScenario(db:Database,pgc:{config:{host:string;port:number;database:string}},store:PgAuditStore,seedMs:number){
  const report:Record<string,unknown>={records:N,machine:{cpus:cpus().length,memoryGiB:+(totalmem()/2**30).toFixed(0),loadavgAtStart:loadavg().map(v=>+v.toFixed(1))},seedSeconds:+(seedMs/1000).toFixed(1)};
  await db.query('VACUUM (ANALYZE) business_archive.security_audit_records');
  log('seeded and vacuumed',N,'records');
  // The cost of one page of the backfill scan at several depths: the statement of PgDashboardIndexStore.backfillPage as it is (cursor in an OR), and the same page with the
  // cursor as a plain range, which is what the index can answer directly. SCAN_PROBE=0 skips it.
  if(process.env.SCAN_PROBE!=='0'){
    const page=(where:string)=>`SELECT id,request_time,dashboard_revision FROM business_archive.security_audit_records WHERE ${where} ORDER BY request_time DESC,id LIMIT 5000`;
    const probe:Record<string,unknown>[]=[];
    for(const depth of [0.01,0.1,0.25,0.5,0.9]){
      const cursor=new Date(T0.getTime()-depth*30*86400e3).toISOString(),time=async(sql:string)=>{const s=performance.now();await db.query(sql,[cursor,'']);return +(performance.now()-s).toFixed(1);};
      const or_ms=await time(page('$1::timestamptz IS NULL OR request_time<$1::timestamptz OR (request_time=$1::timestamptz AND id>$2::text)'));
      const range_ms=await time(page('request_time<$1::timestamptz AND $2::text IS NOT NULL'));
      probe.push({depth,records_before_cursor:Math.round(N*depth),or_filter_ms:or_ms,range_ms});log('page probe',JSON.stringify(probe.at(-1)));
    }
    report.pageProbe=probe;
  }
  // PREQUEUE=1 puts every record into the queue and marks the backfill complete, so the command only projects and builds (what is measured then is the
  // projection from the queue plus the Rollup_Builder, without the scan). The scan of a table this size does not finish in a useful time (see pageProbe).
  if(PREQUEUE){
    const q0=performance.now();
    for(let from=1;from<=N;from+=SEED_BATCH)
      await db.query(`INSERT INTO business_archive.security_audit_dashboard_queue(record_id) SELECT 'r'||g FROM generate_series($1::bigint,$2::bigint) g ON CONFLICT DO NOTHING`,[from,Math.min(from+SEED_BATCH-1,N)]);
    await db.query('UPDATE business_archive.security_audit_dashboard_state SET projector_version=$1,backfill_target=$1,backfill_cursor_time=NULL,backfill_cursor_id=NULL WHERE singleton',[PROJECTOR_VERSION]);
    report.prequeue_s=+((performance.now()-q0)/1000).toFixed(1);log('queued',N,'records in',report.prequeue_s,'s');
  }
  // Projection and build by the real command, in its own process.
  // With INTERRUPT_AT the command is stopped by SIGINT once that many records are projected and then started again (requirement 14.4).
  const interrupted=INTERRUPT_AT?await runBackfillCli(pgc.config,{interruptAtProjected:INTERRUPT_AT}):undefined;
  if(interrupted){
    assert.equal(interrupted.exitCode,130,'interrupted exit code');
    const stop=interrupted.lines.find(line=>line.event==='audit_dashboard_backfill_interrupted') as Record<string,unknown>;
    report.interrupted={wall_s:+(interrupted.wallMs/1000).toFixed(1),signal_at_s:+(interrupted.signalAtMs!/1000).toFixed(1),stop_ms:Math.round(interrupted.stopMs!),
      scanned:stop.scanned,projected:stop.projected,covered_from:stop.covered_from};
    log('interrupted',JSON.stringify(report.interrupted));
  }
  const run=await runBackfillCli(pgc.config);
  assert.equal(run.exitCode,0,'offline backfill exit code; log '+JSON.stringify(run.lines.slice(-3)));
  const done=run.lines.find(line=>line.event==='audit_dashboard_backfill_done') as Record<string,number>;
  const rates=[...(interrupted?.lines??[]),...run.lines].filter(line=>line.event==='audit_dashboard_backfill_progress').map(line=>Number(line.rate_per_s));
  const firstProgress=run.lines.find(line=>line.event==='audit_dashboard_backfill_progress');
  const projectionMs=(interrupted?.wallMs??0)+run.projectionMs!,wallMs=(interrupted?.wallMs??0)+run.wallMs;
  report.backfill={wall_s:+(wallMs/1000).toFixed(1),projection_s:+(projectionMs/1000).toFixed(1),rollup_s:+(run.rollupMs!/1000).toFixed(1),
    ...(interrupted?{resumed_run:{wall_s:+(run.wallMs/1000).toFixed(1),projection_s:+(run.projectionMs!/1000).toFixed(1),scanned:done.scanned,enqueued:done.enqueued,projected:done.projected,first_progress_projected:firstProgress?.projected}}:
      {scanned:done.scanned,enqueued:done.enqueued,projected:done.projected}),
    rollup_hours:done.rollup_hours,command_duration_s:+(done.duration_ms/1000).toFixed(1),
    projection_rows_per_s:Math.round(N/(projectionMs/1000)),progress_rate_per_s:rates.length?{...spread(rates),runs:rates.length}:null,
    rollup_ms_per_hour:+(run.rollupMs!/done.rollup_hours).toFixed(0)};
  log('backfill',JSON.stringify(report.backfill));
  await db.query('ANALYZE');
  const period:AuditPeriod={days:30,time_zone:'Asia/Shanghai',start_at:new Date(Date.now()-30*86400e3).toISOString(),end_at:new Date(Date.now()+60e3).toISOString(),grain:'day',counting_unit:'scan_record'};
  const plan=await db.transaction(client=>planDashboardHours(client,period),{readOnlySnapshot:true});
  const hours=(r:{lo:string[];hi:string[]})=>r.lo.reduce((sum,lo,i)=>sum+Math.round((Date.parse(r.hi[i]!)-Date.parse(lo))/3600e3),0);
  report.plan={available_hours:hours(plan.available),available_ranges:plan.available.lo.length,live_hours:hours(plan.live),live_ranges:plan.live.lo.length};
  log('plan',JSON.stringify(report.plan));
  // 30-day summaries with every hour built.
  const timings:Record<string,unknown>={};
  for(const scenario of ['all','card'] as const){
    const first=performance.now();const result=await store.dashboard({superadmin:true},period,'all',scenario) as {unprojected_count:number};
    const cold=performance.now()-first;assert.equal(result.unprojected_count,0);
    const runs:number[]=[];for(let i=0;i<ROLLUP_REPEATS;i++){const s=performance.now();await store.dashboard({superadmin:true},period,'all',scenario);runs.push(performance.now()-s);}
    timings['dashboard '+scenario]={first_ms:+cold.toFixed(1),...spread(runs)};
    log('dashboard',scenario,JSON.stringify(timings['dashboard '+scenario]));
  }
  const planRuns:number[]=[];
  for(let i=0;i<ROLLUP_REPEATS;i++){const s=performance.now();await db.transaction(client=>planDashboardHours(client,period),{readOnlySnapshot:true});planRuns.push(performance.now()-s);}
  timings.planDashboardHours=spread(planRuns);log('planDashboardHours',JSON.stringify(timings.planDashboardHours));
  // Where the time of one summary goes: every SELECT/WITH of the request is timed on its own client, and the ones above PROFILE_MS get an EXPLAIN (ANALYZE, BUFFERS)
  // in the same transaction. PROFILE=0 skips it.
  const PROFILE_MS=Number(process.env.PROFILE_MS??30);
  // PROFILE_SETTINGS="enable_seqscan=off;enable_hashjoin=off" applies planner settings (SET LOCAL) to the profiled requests, to see what the plan costs with another plan.
  const settings=(process.env.PROFILE_SETTINGS??'').split(';').map(item=>item.trim()).filter(Boolean);
  const profiled=async(run:()=>Promise<unknown>)=>{
    const entries:unknown[]=[],transaction=db.transaction.bind(db) as (fn:(client:PoolClient)=>Promise<unknown>,options?:object)=>Promise<unknown>;
    (db as {transaction:unknown}).transaction=(fn:(client:PoolClient)=>Promise<unknown>,options?:object)=>transaction(async client=>{
      for(const setting of settings)await client.query('SET LOCAL '+setting);
      // A view of the client (not a replacement of its query: the serialising wrapper of the pool calls whatever is set there and would wait for itself).
      const query=client.query.bind(client) as (text:string,params?:unknown[])=>Promise<unknown>;
      const timed=async(text:unknown,params?:unknown[])=>{
        if(typeof text!=='string'||!/^\s*(WITH|SELECT)/i.test(text))return query(text as string,params);
        const started=performance.now(),result=await query(text,params),ms=performance.now()-started;
        const entry:Record<string,unknown>={ms:+ms.toFixed(1),sql:text.replace(/\s+/g,' ').slice(0,160)};
        if(ms>=PROFILE_MS)entry.plan=((await query('EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) '+text,params)) as {rows:Record<string,string>[]}).rows.map(row=>row['QUERY PLAN']);
        entries.push(entry);return result;
      };
      return fn(new Proxy(client,{get:(target,property)=>property==='query'?timed:(value=>typeof value==='function'?value.bind(target):value)(Reflect.get(target,property,target))}));
    },options);
    try{await run();}finally{(db as {transaction:unknown}).transaction=transaction;}
    return entries;
  };
  if(process.env.PROFILE!=='0'){
    const profile:Record<string,unknown[]>={};
    for(const scenario of ['all','card'] as const){
      profile[scenario]=await profiled(()=>store.dashboard({superadmin:true},period,'all',scenario));
      log('profile',scenario,JSON.stringify(profile[scenario].map(entry=>(entry as {ms:number}).ms)));
    }
    report.profile=profile;
  }
  report.timings=timings;
  if(LEGACY){
    for(const scenario of ['all','card'] as const){
      const {unprojected_count,...actual}=await store.dashboard({superadmin:true},period,'all',scenario);
      const s=performance.now(),expected=await store.legacyDashboard({superadmin:true},period,'all',scenario);
      assert.deepStrictEqual(actual,expected,'dashboard '+scenario);void unprojected_count;
      log('equals legacyDashboard',scenario,'(legacy',(performance.now()-s).toFixed(0),'ms)');
    }
    report.equalsLegacy=true;
  }
  // ROLLUP_SEGMENTS=2,10,100: the same summaries with that many ranges of available hours (a dirty, so live, hour between every two of them), on the same data, after
  // the single range above. Per count: the plan's ranges, the median of both scenarios, the statements above PROFILE_MS with their plan, and the nodes of those plans that
  // read a whole pre-aggregation table (Seq Scan) or materialize it. With LEGACY the summaries are compared with legacyDashboard. The dirty rows are removed afterwards.
  const segmentCounts=(process.env.ROLLUP_SEGMENTS??'').split(',').map(Number).filter(count=>count>1);
  if(segmentCounts.length){
    const firstHour=Math.ceil(Date.parse(period.start_at)/3600e3)+1,candidates=Math.floor((Date.parse(period.end_at)-Date.parse(period.start_at))/3600e3)-4;
    const segments:Record<string,unknown>[]=[];
    for(const count of [1,...segmentCounts]){
      assert.ok(count-1<candidates,'ROLLUP_SEGMENTS above the hours of the period');
      const dirty=Array.from({length:count-1},(_,i)=>new Date((firstHour+Math.floor((i+1)*candidates/count))*3600e3).toISOString());
      if(dirty.length)await db.query('INSERT INTO business_archive.security_audit_dashboard_rollup_dirty(hour) SELECT unnest($1::timestamptz[])',[dirty]);
      try{
        const segmentPlan=await db.transaction(client=>planDashboardHours(client,period),{readOnlySnapshot:true});
        const entry:Record<string,unknown>={requested:count,dirty_hours:dirty.length,ranges:{available:segmentPlan.available.lo.length,hourly:segmentPlan.hourly.lo.length,days:segmentPlan.days.lo.length,live:segmentPlan.live.lo.length}};
        for(const scenario of ['all','card'] as const){
          const runs:number[]=[];
          for(let i=0;i<ROLLUP_REPEATS;i++){const s=performance.now();await store.dashboard({superadmin:true},period,'all',scenario);runs.push(performance.now()-s);}
          entry['dashboard '+scenario]=spread(runs);
          const statements=await profiled(()=>store.dashboard({superadmin:true},period,'all',scenario)) as {ms:number;sql:string;plan?:string[]}[];
          const nodes=statements.flatMap(statement=>(statement.plan??[]).filter(line=>/Materialize|Seq Scan on security_audit_dashboard_(rollup|user)/.test(line)).map(line=>line.trim().replace(/\s+\(actual.*$/,'')));
          entry['slow statements '+scenario]=statements.filter(statement=>statement.plan).map(statement=>({ms:statement.ms,sql:statement.sql,plan:statement.plan}));
          entry['whole-table nodes '+scenario]=[...new Set(nodes)];
          if(LEGACY){
            const {unprojected_count,...actual}=await store.dashboard({superadmin:true},period,'all',scenario);
            assert.deepStrictEqual(actual,await store.legacyDashboard({superadmin:true},period,'all',scenario),`dashboard ${scenario} with ${count} ranges`);void unprojected_count;
            entry.equalsLegacy=true;
          }
        }
        segments.push(entry);
        log('segments',count,JSON.stringify({ranges:entry.ranges,all:entry['dashboard all'],card:entry['dashboard card'],wholeTableAll:entry['whole-table nodes all'],wholeTableCard:entry['whole-table nodes card']}));
      }finally{
        if(dirty.length)await db.query('DELETE FROM business_archive.security_audit_dashboard_rollup_dirty WHERE hour=ANY($1::timestamptz[])',[dirty]);
      }
    }
    report.segments=segments;
  }
  // Table sizes with the built pre-aggregation (before the peak hour is added).
  report.sizes=await tableSizes(db);
  const exact=async(table:string)=>Number((await db.query<{n:string}>(`SELECT count(*) n FROM business_archive.${table}`)).rows[0].n);
  report.rowCounts={rollup:await exact('security_audit_dashboard_rollup'),rollup_users:await exact('security_audit_dashboard_rollup_users'),rollup_hours:await exact('security_audit_dashboard_rollup_hours'),index:await exact('security_audit_dashboard_index')};
  report.statsBytes=(await db.query(`SELECT round(avg(pg_column_size(stats))::numeric) avg_stats_bytes,max(pg_column_size(stats)) max_stats_bytes FROM business_archive.security_audit_dashboard_rollup`)).rows[0];
  log('sizes',JSON.stringify(report.sizes),JSON.stringify(report.rowCounts));
  // Rebuild of one hour: a typical hour of the seeded data, then a peak hour (PEAK_ROWS records inside one past hour, written through the triggers).
  const rollupStore=new PgDashboardRollupStore(db);
  const rebuild=async(hour:Date)=>{
    await db.query('INSERT INTO business_archive.security_audit_dashboard_rollup_dirty(hour) VALUES($1::timestamptz)',[hour.toISOString()]);
    const s=performance.now();const result=await rollupStore.buildNext(new Date());const ms=performance.now()-s;
    assert.deepStrictEqual(result,{outcome:'built',hour:hour.toISOString().replace(/\.\d+Z$/,'Z')});return ms;
  };
  const hourOf=(daysAgo:number)=>new Date(Math.floor((T0.getTime()-daysAgo*86400e3)/3600e3)*3600e3);
  // Hours still marked (the newest, not yet settled when the command ran) are built first, so each measured rebuild picks its own hour.
  while((await rollupStore.buildNext(new Date())).outcome==='built');
  const typical=hourOf(15);
  const typicalRows=Number((await db.query<{n:string}>(`SELECT count(*) n FROM business_archive.security_audit_dashboard_index WHERE request_time>=$1 AND request_time<$1::timestamptz+interval '1 hour'`,[typical.toISOString()])).rows[0].n);
  const typicalRuns:number[]=[];for(let i=0;i<5;i++)typicalRuns.push(await rebuild(typical));
  report.typicalHour={rows:typicalRows,rebuild_ms:spread(typicalRuns)};log('typical hour',JSON.stringify(report.typicalHour));
  if(PEAK_ROWS>0){
    const peak=hourOf(10);
    const s0=performance.now();
    // Written without triggers (the metric trigger updates one hour row per record, which is quadratic inside one statement) and queued by hand,
    // which is all enqueue_audit_dashboard does for an insert; the projector and the change log then run as usual.
    for(let from=N+1;from<=N+PEAK_ROWS;from+=SEED_BATCH)await db.transaction(async client=>{
      await client.query('SET LOCAL session_replication_role=replica');
      const to=Math.min(from+SEED_BATCH-1,N+PEAK_ROWS);
      await client.query(insertRecords.replace(TIME_EXPR,()=>'$3::timestamptz+make_interval(secs=>(g*7)%3600)'),[from,to,peak.toISOString()]);
      await client.query(`INSERT INTO business_archive.security_audit_dashboard_queue(record_id) SELECT 'r'||g FROM generate_series($1::bigint,$2::bigint) g ON CONFLICT DO NOTHING`,[from,to]);
    });
    const insertMs=performance.now()-s0;
    const index=new PgDashboardIndexStore(db),p0=performance.now();let projected=0;
    for(;;){const r=await index.projectBatch(1000);if(!r.claimed)break;projected+=r.written;}
    const projectMs=performance.now()-p0;
    const peakRows=Number((await db.query<{n:string}>(`SELECT count(*) n FROM business_archive.security_audit_dashboard_index WHERE request_time>=$1 AND request_time<$1::timestamptz+interval '1 hour'`,[peak.toISOString()])).rows[0].n);
    const first=performance.now();const result=await rollupStore.buildNext(new Date());const firstMs=performance.now()-first;
    assert.equal(result.outcome,'built');assert.equal(result.hour,peak.toISOString().replace(/\.\d+Z$/,'Z'));
    const again:number[]=[];for(let i=0;i<3;i++)again.push(await rebuild(peak));
    report.peakHour={rows:peakRows,insert_s:+(insertMs/1000).toFixed(1),project_s:+(projectMs/1000).toFixed(1),projected,first_rebuild_ms:+firstMs.toFixed(0),rebuild_ms:spread(again),
      rollup_rows:Number((await db.query<{n:string}>(`SELECT count(*) n FROM business_archive.security_audit_dashboard_rollup WHERE hour=$1`,[peak.toISOString()])).rows[0].n)};
    log('peak hour',JSON.stringify(report.peakHour));
  }
  mkdirSync(new URL('../../../../.runtime/rollup-bench/',import.meta.url),{recursive:true});
  writeFileSync(new URL(`../../../../.runtime/rollup-bench/rollup-${N}.json`,import.meta.url),JSON.stringify(report,null,1));
  console.log(JSON.stringify(report,null,1));
}
const pg=await localCaseDatabase(),db=new Database(pg.config,'public');
try{
  await migrateCaseSchema(db);
  const seedStart=performance.now();
  for(let from=1;from<=N;from+=SEED_BATCH)await db.transaction(async client=>{
    // The rollup scenario seeds history the way a deployment finds it: nothing queued, so the offline backfill has to scan it.
    if(ROLLUP)await client.query('SET LOCAL session_replication_role=replica');
    await client.query(insertRecords,[from,Math.min(from+SEED_BATCH-1,N),T0.toISOString()]);
  });
  const seedMs=performance.now()-seedStart;
  if(ROLLUP){
    await rollupScenario(db,pg,new PgAuditStore(db,db,undefined,CAP),seedMs);
  }else{
  await db.query('ANALYZE');
  const store=new PgAuditStore(db,db,undefined,CAP),now=Date.now();
  const period={start_at:new Date(now-30*86400e3).toISOString(),end_at:new Date(now+60e3).toISOString()};
  const base:AuditDashboardRecordFilter={dimension:'all',scenario:'all',metric:'total',page:1,page_size:20};
  const cases:[string,AuditDashboardRecordFilter][]=[
    ['default page 1',base],['default page 50',{...base,page:50}],['scenario input',{...base,scenario:'input'}],
    ['scenario card',{...base,scenario:'card'}],['metric risk',{...base,metric:'risk'}],['model m1',{...base,model_id:'m1'}],
  ];
  if(process.env.PROFILE){
    // Same rows and columns as the list read, without the JS projection.
    const {dashboardProjectionColumns,dashboardProjectionJoin}=await import('../src/data/security-audit/dashboard-projection.js');
    const s=performance.now();
    const {rows}=await db.query(`SELECT ${dashboardProjectionColumns} FROM business_archive.security_audit_records ${dashboardProjectionJoin}
      WHERE request_time >= $1 AND request_time < $2`,[period.start_at,period.end_at]);
    console.log('raw fetch',(performance.now()-s).toFixed(0),'ms rows',rows.length);
    const cached=(await db.query(`SELECT count(*)::int n FROM business_archive.security_audit_dashboard_projection`)).rows[0];
    console.log('projection cache rows before',cached.n);
    // One cursor batch from the middle of the period, written exactly as dashboardRecords issues it.
    const mid=rows[Math.floor(rows.length/2)] as {request_time:string;id:string};
    const plan=await db.query<{'QUERY PLAN':string}>(`EXPLAIN (ANALYZE,COSTS OFF) SELECT ${dashboardProjectionColumns}
     FROM business_archive.security_audit_records ${dashboardProjectionJoin}
     WHERE reconciled_to IS NULL AND coalesce(raw->>'source','') NOT IN ('case_moderation_routing','frozen_work_coverage')
      AND COALESCE(raw->>'excluded_test_data','false') <> 'true'
      AND request_time >= $1::timestamptz AND request_time < $2::timestamptz AND ($3 OR tenant_id=$4)
      AND ($5::timestamptz IS NULL OR (request_time,id)<($5::timestamptz,$6::text)) AND ($7 OR risk_level IS DISTINCT FROM 'R4')
     ORDER BY request_time DESC,id DESC LIMIT 1000`,[period.start_at,period.end_at,true,null,mid.request_time,mid.id,false]);
    console.log(plan.rows.map(r=>r['QUERY PLAN']).join('\n'));
  }
  // Record list (count + OFFSET page) and dataset statistics over the same period.
  for(const [name,run] of [
    ['list page 1',()=>store.list({superadmin:true},{page:1,page_size:20} as never)],
    ['list page 500',()=>store.list({superadmin:true},{page:500,page_size:20} as never)],
    ['statistics 30d',()=>store.statistics(period,{superadmin:true})],
  ] as const){
    await run();const s=performance.now();const r=await run() as {total:number};
    console.log(name.padEnd(18),(performance.now()-s).toFixed(0).padStart(6),'ms total',r.total);
  }
  // Same operations on the legacy and the index path.
  const dashboardCases=['all','card'] as const;
  const ops:{name:string;legacy:()=>Promise<unknown>;index:()=>Promise<unknown>}[]=[
    ...dashboardCases.map(scenario=>({name:'dashboard '+scenario,legacy:()=>store.legacyDashboard({superadmin:true},period,'all',scenario),index:()=>store.dashboard({superadmin:true},period,'all',scenario)})),
    ...cases.map(([name,filter])=>({name:'records '+name,legacy:()=>store.legacyDashboardRecords({superadmin:true},period,filter),index:()=>store.dashboardRecords({superadmin:true},period,filter)})),
  ];
  const timed=async(run:()=>Promise<unknown>,repeats:number)=>{await run();const t:number[]=[];for(let i=0;i<repeats;i++){const s=performance.now();await run();t.push(performance.now()-s);}return t.sort((a,b)=>a-b)[Math.floor(t.length/2)]!;};
  const legacyMs=new Map<string,number>(),indexMs=new Map<string,number>();
  if(LEGACY) for(const op of ops){legacyMs.set(op.name,await timed(op.legacy,1));console.log('legacy',op.name.padEnd(26),legacyMs.get(op.name)!.toFixed(0).padStart(7),'ms');}
  // Projection of everything inserted above, in batches of 1000 as the projector task issues them.
  const queued=Number((await db.query<{n:string}>('SELECT count(*) n FROM business_archive.security_audit_dashboard_queue')).rows[0].n);
  const indexStore=new PgDashboardIndexStore(db),p0=performance.now();let projected=0,batches=0;
  for(;;){const r=await indexStore.projectBatch(1000);if(!r.claimed)break;projected+=r.written;batches++;}
  const projectMs=performance.now()-p0;
  // The state a finished backfill leaves: the readers use the index path only once the state is current.
  await db.query('UPDATE business_archive.security_audit_dashboard_state SET projector_version=$1,backfill_cursor=NULL WHERE singleton',[PROJECTOR_VERSION]);
  await db.query('ANALYZE');
  console.log(`projection: queued ${queued}, written ${projected} in ${batches} batches, ${(projectMs/1000).toFixed(1)} s, ${(projected/(projectMs/1000)).toFixed(0)} rows/s (${(projectMs/batches).toFixed(0)} ms per 1000-row batch)`);
  for(const op of ops){indexMs.set(op.name,await timed(op.index,REPEATS));console.log('index ',op.name.padEnd(26),indexMs.get(op.name)!.toFixed(0).padStart(7),'ms');}
  if(LEGACY){
    console.log('\nname'.padEnd(28),'legacy ms'.padStart(10),'index ms'.padStart(10),'speed-up');
    for(const op of ops)console.log(op.name.padEnd(27),legacyMs.get(op.name)!.toFixed(0).padStart(10),indexMs.get(op.name)!.toFixed(0).padStart(10),(legacyMs.get(op.name)!/indexMs.get(op.name)!).toFixed(0).padStart(7)+'x');
    // Equivalence: the index path equals the legacy path; the detail total only differs by the cap.
    for(const op of ops){
      const {unprojected_count,...actual}=await op.index() as Record<string,unknown>,expected=await op.legacy() as Record<string,unknown>;
      if(op.name.startsWith('records')){
        const {total_capped,has_next,...rest}=actual as Record<string,unknown>;
        assert.deepStrictEqual({...rest,total:undefined},{...expected,total:undefined},op.name);
        assert.equal(rest.total,Math.min(expected.total as number,CAP||Infinity),op.name+' total');
        assert.equal(total_capped,CAP>0?(expected.total as number)>CAP:undefined,op.name+' total_capped');
        void has_next;
      }else assert.deepStrictEqual(actual,expected,op.name);
      assert.equal(unprojected_count,0,op.name+' unprojected_count');
    }
    console.log('index path equals legacy path for all',ops.length,'operations');
  }
  }
}finally{await db.close();await pg.close();}
